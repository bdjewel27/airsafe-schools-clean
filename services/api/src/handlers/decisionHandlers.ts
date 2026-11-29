import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { getActivePolicyConfig, resolveEffectiveIntensity, resolveAqiReadingQuality, ReadingDataStatus } from '@airsafe/policy';
import {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
  TABLE_NAME,
  DECISIONS_TABLE_NAME,
  docClient,
  getCorsHeaders,
} from '../shared/runtime';
import { AuthContext } from '../shared/auth';
import { sanitizeRawDecisionCodesInText } from '../shared/decisionLabels';
import {
  PolicyDecision,
  ActivityIntensity,
  STRICTNESS_ORDER,
  ORDERED_DECISIONS,
  isOverrideActive,
  getWorstCaseConditionsForActivity,
  evaluatePolicyFloor,
  getEvaluatedActivitiesForSchool,
} from '../services/decisionService';

/**
 * Default Route: GET /schools/{schoolId}/current-decision, /decision, or /events (F-02, Hard Gate 2, 3, 4).
 */
export async function handleGetCurrentDecision(
  event: APIGatewayProxyEvent,
  path: string,
  auth: AuthContext,
  schoolId: string
): Promise<APIGatewayProxyResult> {
  const cmd = new QueryCommand({
    TableName: TABLE_NAME,
    KeyConditionExpression: 'school_id = :sid',
    ExpressionAttributeValues: {
      ':sid': schoolId,
    },
    ScanIndexForward: false,
    Limit: 1,
  });

  const result = await docClient.send(cmd);
  const latestItem = result.Items?.[0];

  const isEventsRoute = path.endsWith('/events');
  const isSse =
    isEventsRoute &&
    ((event.headers?.accept || event.headers?.Accept || '').includes('text/event-stream') ||
      event.queryStringParameters?.stream === 'sse');

  if (!latestItem) {
    const failClosedPayload = {
      school_id: schoolId,
      school_name: `${auth.schoolNameBn} (${auth.schoolNameEn})`,
      status: 'UNKNOWN',
      decision: 'UNKNOWN',
      heat_index_c: null,
      aqi: null,
      pm25_ugm3: null,
      primary_reason:
        'সেন্সর বা আবহাওয়া ডেটা পাওয়া যায়নি — অনুগ্রহ করে কোঅর্ডিনেটরের সাথে যোগাযোগ করুন (No sensor data available — fail-closed)',
      reasons: ['DATA_UNAVAILABLE'],
      max_duration_minutes: null,
      requires_shade: true,
      is_stale: true,
      is_modeled: true,
      last_updated: null,
      confidence_level_pct: 0,
      confidence_label_bn: 'ডেটা অনুপলব্ধ',
      confidence_label_en: 'Data Unavailable',
      change_forecast_bn: 'ডেটা অনুপলব্ধ থাকায় পরিবর্তনের পূর্বাভাস নির্ধারণ করা যাচ্ছে না',
      change_forecast_en: 'Forecast unavailable due to missing telemetry',
      expected_change_at: null,
      next_activity: null,
    };

    if (isSse) {
      return {
        statusCode: 200,
        headers: {
          ...getCorsHeaders(event),
          'Content-Type': 'text/event-stream',
          'content-type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        },
        body: `event: decision\ndata: ${JSON.stringify(failClosedPayload)}\n\n`,
      };
    }

    return {
      statusCode: 200,
      headers: getCorsHeaders(event),
      body: JSON.stringify(failClosedPayload),
    };
  }

  let activeIntensity: ActivityIntensity = 'moderate';
  let reportedRoutineIntensity: string = 'unknown';
  let currentActivityBn: string | null = null;
  let currentActivityEn: string | null = null;
  let nextActivityBn: string | null = null;
  let nextActivityEn: string | null = null;
  let hasRespiratoryCondition = false;
  let activeOverride: any = null;
  let routineDuration = 45;
  let routineJustification: string | null = null;

  try {
    const [routineRes, noteRes, overrideRes] = await Promise.all([
      docClient.send(
        new GetCommand({
          TableName: DECISIONS_TABLE_NAME,
          Key: { school_id: schoolId, activity_id: 'ROUTINE#current' },
        })
      ),
      docClient.send(
        new GetCommand({
          TableName: DECISIONS_TABLE_NAME,
          Key: { school_id: schoolId, activity_id: 'NOTE#latest' },
        })
      ),
      docClient.send(
        new GetCommand({
          TableName: DECISIONS_TABLE_NAME,
          Key: { school_id: schoolId, activity_id: 'OVERRIDE#active' },
        })
      ),
    ]);

    if (routineRes.Item) {
      routineDuration = routineRes.Item.duration_minutes ?? 45;
      currentActivityBn = routineRes.Item.activity_name_bn || null;
      currentActivityEn = routineRes.Item.activity_name_en || null;
      routineJustification = routineRes.Item.justification || null;
      const rawRoutineIntensity = String(routineRes.Item.intensity || '')
        .trim()
        .toUpperCase();
      const hasKnownIntensity =
        rawRoutineIntensity === 'LIGHT' ||
        rawRoutineIntensity === 'MODERATE' ||
        rawRoutineIntensity === 'VIGOROUS' ||
        rawRoutineIntensity === 'HEAVY';
      const resolvedInt = resolveEffectiveIntensity({
        intensity: routineRes.Item.intensity,
        activityNameBn: currentActivityBn,
        activityNameEn: currentActivityEn,
        justification: routineRes.Item.justification,
      });
      activeIntensity = resolvedInt.toLowerCase() as ActivityIntensity;
      reportedRoutineIntensity =
        hasKnownIntensity || resolvedInt === 'VIGOROUS' ? activeIntensity : 'unknown';
      nextActivityBn = routineRes.Item.next_activity_bn || null;
      nextActivityEn = routineRes.Item.next_activity_en || null;
    }
    const noteItems2 = (noteRes as any).Items || ((noteRes as any).Item ? [(noteRes as any).Item] : []);
    if (noteItems2.some((n: any) => n.has_respiratory_condition)) {
      hasRespiratoryCondition = true;
    }
    if (overrideRes.Item) {
      activeOverride = overrideRes.Item;
    }
  } catch {
    // Decisions table metadata is optional; continue with deterministic evaluation
  }

  const readings = latestItem.readings || {};
  const rawHeatIndexC = readings.heat_index_c ?? readings.temperature_c;
  const heatIndexC =
    typeof rawHeatIndexC === 'number' && Number.isFinite(rawHeatIndexC) && rawHeatIndexC >= -20 && rawHeatIndexC <= 70
      ? rawHeatIndexC
      : null;
  const rawLatestTs =
    latestItem.observed_at || (latestItem.timestamp && !String(latestItem.timestamp).startsWith('LATEST#') ? latestItem.timestamp : null);
  const aqiQuality = resolveAqiReadingQuality({
    pm25: readings.pm25_ugm3 ?? readings.pm25,
    aqi: readings.aqi,
    observedAt: rawLatestTs,
    isExplicitlyStale: Boolean(latestItem.evaluation?.isStale),
    rawSource: readings.source || latestItem.source,
  });
  const pm25Val = aqiQuality.pm25;
  const aqi = aqiQuality.aqi;
  const aqiSource = aqiQuality.aqiSource || readings.source || latestItem.source || 'station_sensor';
  const primarySource =
    latestItem.source || (latestItem.sensor_id ? 'CAMPUS_IOT_SENSOR' : latestItem.is_modeled ? 'Open-Meteo (modeled)' : 'Station Sensor');
  const ageMinutes = aqiQuality.ageMinutes;
  const isStale = aqiQuality.isStale;
  const isModeled = Boolean(latestItem.is_modeled);

  const evaluatedActs = await getEvaluatedActivitiesForSchool({
    schoolId,
    docClient,
    decisionsTableName: DECISIONS_TABLE_NAME,
    currentAqi: aqi,
    currentHeatIndexC: heatIndexC,
    hourlyForecast: latestItem.hourly_forecast,
    isModeled,
    isStale,
    hasRespiratoryCondition,
    activeOverride,
    cachedRoutineItem: {
      intensity: activeIntensity,
      duration_minutes: routineDuration,
      activity_name_bn: currentActivityBn,
      activity_name_en: currentActivityEn,
      next_activity_bn: nextActivityBn,
      next_activity_en: nextActivityEn,
      justification: routineJustification,
    },
  });

  const worstCase = getWorstCaseConditionsForActivity({
    currentAqi: aqi,
    currentHeatIndexC: heatIndexC,
    durationMinutes: routineDuration,
    hourlyForecast: latestItem.hourly_forecast,
  });

  const policyEval = evaluatePolicyFloor({
    heatIndexC: worstCase.worstHeatIndexC,
    aqi: worstCase.worstAqi,
    intensity: activeIntensity,
    isModeled,
    isStale,
    hasRespiratoryCondition,
  });
  if (aqiQuality.reasonCode && !policyEval.reasonCodes.includes(aqiQuality.reasonCode)) {
    policyEval.reasonCodes.push(aqiQuality.reasonCode);
    if (aqi === null) {
      const qualityLabelMap: Record<ReadingDataStatus, string> = {
        MISSING:
          'বায়ুমান (AQI) ডেটা অনুপস্থিত থাকায় সতর্কতামূলকভাবে নিরাপদ অবস্থা দেখানো হচ্ছে না (Missing AQI reading — fail-closed to UNKNOWN)',
        NULL: 'বায়ুমান (AQI) ডেটা শূন্য/নাল (null) থাকায় সতর্কতামূলকভাবে নিরাপদ অবস্থা দেখানো হচ্ছে না (Null AQI reading — fail-closed to UNKNOWN)',
        INVALID:
          'বায়ুমান (AQI) বা PM2.5 ডেটা অবৈধ হওয়ায় সতর্কতামূলকভাবে নিরাপদ অবস্থা দেখানো হচ্ছে না (Invalid AQI reading — fail-closed to UNKNOWN)',
        STALE: policyEval.reasons[0],
        VALID: policyEval.reasons[0],
      };
      policyEval.reasons = [qualityLabelMap[aqiQuality.status], ...policyEval.reasons];
    }
  }
  if (worstCase.isForecastWorse && worstCase.forecastPeakReason) {
    policyEval.reasons.push(worstCase.forecastPeakReason);
    policyEval.reasonCodes.push('FORECAST_WORST_CASE_PEAK');
  }

  let effectiveDecision = policyEval.decision;
  let effectiveStatus = policyEval.status;
  const reasons = [...policyEval.reasons];

  const isOverrideValid = isOverrideActive(activeOverride, evaluatedActs.current_activity || undefined);
  if (isOverrideValid && activeOverride?.requested_decision) {
    const reqDec = activeOverride.requested_decision as PolicyDecision;
    if (ORDERED_DECISIONS.includes(reqDec) && STRICTNESS_ORDER[reqDec] > STRICTNESS_ORDER[effectiveDecision]) {
      effectiveDecision = reqDec;
      const statusMap: Record<PolicyDecision, 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'UNKNOWN'> = {
        PROCEED: 'GREEN',
        PROCEED_WITH_PRECAUTIONS: 'YELLOW',
        MODIFY: 'ORANGE',
        MOVE_INDOORS: 'RED',
        UNKNOWN: 'UNKNOWN',
      };
      effectiveStatus = statusMap[effectiveDecision] || effectiveStatus;
    }
    if (activeOverride.relaxes_floor) {
      reasons.unshift(
        `কোঅর্ডিনেটর ওভাররাইড (নীতি শিথিলকরণ): ${activeOverride.reason} [পলিসি ফ্লোর: ${activeOverride.policy_floor || policyEval.decision}]`
      );
    } else {
      reasons.unshift(`কোঅর্ডিনেটর ওভাররাইড (${activeOverride.requested_decision}): ${activeOverride.reason}`);
    }
  }

  let confidenceLevelPct = 95;
  let confidenceLabelBn = 'পরিমাপিত ক্যাম্পাস IoT সেন্সর';
  let confidenceLabelEn = 'Measured Campus IoT Sensor';

  if (effectiveDecision === 'UNKNOWN' || policyEval.decision === 'UNKNOWN') {
    confidenceLevelPct = 0;
    confidenceLabelBn = 'ডেটা অনুপলব্ধ';
    confidenceLabelEn = 'Data Unavailable';
  } else if (isStale) {
    confidenceLevelPct = 60;
    confidenceLabelBn = 'পুরোনো সেন্সর ডেটা';
    confidenceLabelEn = 'Stale Sensor Telemetry';
  } else if (isModeled) {
    confidenceLevelPct = 75;
    confidenceLabelBn = 'মডেল করা স্যাটেলাইট ডেটা';
    confidenceLabelEn = 'Modeled Open-Meteo Satellite';
  } else if (latestItem.provenance?.sensor_count && latestItem.provenance.sensor_count > 1) {
    confidenceLevelPct = 98;
    confidenceLabelBn = 'মাল্টিপল ক্যাম্পাস IoT সেন্সর কনসেন্সাস';
    confidenceLabelEn = 'Multi-Sensor IoT Consensus';
  }

  let changeForecastBn = 'পরবর্তী ৪ ঘণ্টায় পরিবর্তনের সম্ভাবনা নেই (স্থিতিশীল)';
  let changeForecastEn = 'No decision change expected in the next 4 hours (Stable)';
  let expectedChangeAt: string | null = null;

  if (effectiveDecision === 'UNKNOWN') {
    changeForecastBn = 'ডেটা অনুপলব্ধ থাকায় পরিবর্তনের পূর্বাভাস নির্ধারণ করা যাচ্ছে না';
    changeForecastEn = 'Forecast unavailable due to missing telemetry';
  } else if (Array.isArray(latestItem.hourly_forecast) && latestItem.hourly_forecast.length > 0) {
    const nowMs = Date.now();
    for (const fItem of latestItem.hourly_forecast) {
      const itemTimeMs = fItem.time ? new Date(fItem.time).getTime() : 0;
      if (itemTimeMs > nowMs && itemTimeMs <= nowMs + 6 * 3600 * 1000) {
        const projEval = evaluatePolicyFloor({
          heatIndexC: fItem.heat_index_c ?? heatIndexC,
          aqi: fItem.aqi ?? aqi,
          intensity: activeIntensity,
          isModeled: false,
          isStale: false,
          hasRespiratoryCondition,
        });

        if (projEval.decision !== effectiveDecision) {
          expectedChangeAt = fItem.time;
          const hourDate = new Date(fItem.time);
          const hourStr = hourDate.toLocaleTimeString('bn-BD', {
            hour: 'numeric',
            minute: '2-digit',
            hour12: true,
            timeZone: 'Asia/Dhaka',
          });
          const hourStrEn = hourDate.toLocaleTimeString('en-US', {
            hour: 'numeric',
            minute: '2-digit',
            hour12: true,
            timeZone: 'Asia/Dhaka',
          });

          const decisionBnMap: Record<string, string> = {
            PROCEED: 'স্বাভাবিক (PROCEED)',
            PROCEED_WITH_PRECAUTIONS: 'সতর্কতা (PROCEED WITH PRECAUTIONS)',
            MODIFY: 'কার্যক্রম সীমিত (MODIFY)',
            MOVE_INDOORS: 'ভেতরে নেওয়া (MOVE INDOORS)',
          };
          const targetDecBn = decisionBnMap[projEval.decision] || projEval.decision;

          if (STRICTNESS_ORDER[projEval.decision] > STRICTNESS_ORDER[effectiveDecision]) {
            changeForecastBn = `${hourStr}-এ পরিবেশগত পরিবর্তনে '${targetDecBn}' হতে পারে`;
            changeForecastEn = `Conditions may change to ${projEval.decision} at ${hourStrEn}`;
          } else {
            changeForecastBn = `${hourStr}-এ পরিবেশ উন্নত হয়ে '${targetDecBn}' হতে পারে`;
            changeForecastEn = `Conditions expected to improve to ${projEval.decision} at ${hourStrEn}`;
          }
          break;
        }
      }
    }
  }

  const stationSource = latestItem.sensor_id
    ? `${latestItem.school_id}/${latestItem.sensor_id}`
    : latestItem.source && latestItem.source.includes('/')
      ? latestItem.source
      : `${latestItem.school_id}/sensor-01`;
  const readingTimestamp = rawLatestTs || latestItem.observed_at || new Date().toISOString();

  const provenanceMetadata = {
    source: stationSource,
    timestamp: readingTimestamp,
    ...(typeof latestItem.provenance === 'object' && latestItem.provenance ? latestItem.provenance : {}),
    calculationStandard: 'US-EPA-PM2.5-2024',
  };

  const decisionPayload = {
    school_id: latestItem.school_id,
    school_name: latestItem.school_name || `${auth.schoolNameBn} (${auth.schoolNameEn})`,
    status: effectiveStatus,
    decision: effectiveDecision,
    policy_floor_decision: policyEval.decision,
    policy_version: getActivePolicyConfig().version || 'v1.3',
    policy_url: '/policies/current',
    heat_index_c: policyEval.decision === 'UNKNOWN' ? null : heatIndexC,
    aqi: policyEval.decision === 'UNKNOWN' ? null : aqi,
    pm25_ugm3: policyEval.decision === 'UNKNOWN' ? null : pm25Val,
    aqi_data_status: aqiQuality.status,
    aqi_status: aqiQuality.status,
    source: primarySource,
    data_source: primarySource,
    aqi_source: aqiSource,
    primary_reason: sanitizeRawDecisionCodesInText(reasons[0], false),
    reasons,
    reason_codes: policyEval.reasonCodes,
    max_duration_minutes: policyEval.maxDurationMinutes,
    requires_shade: policyEval.requiresShade,
    is_stale: isStale,
    is_modeled: isModeled,
    provenance: provenanceMetadata,
    hourly_forecast: latestItem.hourly_forecast || [],
    last_updated: rawLatestTs || null,
    data_age_minutes: ageMinutes,
    data_age_label_bn:
      ageMinutes !== null
        ? ageMinutes < 1
          ? 'এইমাত্র'
          : `${String(ageMinutes).replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[parseInt(d, 10)])} মিনিট আগে`
        : 'অজানা',
    data_age_label_en: ageMinutes !== null ? (ageMinutes < 1 ? 'Just now' : `${ageMinutes} min${ageMinutes > 1 ? 's' : ''} ago`) : 'Unknown',
    confidence_level_pct: confidenceLevelPct,
    confidence_label_bn: confidenceLabelBn,
    confidence_label_en: confidenceLabelEn,
    change_forecast_bn: changeForecastBn,
    change_forecast_en: changeForecastEn,
    expected_change_at: expectedChangeAt,
    current_activity_bn: currentActivityBn,
    current_activity_en: currentActivityEn,
    next_activity_bn: nextActivityBn,
    next_activity_en: nextActivityEn,
    routine_intensity: currentActivityBn ? reportedRoutineIntensity : null,
    active_override: isOverrideValid && activeOverride ? `${activeOverride.requested_decision}: ${activeOverride.reason}` : null,
    activities: evaluatedActs.activities,
    current_activity: evaluatedActs.current_activity,
    next_activity: evaluatedActs.next_activity,
  };

  if (isSse) {
    return {
      statusCode: 200,
      headers: {
        ...getCorsHeaders(event),
        'Content-Type': 'text/event-stream',
        'content-type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
      body: `event: decision\ndata: ${JSON.stringify(decisionPayload)}\n\n`,
    };
  }

  return {
    statusCode: 200,
    headers: getCorsHeaders(event),
    body: JSON.stringify(decisionPayload),
  };
}
