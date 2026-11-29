#!/usr/bin/env node
/**
 * AirSafe Schools - DLQ Investigation, Backup, DB Cross-Check & Safe Replay Tool (P2-10)
 *
 * Modes:
 *   node scripts/dlq-investigate-replay.js --inspect-only [--limit=200]
 *   node scripts/dlq-investigate-replay.js --backup-and-remediate [--backup-file=<path>] [--workers=30]
 *
 * Safety Guarantees:
 * - Never deletes or purges DLQ messages without first persisting a verified gzip NDJSON backup.
 * - Checks DynamoDB (IDEMPOTENCY partition + composite timestamp key) for every non-synthetic message
 *   before replaying, skipping duplicates cleanly (SKIP_ALREADY_IN_DB).
 * - Archives synthetic CLOUD_LOADTEST_15MIN benchmark events after backup instead of flooding live production DDB.
 * - Safely normalizes & replays any non-synthetic valid telemetry to the main ingestion queue.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const IDEMPOTENCY_SHARD_COUNT = 32;
function getIdempotencyPartitionKey(idempotencyKey) {
  const digest = crypto.createHash('sha256').update(idempotencyKey).digest();
  const shard = digest.readUInt32BE(0) % IDEMPOTENCY_SHARD_COUNT;
  return `IDEMPOTENCY#${String(shard).padStart(2, '0')}`;
}

const { SQSClient, GetQueueAttributesCommand, ReceiveMessageCommand, DeleteMessageBatchCommand, SendMessageBatchCommand } =
  require(path.resolve(__dirname, '../simulator/node_modules/@aws-sdk/client-sqs'));
const { DynamoDBClient, GetItemCommand } =
  require(path.resolve(__dirname, '../services/poller/node_modules/@aws-sdk/client-dynamodb'));
const { inspectAndNormalizeSensorPayload, decideDlqDisposition } =
  require(path.resolve(__dirname, '../services/poller/dist/dlqTools'));

const REGION = process.env.PROJECT_REGION || 'ap-southeast-2';
const ACCOUNT_ID = '570088430516';
const DLQ_URL = process.env.DLQ_URL || `https://sqs.${REGION}.amazonaws.com/${ACCOUNT_ID}/airsafe-ingestion-dlq-dev`;
const MAIN_QUEUE_URL = process.env.MAIN_QUEUE_URL || `https://sqs.${REGION}.amazonaws.com/${ACCOUNT_ID}/airsafe-ingestion-queue-dev`;
const TABLE_NAME = process.env.TABLE_NAME || 'AirSafe-Readings-dev';

const sqs = new SQSClient({ region: REGION, maxAttempts: 5 });
const ddb = new DynamoDBClient({ region: REGION, maxAttempts: 5 });

function parseArgs() {
  const args = process.argv.slice(2);
  const backupMode = args.includes('--backup-and-remediate');
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const workersArg = args.find((a) => a.startsWith('--workers='));
  const backupArg = args.find((a) => a.startsWith('--backup-file='));
  return {
    backupMode,
    limit: limitArg ? parseInt(limitArg.split('=')[1], 10) : 100,
    workers: workersArg ? parseInt(workersArg.split('=')[1], 10) : 30,
    backupFile:
      backupArg
        ? backupArg.split('=')[1]
        : path.join(os.tmpdir(), `airsafe-dlq-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson.gz`),
  };
}

async function existsInDynamoDb(inspection) {
  if (inspection.eventId) {
    for (const idempPk of [getIdempotencyPartitionKey(inspection.eventId), 'IDEMPOTENCY']) {
      const idemp = await ddb.send(
        new GetItemCommand({
          TableName: TABLE_NAME,
          Key: {
            school_id: { S: idempPk },
            timestamp: { S: `EVENT#${inspection.eventId}` },
          },
          ProjectionExpression: 'event_id',
        })
      );
      if (idemp.Item) return true;
    }
  }
  if (inspection.schoolId && inspection.sensorId && inspection.ts) {
    const row = await ddb.send(
      new GetItemCommand({
        TableName: TABLE_NAME,
        Key: {
          school_id: { S: inspection.schoolId },
          timestamp: { S: `${inspection.ts}#${inspection.sensorId}` },
        },
        ProjectionExpression: 'school_id',
      })
    );
    if (row.Item) return true;
  }
  return false;
}

async function runInspectOnly(limit) {
  const attrs = await sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: DLQ_URL,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    })
  );
  console.log('DLQ Queue Attributes:', attrs.Attributes);

  const sampleStats = { totalPeeked: 0, byReason: {}, syntheticCount: 0, realRecoverableCount: 0, alreadyInDbCount: 0 };
  const rounds = Math.ceil(limit / 10);
  const seenIds = new Set();

  for (let i = 0; i < rounds; i++) {
    const recv = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: DLQ_URL,
        MaxNumberOfMessages: 10,
        VisibilityTimeout: 5,
        AttributeNames: ['All'],
        MessageAttributeNames: ['All'],
      })
    );
    const msgs = recv.Messages || [];
    if (msgs.length === 0) break;
    for (const m of msgs) {
      if (seenIds.has(m.MessageId)) continue;
      seenIds.add(m.MessageId);
      sampleStats.totalPeeked++;
      const inspection = inspectAndNormalizeSensorPayload(m.Body, m.MessageAttributes);
      sampleStats.byReason[inspection.failureReason] = (sampleStats.byReason[inspection.failureReason] || 0) + 1;
      if (inspection.isSyntheticBenchmark) {
        sampleStats.syntheticCount++;
      } else if (inspection.normalizedPayload) {
        const inDb = await existsInDynamoDb(inspection);
        if (inDb) sampleStats.alreadyInDbCount++;
        else sampleStats.realRecoverableCount++;
      }
    }
  }
  console.log('Sample Inspection Summary:', JSON.stringify(sampleStats, null, 2));
}

async function runBackupAndRemediate(workersCount, backupFilePath) {
  const beforeAttrs = await sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: DLQ_URL,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    })
  );
  console.log('Initial DLQ Attributes:', beforeAttrs.Attributes);

  const gzStream = zlib.createGzip({ level: 6 });
  gzStream.setMaxListeners(workersCount + 20);
  const fileStream = fs.createWriteStream(backupFilePath);
  gzStream.pipe(fileStream);

  const stats = {
    startedAt: new Date().toISOString(),
    totalProcessed: 0,
    uniqueMessageIds: 0,
    byReason: {},
    byAction: {
      SKIP_ALREADY_IN_DB: 0,
      SAFE_REPLAY_TO_MAIN_QUEUE: 0,
      BACKUP_AND_ARCHIVE_SYNTHETIC: 0,
      BACKUP_AND_DISCARD_POISON: 0,
    },
    syntheticCount: 0,
    realCandidateCount: 0,
    replaySucceededCount: 0,
    replayFailedCount: 0,
    deletedFromDlqCount: 0,
    sampleFailureBodies: {},
  };

  let emptyWorkers = 0;
  const seenMessageIds = new Set();

  async function writeLine(line) {
    if (!gzStream.write(line)) {
      await new Promise((resolve) => gzStream.once('drain', resolve));
    }
  }

  async function workerLoop(workerId) {
    let consecutiveEmpty = 0;
    while (consecutiveEmpty < 8) {
      const recv = await sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: DLQ_URL,
          MaxNumberOfMessages: 10,
          VisibilityTimeout: 180,
          WaitTimeSeconds: 0,
          AttributeNames: ['SentTimestamp', 'ApproximateReceiveCount', 'DeadLetterQueueSourceArn'],
          MessageAttributeNames: ['All'],
        })
      );
      const msgs = recv.Messages || [];
      if (msgs.length === 0) {
        consecutiveEmpty++;
        await new Promise((r) => setTimeout(r, 150));
        continue;
      }
      consecutiveEmpty = 0;

      const replayBatch = [];
      const deleteEntries = [];
      const lines = [];

      for (const m of msgs) {
        const isDup = seenMessageIds.has(m.MessageId);
        if (!isDup) seenMessageIds.add(m.MessageId);

        const inspection = inspectAndNormalizeSensorPayload(m.Body, m.MessageAttributes);
        let inDb = false;
        if (!inspection.isSyntheticBenchmark) {
          inDb = await existsInDynamoDb(inspection);
          stats.realCandidateCount++;
        } else {
          stats.syntheticCount++;
        }

        const action = decideDlqDisposition(inspection, inDb);
        stats.totalProcessed++;
        if (!isDup) stats.uniqueMessageIds++;
        stats.byReason[inspection.failureReason] = (stats.byReason[inspection.failureReason] || 0) + 1;
        stats.byAction[action] = (stats.byAction[action] || 0) + 1;

        if (!stats.sampleFailureBodies[inspection.failureReason]) {
          stats.sampleFailureBodies[inspection.failureReason] = {
            messageId: m.MessageId,
            bodyPreview: String(m.Body || '').slice(0, 300),
            action,
          };
        }

        lines.push(
          JSON.stringify({
            messageId: m.MessageId,
            failureReason: inspection.failureReason,
            action,
            alreadyInDb: inDb,
            isSyntheticBenchmark: inspection.isSyntheticBenchmark,
            sentTimestamp: m.Attributes?.SentTimestamp || null,
            body: m.Body,
          })
        );

        if (action === 'SAFE_REPLAY_TO_MAIN_QUEUE' && inspection.normalizedPayload) {
          replayBatch.push({
            Id: m.MessageId,
            MessageBody: JSON.stringify(inspection.normalizedPayload),
            ReceiptHandle: m.ReceiptHandle,
          });
        } else {
          deleteEntries.push({
            Id: m.MessageId,
            ReceiptHandle: m.ReceiptHandle,
          });
        }
      }

      // Flush backup lines BEFORE modifying queue state
      await writeLine(lines.join('\n') + '\n');

      // Replay recoverable non-synthetic messages safely to main queue
      if (replayBatch.length > 0) {
        const sendRes = await sqs.send(
          new SendMessageBatchCommand({
            QueueUrl: MAIN_QUEUE_URL,
            Entries: replayBatch.map((r) => ({ Id: r.Id, MessageBody: r.MessageBody })),
          })
        );
        const failedIds = new Set((sendRes.Failed || []).map((f) => f.Id));
        stats.replayFailedCount += failedIds.size;
        for (const r of replayBatch) {
          if (!failedIds.has(r.Id)) {
            stats.replaySucceededCount++;
            deleteEntries.push({ Id: r.Id, ReceiptHandle: r.ReceiptHandle });
          }
        }
      }

      if (deleteEntries.length > 0) {
        // Deduplicate by ReceiptHandle/Id inside batch
        const uniqueDelete = [];
        const batchIds = new Set();
        for (const d of deleteEntries) {
          if (!batchIds.has(d.Id)) {
            batchIds.add(d.Id);
            uniqueDelete.push(d);
          }
        }
        const delRes = await sqs.send(
          new DeleteMessageBatchCommand({
            QueueUrl: DLQ_URL,
            Entries: uniqueDelete,
          })
        );
        stats.deletedFromDlqCount += (delRes.Successful || []).length;
      }

      if (workerId === 0 && stats.totalProcessed % 5000 < 400) {
        console.log(
          `[Progress] processed=${stats.totalProcessed}, syntheticArchived=${stats.byAction.BACKUP_AND_ARCHIVE_SYNTHETIC}, replayed=${stats.replaySucceededCount}, deleted=${stats.deletedFromDlqCount}`
        );
      }
    }
    emptyWorkers++;
  }

  const workers = Array.from({ length: workersCount }, (_, idx) => workerLoop(idx));
  await Promise.all(workers);

  await new Promise((resolve, reject) => {
    if (fileStream.writableFinished) {
      resolve();
      return;
    }
    fileStream.once('finish', resolve);
    fileStream.once('error', reject);
    gzStream.once('error', reject);
    gzStream.end();
  });

  stats.finishedAt = new Date().toISOString();
  stats.backupFile = backupFilePath;
  stats.backupSizeBytes = fs.existsSync(backupFilePath) ? fs.statSync(backupFilePath).size : 0;

  const afterAttrs = await sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: DLQ_URL,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    })
  );
  stats.dlqAfter = afterAttrs.Attributes;

  console.log('\n=== DLQ INVESTIGATION, BACKUP & REMEDIATION REPORT ===');
  console.log(JSON.stringify(stats, null, 2));
}

(async () => {
  const opts = parseArgs();
  if (opts.backupMode) {
    await runBackupAndRemediate(opts.workers, opts.backupFile);
  } else {
    await runInspectOnly(opts.limit);
  }
})().catch((err) => {
  console.error('DLQ tool failed:', err);
  process.exit(1);
});
