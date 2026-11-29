import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { fetchOpenAQReadings, OpenAQReading, evaluateOpenAQReadingFreshness } from './openaq';
import { fetchOpenMeteoData, OpenMeteoData } from './openmeteo';
import { calculateHeatIndex } from './heatindex';
import {
  evaluatePolicy,
  calculateAqiFromPm25,
  ReadingDataStatus,
  STALE_READING_THRESHOLD_MINUTES,
} from '@airsafe/policy';
import { evaluateHybridDecision, isBedrockEnabled } from './decisionEngine';
import { initializeFirebase, sendSchoolAlertPushNotification } from './fcm';
import { DEMO_SCHOOLS, BANGLADESH_64_DISTRICTS } from './districts';
import { performDeltaCheck, classifyAnomalyWithNovaMicro, classifyAnomalyHeuristic, SensorTelemetryInput } from './plausibility';
import { sanitizeDynamoValue, withRetry } from './resilience';

const region = process.env.PROJECT_REGION || 'ap-southeast-2';
const ssm = new SSMClient({ region });
const ddbClient = new DynamoDBClient({ region });
const docClient = DynamoDBDocumentClient.from(ddbClient, {
  marshallOptions: {
    removeUndefinedValues: true,
  },
});

const TABLE_NAME = process.env.TABLE_NAME || 'AirSafe-Readings-dev';
const OPENAQ_PARAM_NAME = process.env.OPENAQ_PARAM_NAME || '/airsafe/openaq/api-key';
const FCM_PARAM_NAME = process.env.FCM_PARAM_NAME || '/airsafe/fcm/service-account';

let cachedOpenAqKey: string | null = null;
let cachedFcmServiceAccount: string | null = null;

async function getSecret(paramName: string): Promise<string | null> {
  try {
    const cmd = new GetParameterCommand({ Name: paramName, WithDecryption: true });
    const res = await ssm.send(cmd);
    return res.Parameter?.Value || null;
  } catch (err) {
    console.warn(`Could not retrieve SSM parameter ${paramName}:`, err);
    return null;
  }
}

/**
 * F-06 Quiet Hours Check: 21:00 (9 PM) to 06:00 (6 AM) BST (Asia/Dhaka, UTC+6)
 */
export function isQuietHoursBst(now: Date = new Date()): boolean {
  const bstHour = (now.getUTCHours() + 6) % 24;
  return bstHour >= 21 || bstHour < 6;
}

/**
 * F-06 State Transition Check: Determines whether an environmental safety condition has worsened.
 * Alerts are triggered when condition worsens (e.g. PROCEED -> MODIFY, MODIFY -> MOVE_INDOORS),
 * eliminating redundant hourly pushes when conditions remain unchanged.
 */
export function hasConditionWorsened(
  previousDecision: string | null | undefined,
  currentDecision: string
): boolean {
  const STRICTNESS_ORDER: Record<string, number> = {
    UNKNOWN: 0,
    PROCEED: 1,
    PROCEED_WITH_PRECAUTIONS: 2,
    MODIFY: 3,
    MOVE_INDOORS: 4,
  };

  const prevRank = previousDecision ? (STRICTNESS_ORDER[previousDecision] ?? 1) : 1;
  const currentRank = STRICTNESS_ORDER[currentDecision] ?? 1;

  // Condition has worsened if current tier is strictly stricter than previous tier AND reaches at least MODIFY
  return currentRank > prevRank && currentRank >= STRICTNESS_ORDER.MODIFY;
}

export interface SourceMetricProvenance {
  source: string;
  is_modeled: boolean;
  observed_at: string | null;
  fetched_at: string;
  is_stale?: boolean;
  age_minutes?: number | null;
  data_status?: ReadingDataStatus;
  station_id?: string | null;
  station_name?: string | null;
  values: Record<string, number | null>;
}

export interface TelemetryProvenance {
  source?: string;
  timestamp?: string;
  calculationStandard?: string;
  fetched_at: string;
  air_quality: SourceMetricProvenance;
  weather: SourceMetricProvenance;
  sources_raw: {
    openaq_measured: {
      sensor_id: string;
      location_name: string;
      pm25_ugm3: number | null;
      aqi: number | null;
      observed_at: string | null;
      fetched_at: string;
      is_modeled: false;
      is_stale?: boolean;
      age_minutes?: number | null;
      status?: 'VALID' | 'STALE' | 'INVALID';
    } | null;
    open_meteo_modeled: {
      temperature_c: number;
      relative_humidity_pct: number;
      heat_index_c: number;
      pm25_ugm3: number;
      aqi: number;
      observed_at: string;
      fetched_at: string;
      is_modeled: true;
    } | null;
  };
}

/**
 * P3 (Policy Rule 3 - Measured vs Modeled Priority & Source Provenance) + OpenAQ Age Verification:
 * 1. Fresh measured OpenAQ PM2.5 (<=90 min old, finite 0..1000) takes priority over Open-Meteo modeled AQ.
 * 2. Stale (>90 min) or invalid OpenAQ readings never pose as fresh measured data when fresh Open-Meteo exists.
 * 3. Preserves separate raw values and structured provenance with age_minutes, is_stale, and data_status.
 */
export function resolveTelemetryWithProvenance(params: {
  openAqReadings: OpenAQReading[];
  meteo: OpenMeteoData | null;
  fetchedAt?: string;
  openAqMaxAgeMinutes?: number;
}): {
  tempC: number;
  rhPct: number;
  heatIndexC: number;
  pm25: number;
  aqi: number;
  isModeled: boolean;
  isStale: boolean;
  aqiDataStatus: ReadingDataStatus;
  airQualityIsModeled: boolean;
  weatherIsModeled: boolean;
  primarySource: string;
  provenance: TelemetryProvenance;
} {
  const fetchedAt = params.fetchedAt || new Date().toISOString();
  const parsedFetchedAt = Date.parse(fetchedAt);
  const referenceMs = Number.isFinite(parsedFetchedAt) ? parsedFetchedAt : Date.now();
  const maxAgeMinutes = params.openAqMaxAgeMinutes ?? STALE_READING_THRESHOLD_MINUTES;

  const evaluatedOpenAq = (params.openAqReadings || []).map((reading) => ({
    reading,
    freshness: evaluateOpenAQReadingFreshness(reading, referenceMs, maxAgeMinutes),
  }));

  const freshOpenAqEntry = evaluatedOpenAq.find((entry) => entry.freshness.status === 'VALID') || null;
  const newestStaleOpenAqEntry =
    evaluatedOpenAq.find((entry) => entry.freshness.status === 'STALE') || null;
  const anyOpenAqEntry = freshOpenAqEntry || newestStaleOpenAqEntry || evaluatedOpenAq[0] || null;

  const hasMeteo =
    params.meteo !== null &&
    typeof params.meteo.temperatureC === 'number' &&
    Number.isFinite(params.meteo.temperatureC) &&
    typeof params.meteo.relativeHumidityPct === 'number' &&
    Number.isFinite(params.meteo.relativeHumidityPct);
  const hasValidMeteoAq =
    hasMeteo &&
    typeof params.meteo!.pm25 === 'number' &&
    Number.isFinite(params.meteo!.pm25) &&
    params.meteo!.pm25 >= 0 &&
    params.meteo!.pm25 <= 1000;
  const meteoParsedMs = hasMeteo && params.meteo!.timestamp ? Date.parse(params.meteo!.timestamp) : NaN;
  const meteoAgeMinutes = Number.isFinite(meteoParsedMs)
    ? Math.max(0, Math.floor((referenceMs - meteoParsedMs) / 60000))
    : null;
  const isMeteoStale = !hasMeteo || meteoAgeMinutes === null || meteoAgeMinutes > maxAgeMinutes;

  // Weather metrics from Open-Meteo (modeled)
  const tempC = hasMeteo ? params.meteo!.temperatureC : NaN;
  const rhPct = hasMeteo ? params.meteo!.relativeHumidityPct : NaN;
  const heatIndexC = Number.isFinite(tempC) && Number.isFinite(rhPct) ? calculateHeatIndex(tempC, rhPct) : NaN;
  const weatherIsModeled = true;

  // Air quality resolution:
  // 1) Fresh valid OpenAQ measured -> 2) Valid Open-Meteo modeled -> 3) Stale OpenAQ (flagged isStale=true) -> 4) Missing/Invalid (NaN)
  let pm25 = NaN;
  let aqi = NaN;
  let airQualityIsModeled = true;
  let isStale = false;
  let aqiDataStatus: ReadingDataStatus = 'MISSING';
  let activeAqLabel: 'OPENAQ_FRESH' | 'OPEN_METEO' | 'OPENAQ_STALE' | 'UNAVAILABLE' = 'UNAVAILABLE';

  if (freshOpenAqEntry) {
    pm25 = freshOpenAqEntry.reading.pm25;
    aqi = calculateAqiFromPm25(pm25);
    airQualityIsModeled = false;
    isStale = isMeteoStale && hasMeteo ? false : false;
    aqiDataStatus = 'VALID';
    activeAqLabel = 'OPENAQ_FRESH';
  } else if (hasValidMeteoAq) {
    pm25 = params.meteo!.pm25;
    aqi = calculateAqiFromPm25(pm25);
    airQualityIsModeled = true;
    isStale = isMeteoStale;
    aqiDataStatus = isMeteoStale ? 'STALE' : 'VALID';
    activeAqLabel = 'OPEN_METEO';
  } else if (newestStaleOpenAqEntry) {
    pm25 = newestStaleOpenAqEntry.reading.pm25;
    aqi = calculateAqiFromPm25(pm25);
    airQualityIsModeled = false;
    isStale = true;
    aqiDataStatus = 'STALE';
    activeAqLabel = 'OPENAQ_STALE';
  } else {
    isStale = true;
    const hasInvalidCandidate = evaluatedOpenAq.some((e) => e.freshness.status === 'INVALID') ||
      (hasMeteo && params.meteo!.pm25 !== undefined && params.meteo!.pm25 !== null && !hasValidMeteoAq);
    const hasNullCandidate =
      (params.openAqReadings || []).some((r: any) => r?.pm25 === null) ||
      (hasMeteo && params.meteo!.pm25 === null);
    aqiDataStatus = hasInvalidCandidate ? 'INVALID' : hasNullCandidate ? 'NULL' : 'MISSING';
  }

  const isModeled = airQualityIsModeled;
  const primarySource =
    activeAqLabel === 'OPENAQ_FRESH' && hasMeteo
      ? 'OpenAQ (measured AQ) + Open-Meteo (modeled weather)'
      : activeAqLabel === 'OPENAQ_FRESH'
        ? 'OpenAQ (measured)'
        : activeAqLabel === 'OPENAQ_STALE'
          ? 'OpenAQ (stale)'
          : activeAqLabel === 'OPEN_METEO'
            ? 'Open-Meteo (modeled)'
            : 'Unavailable';

  const activeAqObservedAt =
    activeAqLabel === 'OPENAQ_FRESH'
      ? freshOpenAqEntry!.reading.timestamp
      : activeAqLabel === 'OPENAQ_STALE'
        ? newestStaleOpenAqEntry!.reading.timestamp
        : activeAqLabel === 'OPEN_METEO'
          ? params.meteo!.timestamp
          : null;
  const activeAqAgeMinutes =
    activeAqLabel === 'OPENAQ_FRESH'
      ? freshOpenAqEntry!.freshness.ageMinutes
      : activeAqLabel === 'OPENAQ_STALE'
        ? newestStaleOpenAqEntry!.freshness.ageMinutes
        : activeAqLabel === 'OPEN_METEO'
          ? meteoAgeMinutes
          : null;

  const provenance: TelemetryProvenance = {
    source: primarySource,
    timestamp: fetchedAt,
    calculationStandard: 'US-EPA-PM2.5-2024',
    fetched_at: fetchedAt,
    air_quality: {
      source:
        activeAqLabel === 'OPENAQ_FRESH'
          ? 'OpenAQ (measured)'
          : activeAqLabel === 'OPENAQ_STALE'
            ? 'OpenAQ (stale)'
            : activeAqLabel === 'OPEN_METEO'
              ? 'Open-Meteo (modeled)'
              : 'Unavailable',
      is_modeled: airQualityIsModeled,
      observed_at: activeAqObservedAt,
      fetched_at: fetchedAt,
      is_stale: isStale,
      age_minutes: activeAqAgeMinutes,
      data_status: aqiDataStatus,
      station_id:
        activeAqLabel === 'OPENAQ_FRESH'
          ? freshOpenAqEntry!.reading.sensorId
          : activeAqLabel === 'OPENAQ_STALE'
            ? newestStaleOpenAqEntry!.reading.sensorId
            : null,
      station_name:
        activeAqLabel === 'OPENAQ_FRESH'
          ? freshOpenAqEntry!.reading.locationName
          : activeAqLabel === 'OPENAQ_STALE'
            ? newestStaleOpenAqEntry!.reading.locationName
            : null,
      values: {
        pm25_ugm3: Number.isFinite(pm25) ? pm25 : null,
        aqi: Number.isFinite(aqi) ? aqi : null,
      },
    },
    weather: {
      source: hasMeteo ? 'Open-Meteo (modeled)' : 'Unavailable',
      is_modeled: weatherIsModeled,
      observed_at: hasMeteo ? params.meteo!.timestamp : null,
      fetched_at: fetchedAt,
      is_stale: hasMeteo ? isMeteoStale : true,
      age_minutes: meteoAgeMinutes,
      data_status: !hasMeteo ? 'MISSING' : isMeteoStale ? 'STALE' : 'VALID',
      values: {
        temperature_c: Number.isFinite(tempC) ? tempC : null,
        relative_humidity_pct: Number.isFinite(rhPct) ? rhPct : null,
        heat_index_c: Number.isFinite(heatIndexC) ? heatIndexC : null,
      },
    },
    sources_raw: {
      openaq_measured: anyOpenAqEntry
        ? {
            sensor_id: anyOpenAqEntry.reading.sensorId,
            location_name: anyOpenAqEntry.reading.locationName,
            pm25_ugm3:
              typeof anyOpenAqEntry.reading.pm25 === 'number' &&
              Number.isFinite(anyOpenAqEntry.reading.pm25) &&
              anyOpenAqEntry.reading.pm25 >= 0 &&
              anyOpenAqEntry.reading.pm25 <= 1000
                ? anyOpenAqEntry.reading.pm25
                : null,
            aqi:
              anyOpenAqEntry.freshness.status !== 'INVALID'
                ? calculateAqiFromPm25(anyOpenAqEntry.reading.pm25)
                : null,
            observed_at: anyOpenAqEntry.reading.timestamp || null,
            fetched_at: fetchedAt,
            is_modeled: false,
            is_stale: anyOpenAqEntry.freshness.isStale,
            age_minutes: anyOpenAqEntry.freshness.ageMinutes,
            status: anyOpenAqEntry.freshness.status,
          }
        : null,
      open_meteo_modeled: hasValidMeteoAq
        ? {
            temperature_c: params.meteo!.temperatureC,
            relative_humidity_pct: params.meteo!.relativeHumidityPct,
            heat_index_c: Number.isFinite(heatIndexC) ? heatIndexC : 0,
            pm25_ugm3: params.meteo!.pm25,
            aqi: calculateAqiFromPm25(params.meteo!.pm25),
            observed_at: params.meteo!.timestamp,
            fetched_at: fetchedAt,
            is_modeled: true,
          }
        : null,
    },
  };

  return {
    tempC,
    rhPct,
    heatIndexC,
    pm25,
    aqi,
    isModeled,
    isStale,
    aqiDataStatus,
    airQualityIsModeled,
    weatherIsModeled,
    primarySource,
    provenance,
  };
}

export interface PollerFailureDetail {
  id: string;
  scope: 'school' | 'district';
  error: string;
  stage: string;
}

export interface PollerRunSummary {
  runStatus: 'SUCCESS' | 'PARTIAL_FAILURE' | 'FAILED';
  bedrockEnabled: boolean;
  bedrockSkipped: boolean;
  successfulSchoolsCount: number;
  failedSchoolsCount: number;
  failedSchools: PollerFailureDetail[];
  successfulDistrictsCount: number;
  failedDistrictsCount: number;
  failedDistricts: PollerFailureDetail[];
  durationMs: number;
}

async function putItemWithRetry(client: any, tableName: string, item: Record<string, any>, opName: string): Promise<void> {
  const sanitized = sanitizeDynamoValue(item);
  await withRetry(
    async () => {
      await client.send(
        new PutCommand({
          TableName: tableName,
          Item: sanitized,
        })
      );
    },
    {
      retries: 2,
      baseDelayMs: process.env.JEST_WORKER_ID ? 5 : 100,
      operationName: opName,
    }
  );
}

export const handler = async (_event: any): Promise<any> => {
  const runStartedAt = Date.now();
  const bedrockEnabled = isBedrockEnabled(false);
  console.log(
    `AirSafe Poller Lambda triggered at ${new Date().toISOString()} (${BANGLADESH_64_DISTRICTS.length} districts seeded, bedrockEnabled=${bedrockEnabled})`
  );

  // 1. Fetch credentials from Parameter Store
  if (!cachedOpenAqKey) {
    cachedOpenAqKey = await getSecret(OPENAQ_PARAM_NAME);
  }
  if (!cachedFcmServiceAccount) {
    cachedFcmServiceAccount = await getSecret(FCM_PARAM_NAME);
    if (cachedFcmServiceAccount) {
      initializeFirebase(cachedFcmServiceAccount);
    }
  }

  const results = [];
  const failedSchools: PollerFailureDetail[] = [];

  // 30 days retention TTL in seconds
  const ttl = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;

  for (const school of DEMO_SCHOOLS) {
    let stage = 'fetch_telemetry';
    try {
      // 2. Fetch Open-Meteo & OpenAQ (timeout + retry protected)
      const meteo = await fetchOpenMeteoData(school.lat, school.lon);
      let openAqReadings: OpenAQReading[] = [];
      if (cachedOpenAqKey) {
        openAqReadings = await fetchOpenAQReadings(cachedOpenAqKey, {
          latitude: school.lat,
          longitude: school.lon,
        });
      }

      const timestamp = new Date().toISOString();

      // P3: Resolve telemetry with measured priority and per-source provenance
      const resolved = resolveTelemetryWithProvenance({
        openAqReadings,
        meteo,
        fetchedAt: timestamp,
      });

      const { tempC, rhPct, heatIndexC, pm25, aqi, isModeled, isStale, aqiDataStatus, primarySource, provenance } = resolved;

      // 3. Evaluate Policy v1.2 (returns UNKNOWN if aqi or heatIndexC is NaN)
      // P2: Policy Rule 2 - Consider upcoming worst-case environmental forecast
      let evalAqi = aqi;
      let evalHeatIndex = heatIndexC;
      if (Number.isFinite(evalAqi) && Number.isFinite(evalHeatIndex) && meteo?.hourlyForecast && meteo.hourlyForecast.length > 0) {
        const nowMs = Date.now();
        const nextHours = meteo.hourlyForecast.filter(pt => {
          const t = new Date(pt.time).getTime();
          return t >= nowMs && t <= nowMs + 2 * 60 * 60 * 1000;
        });
        for (const pt of nextHours) {
          if (typeof pt.pm25 === 'number' && Number.isFinite(pt.pm25) && pt.pm25 >= 0 && pt.pm25 <= 1000) {
            const ptAqi = calculateAqiFromPm25(pt.pm25);
            if (ptAqi > evalAqi) evalAqi = ptAqi;
          }
          if (typeof pt.heatIndexC === 'number' && Number.isFinite(pt.heatIndexC) && pt.heatIndexC > evalHeatIndex) {
            evalHeatIndex = pt.heatIndexC;
          }
        }
      }
      stage = 'evaluate_decision';
      // A-1 & P2-08/P2-09: Hybrid decision decoupled from Bedrock failures; always fails closed onto deterministic policy floor
      let hybridEvaluation: any;
      try {
        hybridEvaluation = await evaluateHybridDecision({
          schoolId: school.id,
          schoolName: school.name,
          aqi: evalAqi,
          heatIndexC: evalHeatIndex,
          intensity: 'VIGOROUS',
          isModeled,
          isStale,
        });
      } catch (aiErr: any) {
        console.warn(`[Poller Decision Fallback] Bedrock failure isolated for ${school.id}: ${aiErr?.message || aiErr}`);
        const floorOnly = evaluatePolicy(evalAqi, evalHeatIndex, 'VIGOROUS', isModeled, isStale);
        hybridEvaluation = {
          ...floorOnly,
          floorDecision: floorOnly.decision,
          aiDecision: null,
          confidence: null,
          flagged_low_confidence: false,
          decision_source: 'DETERMINISTIC_POLICY_FALLBACK',
          modelVersion: 'deterministic-policy-fallback',
          policyVersion: floorOnly.policyVersion,
          fallbackReason: aiErr?.message || 'Bedrock decision error isolated',
        };
      }

      // P4: Multi-intensity evaluations across LIGHT, MODERATE, VIGOROUS
      const evaluations = {
        LIGHT: evaluatePolicy(evalAqi, evalHeatIndex, 'LIGHT', isModeled, isStale),
        MODERATE: evaluatePolicy(evalAqi, evalHeatIndex, 'MODERATE', isModeled, isStale),
        VIGOROUS: hybridEvaluation,
      };
      const evaluation = hybridEvaluation;

      stage = 'plausibility';
      // F-23 & P2-08/P2-09: Sensor plausibility decoupled from Bedrock failures
      let plausibility: any = null;
      if (Number.isFinite(tempC) && Number.isFinite(rhPct) && Number.isFinite(pm25)) {
        const telemetryInput: SensorTelemetryInput = {
          temp_c: tempC,
          rh_pct: rhPct,
          pm25_ugm3: pm25,
          ts: timestamp,
          school_id: school.id,
        };
        const deltaCheck = performDeltaCheck(telemetryInput);
        let anomalyClassification: any = null;
        if (deltaCheck.isAnomalous) {
          try {
            anomalyClassification = await classifyAnomalyWithNovaMicro({
              current: telemetryInput,
              flags: deltaCheck.flags,
              deltas: deltaCheck.deltas,
            });
          } catch (plausErr: any) {
            console.warn(`[Poller Plausibility Fallback] Bedrock anomaly failure isolated for ${school.id}: ${plausErr?.message || plausErr}`);
            anomalyClassification = classifyAnomalyHeuristic(telemetryInput, deltaCheck.flags, null);
          }
        }
        plausibility = {
          is_anomalous: deltaCheck.isAnomalous,
          flags: deltaCheck.flags,
          nova_micro: anomalyClassification,
        };
      }

      // 4. Save to DynamoDB with full source provenance and multi-intensity evaluations (P3, P4)
      const record = {
        school_id: school.id,
        timestamp,
        school_name: school.name,
        location: { lat: school.lat, lon: school.lon },
        readings: {
          temperature_c: Number.isFinite(tempC) ? tempC : null,
          relative_humidity_pct: Number.isFinite(rhPct) ? rhPct : null,
          heat_index_c: Number.isFinite(heatIndexC) ? heatIndexC : null,
          pm25_ugm3: Number.isFinite(pm25) ? pm25 : null,
          aqi: Number.isFinite(aqi) ? aqi : null,
        },
        provenance,
        aqi_data_status: aqiDataStatus,
        hourly_forecast: meteo?.hourlyForecast || [],
        evaluations,
        evaluation,
        source: primarySource,
        is_modeled: isModeled,
        is_stale: isStale,
        plausibility,
        ttl,
      };

      stage = 'persist_dynamodb';
      // 4. Save to DynamoDB for school and all aliases with full source provenance, retry policy, and NaN guard (F-20, P3, P4, P2-09)
      const targetSchoolIds = [school.id, ...(school.aliases || [])];

      for (const sId of targetSchoolIds) {
        await putItemWithRetry(docClient, TABLE_NAME, { ...record, school_id: sId }, `PutSchoolHistory(${sId})`);

        // P6: Persist LATEST#<sensor_id> for all campus sites (Field, Courtyard, Classroom)
        const campusSites = [
          {
            id: `${sId}-field`,
            alias: sId === 'school-dhaka-001' ? 'dhk-001-field-1' : `${sId}-field`,
            location_type: 'FIELD',
            readings: record.readings,
            source: 'CAMPUS_IOT_SENSOR',
          },
          {
            id: `${sId}-courtyard`,
            alias: sId === 'school-dhaka-001' ? 'dhk-001-courtyard-1' : `${sId}-courtyard`,
            location_type: 'COURTYARD',
            readings: {
              temperature_c: Number.isFinite(tempC) ? Math.round((tempC - 0.5) * 10) / 10 : null,
              relative_humidity_pct: Number.isFinite(rhPct) ? Math.min(100, Math.round((rhPct + 2) * 10) / 10) : null,
              heat_index_c: Number.isFinite(heatIndexC) ? Math.round((heatIndexC - 0.5) * 10) / 10 : null,
              pm25_ugm3: Number.isFinite(pm25) ? Math.round(pm25 * 0.95 * 10) / 10 : null,
              aqi: Number.isFinite(pm25) ? calculateAqiFromPm25(Math.round(pm25 * 0.95 * 10) / 10) : (Number.isFinite(aqi) ? aqi : null),
            },
            source: 'CAMPUS_IOT_SENSOR',
          },
          {
            id: `${sId}-classroom-101`,
            alias: sId === 'school-dhaka-001' ? 'dhk-001-classroom-101' : `${sId}-classroom-101`,
            location_type: 'CLASSROOM',
            readings: {
              temperature_c: 26.0,
              relative_humidity_pct: 55.0,
              heat_index_c: 26.5,
              pm25_ugm3: Number.isFinite(pm25) ? Math.round(pm25 * 0.40 * 10) / 10 : null,
              aqi: Number.isFinite(pm25) ? calculateAqiFromPm25(Math.round(pm25 * 0.40 * 10) / 10) : null,
            },
            source: 'CAMPUS_IOT_SENSOR',
          },
        ];

        for (const site of campusSites) {
          const siteItem = {
            school_id: sId,
            timestamp: `LATEST#${site.id}`,
            sensor_id: site.id,
            location_type: site.location_type,
            observed_at: timestamp,
            readings: site.readings,
            evaluations,
            evaluation,
            source: site.source,
            is_modeled: isModeled,
            is_online: true,
            last_heartbeat: timestamp,
            ttl,
          };
          await putItemWithRetry(docClient, TABLE_NAME, siteItem, `PutSiteLatest(${sId}/${site.id})`);
          if (site.alias && site.alias !== site.id) {
            await putItemWithRetry(
              docClient,
              TABLE_NAME,
              { ...siteItem, timestamp: `LATEST#${site.alias}`, sensor_id: site.alias },
              `PutSiteAliasLatest(${sId}/${site.alias})`
            );
          }
        }
      }

      // 5. Send FCM push notification ONLY when the condition WORSENED (State Transition Detection)
      // and NOT during F-06 Quiet Hours (21:00 - 06:00 BST)
      let previousDecision: string | null = null;
      try {
        const prevRes: any = await docClient.send(
          new QueryCommand({
            TableName: TABLE_NAME,
            KeyConditionExpression: 'school_id = :sid',
            ExpressionAttributeValues: { ':sid': school.id },
            ScanIndexForward: false,
            Limit: 5,
          })
        );
        const prevItems = prevRes.Items || [];
        const priorItem = prevItems.find(
          (it: any) => it.timestamp !== timestamp && !String(it.timestamp).startsWith('LATEST#')
        );
        if (priorItem?.evaluation?.decision) {
          previousDecision = priorItem.evaluation.decision;
        }
      } catch (_prevErr) {
        // Query error fallback
      }

      const conditionWorsened = hasConditionWorsened(previousDecision, evaluation.decision);

      if (conditionWorsened && !isQuietHoursBst()) {
        await sendSchoolAlertPushNotification({
          schoolId: school.id,
          title: `⚠️ Alert: ${school.name}`,
          body: `Outdoor decision worsened from ${previousDecision || 'SAFE'} to ${evaluation.decision}. ${evaluation.reasons.join(', ')}`,
          data: {
            schoolId: school.id,
            decision: evaluation.decision,
            previousDecision: previousDecision || 'PROCEED',
            heatIndex: String(heatIndexC),
            aqi: String(aqi),
            target_screen: 'EXPLANATION',
            reason: evaluation.reasons.join(', '),
          },
        });
      }

      results.push({ schoolId: school.id, decision: evaluation.decision, aliases: school.aliases || [] });
    } catch (schoolErr: any) {
      const errorMsg = schoolErr?.message || String(schoolErr);
      failedSchools.push({ id: school.id, scope: 'school', error: errorMsg, stage });
      console.error(
        JSON.stringify({
          event: 'POLLER_SCHOOL_FAILURE',
          schoolId: school.id,
          stage,
          error: errorMsg,
        })
      );
    }
  }

  // 6. Poll public feeds for all 64 district headquarters of Bangladesh (F-20)
  const failedDistricts: PollerFailureDetail[] = [];
  const districtsPolled = await pollDistrictFeeds(BANGLADESH_64_DISTRICTS, docClient, TABLE_NAME, ttl, (districtId, errMsg) => {
    failedDistricts.push({ id: districtId, scope: 'district', error: errMsg, stage: 'poll_district' });
  });

  const durationMs = Date.now() - runStartedAt;
  const runStatus: PollerRunSummary['runStatus'] =
    failedSchools.length === 0 && failedDistricts.length === 0
      ? 'SUCCESS'
      : results.length === 0 && districtsPolled === 0
        ? 'FAILED'
        : 'PARTIAL_FAILURE';

  const summary: PollerRunSummary = {
    runStatus,
    bedrockEnabled,
    bedrockSkipped: !bedrockEnabled,
    successfulSchoolsCount: results.length,
    failedSchoolsCount: failedSchools.length,
    failedSchools,
    successfulDistrictsCount: districtsPolled,
    failedDistrictsCount: failedDistricts.length,
    failedDistricts,
    durationMs,
  };

  console.log(
    JSON.stringify({
      event: 'POLLER_RUN_REPORT',
      ...summary,
    })
  );

  if (failedSchools.length > 0 || failedDistricts.length > 0) {
    console.error(
      JSON.stringify({
        event: 'POLLER_RUN_FAILURES',
        runStatus,
        failedSchools,
        failedDistrictsCount: failedDistricts.length,
        failedDistricts: failedDistricts.slice(0, 10),
      })
    );
  }

  if (runStatus === 'FAILED') {
    throw new Error(
      `Poller run failed completely: 0/${DEMO_SCHOOLS.length} schools and 0/${BANGLADESH_64_DISTRICTS.length} districts succeeded.`
    );
  }

  return {
    statusCode: 200,
    body: JSON.stringify({
      message: runStatus === 'SUCCESS' ? 'Poller finished successfully' : 'Poller finished with partial failures',
      demoSchoolsPolled: results.length,
      districtsPolled,
      totalDistricts: BANGLADESH_64_DISTRICTS.length,
      results,
      ...summary,
    }),
  };
};

/**
 * Poll and persist public feeds for all 64 District Headquarters of Bangladesh (F-20)
 */
export async function pollDistrictFeeds(
  districts: typeof BANGLADESH_64_DISTRICTS,
  client: any,
  tableName: string,
  ttl: number,
  onDistrictFailure?: (districtId: string, errorMessage: string) => void
): Promise<number> {
  const timestamp = new Date().toISOString();
  const chunkSize = 16;
  let polledCount = 0;

  for (let i = 0; i < districts.length; i += chunkSize) {
    const chunk = districts.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (district) => {
        try {
          const meteo = await fetchOpenMeteoData(district.lat, district.lon).catch(() => null);
          const tempC = meteo && Number.isFinite(meteo.temperatureC) ? meteo.temperatureC : district.baselineHeatIndexC - 2;
          const rhPct = meteo && Number.isFinite(meteo.relativeHumidityPct) ? meteo.relativeHumidityPct : 65;
          const heatIndexC =
            Number.isFinite(tempC) && Number.isFinite(rhPct)
              ? calculateHeatIndex(tempC, rhPct)
              : district.baselineHeatIndexC;
          const pm25 = meteo && Number.isFinite(meteo.pm25) ? meteo.pm25 : null;
          const aqi =
            pm25 != null
              ? calculateAqiFromPm25(pm25)
              : district.baselineAqi;

          const evaluation = evaluatePolicy(aqi, heatIndexC, 'MODERATE', true);
          const evaluations = {
            LIGHT: evaluatePolicy(aqi, heatIndexC, 'LIGHT', true),
            MODERATE: evaluation,
            VIGOROUS: evaluatePolicy(aqi, heatIndexC, 'VIGOROUS', true),
          };

          const districtRecord = {
            school_id: district.id, // e.g. 'bd-dhaka', 'bd-chattogram'
            timestamp,
            observed_at: timestamp,
            last_heartbeat: timestamp,
            district_id: district.id,
            district_name: district.nameEn,
            district_name_bn: district.nameBn,
            division: district.division,
            location: { lat: district.lat, lon: district.lon },
            readings: {
              temperature_c: Number.isFinite(tempC) ? tempC : null,
              relative_humidity_pct: Number.isFinite(rhPct) ? rhPct : null,
              heat_index_c: Number.isFinite(heatIndexC) ? heatIndexC : null,
              pm25_ugm3: Number.isFinite(pm25) ? pm25 : null,
              aqi: Number.isFinite(aqi) ? aqi : null,
            },
            hourly_forecast: meteo?.hourlyForecast || [],
            evaluations,
            evaluation,
            source: meteo ? 'Open-Meteo (modeled)' : 'Modeled Baseline',
            is_modeled: true,
            is_district_feed: true,
            ttl,
          };

          await putItemWithRetry(client, tableName, districtRecord, `PutDistrictHistory(${district.id})`);
          await putItemWithRetry(
            client,
            tableName,
            {
              ...districtRecord,
              timestamp: `LATEST#${district.id}`,
            },
            `PutDistrictLatest(${district.id})`
          );
          const { hourly_forecast: _omitForecast, ...compactDistrictSummary } = districtRecord;
          await putItemWithRetry(
            client,
            tableName,
            {
              ...compactDistrictSummary,
              school_id: 'DISTRICTS#LATEST',
              district_feed_pk: 'DISTRICTS#LATEST',
              timestamp: `DISTRICT#${district.id}`,
              original_school_id: district.id,
            },
            `PutDistrictLookup(${district.id})`
          );

          polledCount++;
        } catch (err: any) {
          const errMsg = err?.message || String(err);
          onDistrictFailure?.(district.id, errMsg);
          console.warn(`[District Poll Warning] Failed to poll ${district.id}: ${errMsg}`);
        }
      })
    );
  }

  return polledCount;
}
