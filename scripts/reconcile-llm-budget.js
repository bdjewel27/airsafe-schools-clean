#!/usr/bin/env node
/**
 * AirSafe Schools - P3-11 LLM_BUDGET CloudWatch Reconciliation Tool
 *
 * Reads CloudWatch LLM_TOKEN_COST_AUDIT logs across api + chat-stream Lambdas,
 * reconciles them against AirSafe-Decisions-dev PK=LLM_BUDGET, and safely backfills
 * historical pre-P2-03 gaps (2026-11-21..23) without lowering existing totals.
 *
 * Usage:
 *   node scripts/reconcile-llm-budget.js --dry-run
 *   node scripts/reconcile-llm-budget.js --execute
 */

const path = require('path');
const { execFileSync } = require('child_process');
const {
  DynamoDBClient,
  QueryCommand,
  PutItemCommand,
} = require(path.resolve(__dirname, '../services/api/node_modules/@aws-sdk/client-dynamodb'));

const REGION = process.env.PROJECT_REGION || process.env.AWS_REGION || 'ap-southeast-2';
const TABLE_NAME = process.env.DECISIONS_TABLE_NAME || 'AirSafe-Decisions-dev';
const LOG_GROUPS = ['/aws/lambda/airsafe-api-dev', '/aws/lambda/airsafe-chat-stream-dev'];

const ddb = new DynamoDBClient({ region: REGION });

function fetchAuditLogs(sinceDays = 30) {
  const startTimeMs = Date.now() - sinceDays * 86400 * 1000;
  const seenReqIds = new Set();
  const byDay = new Map();

  for (const lg of LOG_GROUPS) {
    const raw = execFileSync(
      'aws',
      [
        'logs',
        'filter-log-events',
        '--log-group-name',
        lg,
        '--start-time',
        String(startTimeMs),
        '--filter-pattern',
        'LLM_TOKEN_COST_AUDIT',
        '--region',
        REGION,
        '--output',
        'json',
      ],
      { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }
    );
    const parsed = JSON.parse(raw || '{}');
    for (const evt of parsed.events || []) {
      const msg = String(evt.message || '');
      const reqMatch = msg.match(/\t([0-9a-f-]{36})\t/i);
      const reqId = reqMatch ? reqMatch[1] : null;
      const jsonMatch = msg.match(/(\{.*\})/);
      if (!jsonMatch) continue;
      let payload;
      try {
        payload = JSON.parse(jsonMatch[1]);
      } catch {
        continue;
      }
      if (payload.event !== 'LLM_TOKEN_COST_AUDIT') continue;
      if (reqId) {
        const dedupKey = `${reqId}:${payload.timestamp || evt.timestamp}`;
        if (seenReqIds.has(dedupKey)) continue;
        seenReqIds.add(dedupKey);
      }
      const dayKey = String(payload.timestamp || new Date(evt.timestamp).toISOString()).slice(0, 10);
      const entry = byDay.get(dayKey) || { totalCalls: 0, spentUsd: 0 };
      entry.totalCalls += 1;
      entry.spentUsd = Number((entry.spentUsd + Number(payload.cost_usd || 0)).toFixed(6));
      byDay.set(dayKey, entry);
    }
  }
  return byDay;
}

async function fetchDbBudgetItems() {
  const res = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'school_id = :sid',
      ExpressionAttributeValues: { ':sid': { S: 'LLM_BUDGET' } },
    })
  );
  const items = new Map();
  for (const item of res.Items || []) {
    const sk = item.activity_id?.S;
    if (!sk) continue;
    items.set(sk, {
      spentUsd: Number(item.spent_usd?.N || 0),
      totalCalls: Number(item.total_calls?.N || 0),
      updatedAt: item.updated_at?.S || null,
    });
  }
  return items;
}

async function main() {
  const execute = process.argv.includes('--execute');
  const logByDay = fetchAuditLogs(30);
  const dbItems = await fetchDbBudgetItems();

  const allDays = new Set([...logByDay.keys()]);
  for (const sk of dbItems.keys()) {
    if (sk.startsWith('DAILY#')) allDays.add(sk.slice(6));
  }

  const updates = [];
  const monthTotals = new Map();

  for (const dayKey of [...allDays].sort()) {
    const logData = logByDay.get(dayKey) || { totalCalls: 0, spentUsd: 0 };
    const dbData = dbItems.get(`DAILY#${dayKey}`) || { totalCalls: 0, spentUsd: 0 };
    const targetCalls = Math.max(logData.totalCalls, dbData.totalCalls);
    const targetSpent = Number(Math.max(logData.spentUsd, dbData.spentUsd).toFixed(6));

    const monthKey = dayKey.slice(0, 7);
    const mAgg = monthTotals.get(monthKey) || { totalCalls: 0, spentUsd: 0 };
    mAgg.totalCalls += targetCalls;
    mAgg.spentUsd = Number((mAgg.spentUsd + targetSpent).toFixed(6));
    monthTotals.set(monthKey, mAgg);

    if (targetCalls > dbData.totalCalls || targetSpent > dbData.spentUsd) {
      updates.push({
        activityId: `DAILY#${dayKey}`,
        fromCalls: dbData.totalCalls,
        fromSpent: dbData.spentUsd,
        toCalls: targetCalls,
        toSpent: targetSpent,
      });
    }
  }

  for (const [monthKey, mAgg] of [...monthTotals.entries()].sort()) {
    const dbMonth = dbItems.get(`MONTHLY#${monthKey}`) || { totalCalls: 0, spentUsd: 0 };
    const targetCalls = Math.max(mAgg.totalCalls, dbMonth.totalCalls);
    const targetSpent = Number(Math.max(mAgg.spentUsd, dbMonth.spentUsd).toFixed(6));
    if (targetCalls > dbMonth.totalCalls || targetSpent > dbMonth.spentUsd) {
      updates.push({
        activityId: `MONTHLY#${monthKey}`,
        fromCalls: dbMonth.totalCalls,
        fromSpent: dbMonth.spentUsd,
        toCalls: targetCalls,
        toSpent: targetSpent,
      });
    }
  }

  console.log(JSON.stringify({ mode: execute ? 'EXECUTE' : 'DRY_RUN', updates }, null, 2));
  if (!execute || updates.length === 0) return;

  const nowIso = new Date().toISOString();
  for (const u of updates) {
    await ddb.send(
      new PutItemCommand({
        TableName: TABLE_NAME,
        Item: {
          school_id: { S: 'LLM_BUDGET' },
          activity_id: { S: u.activityId },
          spent_usd: { N: String(u.toSpent) },
          total_calls: { N: String(u.toCalls) },
          updated_at: { S: nowIso },
          reconciled_from_cloudwatch_at: { S: nowIso },
        },
      })
    );
  }
  console.log(`Reconciled ${updates.length} LLM_BUDGET item(s) in ${TABLE_NAME}.`);
}

main().catch((err) => {
  console.error('Reconciliation failed:', err);
  process.exit(1);
});
