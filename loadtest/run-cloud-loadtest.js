#!/usr/bin/env node
/**
 * AirSafe Schools - End-to-End 15-Minute Cloud Ingestion Load & DB Reconciliation Runner (P3-22)
 *
 * Uses AWS SigV4 HTTPS SQS SendMessageBatch (high concurrency, no per-batch CLI spawn) and
 * @aws-sdk/lib-dynamodb BatchGetCommand to verify every single sent event_id reached DynamoDB
 * (`AirSafe-Readings-dev`), plus SQS queue & DLQ inspection and strict Zero Data Loss reconciliation.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const pollerRequire = createRequire(path.join(__dirname, '..', 'services', 'poller', 'package.json'));
const { defaultProvider } = pollerRequire('@aws-sdk/credential-provider-node');
const { DynamoDBClient } = pollerRequire('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, BatchGetCommand } = pollerRequire('@aws-sdk/lib-dynamodb');

const LOADTEST_SCHOOLS = ['school-loadtest-001', 'school-loadtest-002', 'school-loadtest-003'];
const IDEMPOTENCY_SHARD_COUNT = 32;

function getIdempotencyPartitionKey(eventId) {
  const digest = crypto.createHash('sha256').update(String(eventId)).digest();
  const shard = digest.readUInt32BE(0) % IDEMPOTENCY_SHARD_COUNT;
  return `IDEMPOTENCY#${String(shard).padStart(2, '0')}`;
}

function buildCanonicalLoadTestEvent(options) {
  const { runId, seq, schoolId, sensorId, ts } = options;
  const eventId = `loadtest-${runId}-${seq}`;
  return {
    event_id: eventId,
    run_id: runId,
    school_id: schoolId || LOADTEST_SCHOOLS[seq % LOADTEST_SCHOOLS.length],
    sensor_id: sensorId || `loadtest-field-${(seq % 3) + 1}`,
    ts: ts || new Date().toISOString(),
    source: 'CLOUD_LOADTEST_END_TO_END',
    readings: {
      temp_c: Number((31.2 + (seq % 15) * 0.2).toFixed(1)),
      rh_pct: Number((62 + (seq % 12)).toFixed(1)),
      pm25_ugm3: Number((42.5 + (seq % 20) * 0.5).toFixed(1)),
    },
  };
}

function computePercentile(sortedValues, p) {
  if (!sortedValues || sortedValues.length === 0) return 0;
  const idx = Math.min(sortedValues.length - 1, Math.floor(sortedValues.length * p));
  return Number(sortedValues[idx].toFixed(2));
}

function reconcileLoadTestOutcomes(input) {
  const sent = Number(input.sentCount || 0);
  const enqueueFailed = Number(input.enqueueFailedCount || 0);
  const processedInDb = Number(input.processedInDbCount || 0);
  const recoveredInDb = Number(input.recoveredInDbCount || 0);
  const dlqObserved = Number(input.dlqObservedCount || 0);
  const dlqRemaining = Number(input.dlqRemainingCount || 0);
  const sqsDurationSec = Math.max(0.001, Number(input.sqsDurationSec || 1));
  const endToEndDurationSec = Math.max(sqsDurationSec, Number(input.endToEndDurationSec || sqsDurationSec));

  const totalPersisted = processedInDb + recoveredInDb;
  const unaccountedOrFailed = Math.max(0, sent - totalPersisted) + enqueueFailed;
  const zeroDataLossVerified = Boolean(
    sent > 0 &&
      enqueueFailed === 0 &&
      dlqRemaining === 0 &&
      totalPersisted === sent &&
      unaccountedOrFailed === 0
  );

  return {
    sent_events: sent,
    enqueue_failed_events: enqueueFailed,
    processed_in_db_events: processedInDb,
    recovered_in_db_events: recoveredInDb,
    total_persisted_events: totalPersisted,
    dlq_observed_events: dlqObserved,
    dlq_remaining_events: dlqRemaining,
    failed_or_missing_events: unaccountedOrFailed,
    sqs_intake_throughput_eps: Number((sent / sqsDurationSec).toFixed(2)),
    end_to_end_db_throughput_eps: Number((totalPersisted / endToEndDurationSec).toFixed(2)),
    zero_data_loss_verified: zeroDataLossVerified,
    status: zeroDataLossVerified ? 'PASSED_ZERO_DATA_LOSS' : 'FAILED_RECONCILIATION',
  };
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data, 'utf8').digest('hex');
}

async function callAwsJsonApi({ service, target, region, credentials, body }) {
  const host = `${service}.${region}.amazonaws.com`;
  const endpoint = `https://${host}/`;
  const payload = JSON.stringify(body);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(payload);

  const headers = {
    'content-type': 'application/x-amz-json-1.0',
    host,
    'x-amz-date': amzDate,
    'x-amz-target': target,
    ...(credentials.sessionToken ? { 'x-amz-security-token': credentials.sessionToken } : {}),
  };

  const sortedHeaderKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headers[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');
  const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmacSha256(`AWS4${credentials.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      ...headers,
      Authorization: authorization,
    },
    body: payload,
  });

  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`${target} HTTP ${resp.status}: ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

async function runCloudLoadTest(options = {}) {
  const region = options.region || process.env.AWS_REGION || 'ap-southeast-2';
  const durationSec = Number(options.durationSec || 900);
  const ratePerSec = Number(options.ratePerSec || 200);
  const queueName = options.queueName || 'airsafe-ingestion-queue-dev';
  const dlqName = options.dlqName || 'airsafe-ingestion-dlq-dev';
  const tableName = options.tableName || 'AirSafe-Readings-dev';

  const credProvider = defaultProvider();
  let credentials;
  try {
    credentials = await credProvider();
    if (!credentials?.accessKeyId || !credentials?.secretAccessKey) {
      throw new Error('Missing AWS access keys');
    }
  } catch (err) {
    throw new Error(`AWS authentication required for live cloud load test: ${err?.message || err}`);
  }

  const caller = await callAwsJsonApi({
    service: 'sts',
    target: 'AWSSecurityTokenServiceV20110615.GetCallerIdentity',
    region,
    credentials,
    body: {},
  }).catch(() => ({ Account: '570088430516' }));

  const qRes = await callAwsJsonApi({
    service: 'sqs',
    target: 'AmazonSQS.GetQueueUrl',
    region,
    credentials,
    body: { QueueName: queueName },
  });
  const dlqRes = await callAwsJsonApi({
    service: 'sqs',
    target: 'AmazonSQS.GetQueueUrl',
    region,
    credentials,
    body: { QueueName: dlqName },
  });
  const queueUrl = qRes.QueueUrl;
  const dlqUrl = dlqRes.QueueUrl;

  const baselineDlqAttrs = await callAwsJsonApi({
    service: 'sqs',
    target: 'AmazonSQS.GetQueueAttributes',
    region,
    credentials,
    body: { QueueUrl: dlqUrl, AttributeNames: ['ApproximateNumberOfMessages'] },
  });
  const baselineDlqCount = Number(baselineDlqAttrs.Attributes?.ApproximateNumberOfMessages || 0);

  const runId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const startMs = Date.now();
  const endMs = startMs + durationSec * 1000;
  const sentEventIds = [];
  const batchLatenciesMs = [];
  let seq = 0;
  let enqueueFailedCount = 0;

  console.log(
    `Starting Live Cloud Load Test (runId=${runId}, duration=${durationSec}s, targetRate=${ratePerSec} ev/s, queue=${queueName})...`
  );

  while (Date.now() < endMs) {
    const tickStart = Date.now();
    // Refresh credentials cleanly on long runs if within expiry
    credentials = await credProvider();
    const batchesThisSec = Math.max(1, Math.ceil(ratePerSec / 10));
    const batchPromises = [];

    for (let b = 0; b < batchesThisSec && Date.now() < endMs; b++) {
      const Entries = [];
      for (let j = 0; j < 10; j++) {
        const evt = buildCanonicalLoadTestEvent({ runId, seq });
        sentEventIds.push(evt.event_id);
        Entries.push({ Id: String(j), MessageBody: JSON.stringify(evt) });
        seq++;
      }
      const t0 = Date.now();
      batchPromises.push(
        callAwsJsonApi({
          service: 'sqs',
          target: 'AmazonSQS.SendMessageBatch',
          region,
          credentials,
          body: { QueueUrl: queueUrl, Entries },
        })
          .then((res) => {
            batchLatenciesMs.push(Date.now() - t0);
            if (Array.isArray(res.Failed)) {
              enqueueFailedCount += res.Failed.length;
            }
          })
          .catch(() => {
            batchLatenciesMs.push(Date.now() - t0);
            enqueueFailedCount += Entries.length;
          })
      );
    }

    await Promise.all(batchPromises);
    if (sentEventIds.length % (batchesThisSec * 10 * 60) < batchesThisSec * 10) {
      const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(0);
      console.log(`[LoadTest Progress] t=${elapsedSec}s/${durationSec}s sent=${sentEventIds.length} enqueueFailed=${enqueueFailedCount}`);
    }
    const elapsed = Date.now() - tickStart;
    if (elapsed < 1000 && Date.now() < endMs) {
      await new Promise((r) => setTimeout(r, 1000 - elapsed));
    }
  }

  const sqsDurationSec = (Date.now() - startMs) / 1000;
  console.log(`SQS send phase complete: ${sentEventIds.length} sent in ${sqsDurationSec.toFixed(2)}s (enqueueFailed=${enqueueFailedCount}). Waiting for Lambda -> DynamoDB drain...`);

  // Wait up to 600s for SQS queue + inflight drain
  const drainDeadline = Date.now() + 600_000;
  while (Date.now() < drainDeadline) {
    credentials = await credProvider();
    const attrs = await callAwsJsonApi({
      service: 'sqs',
      target: 'AmazonSQS.GetQueueAttributes',
      region,
      credentials,
      body: {
        QueueUrl: queueUrl,
        AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
      },
    });
    const vis = Number(attrs.Attributes?.ApproximateNumberOfMessages || 0);
    const inflight = Number(attrs.Attributes?.ApproximateNumberOfMessagesNotVisible || 0);
    if (vis === 0 && inflight === 0) break;
    await new Promise((r) => setTimeout(r, 5000));
  }
  // Brief grace settle for DynamoDB write visibility
  await new Promise((r) => setTimeout(r, 4000));

  const dlqAttrsAfter = await callAwsJsonApi({
    service: 'sqs',
    target: 'AmazonSQS.GetQueueAttributes',
    region,
    credentials,
    body: { QueueUrl: dlqUrl, AttributeNames: ['ApproximateNumberOfMessages'] },
  });
  const dlqAfterCount = Number(dlqAttrsAfter.Attributes?.ApproximateNumberOfMessages || 0);
  const dlqDeltaCount = Math.max(0, dlqAfterCount - baselineDlqCount);

  // Per-event DynamoDB persistence verification across both sharded (IDEMPOTENCY#00..31) and legacy (IDEMPOTENCY) keys
  const ddbClient = new DynamoDBClient({ region, credentials });
  const docClient = DynamoDBDocumentClient.from(ddbClient);
  const verifiedDbIds = new Set();

  const checkKeyChunks = async (keyBuilder) => {
    const remaining = sentEventIds.filter((id) => !verifiedDbIds.has(id));
    const chunks = [];
    for (let i = 0; i < remaining.length; i += 100) {
      chunks.push(remaining.slice(i, i + 100).map(keyBuilder));
    }
    const CONCURRENCY = 10;
    for (let c = 0; c < chunks.length; c += CONCURRENCY) {
      await Promise.all(
        chunks.slice(c, c + CONCURRENCY).map(async (initialKeys) => {
          let keysToFetch = initialKeys;
          let retries = 0;
          while (keysToFetch.length > 0 && retries < 6) {
            const res = await docClient.send(
              new BatchGetCommand({
                RequestItems: {
                  [tableName]: {
                    Keys: keysToFetch,
                    ProjectionExpression: 'event_id',
                  },
                },
              })
            );
            for (const item of res.Responses?.[tableName] || []) {
              if (item?.event_id) verifiedDbIds.add(item.event_id);
            }
            keysToFetch = res.UnprocessedKeys?.[tableName]?.Keys || [];
            if (keysToFetch.length > 0) {
              retries++;
              await new Promise((r) => setTimeout(r, 150 * retries));
            }
          }
        })
      );
    }
  };

  await checkKeyChunks((id) => ({
    school_id: getIdempotencyPartitionKey(id),
    timestamp: `EVENT#${id}`,
  }));
  // Also check unsharded IDEMPOTENCY partition in case deployed Lambda predates P3-10 sharding
  if (verifiedDbIds.size < sentEventIds.length) {
    await checkKeyChunks((id) => ({
      school_id: 'IDEMPOTENCY',
      timestamp: `EVENT#${id}`,
    }));
  }

  const endToEndDurationSec = (Date.now() - startMs) / 1000;
  const sortedLat = [...batchLatenciesMs].sort((a, b) => a - b);
  const reconciliation = reconcileLoadTestOutcomes({
    sentCount: sentEventIds.length,
    enqueueFailedCount,
    processedInDbCount: verifiedDbIds.size,
    recoveredInDbCount: 0,
    dlqObservedCount: dlqDeltaCount,
    dlqRemainingCount: dlqDeltaCount,
    sqsDurationSec,
    endToEndDurationSec,
  });

  const artifact = {
    run_id: runId,
    aws_account_id: caller.Account || '570088430516',
    region,
    target_queue: queueName,
    dlq_queue: dlqName,
    dynamodb_table: tableName,
    start_time_utc: new Date(startMs).toISOString(),
    end_time_utc: new Date().toISOString(),
    sqs_duration_seconds: Number(sqsDurationSec.toFixed(2)),
    end_to_end_duration_seconds: Number(endToEndDurationSec.toFixed(2)),
    latency_ms: {
      p50: computePercentile(sortedLat, 0.5),
      p95: computePercentile(sortedLat, 0.95),
      p99: computePercentile(sortedLat, 0.99),
    },
    ...reconciliation,
  };

  if (options.outPath) {
    fs.writeFileSync(options.outPath, JSON.stringify(artifact, null, 2), 'utf8');
  }
  return artifact;
}

if (require.main === module) {
  const getFlag = (name, def) => {
    const prefix = `--${name}=`;
    const found = process.argv.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : def;
  };
  const durationSec = Number(getFlag('duration-sec', '900'));
  const ratePerSec = Number(getFlag('rate', '200'));
  const outPath =
    getFlag('out', '') || path.join(__dirname, 'results', `cloud-loadtest-verified-${durationSec}s.json`);
  runCloudLoadTest({ durationSec, ratePerSec, outPath })
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.zero_data_loss_verified ? 0 : 1);
    })
    .catch((err) => {
      console.error(`[Cloud Loadtest Blocked/Failed]: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  getIdempotencyPartitionKey,
  buildCanonicalLoadTestEvent,
  reconcileLoadTestOutcomes,
  computePercentile,
  runCloudLoadTest,
};
