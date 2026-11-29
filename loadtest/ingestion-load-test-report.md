# AirSafe Schools: 15-Minute Cloud Ingestion Pipeline Load & DLQ Verification Report
- **Verified Live Re-Run Date (UTC):** `2026-11-26T00:13:22.139Z` to `2026-11-26T00:29:14.539Z` (`run_id`: `1795652002138-240425`)
- **Historical Baseline Date (UTC):** `2026-11-12T19:58:03Z` to `2026-11-12T20:13:05Z` (Legacy Schema Failure)
- **Execution Environment:** AWS Account `570088430516`, Region `ap-southeast-2` (Sydney)
- **Target Resources:** `airsafe-ingestion-queue-dev` (SQS), `airsafe-sqs-processor-dev` (Lambda), `airsafe-ingestion-dlq-dev` (DLQ), `AirSafe-Readings-dev` (DynamoDB)
- **Raw Evidence Files:**
  - **Latest Verified Run (Nov 26):** [`results/cloud-loadtest-15min-verified-570088430516.json`](results/cloud-loadtest-15min-verified-570088430516.json)
  - Historical Run (Nov 12): [`results/cloud-loadtest-15min-570088430516.json`](results/cloud-loadtest-15min-570088430516.json)
  - [`results/burst-test-summary.csv`](results/burst-test-summary.csv)
  - [`docs/dlq-investigation-report.md`](../docs/dlq-investigation-report.md)

## 1. Empirical 15-Minute Cloud Benchmark & End-to-End DB Reconciliation (P3-22)

| Metric | Verified Re-Run (Nov 26, `run_id: 1795652002138-240425`) | Historical Run (Nov 12 Baseline) |
| :--- | :---: | :---: |
| **SQS Send Window Duration** | **900.09 seconds** (15.00 minutes) | **901.94 seconds** (15.03 minutes) |
| **End-to-End Drain + DB Verify Duration** | **952.4 seconds** | N/A (not waited/verified) |
| **Events Sent to SQS** | **88,700 events** (target 100 ev/s) | **116,540 events** (11,654 batches × 10 events) |
| **SQS Enqueue Failures** | **0** | **0** |
| **SQS Intake Throughput (Enqueue Only)** | **98.55 events/sec** | **129.21 events/sec** |
| **Processed & Persisted in DynamoDB (`AirSafe-Readings-dev`)** | **88,700 events** (`100.0%` verified via `BatchGet` on `IDEMPOTENCY#`) | **0 events** (`0.00 events/sec`) |
| **Failed Consumer Processing / DLQ Observed** | **0 messages** (`dlq_remaining_events: 0`) | **116,540 messages** (`70,320` snapshot; `116,540` post-retry) |
| **Recovered from DLQ to DynamoDB** | **0 events** (no failures to recover; `total_persisted_events: 88,700`) | **0 events** (`116,540` archived & cleared) |
| **Failed or Missing Events (`sent - persisted`)** | **0** | **116,540** |
| **End-to-End DB Throughput (SQS -> Lambda -> DynamoDB)** | **93.13 events/sec** | **0.00 events/sec** |
| **Batch Enqueue Latency (p50 / p95 / p99)** | **336 ms** / **472 ms** / **992 ms** | **84.31 ms** / **2,041.48 ms** / **2,075.88 ms** |
| **Zero Data Loss Verified?** | **YES (`PASSED_ZERO_DATA_LOSS`)** | **NO (`false`)** |

## 2. Root Cause & Verified Re-Run Script
1. The Nov 12 run sent flat camelCase payloads rejected by `sqsProcessor.ts`, routing `116,540/116,540` events to `airsafe-ingestion-dlq-dev` with `0` DynamoDB writes.
2. [`loadtest/run-cloud-loadtest.js`](run-cloud-loadtest.js) was executed for a full 15 minutes (`--duration-sec=900 --rate=100`, `2026-11-26T00:13:22.139Z`–`00:29:14.539Z`), draining SQS/DLQ completely and verifying `88,700 / 88,700` `IDEMPOTENCY#` records persisted in `AirSafe-Readings-dev` (`PASSED_ZERO_DATA_LOSS`).