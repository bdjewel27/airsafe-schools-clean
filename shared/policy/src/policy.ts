/**
 * Model School Outdoor Activity Policy Implementation (Shared Module)
 * Multi-version, config-driven thresholds loaded from policy configs.
 * S9: Supports automatic activation of new versions (e.g. v1.3.json) via effective_from
 * and dynamic registration from external sources (e.g. AWS S3) without code release.
 */

import policyV12 from './policy/v1.2.json';
import policyV13 from './policy/v1.3.json';

export { policyV12, policyV13 };

export type ActivityIntensity = 'LIGHT' | 'MODERATE' | 'VIGOROUS';

export function isPeOrSportsActivity(activityType?: string | null): boolean {
  if (!activityType) return false;
  const normalized = activityType.trim().toUpperCase();
  if (normalized === 'PE' || normalized === 'PT' || normalized === 'SPORTS' || normalized === 'VIGOROUS') {
    return true;
  }
  return (
    /\b(PE|P\.E\.|PT|P\.T\.|PHYSICAL EDUCATION|SPORTS|FOOTBALL|CRICKET|ATHLETICS|MARATHON|RUNNING|VIGOROUS)\b/i.test(normalized) ||
    /(পিই|পিটি|শারীরিক শিক্ষা|শারীরিক|ফুটবল|ক্রিকেট|খেলাধুলা|খেলা|দৌড়|দৌড়|অ্যাথলেটিকস)/.test(activityType)
  );
}

/**
 * Resolves effective activity intensity under Model School Outdoor Activity Policy.
 * Physical Education (PE), Football, and vigorous sports cannot be downgraded to MODERATE
 * to bypass vigorous safety thresholds. LIGHT is allowed for PE only with valid >=5-char justification.
 */
export function resolveEffectiveIntensity(params: {
  intensity?: string | null;
  activityNameBn?: string | null;
  activityNameEn?: string | null;
  justification?: string | null;
}): ActivityIntensity {
  const raw = String(params.intensity || '').trim().toUpperCase();
  const isPe =
    isPeOrSportsActivity(params.activityNameBn) ||
    isPeOrSportsActivity(params.activityNameEn);

  if (isPe) {
    const cleanJustification = String(params.justification || '').trim();
    if (raw === 'LIGHT' && cleanJustification.length >= 5) {
      return 'LIGHT';
    }
    return 'VIGOROUS';
  }

  if (raw === 'VIGOROUS' || raw === 'HEAVY') {
    return 'VIGOROUS';
  }
  if (raw === 'LIGHT') {
    return 'LIGHT';
  }
  return 'MODERATE';
}

export interface ActivityMatchCandidate {
  id?: string | null;
  activity_id?: string | null;
  name_bn?: string | null;
  name_en?: string | null;
  intensity?: string | null;
  justification?: string | null;
  is_current?: boolean | null;
}

export interface RoutineContextInput {
  activity_name_bn?: string | null;
  activity_name_en?: string | null;
  next_activity_bn?: string | null;
  next_activity_en?: string | null;
  intensity?: string | null;
  justification?: string | null;
}

export type ActivityMatchSource =
  | 'EXPLICIT_ARGS'
  | 'SCHEDULED_ACTIVITY'
  | 'QUESTION_MATCHED_SCHEDULE'
  | 'QUESTION_INTENSITY'
  | 'CURRENT_ROUTINE'
  | 'DEFAULT_MODERATE';

export interface ResolvedActivityMatch {
  matchedIntensity: ActivityIntensity;
  matchedActivityNameBn: string | null;
  matchedActivityNameEn: string | null;
  matchedActivityId: string | null;
  matchedBy: ActivityMatchSource;
  isCurrentRoutineMatch: boolean;
}

const GENERIC_ACTIVITY_LABELS = new Set([
  'current activity',
  'next activity',
  'morning recess',
  'বর্তমান অ্যাক্টিভিটি',
  'পরবর্তী অ্যাক্টিভিটি',
]);

function extractExplicitQueryIntensity(query: string): { intensity: ActivityIntensity; isSpecificPeOrSport: boolean } | null {
  const q = String(query || '').trim();
  if (!q) return null;

  if (
    /\b(PE|P\.E\.|PT|P\.T\.|PHYSICAL EDUCATION|SPORTS|FOOTBALL|CRICKET|SOCCER|BASKETBALL|ATHLETICS|MARATHON|RUNNING|VIGOROUS)\b/i.test(q) ||
    /(পিই|পিটি|শারীরিক শিক্ষা|ফুটবল|ক্রিকেট|দৌড়|দৌড়|অ্যাথলেটিকস|ভারী)/.test(q)
  ) {
    return { intensity: 'VIGOROUS', isSpecificPeOrSport: true };
  }

  if (
    /\b(light\s+(activity|walk|walking|exercise|stretching|reading|class)|classroom\s+reading|indoor\s+reading|drawing|gardening)\b/i.test(q) ||
    /(হালকা\s*(হাঁটা|ব্যায়াম|ব্যায়াম|শরীরচর্চা|কার্যক্রম)|বসে\s*পড়া|বসে\s*পড়া|চিত্রাঙ্কন|বাগান\s*পরিচর্যা)/.test(q)
  ) {
    return { intensity: 'LIGHT', isSpecificPeOrSport: false };
  }

  if (
    /\b(moderate\s+(activity|exercise)|morning\s+assembly|assembly|brisk\s+walk)\b/i.test(q) ||
    /(মাঝারি\s*(কার্যক্রম|ব্যায়াম|ব্যায়াম)|সমাবেশ|অ্যাসেম্বলি)/.test(q)
  ) {
    return { intensity: 'MODERATE', isSpecificPeOrSport: false };
  }

  return null;
}

function findMatchingScheduledActivity(
  needleText: string,
  candidates: ActivityMatchCandidate[]
): ActivityMatchCandidate | null {
  const cleanNeedle = needleText.trim().toLowerCase();
  if (!cleanNeedle) return null;

  for (const act of candidates) {
    const names = [act.name_en, act.name_bn]
      .filter((n): n is string => typeof n === 'string' && n.trim().length >= 3)
      .map((n) => n.trim().toLowerCase())
      .filter((n) => !GENERIC_ACTIVITY_LABELS.has(n));

    for (const name of names) {
      if (cleanNeedle === name || cleanNeedle.includes(name) || (cleanNeedle.length >= 4 && name.includes(cleanNeedle))) {
        return act;
      }
    }
  }
  return null;
}

/**
 * Resolves the exact Activity and ActivityIntensity for a tool call or assistant query,
 * preventing previously saved Vigorous evaluations or unrelated activities from overriding
 * the requested activity or current school routine (P2-01).
 */
export function resolveRequestedActivityMatch(params: {
  query?: string | null;
  requestedActivityName?: string | null;
  requestedIntensity?: string | null;
  activities?: ActivityMatchCandidate[];
  currentRoutine?: RoutineContextInput | null;
}): ResolvedActivityMatch {
  const candidates: ActivityMatchCandidate[] = [...(params.activities || [])];
  if (params.currentRoutine) {
    const hasCurrentEntry = candidates.some((c) => Boolean(c.is_current) || c.id === 'current' || c.activity_id === 'ACTIVITY#current');
    if (!hasCurrentEntry && (params.currentRoutine.activity_name_bn || params.currentRoutine.activity_name_en || params.currentRoutine.intensity)) {
      candidates.unshift({
        id: 'current',
        activity_id: 'ACTIVITY#current',
        name_bn: params.currentRoutine.activity_name_bn || null,
        name_en: params.currentRoutine.activity_name_en || null,
        intensity: params.currentRoutine.intensity || 'MODERATE',
        justification: params.currentRoutine.justification || null,
        is_current: true,
      });
    }
    if (params.currentRoutine.next_activity_bn || params.currentRoutine.next_activity_en) {
      const hasNextEntry = candidates.some((c) => !c.is_current && (c.name_bn === params.currentRoutine?.next_activity_bn || c.name_en === params.currentRoutine?.next_activity_en));
      if (!hasNextEntry) {
        candidates.push({
          id: 'next',
          activity_id: 'ACTIVITY#next',
          name_bn: params.currentRoutine.next_activity_bn || null,
          name_en: params.currentRoutine.next_activity_en || null,
          intensity: resolveEffectiveIntensity({
            intensity: 'MODERATE',
            activityNameBn: params.currentRoutine.next_activity_bn,
            activityNameEn: params.currentRoutine.next_activity_en,
          }),
          is_current: false,
        });
      }
    }
  }

  const currentCandidate = candidates.find((c) => Boolean(c.is_current)) || candidates[0] || null;
  const reqName = String(params.requestedActivityName || '').trim();
  const reqIntRaw = String(params.requestedIntensity || '').trim().toUpperCase();
  const hasExplicitReqInt = reqIntRaw === 'LIGHT' || reqIntRaw === 'MODERATE' || reqIntRaw === 'VIGOROUS';

  // 1. Explicit MCP tool arguments (activity_name and/or intensity)
  if (reqName || hasExplicitReqInt) {
    if (reqName) {
      const matched = findMatchingScheduledActivity(reqName, candidates);
      if (matched) {
        const effInt = resolveEffectiveIntensity({
          intensity: hasExplicitReqInt ? reqIntRaw : matched.intensity,
          activityNameBn: matched.name_bn,
          activityNameEn: matched.name_en,
          justification: matched.justification,
        });
        return {
          matchedIntensity: effInt,
          matchedActivityNameBn: matched.name_bn || reqName,
          matchedActivityNameEn: matched.name_en || reqName,
          matchedActivityId: matched.id || (matched.activity_id ? matched.activity_id.replace(/^ACTIVITY#/, '') : null),
          matchedBy: 'SCHEDULED_ACTIVITY',
          isCurrentRoutineMatch: Boolean(matched.is_current || matched === currentCandidate),
        };
      }
    }

    const effInt = resolveEffectiveIntensity({
      intensity: hasExplicitReqInt ? reqIntRaw : 'MODERATE',
      activityNameBn: reqName || null,
      activityNameEn: reqName || null,
    });
    return {
      matchedIntensity: effInt,
      matchedActivityNameBn: reqName || null,
      matchedActivityNameEn: reqName || null,
      matchedActivityId: null,
      matchedBy: 'EXPLICIT_ARGS',
      isCurrentRoutineMatch: false,
    };
  }

  // 2. Match natural-language chat query against scheduled activities first
  const queryText = String(params.query || '').trim();
  if (queryText) {
    const matchedAct = findMatchingScheduledActivity(queryText, candidates);
    if (matchedAct) {
      const queryIntHint = extractExplicitQueryIntensity(queryText);
      const effInt = resolveEffectiveIntensity({
        intensity: queryIntHint?.isSpecificPeOrSport ? 'VIGOROUS' : matchedAct.intensity,
        activityNameBn: matchedAct.name_bn,
        activityNameEn: matchedAct.name_en,
        justification: matchedAct.justification,
      });
      const isCurrent = Boolean(matchedAct.is_current || matchedAct === currentCandidate);
      return {
        matchedIntensity: effInt,
        matchedActivityNameBn: matchedAct.name_bn || null,
        matchedActivityNameEn: matchedAct.name_en || null,
        matchedActivityId: matchedAct.id || (matchedAct.activity_id ? matchedAct.activity_id.replace(/^ACTIVITY#/, '') : null),
        matchedBy: isCurrent ? 'CURRENT_ROUTINE' : 'QUESTION_MATCHED_SCHEDULE',
        isCurrentRoutineMatch: isCurrent,
      };
    }

    // 3. Explicit activity/intensity cues in query (e.g. "Football PE", "হালকা হাঁটা", "Morning Assembly")
    const explicitQuery = extractExplicitQueryIntensity(queryText);
    if (explicitQuery) {
      return {
        matchedIntensity: explicitQuery.intensity,
        matchedActivityNameBn: currentCandidate?.name_bn || null,
        matchedActivityNameEn: currentCandidate?.name_en || null,
        matchedActivityId: currentCandidate?.id || null,
        matchedBy: 'QUESTION_INTENSITY',
        isCurrentRoutineMatch: false,
      };
    }
  }

  // 4. Default to current school routine / active scheduled activity
  if (currentCandidate) {
    const effInt = resolveEffectiveIntensity({
      intensity: currentCandidate.intensity,
      activityNameBn: currentCandidate.name_bn,
      activityNameEn: currentCandidate.name_en,
      justification: currentCandidate.justification,
    });
    return {
      matchedIntensity: effInt,
      matchedActivityNameBn: currentCandidate.name_bn || null,
      matchedActivityNameEn: currentCandidate.name_en || null,
      matchedActivityId: currentCandidate.id || (currentCandidate.activity_id ? currentCandidate.activity_id.replace(/^ACTIVITY#/, '') : null),
      matchedBy: 'CURRENT_ROUTINE',
      isCurrentRoutineMatch: true,
    };
  }

  return {
    matchedIntensity: 'MODERATE',
    matchedActivityNameBn: null,
    matchedActivityNameEn: null,
    matchedActivityId: null,
    matchedBy: 'DEFAULT_MODERATE',
    isCurrentRoutineMatch: false,
  };
}

export type SensorLocationType = 'FIELD' | 'COURTYARD' | 'CLASSROOM' | 'ROOFTOP';

/**
 * Normalizes a caller-supplied or stored sensor location label into a canonical SensorLocationType.
 * Returns null for missing or unrecognized location strings (fail-closed).
 */
export function normalizeSensorLocation(raw?: string | null): SensorLocationType | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toUpperCase();
  if (!s) return null;
  if (s === 'FIELD' || s === 'PLAYGROUND' || s === 'OUTDOOR_FIELD' || s === 'SPORTS_FIELD') {
    return 'FIELD';
  }
  if (s === 'COURTYARD' || s === 'ASSEMBLY_GROUND' || s === 'ASSEMBLY' || s === 'VERANDA') {
    return 'COURTYARD';
  }
  if (s === 'CLASSROOM' || s === 'INDOOR_CLASSROOM' || s === 'ROOM') {
    return 'CLASSROOM';
  }
  if (s === 'ROOFTOP' || s === 'ROOF') {
    return 'ROOFTOP';
  }
  return null;
}

/**
 * Infers the physical campus location (FIELD, COURTYARD, CLASSROOM, ROOFTOP) of a DynamoDB telemetry record.
 * Returns null when no reliable location metadata or station suffix exists so callers never mix locations.
 */
export interface SensorLocationRecord {
  location_type?: unknown;
  readings?: { location_type?: unknown } | null;
  timestamp?: unknown;
  sensor_id?: unknown;
  site_id?: unknown;
}

export function inferSensorLocation(item: SensorLocationRecord | Record<string, unknown> | null | undefined): SensorLocationType | null {
  if (!item || typeof item !== 'object') return null;

  const readingsObj =
    'readings' in item && item.readings && typeof item.readings === 'object'
      ? (item.readings as { location_type?: unknown })
      : undefined;
  const rawLoc = (item as SensorLocationRecord).location_type ?? readingsObj?.location_type;
  const explicit = normalizeSensorLocation(typeof rawLoc === 'string' ? rawLoc : null);
  if (explicit) return explicit;

  const tsStr = typeof item.timestamp === 'string' ? item.timestamp : '';
  const skSuffix = tsStr.startsWith('LATEST#')
    ? tsStr.slice('LATEST#'.length)
    : tsStr.includes('#')
      ? tsStr.split('#').slice(1).join('#')
      : '';

  const candidates = [item.sensor_id, item.site_id, skSuffix]
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '');

  for (const raw of candidates) {
    if (/courtyard|assembly|veranda/i.test(raw)) return 'COURTYARD';
    if (/classroom|indoor/i.test(raw)) return 'CLASSROOM';
    if (/rooftop|roof/i.test(raw)) return 'ROOFTOP';
    if (/field|playground/i.test(raw)) return 'FIELD';
  }

  return null;
}

export type PolicyDecision =
  | 'PROCEED'
  | 'PROCEED_WITH_PRECAUTIONS'
  | 'MODIFY'
  | 'MOVE_INDOORS'
  | 'UNKNOWN';

export const STALE_READING_THRESHOLD_MINUTES = 90;

export type ReadingDataStatus = 'VALID' | 'MISSING' | 'NULL' | 'INVALID' | 'STALE';

export interface ResolvedAqiReading {
  aqi: number | null;
  pm25: number | null;
  status: ReadingDataStatus;
  aqiSource: string | null;
  isStale: boolean;
  ageMinutes: number | null;
  reasonCode: string | null;
}

/**
 * Classifies and validates AQI/PM2.5 telemetry without inventing fake defaults (e.g. never falls back to 50).
 * Distinctly identifies MISSING, NULL, INVALID, STALE (>90 min or unparseable timestamp), and VALID readings.
 */
export function resolveAqiReadingQuality(params: {
  pm25?: unknown;
  aqi?: unknown;
  observedAt?: string | null;
  referenceTimeMs?: number;
  maxAgeMinutes?: number;
  isExplicitlyStale?: boolean;
  rawSource?: string | null;
  preferPm25?: boolean;
}): ResolvedAqiReading {
  const hasPm25Prop = params.pm25 !== undefined;
  const isPm25Null = params.pm25 === null;
  const isPm25Valid =
    typeof params.pm25 === 'number' && Number.isFinite(params.pm25) && params.pm25 >= 0 && params.pm25 <= 1000;
  const isPm25Invalid = hasPm25Prop && !isPm25Null && !isPm25Valid;

  const hasAqiProp = params.aqi !== undefined;
  const isAqiNull = params.aqi === null;
  const isAqiValid =
    typeof params.aqi === 'number' && Number.isFinite(params.aqi) && params.aqi >= 0 && params.aqi <= 500;
  const isAqiInvalid = hasAqiProp && !isAqiNull && !isAqiValid;

  const preferPm25 = params.preferPm25 !== false;

  let resolvedAqi: number | null = null;
  let resolvedPm25: number | null = null;
  let resolvedSource: string | null = null;

  if (preferPm25) {
    if (isPm25Valid) {
      resolvedPm25 = params.pm25 as number;
      resolvedAqi = calculateAqiFromPm25(resolvedPm25);
      resolvedSource = 'calculated_from_pm25';
    } else if (!isPm25Invalid && isAqiValid) {
      resolvedAqi = params.aqi as number;
      resolvedSource = params.rawSource || 'station_sensor';
    }
  } else {
    if (!isPm25Invalid && isAqiValid) {
      resolvedAqi = params.aqi as number;
      resolvedPm25 = isPm25Valid ? (params.pm25 as number) : null;
      resolvedSource = params.rawSource || 'station_sensor';
    } else if (isPm25Valid && !isAqiInvalid) {
      resolvedPm25 = params.pm25 as number;
      resolvedAqi = calculateAqiFromPm25(resolvedPm25);
      resolvedSource = 'calculated_from_pm25';
    }
  }

  if (resolvedAqi === null) {
    if (isPm25Invalid || isAqiInvalid) {
      return {
        aqi: null,
        pm25: null,
        status: 'INVALID',
        aqiSource: null,
        isStale: true,
        ageMinutes: null,
        reasonCode: isPm25Invalid ? 'INVALID_PM25_READING' : 'INVALID_AQI_READING',
      };
    }
    if (isPm25Null || isAqiNull) {
      return {
        aqi: null,
        pm25: null,
        status: 'NULL',
        aqiSource: null,
        isStale: true,
        ageMinutes: null,
        reasonCode: 'NULL_AQI_READING',
      };
    }
    return {
      aqi: null,
      pm25: null,
      status: 'MISSING',
      aqiSource: null,
      isStale: true,
      ageMinutes: null,
      reasonCode: 'MISSING_AQI_READING',
    };
  }

  const maxAgeMinutes = params.maxAgeMinutes ?? STALE_READING_THRESHOLD_MINUTES;
  const refMs = params.referenceTimeMs ?? Date.now();
  const parsedMs = params.observedAt ? Date.parse(params.observedAt) : NaN;
  const ageMinutes = Number.isFinite(parsedMs) ? Math.max(0, Math.floor((refMs - parsedMs) / 60000)) : null;
  const isStale = Boolean(params.isExplicitlyStale) || ageMinutes === null || ageMinutes > maxAgeMinutes;

  return {
    aqi: resolvedAqi,
    pm25: resolvedPm25,
    status: isStale ? 'STALE' : 'VALID',
    aqiSource: resolvedSource,
    isStale,
    ageMinutes,
    reasonCode: isStale ? 'STALE_AQI_READING' : null,
  };
}

export const DECISION_SEVERITY_ORDER: Record<PolicyDecision, number> = {
  PROCEED: 1,
  PROCEED_WITH_PRECAUTIONS: 2,
  MODIFY: 3,
  MOVE_INDOORS: 4,
  UNKNOWN: 5,
};

export interface PolicyBandAQI {
  max: number;
  code: string;
  defaultDecision: string;
  vigorousDecision: string;
  defaultMaxMinutes?: number;
  vigorousMaxMinutes?: number;
}

export interface PolicyBandHeat {
  max: number;
  code: string;
  lightDecision: string;
  defaultDecision: string;
  lightMaxMinutes?: number;
  defaultMaxMinutes?: number;
  requiresShade: boolean;
}

export interface Pm25Breakpoint {
  cLow: number;
  cHigh: number;
  iLow: number;
  iHigh: number;
}

export interface PolicyConfig {
  version: string;
  name: string;
  effectiveDate: string;
  effective_from?: string;
  authority: string;
  aqiBands: PolicyBandAQI[];
  heatBands: PolicyBandHeat[];
  pm25Breakpoints: Pm25Breakpoint[];
}

export interface DecisionEvaluationResult {
  decision: PolicyDecision;
  aqiDecision: PolicyDecision;
  heatDecision: PolicyDecision;
  reasons: string[];
  reasonCodes: string[];
  maxDurationMinutes?: number;
  requiresShade: boolean;
  isStale: boolean;
  isModeled: boolean;
  policyVersion: string;
  hasRespiratoryCondition?: boolean;
}

// In-memory Policy Registry supporting multi-version resolution (S9)
const POLICY_REGISTRY: Map<string, PolicyConfig> = new Map([
  ['v1.2', policyV12 as PolicyConfig],
  ['v1.3', policyV13 as PolicyConfig],
]);

/**
 * Register or update a policy configuration at runtime (e.g. hydrated from S3: s3://${POLICY_S3_BUCKET}/policies/*.json)
 * without requiring application code changes or rebuilds (S9).
 */
export function registerPolicyConfig(config: PolicyConfig): void {
  if (config && config.version) {
    POLICY_REGISTRY.set(config.version, config);
  }
}

/**
 * Returns all registered policy configurations.
 */
export function getAllPolicyConfigs(): PolicyConfig[] {
  return Array.from(POLICY_REGISTRY.values());
}

/**
 * Resolves the active policy configuration based on effective_from date.
 * If targetDate is omitted, current system time (Date.now()) is used.
 * The latest policy whose effective_from <= targetDate is returned.
 */
export function getActivePolicyConfig(targetDate?: Date | string | number): PolicyConfig {
  const evalDate = targetDate ? new Date(targetDate) : new Date();
  const evalTime = evalDate.getTime();

  const sorted = getAllPolicyConfigs().sort((a, b) => {
    const timeA = new Date(a.effective_from || a.effectiveDate).getTime();
    const timeB = new Date(b.effective_from || b.effectiveDate).getTime();
    return timeA - timeB;
  });

  let activePolicy = sorted[0];
  for (const policy of sorted) {
    const policyTime = new Date(policy.effective_from || policy.effectiveDate).getTime();
    if (policyTime <= evalTime) {
      activePolicy = policy;
    }
  }

  return activePolicy;
}

// Default export preserving backward-compatibility with direct policyConfig imports
export const policyConfig = getActivePolicyConfig();
export default policyConfig;

/**
 * US EPA PM2.5 to AQI Piecewise-Linear Interpolation (Appendix B & EPA NowCast standard)
 * Formula: Ip = ((I_high - I_low) / (BP_high - BP_low)) * (Cp - BP_low) + I_low
 */
export function calculateAqiFromPm25(pm25: number, evaluationDate?: Date | string | number): number {
  if (!Number.isFinite(pm25) || pm25 < 0) {
    return 0;
  }
  const config = getActivePolicyConfig(evaluationDate);
  const c = Math.round(pm25 * 10) / 10;
  const breakpoints = config.pm25Breakpoints || [
    { cLow: 0.0, cHigh: 9.0, iLow: 0, iHigh: 50 },
    { cLow: 9.1, cHigh: 35.4, iLow: 51, iHigh: 100 },
    { cLow: 35.5, cHigh: 55.4, iLow: 101, iHigh: 150 },
    { cLow: 55.5, cHigh: 150.4, iLow: 151, iHigh: 200 },
    { cLow: 150.5, cHigh: 250.4, iLow: 201, iHigh: 300 },
    { cLow: 250.5, cHigh: 350.4, iLow: 301, iHigh: 400 },
    { cLow: 350.5, cHigh: 500.4, iLow: 401, iHigh: 500 },
  ];

  if (c >= 500.4) {
    return 500;
  }

  for (const bp of breakpoints) {
    if (c >= bp.cLow && c <= bp.cHigh) {
      const aqi = ((bp.iHigh - bp.iLow) / (bp.cHigh - bp.cLow)) * (c - bp.cLow) + bp.iLow;
      return Math.round(aqi);
    }
  }

  for (let i = 0; i < breakpoints.length - 1; i++) {
    if (c > breakpoints[i].cHigh && c < breakpoints[i + 1].cLow) {
      const bp = breakpoints[i];
      const aqi = ((bp.iHigh - bp.iLow) / (bp.cHigh - bp.cLow)) * (c - bp.cLow) + bp.iLow;
      return Math.round(aqi);
    }
  }

  return 500;
}

export function evaluateAQIDecision(
  aqi: number,
  intensity: ActivityIntensity,
  hasRespiratoryCondition: boolean = false,
  evaluationDate?: Date | string | number
): { decision: PolicyDecision; maxMinutes?: number; reasonCode: string } {
  if (!Number.isFinite(aqi) || aqi < 0) {
    return { decision: 'UNKNOWN', reasonCode: 'INVALID_AQI_VALUE' };
  }

  const config = getActivePolicyConfig(evaluationDate);
  const bands = config.aqiBands;
  let bandIndex = bands.findIndex(b => aqi <= b.max);
  if (bandIndex === -1) {
    bandIndex = bands.length - 1;
  }

  if (hasRespiratoryCondition) {
    bandIndex = Math.min(bandIndex + 1, bands.length - 1);
  }

  const band = bands[bandIndex];
  if (intensity === 'VIGOROUS') {
    const decision = band.vigorousDecision as PolicyDecision;
    const maxMinutes =
      'vigorousMaxMinutes' in band ? (band as { vigorousMaxMinutes?: number }).vigorousMaxMinutes : undefined;
    const reasonCode = band.vigorousDecision !== band.defaultDecision ? `${band.code}_VIGOROUS` : band.code;
    return { decision, maxMinutes, reasonCode };
  } else {
    const decision = band.defaultDecision as PolicyDecision;
    const maxMinutes =
      'defaultMaxMinutes' in band ? (band as { defaultMaxMinutes?: number }).defaultMaxMinutes : undefined;
    return { decision, maxMinutes, reasonCode: band.code };
  }
}

export function evaluateHeatDecision(
  heatIndexC: number,
  intensity: ActivityIntensity,
  evaluationDate?: Date | string | number
): { decision: PolicyDecision; maxMinutes?: number; requiresShade: boolean; reasonCode: string } {
  if (!Number.isFinite(heatIndexC)) {
    return { decision: 'UNKNOWN', requiresShade: true, reasonCode: 'INVALID_HEAT_VALUE' };
  }

  const config = getActivePolicyConfig(evaluationDate);
  const bands = config.heatBands;
  let band = bands.find(b => heatIndexC < b.max);
  if (!band) {
    band = bands[bands.length - 1];
  }

  if (intensity === 'LIGHT') {
    const decision = band.lightDecision as PolicyDecision;
    const maxMinutes =
      'lightMaxMinutes' in band ? (band as { lightMaxMinutes?: number }).lightMaxMinutes : undefined;
    const reasonCode = band.lightDecision !== band.defaultDecision ? `${band.code}_LIGHT` : band.code;
    return {
      decision,
      maxMinutes,
      requiresShade: Boolean(band.requiresShade),
      reasonCode,
    };
  } else {
    const decision = band.defaultDecision as PolicyDecision;
    const maxMinutes =
      'defaultMaxMinutes' in band ? (band as { defaultMaxMinutes?: number }).defaultMaxMinutes : undefined;
    return {
      decision,
      maxMinutes,
      requiresShade: Boolean(band.requiresShade),
      reasonCode: band.code,
    };
  }
}

export function evaluatePolicy(
  aqi: number,
  heatIndexC: number,
  intensity: ActivityIntensity,
  isModeled: boolean = false,
  isStale: boolean = false,
  hasRespiratoryCondition: boolean = false,
  evaluationDate?: Date | string | number
): DecisionEvaluationResult {
  const config = getActivePolicyConfig(evaluationDate);

  // Input Validation Guard (P5: Standardized fail-closed to UNKNOWN for non-finite/negative telemetry per Policy v1.2 §4)
  if (!Number.isFinite(aqi) || aqi < 0 || !Number.isFinite(heatIndexC)) {
    return {
      decision: 'UNKNOWN',
      aqiDecision: 'UNKNOWN',
      heatDecision: 'UNKNOWN',
      reasons: ['Invalid sensor readings (non-finite value): defaulting to UNKNOWN for safety (Policy v1.2 §4)'],
      reasonCodes: ['INVALID_SENSOR_INPUT'],
      requiresShade: true,
      isStale,
      isModeled,
      policyVersion: config.version,
      hasRespiratoryCondition
    };
  }

  const aqiResult = evaluateAQIDecision(aqi, intensity, hasRespiratoryCondition, evaluationDate);
  const heatResult = evaluateHeatDecision(heatIndexC, intensity, evaluationDate);

  // Take the stricter of the two decisions (Dominance / Strictest Outcome)
  let finalDecision: PolicyDecision =
    DECISION_SEVERITY_ORDER[aqiResult.decision] >= DECISION_SEVERITY_ORDER[heatResult.decision]
      ? aqiResult.decision
      : heatResult.decision;

  const reasons: string[] = [];
  const reasonCodes: string[] = [];

  if (finalDecision === aqiResult.decision) {
    reasons.push(`AQI ${aqi} triggers ${aqiResult.decision}`);
    reasonCodes.push(aqiResult.reasonCode);
  }
  if (finalDecision === heatResult.decision) {
    reasons.push(`Heat Index ${heatIndexC}\u00B0C triggers ${heatResult.decision}`);
    reasonCodes.push(heatResult.reasonCode);
  }
  if (hasRespiratoryCondition) {
    reasons.push('Respiratory condition active: AQI category stepped up');
    reasonCodes.push('RESPIRATORY_CONDITION_STEPPED_UP');
  }

  // Rule 3: Modeled data floor: cannot be better than PROCEED_WITH_PRECAUTIONS
  if (isModeled && DECISION_SEVERITY_ORDER[finalDecision] < DECISION_SEVERITY_ORDER.PROCEED_WITH_PRECAUTIONS) {
    finalDecision = 'PROCEED_WITH_PRECAUTIONS';
    reasons.push('Data is modeled: capped at PROCEED_WITH_PRECAUTIONS');
    reasonCodes.push('MODELED_DATA_FLOOR');
  }

  // Rule 4: Stale data (>90 min): cannot be better than PROCEED_WITH_PRECAUTIONS
  if (isStale && DECISION_SEVERITY_ORDER[finalDecision] < DECISION_SEVERITY_ORDER.PROCEED_WITH_PRECAUTIONS) {
    finalDecision = 'PROCEED_WITH_PRECAUTIONS';
    reasons.push('Data is older than 90 mins: capped at PROCEED_WITH_PRECAUTIONS');
    reasonCodes.push('STALE_DATA_FLOOR');
  }

  const rawMaxDurationMinutes = Math.min(
    aqiResult.maxMinutes ?? 999,
    heatResult.maxMinutes ?? 999
  );
  const maxDurationMinutes =
    finalDecision === 'MOVE_INDOORS'
      ? 0
      : finalDecision === 'UNKNOWN'
        ? undefined
        : rawMaxDurationMinutes === 999
          ? undefined
          : rawMaxDurationMinutes;

  // P-2 Fix: If decision is MODIFY or MOVE_INDOORS, shade/indoor protection is mandatory under all circumstances
  const requiresShade = heatResult.requiresShade || finalDecision === 'MODIFY' || finalDecision === 'MOVE_INDOORS';

  return {
    decision: finalDecision,
    aqiDecision: aqiResult.decision,
    heatDecision: heatResult.decision,
    reasons,
    reasonCodes,
    maxDurationMinutes,
    requiresShade,
    isStale,
    isModeled,
    policyVersion: config.version,
    hasRespiratoryCondition
  };
}
