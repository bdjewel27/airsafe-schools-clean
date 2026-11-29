import { GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { resolveEffectiveIntensity, resolveAqiReadingQuality } from '@airsafe/policy';
import { invalidateAssistantCacheForSchool } from '../bedrock';
import {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
  TABLE_NAME,
  DECISIONS_TABLE_NAME,
  docClient,
  getCorsHeaders,
} from '../shared/runtime';
import { AuthContext } from '../shared/auth';
import {
  PolicyDecision,
  ActivityIntensity,
  STRICTNESS_ORDER,
  OverrideSchema,
  isOverrideActive,
  getWorstCaseConditionsForActivity,
  evaluatePolicyFloor,
} from '../services/decisionService';

/**
 * POST /schools/{schoolId}/overrides (F-11 — Coordinator Only, Hard Gate 4 Floor Enforced).
 */
export async function handleCreateOverride(
  event: APIGatewayProxyEvent,
  auth: AuthContext,
  schoolId: string
): Promise<APIGatewayProxyResult> {
  if (auth.role !== 'COORDINATOR' && auth.role !== 'PLATFORM_ADMIN') {
    return {
      statusCode: 403,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Forbidden: Only coordinators can record decision overrides (Hard Gate 3 / F-11)' }),
    };
  }
  let body: any;
  try {
    body = JSON.parse(event.body || '{}');
  } catch (_jsonErr) {
    return {
      statusCode: 400,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Validation failed: Invalid JSON request body (S-6 / S8)' }),
    };
  }

  const overrideParse = OverrideSchema.safeParse(body);
  if (!overrideParse.success) {
    return {
      statusCode: 400,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        error: 'Validation failed: Invalid override payload schema (S-6 / S8)',
        details: overrideParse.error.issues,
      }),
    };
  }

  const reason = overrideParse.data.reason.trim();
  const requestedDecision = overrideParse.data.decision as PolicyDecision;
  const targetActivityId = (overrideParse.data.activity_id || 'current').trim();
  const nowIso = new Date().toISOString();
  const targetDate = overrideParse.data.date || nowIso.slice(0, 10);
  const durationMinutes = overrideParse.data.duration_minutes ?? 120;
  const expiresAt = overrideParse.data.expires_at || new Date(Date.now() + durationMinutes * 60 * 1000).toISOString();

  let activeIntensity: ActivityIntensity = 'moderate';
  try {
    const routineRes = await docClient.send(
      new GetCommand({
        TableName: DECISIONS_TABLE_NAME,
        Key: {
          school_id: schoolId,
          activity_id: targetActivityId !== 'current' ? `ACTIVITY#${targetActivityId}` : 'ROUTINE#current',
        },
      })
    );
    if (routineRes.Item) {
      activeIntensity = resolveEffectiveIntensity({
        intensity: routineRes.Item.intensity,
        activityNameBn: routineRes.Item.activity_name_bn || routineRes.Item.name_bn,
        activityNameEn: routineRes.Item.activity_name_en || routineRes.Item.name_en,
        justification: routineRes.Item.justification,
      }).toLowerCase() as ActivityIntensity;
    }
  } catch (routineErr) {
    console.warn('[Override Warning] Could not fetch active routine intensity, defaulting to moderate:', routineErr);
  }

  let latestReading: any = null;
  try {
    const latestReadingRes = await docClient.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'school_id = :sid',
        ExpressionAttributeValues: { ':sid': schoolId },
        ScanIndexForward: false,
        Limit: 1,
      })
    );
    latestReading = latestReadingRes.Items?.[0];
  } catch (readErr: any) {
    console.error('[Override Error] Failed to read sensor telemetry table:', readErr);
    return {
      statusCode: 503,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        error: 'Service Unavailable: Unable to retrieve sensor telemetry to verify policy floor (Hard Gate 4 / S4)',
      }),
    };
  }

  if (!latestReading || !latestReading.readings) {
    return {
      statusCode: 503,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        error: 'Service Unavailable: No sensor telemetry available for school to verify policy floor (Hard Gate 4 / S4)',
      }),
    };
  }

  const rawOverrideHi = latestReading.readings.heat_index_c ?? latestReading.readings.temperature_c;
  const currentHi =
    typeof rawOverrideHi === 'number' && Number.isFinite(rawOverrideHi) && rawOverrideHi >= -20 && rawOverrideHi <= 70
      ? rawOverrideHi
      : null;
  const overrideObsAt =
    latestReading.observed_at ||
    (latestReading.timestamp && !String(latestReading.timestamp).startsWith('LATEST#') ? latestReading.timestamp : null);
  const overrideAqiQuality = resolveAqiReadingQuality({
    pm25: latestReading.readings.pm25_ugm3 ?? latestReading.readings.pm25,
    aqi: latestReading.readings.aqi,
    observedAt: overrideObsAt,
    isExplicitlyStale: Boolean(latestReading.evaluation?.isStale),
    rawSource: latestReading.source,
  });
  const currentAqi = overrideAqiQuality.aqi;
  const worstCase = getWorstCaseConditionsForActivity({
    currentAqi,
    currentHeatIndexC: currentHi,
    durationMinutes: 45,
    hourlyForecast: latestReading.hourly_forecast,
  });

  const floorEval = evaluatePolicyFloor({
    heatIndexC: worstCase.worstHeatIndexC,
    aqi: worstCase.worstAqi,
    intensity: activeIntensity,
    isModeled: Boolean(latestReading.is_modeled),
    isStale: overrideAqiQuality.isStale,
  });
  if (worstCase.isForecastWorse && worstCase.forecastPeakReason) {
    floorEval.reasons.push(worstCase.forecastPeakReason);
    floorEval.reasonCodes.push('FORECAST_WORST_CASE_PEAK');
  }
  const floor = floorEval.decision;
  const relaxesFloor = STRICTNESS_ORDER[requestedDecision] < STRICTNESS_ORDER[floor];

  const baseOverrideData = {
    school_id: schoolId,
    requested_decision: requestedDecision,
    decision: requestedDecision,
    reason,
    coordinator_email: auth.email,
    policy_floor: floor,
    relaxes_floor: relaxesFloor,
    intensity: activeIntensity,
    timestamp: nowIso,
    date: targetDate,
    target_activity_id: targetActivityId,
    duration_minutes: durationMinutes,
    expires_at: expiresAt,
  };

  const boundRecord = {
    ...baseOverrideData,
    activity_id: `OVERRIDE#${targetDate}#${targetActivityId}`,
  };
  const overrideRecord = {
    ...baseOverrideData,
    activity_id: 'OVERRIDE#active',
  };
  const auditRecord = {
    ...baseOverrideData,
    activity_id: `OVERRIDE_AUDIT#${nowIso}`,
  };

  await Promise.all([
    docClient.send(new PutCommand({ TableName: DECISIONS_TABLE_NAME, Item: boundRecord })),
    docClient.send(new PutCommand({ TableName: DECISIONS_TABLE_NAME, Item: overrideRecord })),
    docClient.send(new PutCommand({ TableName: DECISIONS_TABLE_NAME, Item: auditRecord })),
  ]);

  invalidateAssistantCacheForSchool(schoolId);
  return {
    statusCode: 200,
    headers: getCorsHeaders(event),
    body: JSON.stringify({
      status: 'RECORDED',
      override: overrideRecord,
      policy_floor: floor,
      relaxes_floor: relaxesFloor,
      date: targetDate,
      target_activity_id: targetActivityId,
      expires_at: expiresAt,
    }),
  };
}

/**
 * GET /schools/{schoolId}/overrides/audit or /audit (F-11 — Immutable Audit Trail).
 */
export async function handleGetOverridesAudit(
  event: APIGatewayProxyEvent,
  schoolId: string
): Promise<APIGatewayProxyResult> {
  try {
    const queryRes = await docClient.send(
      new QueryCommand({
        TableName: DECISIONS_TABLE_NAME,
        KeyConditionExpression: 'school_id = :sid AND begins_with(activity_id, :prefix)',
        ExpressionAttributeValues: {
          ':sid': schoolId,
          ':prefix': 'OVERRIDE_AUDIT#',
        },
        ScanIndexForward: false,
      })
    );
    const auditItems = (queryRes.Items || []).map((item: any) => ({
      id: item.activity_id,
      timestamp: item.timestamp,
      requested_decision: item.requested_decision,
      decision: item.requested_decision,
      policy_floor: item.policy_floor,
      relaxes_floor: Boolean(item.relaxes_floor),
      reason: item.reason,
      coordinator_email: item.coordinator_email,
      target_activity_id: item.target_activity_id || 'current',
      duration_minutes: item.duration_minutes,
      expires_at: item.expires_at,
      date: item.date,
    }));

    return {
      statusCode: 200,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        schoolId,
        audit_logs: auditItems,
        count: auditItems.length,
      }),
    };
  } catch (err: any) {
    console.error('[Audit Query Error] Failed to read override audit logs:', err);
    return {
      statusCode: 500,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Failed to retrieve override audit logs' }),
    };
  }
}

/**
 * GET /schools/{schoolId}/overrides (F-11 & P7 — Retrieve active override and status).
 */
export async function handleGetOverrides(
  event: APIGatewayProxyEvent,
  schoolId: string
): Promise<APIGatewayProxyResult> {
  const overrideRes = await docClient.send(
    new GetCommand({
      TableName: DECISIONS_TABLE_NAME,
      Key: { school_id: schoolId, activity_id: 'OVERRIDE#active' },
    })
  );
  const activeOverride = overrideRes.Item || null;
  const isActive = isOverrideActive(activeOverride);

  let auditLogs: any[] = [];
  try {
    const auditRes = await docClient.send(
      new QueryCommand({
        TableName: DECISIONS_TABLE_NAME,
        KeyConditionExpression: 'school_id = :sid AND begins_with(activity_id, :prefix)',
        ExpressionAttributeValues: {
          ':sid': schoolId,
          ':prefix': 'OVERRIDE_AUDIT#',
        },
        ScanIndexForward: false,
        Limit: 10,
      })
    );
    auditLogs = auditRes.Items || [];
  } catch (_e) {}

  return {
    statusCode: 200,
    headers: getCorsHeaders(event),
    body: JSON.stringify({
      schoolId,
      activeOverride,
      isActive,
      expires_at: activeOverride?.expires_at || null,
      target_activity_id: activeOverride?.target_activity_id || null,
      date: activeOverride?.date || null,
      audit_logs: auditLogs,
    }),
  };
}
