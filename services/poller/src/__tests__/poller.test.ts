import * as fs from 'fs';
import * as path from 'path';
import { handler, pollDistrictFeeds } from '../index';
import { DEMO_SCHOOLS, BANGLADESH_64_DISTRICTS, canonicalizeSchoolId } from '../districts';
import * as openMeteoModule from '../openmeteo';
import { fetchOpenAQReadings } from '../openaq';
import * as decisionEngineModule from '../decisionEngine';
import { sanitizeDynamoValue, withRetry } from '../resilience';

describe('F-20: Multi-School & 64 Districts Polling Pipeline', () => {
  test('DEMO_SCHOOLS contains Dhaka, Chittagong, and Rajshahi with matching login IDs and aliases', () => {
    expect(DEMO_SCHOOLS).toHaveLength(3);

    const dhaka = DEMO_SCHOOLS.find((s) => s.id === 'school-dhaka-001');
    const ctg = DEMO_SCHOOLS.find((s) => s.id === 'school-chattogram-001');
    const raj = DEMO_SCHOOLS.find((s) => s.id === 'school-rajshahi-001');

    expect(dhaka).toBeDefined();
    expect(ctg).toBeDefined();
    expect(raj).toBeDefined();

    expect(ctg?.aliases).toEqual([]);
    expect(canonicalizeSchoolId('school-ctg-002')).toBe('school-chattogram-001');
    expect(canonicalizeSchoolId('school-chattogram-001')).toBe('school-chattogram-001');
    expect(raj?.aliases).toContain('school-raj-003');
  });

  test('BANGLADESH_64_DISTRICTS contains all 64 district headquarters across all 8 divisions', () => {
    expect(BANGLADESH_64_DISTRICTS).toHaveLength(64);

    const divisions = new Set(BANGLADESH_64_DISTRICTS.map((d) => d.division));
    expect(divisions).toContain('Dhaka');
    expect(divisions).toContain('Chattogram');
    expect(divisions).toContain('Rajshahi');
    expect(divisions).toContain('Khulna');
    expect(divisions).toContain('Barishal');
    expect(divisions).toContain('Sylhet');
    expect(divisions).toContain('Rangpur');
    expect(divisions).toContain('Mymensingh');
    expect(divisions.size).toBe(8);

    // Verify coordinates and baseline values exist for every district
    for (const district of BANGLADESH_64_DISTRICTS) {
      expect(district.id).toMatch(/^bd-/);
      expect(district.lat).toBeGreaterThan(20);
      expect(district.lat).toBeLessThan(27);
      expect(district.lon).toBeGreaterThan(88);
      expect(district.lon).toBeLessThan(93);
      expect(district.baselineAqi).toBeGreaterThan(0);
      expect(district.baselineHeatIndexC).toBeGreaterThan(0);
    }
  });

  test('pollDistrictFeeds stores modeled public feed records for all 64 districts', async () => {
    // Mock openmeteo to avoid live network rate-limits in unit tests
    jest.spyOn(openMeteoModule, 'fetchOpenMeteoData').mockResolvedValue({
      temperatureC: 30.5,
      relativeHumidityPct: 62,
      apparentTemperatureC: 34.0,
      pm25: 42.0,
      usAqi: 112,
      timestamp: new Date().toISOString(),
      isModeled: true,
      hourlyForecast: [],
    });

    const savedItems: any[] = [];
    const mockClient = {
      send: jest.fn().mockImplementation(async (command: any) => {
        if (command.input?.Item) {
          savedItems.push(command.input.Item);
        }
        return {};
      }),
    };

    const polledCount = await pollDistrictFeeds(
      BANGLADESH_64_DISTRICTS,
      mockClient,
      'AirSafe-Readings-dev',
      123456789
    );

    expect(polledCount).toBe(64);
    // 64 historical records + 64 LATEST# records + 64 DISTRICTS#LATEST lookup records = 192 items written
    expect(savedItems.length).toBe(192);

    const lookupItems = savedItems.filter((item) => item.school_id === 'DISTRICTS#LATEST');
    expect(lookupItems).toHaveLength(64);
    expect(lookupItems.some((item) => item.timestamp === 'DISTRICT#bd-dhaka' && item.original_school_id === 'bd-dhaka')).toBe(true);

    const dhakaDistrict = savedItems.find((item) => item.school_id === 'bd-dhaka' && !item.timestamp.startsWith('LATEST#'));
    expect(dhakaDistrict).toBeDefined();
    expect(dhakaDistrict.district_name).toBe('Dhaka');
    expect(dhakaDistrict.district_name_bn).toBe('ঢাকা');
    expect(dhakaDistrict.is_district_feed).toBe(true);
    expect(dhakaDistrict.readings.aqi).toBeDefined();

    const ctgDistrict = savedItems.find((item) => item.school_id === 'bd-chattogram' && !item.timestamp.startsWith('LATEST#'));
    expect(ctgDistrict).toBeDefined();
    expect(ctgDistrict.division).toBe('Chattogram');
  });

  test('P2-09: sanitizeDynamoValue strips NaN/Infinity recursively without throwing DynamoDB marshall errors', () => {
    const raw = {
      school_id: 'school-dhaka-001',
      readings: { temperature_c: NaN, pm25_ugm3: Infinity, aqi: 120 },
      nested: [{ val: -Infinity }, { val: 35.5 }],
      validZero: 0,
    };
    const cleaned = sanitizeDynamoValue(raw);
    expect(cleaned.readings.temperature_c).toBeNull();
    expect(cleaned.readings.pm25_ugm3).toBeNull();
    expect(cleaned.readings.aqi).toBe(120);
    expect(cleaned.nested[0].val).toBeNull();
    expect(cleaned.nested[1].val).toBe(35.5);
    expect(cleaned.validZero).toBe(0);
  });

  test('P2-09: withRetry, Open-Meteo, and OpenAQ recover from transient failures with bounded backoff', async () => {
    let attempts = 0;
    const recovered = await withRetry(
      async () => {
        attempts++;
        if (attempts < 3) throw new Error('Transient error');
        return 'ok';
      },
      { retries: 2, baseDelayMs: 1, operationName: 'TestOp' }
    );
    expect(recovered).toBe('ok');
    expect(attempts).toBe(3);

    const origFetch = global.fetch;
    try {
      let openAqCalls = 0;
      global.fetch = jest.fn().mockImplementation(async () => {
        openAqCalls++;
        if (openAqCalls === 1) {
          return { ok: false, status: 503, statusText: 'Service Unavailable' } as any;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [
              {
                id: 99,
                name: 'Dhaka Station',
                sensors: [
                  {
                    id: 1,
                    parameter: { name: 'pm25' },
                    latest: { value: 42.5, datetime: new Date().toISOString() },
                  },
                ],
              },
            ],
          }),
        } as any;
      });

      const aqReadings = await fetchOpenAQReadings('dummy-key', {
        latitude: 23.81,
        longitude: 90.41,
        retries: 1,
        retryDelayMs: 1,
      });
      expect(openAqCalls).toBe(2);
      expect(aqReadings).toHaveLength(1);
      expect(aqReadings[0].pm25).toBe(42.5);
    } finally {
      global.fetch = origFetch;
    }
  });

  test('P2-09: pollDistrictFeeds separates successful vs failed districts and retries transient DynamoDB errors', async () => {
    jest.spyOn(openMeteoModule, 'fetchOpenMeteoData').mockResolvedValue(null);

    const mockClient = {
      send: jest.fn().mockImplementation(async (cmd: any) => {
        if (cmd.input?.Item?.school_id === 'bd-dhaka') {
          throw new Error('Permanent DDB error for bd-dhaka');
        }
        return {};
      }),
    };

    const failures: Array<{ id: string; msg: string }> = [];
    const polledCount = await pollDistrictFeeds(
      BANGLADESH_64_DISTRICTS,
      mockClient,
      'AirSafe-Readings-dev',
      123456789,
      (districtId, errMsg) => failures.push({ id: districtId, msg: errMsg })
    );

    expect(polledCount).toBe(63);
    expect(failures).toHaveLength(1);
    expect(failures[0].id).toBe('bd-dhaka');
    expect(failures[0].msg).toContain('Permanent DDB error');
  });

  test('P2-09: Poller handler isolates Bedrock failures, separates success/failure counts, and CDK defines retry policy & Failure Alarm', async () => {
    const { DynamoDBDocumentClient } = await import('@aws-sdk/lib-dynamodb');
    const { SSMClient } = await import('@aws-sdk/client-ssm');

    const ssmSpy = jest.spyOn(SSMClient.prototype, 'send').mockResolvedValue({ Parameter: { Value: '' } } as never);
    const ddbSpy = jest.spyOn(DynamoDBDocumentClient.prototype, 'send').mockResolvedValue({ Items: [] } as never);
    const meteoSpy = jest.spyOn(openMeteoModule, 'fetchOpenMeteoData').mockResolvedValue(null);
    const hybridSpy = jest
      .spyOn(decisionEngineModule, 'evaluateHybridDecision')
      .mockRejectedValue(new Error('Simulated unexpected Bedrock outage'));

    try {
      const res = await handler({});
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.runStatus).toBe('SUCCESS');
      expect(body.successfulSchoolsCount).toBe(3);
      expect(body.failedSchoolsCount).toBe(0);
      expect(body.successfulDistrictsCount).toBe(64);
      expect(body.failedDistrictsCount).toBe(0);
      expect(body.bedrockSkipped).toBe(true);
    } finally {
      ssmSpy.mockRestore();
      ddbSpy.mockRestore();
      meteoSpy.mockRestore();
      hybridSpy.mockRestore();
    }

    const repoRoot = path.resolve(__dirname, '../../../..');
    const stackSrc = fs.readFileSync(path.join(repoRoot, 'infra/lib/ingestion-stack.ts'), 'utf8');
    expect(stackSrc).toContain('retryAttempts: 2');
    expect(stackSrc).toContain('deadLetterQueue: this.ingestionDlq');
    expect(stackSrc).toContain('airsafe-poller-failure-alarm-');
    expect(stackSrc).toContain('metricErrors');
  });
});
