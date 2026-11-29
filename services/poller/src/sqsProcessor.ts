import * as crypto from 'crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { calculateHeatIndex } from './heatindex';
import { evaluatePolicy, calculateAqiFromPm25 } from '@airsafe/policy';
import { performDeltaCheck, classifyAnomalyWithNovaMicro, classifyAnomalyHeuristic, SensorTelemetryInput } from './plausibility';
import { inspectAndNormalizeSensorPayload } from './dlqTools';
import { sanitizeDynamoValue } from './resilience';

const region = process.env.PROJECT_REGION || 'ap-southeast-2';
const ddbClient = new DynamoDBClient({ region });
const docClient = DynamoDBDocumentClient.from(ddbClient, {
  marshallOptions: {
    removeUndefinedValues: true,
  },
});
const TABLE_NAME = process.env.TABLE_NAME || 'AirSafe-Readings-dev';
export const IDEMPOTENCY_SHARD_COUNT = 32;

/**
 * Computes a deterministic write-sharded DynamoDB partition key (`IDEMPOTENCY#00`..`IDEMPOTENCY#31`)
 * so high-throughput SQS deduplication distributes across 32 partitions instead of hitting one hot key (P3-10).
 */
export function getIdempotencyPartitionKey(idempotencyKey: string): string {
  const digest = crypto.createHash('sha256').update(idempotencyKey).digest();
  const shard = digest.readUInt32BE(0) % IDEMPOTENCY_SHARD_COUNT;
  return `IDEMPOTENCY#${String(shard).padStart(2, '0')}`;
}

export interface SQSRecordLike {
  messageId: string;
  body: string;
}

export interface SQSBatchResponseLike {
  batchItemFailures: { itemIdentifier: string }[];
}

// In-memory deduplication cache & quarantine metrics (F-21)
const processedEventIds = new Set<string>();
export let quarantineMetricCount = 0;

export function getQuarantineMetricCount(): number {
  return quarantineMetricCount;
}

const lastReadingsMap = new Map<string, SensorTelemetryInput>();

export function resetDeduplicationCache(): void {
  processedEventIds.clear();
  lastReadingsMap.clear();
  quarantineMetricCount = 0;
}

export async function processSensorBatch(records: SQSRecordLike[]): Promise<SQSBatchResponseLike> {
  const batchItemFailures: { itemIdentifier: string }[] = [];

  for (const record of records) {
    try {
      const inspected = inspectAndNormalizeSensorPayload(record.body, (record as any)?.messageAttributes);
      if (inspected.failureReason === 'INVALID_JSON') {
        quarantineMetricCount++;
        console.warn(`[Quarantine/Malformed] Poisoned record ${record.messageId} unparseable JSON forwarded to DLQ [REASON=INVALID_JSON] [METRIC QuarantineCount=${quarantineMetricCount}]`);
        batchItemFailures.push({ itemIdentifier: record.messageId });
        continue;
      }

      if (!inspected.normalizedPayload) {
        quarantineMetricCount++;
        console.warn(
          `[Quarantine/Malformed] Poisoned record ${record.messageId} forwarded to DLQ [REASON=${inspected.failureReason}] [METRIC QuarantineCount=${quarantineMetricCount}]`
        );
        batchItemFailures.push({ itemIdentifier: record.messageId });
        continue;
      }

      const payload = inspected.normalizedPayload;
      const idempotencyKey = payload.event_id;

      // F-21: Consumer Idempotency check via event_id / idempotency key
      // Safely intercept and short-circuit duplicate requests before performing redundant database writes
      if (idempotencyKey) {
        if (processedEventIds.has(idempotencyKey)) {
          console.warn(`[Deduplication] Dropping duplicate event_id: ${idempotencyKey} (idempotent in-memory skip)`);
          continue;
        }

        try {
          const existingMarker = await docClient.send(
            new GetCommand({
              TableName: TABLE_NAME,
              Key: {
                school_id: getIdempotencyPartitionKey(idempotencyKey),
                timestamp: `EVENT#${idempotencyKey}`,
              },
            })
          );
          if (existingMarker?.Item) {
            processedEventIds.add(idempotencyKey);
            console.warn(`[Deduplication] Duplicate event_id detected in DynamoDB: ${idempotencyKey} (idempotent skip)`);
            continue;
          }
        } catch (checkErr) {
          console.warn(`[Deduplication] Failed checking idempotency in DynamoDB for ${idempotencyKey}:`, checkErr);
        }
      }

      const { school_id, sensor_id, readings, ts } = payload;
      const event_id = idempotencyKey;
      const tempC = readings.temp_c;
      const rhPct = readings.rh_pct;
      const pm25 = readings.pm25_ugm3;
      const heatIndexC = calculateHeatIndex(tempC, rhPct);
      // US EPA Standard Piecewise-Linear AQI from PM2.5 calculation per Appendix B
      const aqi = calculateAqiFromPm25(pm25);

      // F-23: Delta limits validation & Nova Micro anomaly classification
      const currentTelemetry: SensorTelemetryInput = { temp_c: tempC, rh_pct: rhPct, pm25_ugm3: pm25, ts, sensor_id, school_id };
      const priorTelemetry = lastReadingsMap.get(sensor_id) || null;
      const deltaCheck = performDeltaCheck(currentTelemetry, priorTelemetry, null);
      lastReadingsMap.set(sensor_id, currentTelemetry);

      let anomalyClassification: any = null;
      if (deltaCheck.isAnomalous) {
        try {
          anomalyClassification = await classifyAnomalyWithNovaMicro({
            current: currentTelemetry,
            flags: deltaCheck.flags,
            deltas: deltaCheck.deltas,
            prior: priorTelemetry,
          });
        } catch (aiErr: any) {
          console.warn(`[SQS Plausibility Fallback] Bedrock failure isolated: ${aiErr?.message || aiErr}`);
          anomalyClassification = classifyAnomalyHeuristic(currentTelemetry, deltaCheck.flags, priorTelemetry);
        }
      }

      // P4: Multi-intensity evaluations across LIGHT, MODERATE, VIGOROUS
      const evaluations = sanitizeDynamoValue({
        LIGHT: evaluatePolicy(aqi, heatIndexC, 'LIGHT', false),
        MODERATE: evaluatePolicy(aqi, heatIndexC, 'MODERATE', false),
        VIGOROUS: evaluatePolicy(aqi, heatIndexC, 'VIGOROUS', false),
      });
      const evaluation = evaluations.VIGOROUS;
      const ttl = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
      const fetchedAt = new Date().toISOString();

      // 1. Save historical time-series reading with composite key (${ts}#${sensor_id}) to prevent key collision (F-21)
      await docClient.send(
        new PutCommand({
          TableName: TABLE_NAME,
          Item: {
            school_id,
            timestamp: `${ts}#${sensor_id}`,
            sensor_id,
            observed_at: ts,
            event_id,
            readings: {
              temperature_c: tempC,
              relative_humidity_pct: rhPct,
              heat_index_c: heatIndexC,
              pm25_ugm3: pm25,
              aqi,
            },
            provenance: {
              fetched_at: fetchedAt,
              air_quality: {
                source: 'Campus IoT Sensor (measured)',
                is_modeled: false,
                observed_at: ts,
                fetched_at: fetchedAt,
                station_id: sensor_id,
                values: { pm25_ugm3: pm25, aqi },
              },
              weather: {
                source: 'Campus IoT Sensor (measured)',
                is_modeled: false,
                observed_at: ts,
                fetched_at: fetchedAt,
                station_id: sensor_id,
                values: { temperature_c: tempC, relative_humidity_pct: rhPct, heat_index_c: heatIndexC },
              },
            },
            evaluations,
            evaluation,
            delta_check: sanitizeDynamoValue(deltaCheck),
            anomaly_classification: sanitizeDynamoValue(anomalyClassification),
            source: 'Simulator Sensor Telemetry (SQS)',
            is_modeled: false,
            ttl,
          },
        })
      );

      // 2. P6: Persist dedicated latest reading for sensor station (LATEST#<sensor_id>)
      // F-21: Guard against out-of-order delayed events regressing the live reading
      try {
        await docClient.send(
          new PutCommand({
            TableName: TABLE_NAME,
            Item: {
              school_id,
              timestamp: `LATEST#${sensor_id}`,
              sensor_id,
              observed_at: ts,
              readings: {
                temperature_c: tempC,
                relative_humidity_pct: rhPct,
                heat_index_c: heatIndexC,
                pm25_ugm3: pm25,
                aqi,
              },
              evaluations,
              evaluation,
              source: 'Campus IoT Sensor (measured)',
              is_modeled: false,
              is_online: true,
              ttl,
            },
            ConditionExpression: 'attribute_not_exists(observed_at) OR observed_at <= :ts',
            ExpressionAttributeValues: {
              ':ts': ts,
            },
          })
        );
      } catch (condErr: any) {
        if (condErr.name === 'ConditionalCheckFailedException') {
          console.info(`[Delayed Event] Event ${event_id} observed at ${ts} is older than current latest station reading. Historical record preserved; LATEST# not regressed.`);
        } else {
          throw condErr;
        }
      }

      // 3. Mark idempotency in DynamoDB and memory AFTER successful database write
      if (idempotencyKey) {
        try {
          await docClient.send(
            new PutCommand({
              TableName: TABLE_NAME,
              Item: {
                school_id: getIdempotencyPartitionKey(idempotencyKey),
                timestamp: `EVENT#${idempotencyKey}`,
                event_id: idempotencyKey,
                observed_at: ts,
                ttl: Math.floor(Date.now() / 1000) + 86400,
              },
              ConditionExpression: 'attribute_not_exists(#ts)',
              ExpressionAttributeNames: {
                '#ts': 'timestamp',
              },
            })
          );
        } catch (markerErr: any) {
          if (markerErr?.name !== 'ConditionalCheckFailedException') {
            console.warn(`[Deduplication] Failed writing idempotency marker for ${idempotencyKey}:`, markerErr);
          }
        }
        processedEventIds.add(idempotencyKey);
      }
    } catch (err) {
      console.error(`Failed to process message ${record.messageId}:`, err);
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
}

export const handler = async (event: { Records: SQSRecordLike[] }): Promise<SQSBatchResponseLike> => {
  return processSensorBatch(event.Records || []);
};
