#!/usr/bin/env node
/**
 * AirSafe Schools - Zero-Scan District Lookup Backfill & Query Verification (P3-06)
 *
 * Reads the 64 known `bd-*` LATEST# items via O(1) GetItem calls (Zero Scan)
 * and writes compact summary items into `school_id = "DISTRICTS#LATEST"`
 * (`timestamp = "DISTRICT#<id>"`) in `AirSafe-Readings-dev`.
 */

const path = require('path');
const { DynamoDBClient } = require(path.resolve(__dirname, '../services/poller/node_modules/@aws-sdk/client-dynamodb'));
const { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } = require(
  path.resolve(__dirname, '../services/poller/node_modules/@aws-sdk/lib-dynamodb')
);
const { BANGLADESH_64_DISTRICTS } = require(path.resolve(__dirname, '../services/poller/dist/districts'));

const REGION = process.env.PROJECT_REGION || 'ap-southeast-2';
const TABLE_NAME = process.env.TABLE_NAME || 'AirSafe-Readings-dev';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));

async function backfillDistrictLookup() {
  let fetchedFromLatest = 0;
  let written = 0;

  for (const dist of BANGLADESH_64_DISTRICTS) {
    const res = await ddb.send(
      new GetCommand({
        TableName: TABLE_NAME,
        Key: { school_id: dist.id, timestamp: `LATEST#${dist.id}` },
      })
    );
    const src = res.Item;
    if (src) fetchedFromLatest++;

    const base = src ? { ...src } : {
      school_id: dist.id,
      district_id: dist.id,
      district_name: dist.nameEn,
      district_name_bn: dist.nameBn,
      division: dist.division,
      location: { lat: dist.lat, lon: dist.lon },
      readings: {
        aqi: dist.baselineAqi,
        heat_index_c: dist.baselineHeatIndexC,
      },
      source: 'Modeled Baseline',
      is_modeled: true,
      is_district_feed: true,
      observed_at: new Date().toISOString(),
      ttl: Math.floor(Date.now() / 1000) + 30 * 86400,
    };

    delete base.hourly_forecast;

    await ddb.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          ...base,
          school_id: 'DISTRICTS#LATEST',
          district_feed_pk: 'DISTRICTS#LATEST',
          timestamp: `DISTRICT#${dist.id}`,
          original_school_id: dist.id,
        },
      })
    );
    written++;
  }

  // Verify Query pagination
  const page1 = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'school_id = :pk',
      ExpressionAttributeValues: { ':pk': 'DISTRICTS#LATEST' },
      Limit: 20,
    })
  );
  const full = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'school_id = :pk',
      ExpressionAttributeValues: { ':pk': 'DISTRICTS#LATEST' },
      Limit: 64,
    })
  );

  console.log(
    JSON.stringify(
      {
        tableName: TABLE_NAME,
        fetchedFromLatest,
        lookupWritten: written,
        page1Count: page1.Items?.length || 0,
        hasLastEvaluatedKeyOnLimit20: Boolean(page1.LastEvaluatedKey),
        fullQueryCount: full.Items?.length || 0,
      },
      null,
      2
    )
  );
}

backfillDistrictLookup().catch((err) => {
  console.error('Backfill failed:', err);
  process.exit(1);
});
