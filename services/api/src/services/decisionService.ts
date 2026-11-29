import { z } from 'zod';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  evaluatePolicy,
  calculateAqiFromPm25,
  resolveEffectiveIntensity,
  PolicyDecision as SharedPolicyDecision,
  ActivityIntensity as SharedActivityIntensity,
} from '@airsafe/policy';
import { sanitizeRawDecisionCodesInText } from '../shared/decisionLabels';

export type PolicyDecision = SharedPolicyDecision;
export type ActivityIntensity = 'light' | 'moderate' | 'vigorous';

export const STRICTNESS_ORDER: Record<PolicyDecision, number> = {
  PROCEED: 0,
  PROCEED_WITH_PRECAUTIONS: 1,
  MODIFY: 2,
  MOVE_INDOORS: 3,
  UNKNOWN: 4,
};

export const ORDERED_DECISIONS: PolicyDecision[] = [
  'PROCEED',
  'PROCEED_WITH_PRECAUTIONS',
  'MODIFY',
  'MOVE_INDOORS',
];

export const ActivitySchema = z.object({
  id: z.string().min(1).max(50).optional(),
  name_bn: z.string().min(1).max(100),
  name_en: z.string().min(1).max(100),
  time_slot: z.string().max(50).optional().default(''),
  intensity: z.enum(['light', 'moderate', 'vigorous', 'LIGHT', 'MODERATE', 'VIGOROUS']),
  location_type: z
    .enum(['FIELD', 'COURT', 'COURTYARD', 'SHADED_AREA', 'CLASSROOM', 'INDOOR_GYM', 'OUTDOOR', 'INDOOR'])
    .default('FIELD'),
  target_class: z.string().max(50).optional().nullable(),
  duration_minutes: z
    .number()
    .int('duration_minutes must be an integer')
    .min(1, 'Duration must be at least 1 minute')
    .max(480, 'Duration cannot exceed 480 minutes')
    .default(45),
  is_current: z.boolean().optional().default(false),
  order: z.number().int().optional(),
  justification: z.string().max(500).optional().nullable(),
  reason: z.string().max(500).optional().nullable(),
});

export const RoutineSchema = z.object({
  intensity: z.enum(['light', 'moderate', 'vigorous', 'LIGHT', 'MODERATE', 'VIGOROUS']).optional(),
  location_type: z
    .enum(['FIELD', 'COURT', 'COURTYARD', 'SHADED_AREA', 'CLASSROOM', 'INDOOR_GYM', 'OUTDOOR', 'INDOOR'])
    .default('FIELD'),
  duration_minutes: z
    .number()
    .int('duration_minutes must be an integer')
    .min(1, 'Duration must be at least 1 minute')
    .max(480, 'Duration cannot exceed 480 minutes')
    .default(45),
  time_slot: z.string().max(50).optional().nullable(),
  activity_name_bn: z.string().max(100).optional().nullable(),
  activity_name_en: z.string().max(100).optional().nullable(),
  next_activity_bn: z.string().max(100).optional().nullable(),
  next_activity_en: z.string().max(100).optional().nullable(),
  target_class: z.string().max(50).optional().nullable(),
  justification: z.string().max(500).optional().nullable(),
  reason: z.string().max(500).optional().nullable(),
  activities: z.array(ActivitySchema).optional(),
});

export const OverrideSchema = z.object({
  decision: z.enum(['PROCEED', 'PROCEED_WITH_PRECAUTIONS', 'MODIFY', 'MOVE_INDOORS']),
  reason: z.string().min(5, 'Override reason is mandatory and must be at least 5 characters (F-11)').max(1000),
  activity_id: z.string().max(100).optional().nullable(),
  date: z.string().max(50).optional().nullable(),
  duration_minutes: z.number().int().min(1).max(1440).optional().default(120),
  expires_at: z.string().optional().nullable(),
});

export interface OverrideRecord {
  requested_decision?: string;
  expires_at?: string;
  timestamp?: string;
  duration_minutes?: number;
  date?: string;
  target_activity_id?: string | null;
}

export interface HourlyForecastEntry {
  time?: string;
  pm25?: number;
  pm25_ugm3?: number;
  aqi?: number;
  usAqi?: number;
  heat_index_c?: number;
  heatIndexC?: number;
  temperature_c?: number;
  temperatureC?: number;
}

export function isOverrideActive(
  override: OverrideRecord | null | undefined,
  activity?: { id?: string; activity_id?: string; is_current?: boolean }
): boolean {
  if (!override || !override.requested_decision) {
    return false;
  }

  if (override.expires_at) {
    const expMs = Date.parse(override.expires_at);
    if (Number.isFinite(expMs) && Date.now() >= expMs) {
      return false;
    }
  } else if (override.timestamp) {
    const tsMs = Date.parse(override.timestamp);
    const durationMs = (override.duration_minutes || 120) * 60 * 1000;
    if (Number.isFinite(tsMs) && Date.now() >= tsMs + durationMs) {
      return false;
    }
  }

  if (override.date) {
    const today = new Date().toISOString().slice(0, 10);
    if (override.date !== today) {
      return false;
    }
  }

  if (activity && override.target_activity_id && override.target_activity_id !== 'all') {
    const target = String(override.target_activity_id).trim();
    const actId = activity.id || (activity.activity_id ? activity.activity_id.replace(/^ACTIVITY#/, '') : undefined);
    if (target === 'current') {
      if (!activity.is_current) {
        return false;
      }
    } else if (actId && target !== actId) {
      return false;
    }
  }

  return true;
}

export function getWorstCaseConditionsForActivity(params: {
  currentAqi: number | null | undefined;
  currentHeatIndexC: number | null | undefined;
  durationMinutes?: number | null;
  hourlyForecast?: HourlyForecastEntry[] | null;
  startTime?: Date | string | number;
}): {
  worstAqi: number | null;
  worstHeatIndexC: number | null;
  isForecastWorse: boolean;
  forecastPeakReason?: string;
} {
  const currentAqi = typeof params.currentAqi === 'number' && Number.isFinite(params.currentAqi) ? params.currentAqi : null;
  const currentHeatIndex =
    typeof params.currentHeatIndexC === 'number' && Number.isFinite(params.currentHeatIndexC)
      ? params.currentHeatIndexC
      : null;

  if (currentAqi === null || currentHeatIndex === null) {
    return {
      worstAqi: currentAqi,
      worstHeatIndexC: currentHeatIndex,
      isForecastWorse: false,
    };
  }

  let worstAqi = currentAqi;
  let worstHeatIndexC = currentHeatIndex;

  const startMs = params.startTime ? new Date(params.startTime).getTime() : Date.now();
  const durationMs = (params.durationMinutes && params.durationMinutes > 0 ? params.durationMinutes : 45) * 60 * 1000;
  const endMs = startMs + durationMs;

  const forecast = Array.isArray(params.hourlyForecast) ? params.hourlyForecast : [];

  for (const pt of forecast) {
    if (!pt.time) continue;
    const ptMs = new Date(pt.time).getTime();
    if (!Number.isFinite(ptMs)) continue;
    if (ptMs >= startMs - 30 * 60 * 1000 && ptMs <= endMs + 30 * 60 * 1000) {
      const rawPtPm25 = pt.pm25 ?? pt.pm25_ugm3;
      const ptPm25 =
        typeof rawPtPm25 === 'number' && Number.isFinite(rawPtPm25) && rawPtPm25 >= 0 && rawPtPm25 <= 1000
          ? rawPtPm25
          : null;
      const rawPtAqi = pt.usAqi ?? pt.aqi;
      const validPtAqi =
        typeof rawPtAqi === 'number' && Number.isFinite(rawPtAqi) && rawPtAqi >= 0 && rawPtAqi <= 500
          ? rawPtAqi
          : null;
      const ptAqi = ptPm25 !== null ? calculateAqiFromPm25(ptPm25) : validPtAqi;
      const ptHeat = pt.heatIndexC ?? pt.heat_index_c ?? pt.temperatureC ?? pt.temperature_c;

      if (typeof ptAqi === 'number' && Number.isFinite(ptAqi) && ptAqi > worstAqi) {
        worstAqi = ptAqi;
      }
      if (typeof ptHeat === 'number' && Number.isFinite(ptHeat) && ptHeat > worstHeatIndexC) {
        worstHeatIndexC = ptHeat;
      }
    }
  }

  const isForecastWorse = worstAqi > currentAqi || worstHeatIndexC > currentHeatIndex;
  let forecastPeakReason: string | undefined;
  if (isForecastWorse) {
    const reasons: string[] = [];
    if (worstAqi > currentAqi) {
      reasons.push(`পূর্বাভাসে সর্বোচ্চ AQI ${worstAqi} (বর্তমান ${currentAqi})`);
    }
    if (worstHeatIndexC > currentHeatIndex) {
      reasons.push(`পূর্বাভাসে সর্বোচ্চ হিট ইনডেক্স ${worstHeatIndexC}°C (বর্তমান ${currentHeatIndex}°C)`);
    }
    forecastPeakReason = `অ্যাক্টিভিটির সময়সীমার পূর্বাভাস পিক (Rule 2): ${reasons.join(', ')}`;
  }

  return {
    worstAqi,
    worstHeatIndexC,
    isForecastWorse,
    forecastPeakReason,
  };
}

export function evaluatePolicyFloor(params: {
  heatIndexC: number | null | undefined;
  aqi: number | null | undefined;
  intensity?: ActivityIntensity | string;
  activityNameBn?: string | null;
  activityNameEn?: string | null;
  justification?: string | null;
  isModeled?: boolean;
  isStale?: boolean;
  hasRespiratoryCondition?: boolean;
}): {
  decision: PolicyDecision;
  status: 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'UNKNOWN';
  maxDurationMinutes: number | null;
  requiresShade: boolean;
  reasons: string[];
  reasonCodes: string[];
} {
  const { heatIndexC, aqi } = params;

  if (
    typeof heatIndexC !== 'number' ||
    !Number.isFinite(heatIndexC) ||
    typeof aqi !== 'number' ||
    !Number.isFinite(aqi) ||
    aqi < 0 ||
    heatIndexC < -20 ||
    heatIndexC > 70
  ) {
    return {
      decision: 'UNKNOWN',
      status: 'UNKNOWN',
      maxDurationMinutes: null,
      requiresShade: true,
      reasons: ['সেন্সর বা আবহাওয়া ডেটা পাওয়া যায়নি — অনুগ্রহ করে কোঅর্ডিনেটরের সাথে যোগাযোগ করুন (Data unavailable — fail-closed)'],
      reasonCodes: ['DATA_UNAVAILABLE'],
    };
  }

  const intensity: SharedActivityIntensity = resolveEffectiveIntensity({
    intensity: params.intensity,
    activityNameBn: params.activityNameBn,
    activityNameEn: params.activityNameEn,
    justification: params.justification,
  });

  const res = evaluatePolicy(
    aqi,
    heatIndexC,
    intensity,
    Boolean(params.isModeled),
    Boolean(params.isStale),
    Boolean(params.hasRespiratoryCondition)
  );

  const statusMap: Record<PolicyDecision, 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'UNKNOWN'> = {
    PROCEED: 'GREEN',
    PROCEED_WITH_PRECAUTIONS: 'YELLOW',
    MODIFY: 'ORANGE',
    MOVE_INDOORS: 'RED',
    UNKNOWN: 'UNKNOWN',
  };

  return {
    decision: res.decision,
    status: statusMap[res.decision] || 'UNKNOWN',
    maxDurationMinutes: res.decision === 'MOVE_INDOORS' ? 0 : (res.maxDurationMinutes ?? null),
    requiresShade: res.requiresShade,
    reasons: res.reasons,
    reasonCodes: res.reasonCodes,
  };
}

export interface ActivityRecordInput {
  id?: string;
  activity_id?: string;
  name_bn?: string;
  name_en?: string;
  time_slot?: string;
  intensity?: string;
  justification?: string | null;
  location_type?: string;
  target_class?: string | null;
  duration_minutes?: number;
  is_current?: boolean;
  order?: number;
}

export function evaluateDecisionForActivity(params: {
  activity: ActivityRecordInput;
  currentAqi: number | null | undefined;
  currentHeatIndexC: number | null | undefined;
  hourlyForecast?: HourlyForecastEntry[] | null;
  isModeled?: boolean;
  isStale?: boolean;
  hasRespiratoryCondition?: boolean;
  activeOverride?: OverrideRecord | null;
}) {
  const duration = params.activity.duration_minutes ?? 45;
  const worstCase = getWorstCaseConditionsForActivity({
    currentAqi: params.currentAqi,
    currentHeatIndexC: params.currentHeatIndexC,
    durationMinutes: duration,
    hourlyForecast: params.hourlyForecast,
  });

  const intensity: SharedActivityIntensity = resolveEffectiveIntensity({
    intensity: params.activity.intensity,
    activityNameBn: params.activity.name_bn,
    activityNameEn: params.activity.name_en,
    justification: params.activity.justification,
  });

  const evalResult = evaluatePolicyFloor({
    heatIndexC: worstCase.worstHeatIndexC,
    aqi: worstCase.worstAqi,
    intensity,
    activityNameBn: params.activity.name_bn,
    activityNameEn: params.activity.name_en,
    justification: params.activity.justification,
    isModeled: Boolean(params.isModeled),
    isStale: Boolean(params.isStale),
    hasRespiratoryCondition: Boolean(params.hasRespiratoryCondition),
  });

  if (worstCase.isForecastWorse && worstCase.forecastPeakReason) {
    evalResult.reasons.push(worstCase.forecastPeakReason);
    evalResult.reasonCodes.push('FORECAST_WORST_CASE_PEAK');
  }

  let decision = evalResult.decision;
  let status = evalResult.status;

  if (params.activeOverride && isOverrideActive(params.activeOverride, params.activity)) {
    const reqDec = params.activeOverride.requested_decision as PolicyDecision;
    if (ORDERED_DECISIONS.includes(reqDec) && STRICTNESS_ORDER[reqDec] > STRICTNESS_ORDER[decision]) {
      decision = reqDec;
      const statusMap: Record<PolicyDecision, 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'UNKNOWN'> = {
        PROCEED: 'GREEN',
        PROCEED_WITH_PRECAUTIONS: 'YELLOW',
        MODIFY: 'ORANGE',
        MOVE_INDOORS: 'RED',
        UNKNOWN: 'UNKNOWN',
      };
      status = statusMap[decision] || status;
    }
  }

  const actId = params.activity.id || (params.activity.activity_id ? params.activity.activity_id.replace(/^ACTIVITY#/, '') : 'activity');

  return {
    id: actId,
    activity_id: `ACTIVITY#${actId}`,
    name_bn: params.activity.name_bn,
    name_en: params.activity.name_en,
    time_slot: params.activity.time_slot || '',
    intensity,
    location_type: params.activity.location_type || 'FIELD',
    target_class: params.activity.target_class || null,
    duration_minutes: duration,
    is_current: Boolean(params.activity.is_current),
    order: params.activity.order ?? 1,
    decision,
    status,
    policy_floor_decision: evalResult.decision,
    worst_case_aqi: worstCase.worstAqi,
    worst_case_heat_index_c: worstCase.worstHeatIndexC,
    primary_reason: sanitizeRawDecisionCodesInText(evalResult.reasons[0] || 'Evaluated against policy', false),
    reasons: evalResult.reasons,
    reason_codes: evalResult.reasonCodes,
    max_duration_minutes: evalResult.maxDurationMinutes,
    requires_shade: evalResult.requiresShade,
  };
}

export async function getEvaluatedActivitiesForSchool(params: {
  schoolId: string;
  docClient: Pick<DynamoDBDocumentClient, 'send'>;
  decisionsTableName: string;
  currentAqi: number | null | undefined;
  currentHeatIndexC: number | null | undefined;
  hourlyForecast?: HourlyForecastEntry[] | null;
  isModeled?: boolean;
  isStale?: boolean;
  hasRespiratoryCondition?: boolean;
  activeOverride?: OverrideRecord | null;
  cachedRoutineItem?: {
    intensity?: string;
    activity_name_bn?: string | null;
    activity_name_en?: string | null;
    next_activity_bn?: string | null;
    next_activity_en?: string | null;
    time_slot?: string | null;
    location_type?: string | null;
    target_class?: string | null;
    duration_minutes?: number;
    justification?: string | null;
  } | null;
}) {
  let activityItems: ActivityRecordInput[] = [];
  try {
    const actRes = await params.docClient.send(
      new QueryCommand({
        TableName: params.decisionsTableName,
        KeyConditionExpression: 'school_id = :sid AND begins_with(activity_id, :prefix)',
        ExpressionAttributeValues: {
          ':sid': params.schoolId,
          ':prefix': 'ACTIVITY#',
        },
      })
    );
    activityItems = actRes.Items || [];
  } catch (err) {
    console.warn('[Activities Query Warning] Could not fetch ACTIVITY# records:', err);
  }

  if (activityItems.length === 0) {
    const routine = params.cachedRoutineItem;
    if (routine) {
      const currentRawInt = resolveEffectiveIntensity({
        intensity: routine.intensity,
        activityNameBn: routine.activity_name_bn,
        activityNameEn: routine.activity_name_en,
        justification: routine.justification,
      });
      activityItems.push({
        id: 'current',
        activity_id: 'ACTIVITY#current',
        name_bn: routine.activity_name_bn || 'বর্তমান অ্যাক্টিভিটি',
        name_en: routine.activity_name_en || 'Current Activity',
        time_slot: routine.time_slot || '09:00 - 09:45',
        intensity: currentRawInt,
        justification: routine.justification,
        location_type: routine.location_type || 'FIELD',
        target_class: routine.target_class || 'All Classes',
        duration_minutes: routine.duration_minutes ?? 45,
        is_current: true,
        order: 1,
      });
      if (routine.next_activity_bn || routine.next_activity_en) {
        activityItems.push({
          id: 'next',
          activity_id: 'ACTIVITY#next',
          name_bn: routine.next_activity_bn || 'পরবর্তী অ্যাক্টিভিটি',
          name_en: routine.next_activity_en || 'Next Activity',
          time_slot: '09:50 - 10:35',
          intensity: resolveEffectiveIntensity({
            intensity: 'MODERATE',
            activityNameBn: routine.next_activity_bn,
            activityNameEn: routine.next_activity_en,
          }),
          location_type: 'FIELD',
          target_class: routine.target_class || 'All Classes',
          duration_minutes: 45,
          is_current: false,
          order: 2,
        });
      }
    }
  }

  activityItems.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  const evaluatedActivities = activityItems.map((act) =>
    evaluateDecisionForActivity({
      activity: act,
      currentAqi: params.currentAqi,
      currentHeatIndexC: params.currentHeatIndexC,
      hourlyForecast: params.hourlyForecast,
      isModeled: params.isModeled,
      isStale: params.isStale,
      hasRespiratoryCondition: params.hasRespiratoryCondition,
      activeOverride: params.activeOverride,
    })
  );

  const currentActivity = evaluatedActivities.find((a) => a.is_current) || evaluatedActivities[0] || null;
  const nextActivity =
    evaluatedActivities.find((a) => !a.is_current && a.id !== currentActivity?.id) || evaluatedActivities[1] || null;

  return {
    activities: evaluatedActivities,
    current_activity: currentActivity,
    next_activity: nextActivity,
  };
}
