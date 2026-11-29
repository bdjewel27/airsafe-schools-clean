import { GetCommand, PutCommand, QueryCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { isPeOrSportsActivity, resolveEffectiveIntensity, resolveAqiReadingQuality } from '@airsafe/policy';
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
import { ActivityIntensity, ActivitySchema, RoutineSchema, getEvaluatedActivitiesForSchool } from '../services/decisionService';

async function pruneStaleActivities(schoolId: string, keepActivityIds: Set<string>): Promise<void> {
  try {
    const existingActs = await docClient.send(
      new QueryCommand({
        TableName: DECISIONS_TABLE_NAME,
        KeyConditionExpression: 'school_id = :sid AND begins_with(activity_id, :prefix)',
        ExpressionAttributeValues: { ':sid': schoolId, ':prefix': 'ACTIVITY#' },
      })
    );
    for (const oldItem of existingActs?.Items || []) {
      if (oldItem?.activity_id && !keepActivityIds.has(oldItem.activity_id)) {
        await docClient.send(
          new DeleteCommand({
            TableName: DECISIONS_TABLE_NAME,
            Key: { school_id: schoolId, activity_id: oldItem.activity_id },
          })
        );
      }
    }
  } catch {
    // Optional stale activity cleanup
  }
}

/**
 * POST /schools/{schoolId}/routines or /activities (F-10 / P4 — Coordinator Only).
 */
export async function handleUpsertRoutinesOrActivities(
  event: APIGatewayProxyEvent,
  auth: AuthContext,
  schoolId: string
): Promise<APIGatewayProxyResult> {
  if (auth.role !== 'COORDINATOR' && auth.role !== 'PLATFORM_ADMIN') {
    return {
      statusCode: 403,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Forbidden: Only coordinators can modify school routines (Hard Gate 3 / F-10)' }),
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

  const rawActivities = Array.isArray(body) ? body : Array.isArray(body.activities) ? body.activities : null;
  const nowIso = new Date().toISOString();

  if (rawActivities) {
    const validatedActivities: any[] = [];
    for (let i = 0; i < rawActivities.length; i++) {
      const parseResult = ActivitySchema.safeParse(rawActivities[i]);
      if (!parseResult.success) {
        return {
          statusCode: 400,
          headers: getCorsHeaders(event),
          body: JSON.stringify({
            error: `Validation failed: Invalid activity at index ${i} (S-6 / P4)`,
            details: parseResult.error.issues,
          }),
        };
      }
      const actData = parseResult.data;
      const actIntensity = String(actData.intensity || '').toLowerCase();
      const isActPe = isPeOrSportsActivity(actData.name_bn) || isPeOrSportsActivity(actData.name_en);
      const actJustification = String(actData.justification || actData.reason || body.justification || body.reason || '').trim();
      if (actIntensity === 'moderate' && isActPe) {
        return {
          statusCode: 400,
          headers: getCorsHeaders(event),
          body: JSON.stringify({
            error: `Policy Warning: Activity '${actData.name_en || actData.name_bn}' is Physical Education (PE) / Sports which is standardly classified as VIGOROUS under Model School Outdoor Activity Policy and cannot be downgraded to MODERATE.`,
            warning_type: 'PE_MODERATE_NOT_PERMITTED',
          }),
        };
      }
      if (actIntensity === 'light' && isActPe && actJustification.length < 5) {
        return {
          statusCode: 400,
          headers: getCorsHeaders(event),
          body: JSON.stringify({
            error: `Policy Warning: Activity '${actData.name_en || actData.name_bn}' is Physical Education (PE) / Sports which is standardly classified as VIGOROUS under Model School Outdoor Activity Policy. Setting PE to LIGHT requires a mandatory justification note (minimum 5 characters).`,
            warning_type: 'PE_LIGHT_JUSTIFICATION_REQUIRED',
          }),
        };
      }
      validatedActivities.push(actData);
    }

    const savedActivities = [];
    for (let i = 0; i < validatedActivities.length; i++) {
      const act = validatedActivities[i];
      const actId = act.id || `act-${i + 1}`;
      const isActPe = isPeOrSportsActivity(act.name_bn) || isPeOrSportsActivity(act.name_en);
      const actJustification = String(act.justification || act.reason || body.justification || body.reason || '').trim();
      const activityItem = {
        school_id: schoolId,
        activity_id: `ACTIVITY#${actId}`,
        id: actId,
        name_bn: act.name_bn,
        name_en: act.name_en,
        time_slot: act.time_slot || '',
        intensity: act.intensity.toUpperCase(),
        location_type: act.location_type || 'FIELD',
        target_class: act.target_class || null,
        duration_minutes: act.duration_minutes ?? 45,
        is_current: Boolean(act.is_current),
        order: act.order ?? i + 1,
        justification: isActPe && String(act.intensity).toLowerCase() === 'light' ? actJustification : undefined,
        updated_by: auth.email,
        updated_at: nowIso,
      };
      await docClient.send(new PutCommand({ TableName: DECISIONS_TABLE_NAME, Item: activityItem }));
      savedActivities.push(activityItem);
    }

    const currentAct = savedActivities.find((a) => a.is_current) || savedActivities[0];
    const nextAct = savedActivities.find((a) => !a.is_current && a.id !== currentAct?.id) || savedActivities[1];
    const isCurrentPe = isPeOrSportsActivity(currentAct?.name_bn) || isPeOrSportsActivity(currentAct?.name_en);
    const currentActIntensity = resolveEffectiveIntensity({
      intensity: currentAct?.intensity,
      activityNameBn: currentAct?.name_bn,
      activityNameEn: currentAct?.name_en,
      justification: currentAct?.justification,
    }).toLowerCase() as ActivityIntensity;
    const routineItem = {
      school_id: schoolId,
      activity_id: 'ROUTINE#current',
      activity_name_bn: currentAct?.name_bn || null,
      activity_name_en: currentAct?.name_en || null,
      next_activity_bn: nextAct?.name_bn || null,
      next_activity_en: nextAct?.name_en || null,
      intensity: currentActIntensity,
      location_type: currentAct?.location_type || 'FIELD',
      duration_minutes: currentAct?.duration_minutes ?? 45,
      target_class: currentAct?.target_class || null,
      justification: isCurrentPe && currentActIntensity === 'light' ? currentAct?.justification : undefined,
      updated_by: auth.email,
      updated_at: nowIso,
    };
    await docClient.send(new PutCommand({ TableName: DECISIONS_TABLE_NAME, Item: routineItem }));
    await docClient.send(
      new PutCommand({
        TableName: DECISIONS_TABLE_NAME,
        Item: { ...routineItem, activity_id: `ROUTINE#${nowIso}` },
      })
    );

    await pruneStaleActivities(schoolId, new Set(savedActivities.map((a) => a.activity_id)));
    invalidateAssistantCacheForSchool(schoolId);

    return {
      statusCode: 200,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        status: 'UPDATED',
        routine: routineItem,
        activities: savedActivities,
        ...(isCurrentPe && currentActIntensity === 'light'
          ? { warning: 'Physical Education (PE) set to LIGHT with coordinator justification' }
          : {}),
      }),
    };
  }

  const routineParse = RoutineSchema.safeParse(body);
  if (!routineParse.success) {
    return {
      statusCode: 400,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        error: 'Validation failed: Invalid routine payload schema (S-6 / S8)',
        details: routineParse.error.issues,
      }),
    };
  }

  const validData = routineParse.data;
  const isPe = isPeOrSportsActivity(validData.activity_name_bn) || isPeOrSportsActivity(validData.activity_name_en);
  const providedIntensityRaw = validData.intensity ? String(validData.intensity).toLowerCase() : null;
  const justification = String(body.justification || body.reason || validData.justification || validData.reason || '').trim();

  if (providedIntensityRaw === 'moderate' && isPe) {
    return {
      statusCode: 400,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        error:
          'Policy Warning: Physical Education (PE) / Sports is standardly classified as VIGOROUS under Model School Outdoor Activity Policy and cannot be accepted as MODERATE.',
        warning_type: 'PE_MODERATE_NOT_PERMITTED',
      }),
    };
  }
  if (providedIntensityRaw === 'light' && isPe && justification.length < 5) {
    return {
      statusCode: 400,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        error:
          'Policy Warning: Physical Education (PE) is standardly classified as VIGOROUS under Model School Outdoor Activity Policy. Setting PE to LIGHT requires a mandatory justification note (minimum 5 characters).',
        warning_type: 'PE_LIGHT_JUSTIFICATION_REQUIRED',
      }),
    };
  }

  const intensity: ActivityIntensity = resolveEffectiveIntensity({
    intensity: providedIntensityRaw || (isPe ? 'VIGOROUS' : 'MODERATE'),
    activityNameBn: validData.activity_name_bn,
    activityNameEn: validData.activity_name_en,
    justification,
  }).toLowerCase() as ActivityIntensity;

  const routineItem = {
    school_id: schoolId,
    activity_id: 'ROUTINE#current',
    activity_name_bn: validData.activity_name_bn ? String(validData.activity_name_bn).trim() : null,
    activity_name_en: validData.activity_name_en ? String(validData.activity_name_en).trim() : null,
    next_activity_bn: validData.next_activity_bn ? String(validData.next_activity_bn).trim() : null,
    next_activity_en: validData.next_activity_en ? String(validData.next_activity_en).trim() : null,
    intensity,
    location_type: validData.location_type,
    duration_minutes: validData.duration_minutes,
    target_class: validData.target_class ? String(validData.target_class).trim() : null,
    justification: isPe && intensity === 'light' ? justification : undefined,
    updated_by: auth.email,
    updated_at: nowIso,
  };
  await docClient.send(new PutCommand({ TableName: DECISIONS_TABLE_NAME, Item: routineItem }));
  await docClient.send(
    new PutCommand({
      TableName: DECISIONS_TABLE_NAME,
      Item: { ...routineItem, activity_id: `ROUTINE#${nowIso}` },
    })
  );

  const currentActItem = {
    school_id: schoolId,
    activity_id: 'ACTIVITY#current',
    id: 'current',
    name_bn: validData.activity_name_bn ? String(validData.activity_name_bn).trim() : 'বর্তমান অ্যাক্টিভিটি',
    name_en: validData.activity_name_en ? String(validData.activity_name_en).trim() : 'Current Activity',
    time_slot: validData.time_slot || '',
    intensity: intensity.toUpperCase(),
    location_type: validData.location_type,
    target_class: validData.target_class ? String(validData.target_class).trim() : null,
    duration_minutes: validData.duration_minutes,
    is_current: true,
    order: 1,
    justification: isPe && intensity === 'light' ? justification : undefined,
    updated_by: auth.email,
    updated_at: nowIso,
  };
  await docClient.send(new PutCommand({ TableName: DECISIONS_TABLE_NAME, Item: currentActItem }));

  if (validData.next_activity_bn || validData.next_activity_en) {
    const nextActItem = {
      school_id: schoolId,
      activity_id: 'ACTIVITY#next',
      id: 'next',
      name_bn: validData.next_activity_bn ? String(validData.next_activity_bn).trim() : 'পরবর্তী অ্যাক্টিভিটি',
      name_en: validData.next_activity_en ? String(validData.next_activity_en).trim() : 'Next Activity',
      time_slot: '',
      intensity: resolveEffectiveIntensity({
        intensity: 'MODERATE',
        activityNameBn: validData.next_activity_bn,
        activityNameEn: validData.next_activity_en,
      }),
      location_type: 'FIELD',
      target_class: null,
      duration_minutes: 45,
      is_current: false,
      order: 2,
      updated_by: auth.email,
      updated_at: nowIso,
    };
    await docClient.send(new PutCommand({ TableName: DECISIONS_TABLE_NAME, Item: nextActItem }));
  }

  const keepActivityIds = new Set(['ACTIVITY#current']);
  if (validData.next_activity_bn || validData.next_activity_en) keepActivityIds.add('ACTIVITY#next');
  await pruneStaleActivities(schoolId, keepActivityIds);
  invalidateAssistantCacheForSchool(schoolId);

  return {
    statusCode: 200,
    headers: getCorsHeaders(event),
    body: JSON.stringify({
      status: 'UPDATED',
      routine: routineItem,
      ...(isPe && intensity === 'light' ? { warning: 'Physical Education (PE) set to LIGHT with coordinator justification' } : {}),
    }),
  };
}

/**
 * GET /schools/{schoolId}/routines or /activities (F-10 / P4).
 */
export async function handleGetRoutinesOrActivities(
  event: APIGatewayProxyEvent,
  schoolId: string
): Promise<APIGatewayProxyResult> {
  let routineItem: any = null;
  let activeOverride: any = null;
  try {
    const [routineRes, overrideRes] = await Promise.all([
      docClient.send(new GetCommand({ TableName: DECISIONS_TABLE_NAME, Key: { school_id: schoolId, activity_id: 'ROUTINE#current' } })),
      docClient.send(new GetCommand({ TableName: DECISIONS_TABLE_NAME, Key: { school_id: schoolId, activity_id: 'OVERRIDE#active' } })),
    ]);
    routineItem = routineRes.Item
      ? {
          ...routineRes.Item,
          intensity: resolveEffectiveIntensity({
            intensity: routineRes.Item.intensity,
            activityNameBn: routineRes.Item.activity_name_bn || routineRes.Item.name_bn,
            activityNameEn: routineRes.Item.activity_name_en || routineRes.Item.name_en,
            justification: routineRes.Item.justification,
          }).toLowerCase(),
        }
      : null;
    activeOverride = overrideRes.Item || null;
  } catch (_e) {}

  let latestReading: any = null;
  try {
    const latestRes = await docClient.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'school_id = :sid',
        ExpressionAttributeValues: { ':sid': schoolId },
        ScanIndexForward: false,
        Limit: 1,
      })
    );
    latestReading = latestRes.Items?.[0];
  } catch (_e) {}

  const readings = latestReading?.readings || {};
  const rawHeatIdx = readings.heat_index_c ?? readings.temperature_c;
  const heatIndexC =
    typeof rawHeatIdx === 'number' && Number.isFinite(rawHeatIdx) && rawHeatIdx >= -20 && rawHeatIdx <= 70 ? rawHeatIdx : null;
  const rawReadingTs =
    latestReading?.observed_at ||
    (latestReading?.timestamp && !String(latestReading.timestamp).startsWith('LATEST#') ? latestReading.timestamp : null);
  const routineAqiQuality = resolveAqiReadingQuality({
    pm25: readings.pm25_ugm3 ?? readings.pm25,
    aqi: readings.aqi,
    observedAt: rawReadingTs,
    isExplicitlyStale: Boolean(latestReading?.evaluation?.isStale),
    rawSource: latestReading?.source,
  });
  const aqi = routineAqiQuality.aqi;
  const isStale = routineAqiQuality.isStale;
  const isModeled = Boolean(latestReading?.is_modeled);

  const evaluated = await getEvaluatedActivitiesForSchool({
    schoolId,
    docClient,
    decisionsTableName: DECISIONS_TABLE_NAME,
    currentAqi: aqi,
    currentHeatIndexC: heatIndexC,
    hourlyForecast: latestReading?.hourly_forecast,
    isModeled,
    isStale,
    activeOverride,
    cachedRoutineItem: routineItem,
  });

  return {
    statusCode: 200,
    headers: getCorsHeaders(event),
    body: JSON.stringify({
      school_id: schoolId,
      routine: routineItem,
      activities: evaluated.activities,
      current_activity: evaluated.current_activity,
      next_activity: evaluated.next_activity,
    }),
  };
}
