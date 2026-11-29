# P2-10 — Dead Letter Queue (`airsafe-ingestion-dlq-dev`) Investigation & Remediation Report

## Executive Summary
- **Queue Investigated:** `airsafe-ingestion-dlq-dev` (`ap-southeast-2`, account `570088430516`)
- **Initial Backlog:** `116,540` messages (`ApproximateNumberOfMessages: "116540"`, `ApproximateNumberOfMessagesNotVisible: "0"`)
- **Final Queue State:** `0` messages visible, `0` in-flight, `0` delayed
- **Backup Archive Verified:** `%TEMP%\airsafe-dlq-backup-p210.ndjson.gz` (`6,603,919` bytes, `116,540` decompressed NDJSON lines, SHA-256 `b5ec4d8994ffaf780eabce7d61b740d706cb34f14b64f75fd0f19ef0a4e31afc`)

## 1. Root Cause Analysis
CloudWatch Logs Insights on `/aws/lambda/airsafe-sqs-processor-dev` (`454,576` events across 30 days) and full-queue payload inspection of all `116,540` DLQ messages identified a single deterministic root cause:

1. **Schema Mismatch (`CAMELCASE_FLAT_LOADTEST_SCHEMA`):**
   - `services/poller/src/sqsProcessor.ts` previously validated only the nested Appendix B payload (`event_id`, `school_id`, `sensor_id`, `ts`, `readings.{ temp_c, rh_pct, pm25_ugm3 }`).
   - During the Nov 12 benchmark (`CLOUD_LOADTEST_15MIN`, UTC `2026-11-12T19:58:03.538131Z` to `2026-11-12T20:13:04.242031Z`), `116,540` synthetic messages were published in flat camelCase schema (`schoolId`, `siteId`, `pm25`, `tempC`, `humidity`, `timestamp`, `eventId`, `source: "CLOUD_LOADTEST_15MIN"`).
2. **SQS Retry -> DLQ Routing:**
   - Every invocation returned those messages in `batchItemFailures` with `[Quarantine/Malformed]`.
   - Across `2026-11-12 19:00 UTC` (`10,140` warnings) and `2026-11-12 20:00 UTC` (`339,480` warnings), all `349,620` quarantine logs divided across `maxReceiveCount = 3` routed exactly `116,540` messages to `airsafe-ingestion-dlq-dev` (zero DynamoDB errors, zero other hours affected).

## 2. Database Cross-Check & Replay Decision
- **DynamoDB (`AirSafe-Readings-dev`) Reach:** `0` of the `116,540` DLQ messages had reached DynamoDB (`IDEMPOTENCY` partition checks and target school partitions showed `0` matching synthetic event writes).
- **Classification & Action Taken (after verified backup):**
  - `CAMELCASE_FLAT_LOADTEST_SCHEMA` (`source: "CLOUD_LOADTEST_15MIN"`): `116,540` (`100%` synthetic benchmark) -> **Backed up & archived safely (`BACKUP_AND_ARCHIVE_SYNTHETIC`)** without polluting production telemetry in `AirSafe-Readings-dev`.
  - Non-synthetic recoverable telemetry (`SAFE_REPLAY_TO_MAIN_QUEUE`): `0`.
  - Unrecoverable poison payloads (`BACKUP_AND_DISCARD_POISON`): `0`.
  - Deleted from DLQ after backup write: `116,540`.

## 3. Code, Infrastructure & Monitoring Fixes
- [`services/poller/src/dlqTools.ts`](../services/poller/src/dlqTools.ts): Added failure classifier (`inspectAndNormalizeSensorPayload`) and safe replay disposition helper (`decideDlqDisposition`) alongside flat camelCase/snake_case-to-canonical normalization.
- [`services/poller/src/sqsProcessor.ts`](../services/poller/src/sqsProcessor.ts): Updated ingestion handler to normalize valid legacy flat schemas to canonical Appendix B events while still rejecting malformed/invalid JSON, missing fields, and out-of-range telemetry with `[REASON=...]` quarantine logging.
- [`infra/lib/ingestion-stack.ts`](../infra/lib/ingestion-stack.ts): Added two CloudWatch Alarms on `airsafe-ingestion-dlq`:
  - `airsafe-dlq-messages-alarm-<env>` (`AWS/SQS` `ApproximateNumberOfMessagesVisible >= 1`, 5m)
  - `airsafe-dlq-incoming-alarm-<env>` (`AWS/SQS` `NumberOfMessagesSent >= 1`, 5m)
- [`scripts/dlq-investigate-replay.js`](../scripts/dlq-investigate-replay.js): Added reusable CLI for safe gzip NDJSON backup, reason classification, DynamoDB idempotency verification, and selective SQS replay.
