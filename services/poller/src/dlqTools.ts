import { canonicalizeSchoolId } from './districts';

export type DlqFailureReason =
  | 'CAMELCASE_FLAT_LOADTEST_SCHEMA'
  | 'SNAKE_CASE_FLAT_SCHEMA'
  | 'INVALID_JSON'
  | 'MISSING_REQUIRED_FIELDS'
  | 'INVALID_TELEMETRY_RANGE'
  | 'VALID_CANONICAL_TRANSIENT_FAILURE';

export type DlqAction =
  | 'SKIP_ALREADY_IN_DB'
  | 'SAFE_REPLAY_TO_MAIN_QUEUE'
  | 'BACKUP_AND_ARCHIVE_SYNTHETIC'
  | 'BACKUP_AND_DISCARD_POISON';

export interface CanonicalSensorEvent {
  event_id: string;
  school_id: string;
  sensor_id: string;
  ts: string;
  readings: {
    temp_c: number;
    rh_pct: number;
    pm25_ugm3: number;
  };
  source?: string;
}

export interface DlqInspectionResult {
  failureReason: DlqFailureReason;
  isSyntheticBenchmark: boolean;
  normalizedPayload: CanonicalSensorEvent | null;
  eventId: string | null;
  schoolId: string | null;
  sensorId: string | null;
  ts: string | null;
}

function isFiniteInRange(val: unknown, min: number, max: number): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max;
}

/**
 * Classifies why a raw SQS/DLQ payload failed `sqsProcessor` ingestion and attempts
 * safe normalization from legacy flat formats into the canonical Appendix B nested event format (P2-10).
 */
export function inspectAndNormalizeSensorPayload(rawBody: string, messageAttributes?: Record<string, any>): DlqInspectionResult {
  let payload: any;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return {
      failureReason: 'INVALID_JSON',
      isSyntheticBenchmark: false,
      normalizedPayload: null,
      eventId: null,
      schoolId: null,
      sensorId: null,
      ts: null,
    };
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      failureReason: 'MISSING_REQUIRED_FIELDS',
      isSyntheticBenchmark: false,
      normalizedPayload: null,
      eventId: null,
      schoolId: null,
      sensorId: null,
      ts: null,
    };
  }

  const eventId: string | null =
    payload.event_id ||
    payload.idempotency_key ||
    payload.idempotencyKey ||
    payload.eventId ||
    messageAttributes?.['Idempotency-Key']?.stringValue ||
    messageAttributes?.['idempotency_key']?.stringValue ||
    messageAttributes?.['event_id']?.stringValue ||
    null;

  const rawSchoolId: string | null = payload.school_id || payload.schoolId || null;
  const schoolId: string | null = rawSchoolId ? canonicalizeSchoolId(rawSchoolId) : null;
  const sensorId: string | null = payload.sensor_id || payload.sensorId || payload.siteId || null;
  const ts: string | null = payload.ts || payload.timestamp || null;
  const sourceStr = typeof payload.source === 'string' ? payload.source : '';

  const isCamelCaseFlat =
    Boolean(payload.schoolId || payload.siteId || payload.eventId || payload.tempC !== undefined || payload.humidity !== undefined);
  const isSnakeFlat =
    !payload.readings &&
    (payload.temp_c !== undefined || payload.rh_pct !== undefined || payload.pm25_ugm3 !== undefined);

  const isSyntheticBenchmark =
    sourceStr.toUpperCase().includes('LOADTEST') ||
    (typeof eventId === 'string' && eventId.startsWith('cl-'));

  const tempC = payload.readings?.temp_c ?? payload.temp_c ?? payload.tempC;
  const rhPct = payload.readings?.rh_pct ?? payload.rh_pct ?? payload.humidity;
  const pm25 = payload.readings?.pm25_ugm3 ?? payload.pm25_ugm3 ?? payload.pm25;

  if (!eventId || !schoolId || !sensorId || !ts) {
    return {
      failureReason: 'MISSING_REQUIRED_FIELDS',
      isSyntheticBenchmark,
      normalizedPayload: null,
      eventId,
      schoolId,
      sensorId,
      ts,
    };
  }

  const hasAllNumericTypes =
    typeof tempC === 'number' &&
    typeof rhPct === 'number' &&
    typeof pm25 === 'number';

  if (!hasAllNumericTypes) {
    return {
      failureReason: isCamelCaseFlat
        ? 'CAMELCASE_FLAT_LOADTEST_SCHEMA'
        : isSnakeFlat
          ? 'SNAKE_CASE_FLAT_SCHEMA'
          : 'MISSING_REQUIRED_FIELDS',
      isSyntheticBenchmark,
      normalizedPayload: null,
      eventId,
      schoolId,
      sensorId,
      ts,
    };
  }

  if (
    !isFiniteInRange(tempC, -40, 70) ||
    !isFiniteInRange(rhPct, 0, 100) ||
    !isFiniteInRange(pm25, 0, 1000)
  ) {
    return {
      failureReason: 'INVALID_TELEMETRY_RANGE',
      isSyntheticBenchmark,
      normalizedPayload: null,
      eventId,
      schoolId,
      sensorId,
      ts,
    };
  }

  const failureReason: DlqFailureReason = isCamelCaseFlat
    ? 'CAMELCASE_FLAT_LOADTEST_SCHEMA'
    : isSnakeFlat
      ? 'SNAKE_CASE_FLAT_SCHEMA'
      : 'VALID_CANONICAL_TRANSIENT_FAILURE';

  const normalizedPayload: CanonicalSensorEvent = {
    event_id: eventId,
    school_id: schoolId,
    sensor_id: sensorId,
    ts,
    readings: {
      temp_c: tempC,
      rh_pct: rhPct,
      pm25_ugm3: pm25,
    },
    ...(sourceStr ? { source: sourceStr } : {}),
  };

  return {
    failureReason,
    isSyntheticBenchmark,
    normalizedPayload,
    eventId,
    schoolId,
    sensorId,
    ts,
  };
}

/**
 * Decides safe disposition for a classified DLQ message after checking DynamoDB presence (P2-10).
 */
export function decideDlqDisposition(
  inspection: DlqInspectionResult,
  alreadyExistsInDb: boolean
): DlqAction {
  if (alreadyExistsInDb) {
    return 'SKIP_ALREADY_IN_DB';
  }
  if (inspection.isSyntheticBenchmark) {
    return 'BACKUP_AND_ARCHIVE_SYNTHETIC';
  }
  if (inspection.normalizedPayload) {
    return 'SAFE_REPLAY_TO_MAIN_QUEUE';
  }
  return 'BACKUP_AND_DISCARD_POISON';
}
