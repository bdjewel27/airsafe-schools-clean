#!/usr/bin/env node
/**
 * AirSafe Schools - P3-10 Safe DynamoDB School ID Migration Script
 *
 * Consolidates legacy alias `school-ctg-002` into canonical `school-chattogram-001`
 * across AirSafe-Readings-dev and AirSafe-Decisions-dev without overwriting existing canonical records.
 *
 * Usage:
 *   node scripts/migrate-p3-10-school-id.js --dry-run
 *   node scripts/migrate-p3-10-school-id.js --execute [--backup-file=<path>]
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const {
  DynamoDBClient,
  QueryCommand,
  PutItemCommand,
  DeleteItemCommand,
} = require(path.resolve(__dirname, '../services/poller/node_modules/@aws-sdk/client-dynamodb'));

const REGION = process.env.PROJECT_REGION || process.env.AWS_REGION || 'ap-southeast-2';
const READINGS_TABLE = process.env.TABLE_NAME || 'AirSafe-Readings-dev';
const DECISIONS_TABLE = process.env.DECISIONS_TABLE_NAME || 'AirSafe-Decisions-dev';
const LEGACY_SCHOOL_ID = 'school-ctg-002';
const CANONICAL_SCHOOL_ID = 'school-chattogram-001';

const ddb = new DynamoDBClient({ region: REGION });

async function queryAllBySchoolId(tableName, schoolId) {
  const items = [];
  let exclusiveStartKey;
  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: 'school_id = :sid',
        ExpressionAttributeValues: { ':sid': { S: schoolId } },
        ExclusiveStartKey: exclusiveStartKey,
      })
    );
    if (res.Items) items.push(...res.Items);
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const backupArg = args.find((a) => a.startsWith('--backup-file='));
  const backupPath = backupArg
    ? backupArg.split('=')[1]
    : path.join(os.tmpdir(), `airsafe-p310-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson.gz`);

  const readingsItems = await queryAllBySchoolId(READINGS_TABLE, LEGACY_SCHOOL_ID);
  const decisionsItems = await queryAllBySchoolId(DECISIONS_TABLE, LEGACY_SCHOOL_ID);

  const nonLatestReadings = readingsItems.filter((it) => !String(it.timestamp?.S || '').startsWith('LATEST#'));
  const latestReadings = readingsItems.filter((it) => String(it.timestamp?.S || '').startsWith('LATEST#'));

  console.log(JSON.stringify({
    mode: execute ? 'EXECUTE' : 'DRY_RUN',
    legacySchoolId: LEGACY_SCHOOL_ID,
    canonicalSchoolId: CANONICAL_SCHOOL_ID,
    readingsTotal: readingsItems.length,
    readingsHistorical: nonLatestReadings.length,
    readingsLatestSnapshots: latestReadings.length,
    decisionsTotal: decisionsItems.length,
  }));

  if (!execute) return;

  // 1. Persist verified gzip NDJSON backup before modifying or deleting any legacy items
  const allBackupLines = [
    ...readingsItems.map((item) => JSON.stringify({ table: READINGS_TABLE, item })),
    ...decisionsItems.map((item) => JSON.stringify({ table: DECISIONS_TABLE, item })),
  ].join('\n');
  fs.writeFileSync(backupPath, zlib.gzipSync(Buffer.from(allBackupLines, 'utf8')));
  console.log(`Backup written: ${backupPath} (${readingsItems.length + decisionsItems.length} items)`);

  let copiedReadings = 0;
  let skippedExistingReadings = 0;
  let deletedReadings = 0;
  let copiedDecisions = 0;
  let deletedDecisions = 0;

  // 2. Copy historical Readings records only when missing under canonical school-chattogram-001
  for (const item of nonLatestReadings) {
    const cloned = { ...item, school_id: { S: CANONICAL_SCHOOL_ID } };
    try {
      await ddb.send(
        new PutItemCommand({
          TableName: READINGS_TABLE,
          Item: cloned,
          ConditionExpression: 'attribute_not_exists(school_id)',
        })
      );
      copiedReadings++;
    } catch (err) {
      if (err.name === 'ConditionalCheckFailedException') {
        skippedExistingReadings++;
      } else {
        throw err;
      }
    }
  }

  // 3. Copy Decisions records if any exist under school-ctg-002 (conditional insert)
  for (const item of decisionsItems) {
    const cloned = { ...item, school_id: { S: CANONICAL_SCHOOL_ID } };
    try {
      await ddb.send(
        new PutItemCommand({
          TableName: DECISIONS_TABLE,
          Item: cloned,
          ConditionExpression: 'attribute_not_exists(school_id)',
        })
      );
      copiedDecisions++;
    } catch (err) {
      if (err.name !== 'ConditionalCheckFailedException') throw err;
    }
  }

  // 4. Delete migrated/redundant school-ctg-002 records
  for (const item of readingsItems) {
    await ddb.send(
      new DeleteItemCommand({
        TableName: READINGS_TABLE,
        Key: { school_id: item.school_id, timestamp: item.timestamp },
      })
    );
    deletedReadings++;
  }

  for (const item of decisionsItems) {
    await ddb.send(
      new DeleteItemCommand({
        TableName: DECISIONS_TABLE,
        Key: { school_id: item.school_id, activity_id: item.activity_id },
      })
    );
    deletedDecisions++;
  }

  console.log(JSON.stringify({
    status: 'MIGRATION_COMPLETE',
    copiedReadings,
    skippedExistingReadings,
    deletedReadings,
    copiedDecisions,
    deletedDecisions,
  }));
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
