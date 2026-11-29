const mockSend = jest.fn().mockResolvedValue({});

// Mock DynamoDB DocumentClient
jest.mock('@aws-sdk/lib-dynamodb', () => {
  const actual = jest.requireActual('@aws-sdk/lib-dynamodb');
  return {
    ...actual,
    DynamoDBDocumentClient: {
      from: jest.fn(() => ({
        send: (...args: any[]) => mockSend(...args),
      })),
    },
  };
});

import * as fsMod from 'fs';
import * as pathMod from 'path';
import { inspectAndNormalizeSensorPayload, decideDlqDisposition } from '../dlqTools';
import {
  processSensorBatch,
  getQuarantineMetricCount,
  resetDeduplicationCache,
  getIdempotencyPartitionKey,
  IDEMPOTENCY_SHARD_COUNT,
} from '../sqsProcessor';

describe('SQS Ingestion Pipeline & Dead Letter Queue (DLQ) Quarantine', () => {
  beforeEach(() => {
    mockSend.mockClear();
  });

  test('successfully processes batch of valid sensor events with zero failures', async () => {
    const validRecords = [
      {
        messageId: 'msg-001',
        body: JSON.stringify({
          event_id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-18T12:00:00Z',
          readings: { temp_c: 32.5, rh_pct: 65, pm25_ugm3: 45 },
          battery_pct: 88,
          fw: '1.4.2',
        }),
      },
      {
        messageId: 'msg-002',
        body: JSON.stringify({
          event_id: '01ARZ3NDEKTSV4RRFFQ69G5FAW',
          sensor_id: 'dhk-001-courtyard-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-18T12:00:00Z',
          readings: { temp_c: 30.1, rh_pct: 70, pm25_ugm3: 38 },
          battery_pct: 92,
          fw: '1.4.2',
        }),
      },
    ];

    const result = await processSensorBatch(validRecords);
    expect(result.batchItemFailures).toHaveLength(0);
  });

  test('reports malformed / poisoned records in batchItemFailures for DLQ routing', async () => {
    const poisonedRecords = [
      {
        messageId: 'poison-001',
        body: JSON.stringify({
          event_id: '01ARZ3NDEKTSV4RRFFQ69G5FAX',
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-18T12:00:00Z',
          readings: { temp_f: 90.5 }, // Missing pm25_ugm3, rh_pct, temp_c
        }),
      },
      {
        messageId: 'poison-002',
        body: 'NOT_EVEN_JSON{{{',
      },
    ];

    const result = await processSensorBatch(poisonedRecords);
    expect(result.batchItemFailures).toHaveLength(2);
    expect(result.batchItemFailures[0].itemIdentifier).toBe('poison-001');
    expect(result.batchItemFailures[1].itemIdentifier).toBe('poison-002');
  });

  test('partial batch failures: valid records succeed while poisoned record is isolated to DLQ', async () => {
    const mixedBatch = [
      {
        messageId: 'valid-001',
        body: JSON.stringify({
          event_id: '01ARZ3NDEKTSV4RRFFQ69G5FAY',
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-18T12:00:00Z',
          readings: { temp_c: 28.5, rh_pct: 55, pm25_ugm3: 20 },
        }),
      },
      {
        messageId: 'poison-003',
        body: JSON.stringify({ invalid_payload: true }),
      },
    ];

    const result = await processSensorBatch(mixedBatch);
    expect(result.batchItemFailures).toHaveLength(1);
    expect(result.batchItemFailures[0].itemIdentifier).toBe('poison-003');
  });

  test('P4: processes valid sensor batch and stores multi-intensity evaluations (LIGHT, MODERATE, VIGOROUS)', async () => {
    const records = [
      {
        messageId: 'valid-p4',
        body: JSON.stringify({
          event_id: '01ARZ3NDEKTSV4RRFFQ69G5FAZ',
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-18T12:00:00Z',
          readings: { temp_c: 32.0, rh_pct: 65, pm25_ugm3: 35.0 },
          battery_pct: 95,
        }),
      },
    ];

    const result = await processSensorBatch(records);
    expect(result.batchItemFailures).toHaveLength(0);
    expect(mockSend).toHaveBeenCalled();
    const putCall = mockSend.mock.calls.find((c: any) => c[0]?.input?.Item?.evaluations);
    expect(putCall).toBeDefined();
    const item = putCall[0].input.Item;
    expect(item.evaluations).toBeDefined();
    expect(item.evaluations.LIGHT).toBeDefined();
    expect(item.evaluations.MODERATE).toBeDefined();
    expect(item.evaluations.VIGOROUS).toBeDefined();
    expect(item.evaluation).toBe(item.evaluations.VIGOROUS);
  });
  test('P6: persists dedicated LATEST#<sensor_id> item with real un-fabricated readings for each sensor station', async () => {
    const records = [
      {
        messageId: 'msg-p6-courtyard',
        body: JSON.stringify({
          event_id: '01ARZ3NDEKTSV4RRFFQ69G5FC1',
          sensor_id: 'dhk-001-courtyard-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-26T01:00:00Z',
          readings: { temp_c: 29.4, rh_pct: 68, pm25_ugm3: 31.2 },
          battery_pct: 90,
        }),
      },
    ];

    const result = await processSensorBatch(records);
    expect(result.batchItemFailures).toHaveLength(0);

    const latestCall = mockSend.mock.calls.find((c: any) => c[0]?.input?.Item?.timestamp === 'LATEST#dhk-001-courtyard-1');
    expect(latestCall).toBeDefined();
    const item = latestCall[0].input.Item;
    expect(item.sensor_id).toBe('dhk-001-courtyard-1');
    expect(item.readings.temperature_c).toBe(29.4);
    expect(item.readings.relative_humidity_pct).toBe(68);
    expect(item.readings.pm25_ugm3).toBe(31.2);
    expect(item.is_online).toBe(true);
  });

  test('F-21: Idempotency with event_id drops duplicate message without reprocessing or failing', async () => {
    const duplicateEventId = '01ARZ3NDEKTSV4RRFFQ69G5DUP';
    const batch = [
      {
        messageId: 'msg-dup-1',
        body: JSON.stringify({
          event_id: duplicateEventId,
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-26T10:00:00Z',
          readings: { temp_c: 30.0, rh_pct: 60, pm25_ugm3: 25 },
        }),
      },
      {
        messageId: 'msg-dup-2',
        body: JSON.stringify({
          event_id: duplicateEventId,
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-26T10:00:00Z',
          readings: { temp_c: 30.0, rh_pct: 60, pm25_ugm3: 25 },
        }),
      },
    ];

    const result = await processSensorBatch(batch);
    expect(result.batchItemFailures).toHaveLength(0);
    const timeSeriesPuts = mockSend.mock.calls.filter((c: any) =>
      c[0]?.input?.Item?.timestamp?.includes('2026-10-26T10:00:00Z')
    );
    expect(timeSeriesPuts).toHaveLength(1);
  });

  test('F-21: Key collision prevention: two sensors reporting at identical ts produce distinct sort keys without overwriting', async () => {
    const identicalTs = '2026-10-26T11:00:00Z';
    const batch = [
      {
        messageId: 'sensor-field',
        body: JSON.stringify({
          event_id: '01ARZ3NDEKTSV4RRFFQ69G5F01',
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: identicalTs,
          readings: { temp_c: 32.0, rh_pct: 62, pm25_ugm3: 40 },
        }),
      },
      {
        messageId: 'sensor-courtyard',
        body: JSON.stringify({
          event_id: '01ARZ3NDEKTSV4RRFFQ69G5F02',
          sensor_id: 'dhk-001-courtyard-1',
          school_id: 'school-dhaka-001',
          ts: identicalTs,
          readings: { temp_c: 30.5, rh_pct: 65, pm25_ugm3: 35 },
        }),
      },
    ];

    const result = await processSensorBatch(batch);
    expect(result.batchItemFailures).toHaveLength(0);

    const timeSeriesPuts = mockSend.mock.calls.filter((c: any) =>
      c[0]?.input?.Item?.timestamp?.startsWith(identicalTs)
    );
    expect(timeSeriesPuts).toHaveLength(2);
    const timestamps = timeSeriesPuts.map((c: any) => c[0].input.Item.timestamp);
    expect(timestamps).toContain(`${identicalTs}#dhk-001-field-1`);
    expect(timestamps).toContain(`${identicalTs}#dhk-001-courtyard-1`);
  });

  test('F-21: Emits quarantine metrics on malformed and poisoned records', async () => {
    const initialQuarantine = getQuarantineMetricCount();
    const poisonedBatch = [
      {
        messageId: 'poison-metric-1',
        body: JSON.stringify({
          event_id: '01ARZ3NDEKTSV4RRFFQ69G5BAD',
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-26T12:00:00Z',
          readings: { temp_c: NaN, rh_pct: 60, pm25_ugm3: 25 },
        }),
      },
      {
        messageId: 'poison-metric-2',
        body: 'NOT_JSON',
      },
    ];

    const result = await processSensorBatch(poisonedBatch);
    expect(result.batchItemFailures).toHaveLength(2);
    expect(getQuarantineMetricCount()).toBe(initialQuarantine + 2);
  });

  test('F-21: Delayed event preserves historical observation timestamp while guarding LATEST# station item', async () => {
    mockSend.mockImplementation(async (command: any) => {
      if (command.input?.Item?.timestamp?.startsWith('LATEST#')) {
        const error: any = new Error('ConditionalCheckFailedException');
        error.name = 'ConditionalCheckFailedException';
        throw error;
      }
      return {};
    });

    const delayedEvent = [
      {
        messageId: 'msg-delayed-old',
        body: JSON.stringify({
          event_id: '01ARZ3NDEKTSV4RRFFQ69G5OLD',
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-26T08:00:00Z',
          readings: { temp_c: 27.0, rh_pct: 70, pm25_ugm3: 20 },
        }),
      },
    ];

    const result = await processSensorBatch(delayedEvent);
    expect(result.batchItemFailures).toHaveLength(0);

    const historicalCall = mockSend.mock.calls.find((c: any) =>
      c[0]?.input?.Item?.timestamp === '2026-10-26T08:00:00Z#dhk-001-field-1'
    );
    expect(historicalCall).toBeDefined();
    expect(historicalCall[0].input.Item.observed_at).toBe('2026-10-26T08:00:00Z');
  });

  test('Step 6.1: Idempotency marker is NOT written to DynamoDB if sensor reading write fails, allowing SQS retry to succeed', async () => {
    resetDeduplicationCache();
    const eventId = '01ARZ3NDEKTSV4RRFFQ69RETRY1';

    // Simulate failure during first attempt when writing the reading
    let failWrite = true;
    mockSend.mockImplementation(async (command: any) => {
      if (failWrite && command.input?.Item?.timestamp?.includes('2026-10-26T15:00:00Z')) {
        throw new Error('DynamoDB ProvisionedThroughputExceededException');
      }
      return {};
    });

    const record = [
      {
        messageId: 'msg-fail-first',
        body: JSON.stringify({
          event_id: eventId,
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-26T15:00:00Z',
          readings: { temp_c: 31.0, rh_pct: 65, pm25_ugm3: 30 },
        }),
      },
    ];

    // First attempt fails
    const failResult = await processSensorBatch(record);
    expect(failResult.batchItemFailures).toHaveLength(1);
    expect(failResult.batchItemFailures[0].itemIdentifier).toBe('msg-fail-first');

    // Verify idempotency marker was NOT written
    const markerCallFirst = mockSend.mock.calls.find(
      (c: any) =>
        c[0]?.input?.Item?.school_id === getIdempotencyPartitionKey(eventId) &&
        c[0]?.input?.Item?.timestamp === `EVENT#${eventId}`
    );
    expect(markerCallFirst).toBeUndefined();

    // Now SQS retries the message; database write recovers
    failWrite = false;
    mockSend.mockClear();

    const retryResult = await processSensorBatch(record);
    expect(retryResult.batchItemFailures).toHaveLength(0);

    // Verify sensor reading was written successfully on retry
    const timeSeriesPuts = mockSend.mock.calls.filter((c: any) =>
      c[0]?.input?.Item?.timestamp?.includes('2026-10-26T15:00:00Z')
    );
    expect(timeSeriesPuts).toHaveLength(1);

    // Verify idempotency marker WAS written after the successful write
    const markerCallRetry = mockSend.mock.calls.find(
      (c: any) =>
        c[0]?.input?.Item?.school_id === getIdempotencyPartitionKey(eventId) &&
        c[0]?.input?.Item?.timestamp === `EVENT#${eventId}`
    );
    expect(markerCallRetry).toBeDefined();
  });

  test('Step 6.1: Intercepts duplicate requests via persistent DynamoDB marker even after in-memory cache clear', async () => {
    resetDeduplicationCache();
    const eventId = '01ARZ3NDEKTSV4RRFFQ69PERSIST';

    const expectedShardPk = getIdempotencyPartitionKey(eventId);

    // Mock GetCommand returning existing marker in DynamoDB
    mockSend.mockImplementation(async (command: any) => {
      if (command.input?.Key?.school_id === expectedShardPk && command.input?.Key?.timestamp === `EVENT#${eventId}`) {
        return {
          Item: {
            school_id: expectedShardPk,
            timestamp: `EVENT#${eventId}`,
            event_id: eventId,
          },
        };
      }
      return {};
    });

    const record = [
      {
        messageId: 'msg-duplicate-persisted',
        body: JSON.stringify({
          event_id: eventId,
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-26T16:00:00Z',
          readings: { temp_c: 29.0, rh_pct: 60, pm25_ugm3: 20 },
        }),
      },
    ];

    const result = await processSensorBatch(record);
    expect(result.batchItemFailures).toHaveLength(0);

    // Verify NO redundant sensor readings or latest station items were written
    const puts = mockSend.mock.calls.filter((c: any) => c[0]?.input?.Item?.school_id === 'school-dhaka-001');
    expect(puts).toHaveLength(0);
  });

  test('Step 6.1: Supports idempotency_key in payload or messageAttributes and marks idempotency securely after write', async () => {
    resetDeduplicationCache();
    mockSend.mockClear();
    mockSend.mockResolvedValue({});

    const recordWithIdempotencyKey = [
      {
        messageId: 'msg-idem-key',
        body: JSON.stringify({
          idempotency_key: 'idem-key-sensor-999',
          sensor_id: 'dhk-001-field-1',
          school_id: 'school-dhaka-001',
          ts: '2026-10-26T17:00:00Z',
          readings: { temp_c: 28.0, rh_pct: 55, pm25_ugm3: 15 },
        }),
      },
    ];

    const result = await processSensorBatch(recordWithIdempotencyKey);
    expect(result.batchItemFailures).toHaveLength(0);

    // Verify idempotency record written with sharded key (no single IDEMPOTENCY hot partition)
    const expectedShardPk = getIdempotencyPartitionKey('idem-key-sensor-999');
    const markerCall = mockSend.mock.calls.find(
      (c: any) => c[0]?.input?.Item?.school_id === expectedShardPk && c[0]?.input?.Item?.timestamp === 'EVENT#idem-key-sensor-999'
    );
    expect(markerCall).toBeDefined();
    expect(markerCall[0].input.Item.school_id).toMatch(/^IDEMPOTENCY#(0[0-9]|[12][0-9]|3[01])$/);
    expect(markerCall[0].input.Item.event_id).toBe('idem-key-sensor-999');
  });

  test('P3-10: Idempotency keys shard across all 32 partitions cleanly and normalize legacy school-ctg-002 payloads', async () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 1000; i++) {
      const pk = getIdempotencyPartitionKey(`evt-p310-${i}`);
      counts.set(pk, (counts.get(pk) || 0) + 1);
    }
    expect(counts.size).toBe(IDEMPOTENCY_SHARD_COUNT);
    expect(Math.max(...counts.values())).toBeLessThan(70);

    resetDeduplicationCache();
    mockSend.mockClear();
    mockSend.mockResolvedValue({});

    const aliasRecord = [
      {
        messageId: 'msg-alias-ctg',
        body: JSON.stringify({
          event_id: 'evt-alias-ctg-001',
          sensor_id: 'ctg-001-field',
          school_id: 'school-ctg-002',
          ts: '2026-11-24T18:00:00Z',
          readings: { temp_c: 30.0, rh_pct: 70, pm25_ugm3: 35 },
        }),
      },
    ];
    const res = await processSensorBatch(aliasRecord);
    expect(res.batchItemFailures).toHaveLength(0);

    const writtenSchoolIds = mockSend.mock.calls
      .map((c: any) => c[0]?.input?.Item?.school_id)
      .filter(Boolean);
    expect(writtenSchoolIds).toContain('school-chattogram-001');
    expect(writtenSchoolIds).not.toContain('school-ctg-002');
  });
});

describe('P2-10 DLQ Investigation, Normalization & Alarm Tests', () => {
  test('Classifies all DLQ failure reasons and decides safe dispositions accurately', () => {
    const camelLoadtest = inspectAndNormalizeSensorPayload(
      JSON.stringify({
        schoolId: 'school-dhaka-001',
        siteId: 'site-field-01',
        aqi: 87,
        pm25: 30.5,
        tempC: 31.2,
        humidity: 68,
        source: 'CLOUD_LOADTEST_15MIN',
        timestamp: '2026-11-12T19:58:15.545186+00:00',
        eventId: '0da8eb8f-21e4-4393-a14b-7ae146934d3a',
      })
    );
    expect(camelLoadtest.failureReason).toBe('CAMELCASE_FLAT_LOADTEST_SCHEMA');
    expect(camelLoadtest.isSyntheticBenchmark).toBe(true);
    expect(camelLoadtest.normalizedPayload).toMatchObject({
      event_id: '0da8eb8f-21e4-4393-a14b-7ae146934d3a',
      school_id: 'school-dhaka-001',
      sensor_id: 'site-field-01',
      readings: { temp_c: 31.2, rh_pct: 68, pm25_ugm3: 30.5 },
    });
    expect(decideDlqDisposition(camelLoadtest, false)).toBe('BACKUP_AND_ARCHIVE_SYNTHETIC');
    expect(decideDlqDisposition(camelLoadtest, true)).toBe('SKIP_ALREADY_IN_DB');

    const snakeLoadtest = inspectAndNormalizeSensorPayload(
      JSON.stringify({
        event_id: 'cl-e5c94fd18075c341-0-6',
        school_id: 'school-dhaka-001',
        sensor_id: 'dhk-001-field-1',
        ts: '2026-11-12T19:58:03.653Z',
        temp_c: 33.3,
        rh_pct: 66.6,
        pm25_ugm3: 145,
      })
    );
    expect(snakeLoadtest.failureReason).toBe('SNAKE_CASE_FLAT_SCHEMA');
    expect(snakeLoadtest.isSyntheticBenchmark).toBe(true);
    expect(decideDlqDisposition(snakeLoadtest, false)).toBe('BACKUP_AND_ARCHIVE_SYNTHETIC');

    const nonSyntheticFlat = inspectAndNormalizeSensorPayload(
      JSON.stringify({
        eventId: 'real-sensor-evt-100',
        schoolId: 'school-dhaka-001',
        siteId: 'dhk-001-roof',
        timestamp: '2026-11-12T20:05:00Z',
        tempC: 29.0,
        humidity: 60,
        pm25: 22.4,
        source: 'ESP32_GATEWAY',
      })
    );
    expect(nonSyntheticFlat.isSyntheticBenchmark).toBe(false);
    expect(decideDlqDisposition(nonSyntheticFlat, false)).toBe('SAFE_REPLAY_TO_MAIN_QUEUE');
    expect(decideDlqDisposition(nonSyntheticFlat, true)).toBe('SKIP_ALREADY_IN_DB');

    const invalidJson = inspectAndNormalizeSensorPayload('{bad-json');
    expect(invalidJson.failureReason).toBe('INVALID_JSON');
    expect(decideDlqDisposition(invalidJson, false)).toBe('BACKUP_AND_DISCARD_POISON');

    const missingFields = inspectAndNormalizeSensorPayload(JSON.stringify({ school_id: 'school-dhaka-001' }));
    expect(missingFields.failureReason).toBe('MISSING_REQUIRED_FIELDS');
    expect(decideDlqDisposition(missingFields, false)).toBe('BACKUP_AND_DISCARD_POISON');

    const outOfRange = inspectAndNormalizeSensorPayload(
      JSON.stringify({
        event_id: 'evt-bad-range',
        school_id: 'school-dhaka-001',
        sensor_id: 'dhk-1',
        ts: '2026-11-12T20:05:00Z',
        readings: { temp_c: 29.0, rh_pct: 180, pm25_ugm3: 22.4 },
      })
    );
    expect(outOfRange.failureReason).toBe('INVALID_TELEMETRY_RANGE');
    expect(decideDlqDisposition(outOfRange, false)).toBe('BACKUP_AND_DISCARD_POISON');

    const validCanonical = inspectAndNormalizeSensorPayload(
      JSON.stringify({
        event_id: 'real-canonical-evt-101',
        school_id: 'school-dhaka-001',
        sensor_id: 'dhk-001-roof',
        ts: '2026-11-12T20:06:00Z',
        readings: { temp_c: 29.0, rh_pct: 60, pm25_ugm3: 22.4 },
      })
    );
    expect(validCanonical.failureReason).toBe('VALID_CANONICAL_TRANSIENT_FAILURE');
    expect(decideDlqDisposition(validCanonical, false)).toBe('SAFE_REPLAY_TO_MAIN_QUEUE');
  });

  test('processSensorBatch ingests legacy flat camelCase and snake_case events while isolating poison payloads', async () => {
    resetDeduplicationCache();
    mockSend.mockClear();
    mockSend.mockResolvedValue({});

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const records = [
      {
        messageId: 'msg-flat-camel',
        body: JSON.stringify({
          schoolId: 'school-dhaka-001',
          siteId: 'site-field-01',
          pm25: 30.5,
          tempC: 31.2,
          humidity: 68,
          source: 'EDGE_FLAT_V1',
          timestamp: '2026-11-12T20:10:00Z',
          eventId: 'flat-camel-001',
        }),
      },
      {
        messageId: 'msg-flat-snake',
        body: JSON.stringify({
          event_id: 'flat-snake-002',
          school_id: 'school-chattogram-001',
          sensor_id: 'ctg-001-field-1',
          ts: '2026-11-12T20:11:00Z',
          temp_c: 27.4,
          rh_pct: 71,
          pm25_ugm3: 48.2,
        }),
      },
      {
        messageId: 'msg-poison-range',
        body: JSON.stringify({
          event_id: 'poison-range-003',
          school_id: 'school-dhaka-001',
          sensor_id: 'dhk-1',
          ts: '2026-11-12T20:12:00Z',
          readings: { temp_c: 999, rh_pct: 50, pm25_ugm3: 20 },
        }),
      },
    ];

    const result = await processSensorBatch(records);
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'msg-poison-range' }]);

    const readingWrites = mockSend.mock.calls.filter(
      (c: any) =>
        c[0]?.input?.Item?.school_id === 'school-dhaka-001' ||
        c[0]?.input?.Item?.school_id === 'school-chattogram-001'
    );
    expect(readingWrites).toHaveLength(4);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[REASON=INVALID_TELEMETRY_RANGE]'));

    warnSpy.mockRestore();
  });

  test('CDK IngestionStack defines CloudWatch DLQ Alarms for visible and incoming DLQ messages', () => {
    const stackPath = pathMod.resolve(__dirname, '../../../../infra/lib/ingestion-stack.ts');
    const stackContent = fsMod.readFileSync(stackPath, 'utf8');
    expect(stackContent).toContain('airsafe-dlq-messages-alarm-');
    expect(stackContent).toContain('airsafe-dlq-incoming-alarm-');
    expect(stackContent).toContain('metricApproximateNumberOfMessagesVisible');
    expect(stackContent).toContain('metricNumberOfMessagesSent');
  });
});
