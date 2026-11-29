/**
 * AirSafe Schools - Hardened Read-Only Model Context Protocol (MCP) Server (F-22)
 *
 * Implements MCP specification tools for LLMs (Amazon Bedrock Nova / Claude)
 * to ground queries strictly on real-time school telemetry and Policy v1.2.
 *
 * Security Policies:
 * - Hard Gate 2: Cryptographic Tenant Isolation (Fail-Closed)
 *   - Tokens must be passed via standard HTTP Authorization / headers, NEVER tool arguments.
 *   - Tool schemas do NOT contain school_id or scoped_token (scoping is purely context-driven).
 *   - Full cryptographic signature verification (HMAC-SHA256), expiration, issuer, audience checks.
 *   - Missing or invalid token fails closed immediately with 401/403.
 * - Policy S-5: Strict Rate Limiting (F-22)
 *   - Rate limiting enforced at 60 requests/minute per tenant / IP / scoped token.
 *   - Exceeding limit throws 429 Too Many Requests.
 */

import * as crypto from 'crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { ActivityIntensity, evaluatePolicy, inferSensorLocation, normalizeSensorLocation, resolveAqiReadingQuality, resolveRequestedActivityMatch, SensorLocationType, STALE_READING_THRESHOLD_MINUTES } from '@airsafe/policy';

export const MCP_SERVER_INFO = {
  name: 'airsafe-mcp-server',
  version: '1.2.0',
  protocolVersion: '2024-11-05'
};

export interface McpTool {
  name: string;
  description: string;
  inputSchema: {
    type: string;
    properties: Record<string, any>;
    required: string[];
  };
}

// Strictly tenant-isolated schemas: NO school_id or scoped_token in LLM tool inputs (S-8, Hard Gate 2)
export const MCP_TOOLS: McpTool[] = [
  {
    name: 'get_school_decision',
    description: 'Fetch the real-time environmental decision (PROCEED, PROCEED_WITH_PRECAUTIONS, MODIFY, MOVE_INDOORS), matched specifically to the requested activity or current school routine.',
    inputSchema: {
      type: 'object',
      properties: {
        activity_name: { type: 'string', description: 'Optional activity name from query or routine (e.g., Football PE, Morning Assembly, Drawing)' },
        intensity: { type: 'string', enum: ['LIGHT', 'MODERATE', 'VIGOROUS'], description: 'Optional explicit activity intensity to evaluate' }
      },
      required: []
    }
  },
  {
    name: 'get_sensor_readings',
    description: 'Retrieve real-time microclimate sensor telemetry (temperature, humidity, heat index, PM2.5, AQI) for authenticated school locations.',
    inputSchema: {
      type: 'object',
      properties: {
        location_type: {
          type: 'string',
          description: 'Optional filter by sensor location type',
          enum: ['FIELD', 'COURTYARD', 'CLASSROOM']
        }
      },
      required: []
    }
  },
  {
    name: 'get_outdoor_policy',
    description: 'Retrieve official safety rules, threshold tables, and citations from Model School Outdoor Activity Policy v1.2.',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          description: 'Optional section filter',
          enum: ['ALL', 'AQI_THRESHOLDS', 'HEAT_THRESHOLDS', 'DATA_QUALITY_CAPS', 'SENSITIVE_GROUPS']
        }
      },
      required: []
    }
  }
];

export const SHARED_TOOL_DEFINITIONS = MCP_TOOLS;
export type McpToolSchema = McpTool;

export interface RequestContext {
  schoolId: string;
  role?: string;
  tokenExp?: number;
}

export class HttpError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
    this.name = 'HttpError';
  }
}

/**
 * Helper to identify heartbeat, seed, or modeled records that should not be treated as actual sensor readings.
 */
function isHeartbeatOrSeed(record: any, allowLatestSnapshot = false, allowModeled = false): boolean {
  if (!record) return true;
  if (record.is_heartbeat || record.heartbeat) return true;
  if (record.is_seed || record.is_seed_data || record.seed) return true;
  if (!allowModeled && (record.is_modeled || record.evaluation?.isModeled)) return true;
  if (!allowModeled && typeof record.source === "string" && record.source.toLowerCase().includes("modeled")) return true;
  if (record.record_type === "heartbeat" || record.record_type === "seed") return true;
  if (record.type === "heartbeat" || record.type === "seed") return true;
  if (record.source === "heartbeat" || record.source === "seed") return true;
  if (typeof record.timestamp === "string" && (/^HEARTBEAT#/i.test(record.timestamp) || /^SEED#/i.test(record.timestamp) || (!allowLatestSnapshot && /^LATEST#/i.test(record.timestamp)))) return true;
  if (typeof record.sk === "string" && (/^HEARTBEAT#/i.test(record.sk) || /^SEED#/i.test(record.sk) || (!allowLatestSnapshot && /^LATEST#/i.test(record.sk)))) return true;
  if (typeof record.sensor_id === "string" && (/heartbeat|seed/i.test(record.sensor_id))) return true;
  return false;
}

/**
 * Helper to verify record has actual numeric sensor readings.
 */
function hasActualReadings(record: any): boolean {
  if (!record || !record.readings || typeof record.readings !== "object") return false;
  const r = record.readings;
  const isNum = (v: any) => typeof v === "number" && !Number.isNaN(v);
  return isNum(r.pm25_ugm3) || isNum(r.pm25) || isNum(r.aqi) || isNum(r.heat_index_c) || isNum(r.temp_c) || isNum(r.temperature_c);
}

export class AirSafeMcpServer {
  private jwtSecret: string;
  private docClient?: DynamoDBDocumentClient;
  private tableName: string;
  private decisionsTableName: string;
  private rateLimits: Map<string, { count: number; resetAt: number }> = new Map();
  private maxRequestsPerMinute: number = 60;

  constructor(options?: { jwtSecret?: string; dynamoClient?: DynamoDBDocumentClient; tableName?: string; decisionsTableName?: string; maxRequestsPerMinute?: number }) {
    const secret = options?.jwtSecret || process.env.MCP_JWT_SECRET;
    if (!secret || secret.trim() === '') {
      throw new Error('SECURITY FATAL: MCP_JWT_SECRET is missing in environment or options. Fail-closed (Hard Gate 1).');
    }
    this.jwtSecret = secret;
    this.tableName = options?.tableName || process.env.TABLE_NAME || 'AirSafe-Readings-dev';
    this.decisionsTableName = options?.decisionsTableName || process.env.DECISIONS_TABLE_NAME || 'AirSafe-Decisions-dev';
    if (options?.maxRequestsPerMinute) {
      this.maxRequestsPerMinute = options.maxRequestsPerMinute;
    }

    if (options?.dynamoClient) {
      this.docClient = options.dynamoClient;
    } else {
      try {
        const client = new DynamoDBClient({
          region: process.env.AWS_REGION || process.env.PROJECT_REGION || 'ap-southeast-2'
        });
        this.docClient = DynamoDBDocumentClient.from(client);
      } catch {
        // DynamoDB client initialized lazily
      }
    }
  }

  public updateJwtSecret(newSecret: string): void {
    if (!newSecret || newSecret.trim() === '') {
      throw new Error('SECURITY FATAL: MCP_JWT_SECRET is missing in environment or options. Fail-closed (Hard Gate 1).');
    }
    this.jwtSecret = newSecret.trim();
  }

  public resetRateLimits(): void {
    this.rateLimits.clear();
  }

  /**
   * Policy S-5: Strict Rate Limiting (60 requests/minute per tenant / IP / token)
   */
  public checkRateLimit(key: string, limit: number = this.maxRequestsPerMinute): void {
    const now = Date.now();
    let entry = this.rateLimits.get(key);
    if (!entry || now > entry.resetAt) {
      entry = { count: 1, resetAt: now + 60000 };
      this.rateLimits.set(key, entry);
      return;
    }

    entry.count++;
    if (entry.count > limit) {
      const retryAfterSeconds = Math.ceil((entry.resetAt - now) / 1000);
      throw new HttpError(429, `Too Many Requests: Rate limit exceeded (Policy S-5). Maximum ${limit} requests per minute. Retry after ${retryAfterSeconds}s`);
    }
  }

  /**
   * Helper to mint valid test JWT tokens for testing & internal orchestration
   */
  public createToken(payload: { school_id: string; role?: string; iat?: number; exp?: number; iss?: string; aud?: string }): string {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'HS256', typ: 'JWT' };
    const fullPayload = {
      iss: payload.iss || 'airsafe-chat',
      aud: payload.aud || 'airsafe-mcp',
      iat: payload.iat ?? now,
      exp: payload.exp ?? (now + 300), // 5 min default
      ...payload
    };

    const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
    const encodedPayload = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
    const dataToSign = `${encodedHeader}.${encodedPayload}`;

    const signature = crypto
      .createHmac('sha256', this.jwtSecret)
      .update(dataToSign)
      .digest('base64url');

    return `${dataToSign}.${signature}`;
  }

  /**
   * Hard Gate 2: Fail-Closed Cryptographic Authentication from HTTP Headers
   */
  public authenticate(headers: Record<string, string | undefined>): RequestContext {
    const authHeader = headers['authorization'] || headers['Authorization'];
    if (!authHeader) {
      throw new HttpError(401, 'Unauthorized: Missing Authorization header (Bearer token required)');
    }

    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      throw new HttpError(401, 'Unauthorized: Malformed Authorization header. Expected "Bearer <token>"');
    }

    const rawToken = match[1].trim();
    const parts = rawToken.split('.');
    if (parts.length !== 3) {
      throw new HttpError(401, 'Unauthorized: Malformed JWT. Must contain header, payload, and signature');
    }

    const [encodedHeader, encodedPayload, signature] = parts;
    const dataToSign = `${encodedHeader}.${encodedPayload}`;

    // Cryptographic signature check
    const expectedSignature = crypto
      .createHmac('sha256', this.jwtSecret)
      .update(dataToSign)
      .digest('base64url');

    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const actualBuf = Buffer.from(signature, 'utf8');

    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      throw new HttpError(401, 'Unauthorized: Invalid token signature');
    }

    // Decode & validate claims
    let payload: any;
    try {
      payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    } catch {
      throw new HttpError(401, 'Unauthorized: Invalid JSON payload in token');
    }

    const now = Math.floor(Date.now() / 1000);

    // Mandatory exp check (Fail-Closed, Hard Gate 2)
    if (typeof payload.exp !== 'number') {
      throw new HttpError(401, 'Unauthorized: Missing required exp claim in token');
    }
    if (payload.exp < now) {
      throw new HttpError(401, `Unauthorized: Token expired at ${new Date(payload.exp * 1000).toISOString()}`);
    }

    // Mandatory iat check (Fail-Closed, Hard Gate 2)
    if (typeof payload.iat !== 'number') {
      throw new HttpError(401, 'Unauthorized: Missing required iat claim in token');
    }
    if (payload.iat > now + 30) {
      throw new HttpError(401, 'Unauthorized: Token iat timestamp is in the future');
    }

    // Mandatory short-lived check: maximum 5 minutes (300 seconds per Section A-6)
    if (payload.exp - payload.iat > 300) {
      throw new HttpError(401, 'Unauthorized: Token lifetime exceeds maximum allowed 5 minutes (300s)');
    }

    // Mandatory Issuer & Audience check (Strictly scoped to Chat Lambda)
    if (payload.iss !== 'airsafe-chat') {
      throw new HttpError(401, 'Unauthorized: Invalid token issuer. Only Chat Lambda may issue MCP tokens');
    }
    if (payload.aud !== 'airsafe-mcp') {
      throw new HttpError(401, 'Unauthorized: Invalid token audience. Expected "airsafe-mcp"');
    }

    // Tenant Isolation Claim Check (Single source of truth)
    if (!payload.school_id || typeof payload.school_id !== 'string' || payload.school_id.trim() === '') {
      throw new HttpError(403, 'Forbidden: Token is missing a valid school_id claim');
    }

    return {
      schoolId: payload.school_id.trim(),
      role: payload.role,
      tokenExp: payload.exp
    };
  }

  /**
   * Tool execution with strictly enforced RequestContext scoping
   */
  public async handleToolCall(name: string, args: Record<string, any> = {}, ctx: RequestContext): Promise<any> {
    // School ID is strictly taken from ctx, never caller arguments (A-6, Hard Gate 2)
    const schoolId = ctx.schoolId;

    switch (name) {
      case 'get_school_decision': {
        // Query DynamoDB for real-time telemetry and match current routine / requested activity (P2-01)
        if (this.docClient) {
          try {
            const result = await this.docClient.send(
              new QueryCommand({
                TableName: this.tableName,
                KeyConditionExpression: 'school_id = :sid',
                ExpressionAttributeValues: { ':sid': schoolId },
                ScanIndexForward: false,
                Limit: 20
              })
            );

            // Filter out heartbeat or seed records; allow real-time readings
            const validItems = (result.Items || []).filter(
              item => !isHeartbeatOrSeed(item, false, true) && hasActualReadings(item)
            );

            if (validItems.length > 0) {
              const item = validItems[0];
              let currentRoutine: any = null;
              let scheduledActivities: any[] = [];
              let hasRespiratoryCondition = false;
              try {
                const decRes = await this.docClient.send(
                  new QueryCommand({
                    TableName: this.decisionsTableName,
                    KeyConditionExpression: 'school_id = :sid',
                    ExpressionAttributeValues: { ':sid': schoolId },
                  })
                );
                const decItems = Array.isArray(decRes?.Items) ? decRes.Items : [];
                const validDecItems = decItems.filter((d: any) => typeof d?.activity_id === 'string' && !d.readings);
                currentRoutine = validDecItems.find((d: any) => d.activity_id === 'ROUTINE#current') || null;
                scheduledActivities = validDecItems.filter((d: any) => String(d.activity_id).startsWith('ACTIVITY#'));
                hasRespiratoryCondition = validDecItems.some(
                  (d: any) => String(d.activity_id).startsWith('NOTE#') && Boolean(d.has_respiratory_condition)
                );
              } catch {
                // Fallback when decisions table is absent in isolated tests
              }

              const activityMatch = resolveRequestedActivityMatch({
                requestedActivityName: args?.activity_name ?? args?.activity,
                requestedIntensity: args?.intensity,
                activities: scheduledActivities,
                currentRoutine,
              });

              const rawTs = item.observed_at || (!String(item.timestamp || '').startsWith('LATEST#') ? item.timestamp : null);
              const aqiQuality = resolveAqiReadingQuality({
                pm25: item.readings?.pm25_ugm3 ?? item.readings?.pm25,
                aqi: item.readings?.aqi,
                observedAt: rawTs,
                isExplicitlyStale: Boolean(item.evaluation?.isStale),
                rawSource: item.source,
              });
              const rawHeat = item.readings?.heat_index_c ?? item.readings?.temperature_c;
              const validHeat = typeof rawHeat === 'number' && Number.isFinite(rawHeat) && rawHeat >= -20 && rawHeat <= 70 ? rawHeat : null;

              if (aqiQuality.aqi === null || validHeat === null) {
                return {
                  available: false,
                  school_id: schoolId,
                  school_name: item.school_name || schoolId,
                  status: 'UNKNOWN',
                  decision: 'UNKNOWN',
                  matched_activity: activityMatch.matchedActivityNameEn || activityMatch.matchedActivityNameBn || null,
                  evaluated_intensity: activityMatch.matchedIntensity,
                  activity_match_source: activityMatch.matchedBy,
                  aqi: null,
                  aqi_data_status: aqiQuality.status,
                  message: 'AQI or thermal telemetry is missing, null, or invalid (fail-closed to UNKNOWN).',
                  last_updated: rawTs || item.timestamp || null
                };
              }

              const evaluated = evaluatePolicy(
                aqiQuality.aqi,
                validHeat,
                activityMatch.matchedIntensity as ActivityIntensity,
                Boolean(item.is_modeled),
                aqiQuality.isStale,
                hasRespiratoryCondition
              );
              const safeDecision = evaluated.decision;
              const safeStatus =
                safeDecision === 'MOVE_INDOORS'
                  ? 'RED'
                  : safeDecision === 'MODIFY'
                    ? 'ORANGE'
                    : safeDecision === 'PROCEED_WITH_PRECAUTIONS'
                      ? 'YELLOW'
                      : safeDecision === 'PROCEED'
                        ? 'GREEN'
                        : 'UNKNOWN';
              const pm25 = aqiQuality.pm25;
              const aqi = aqiQuality.aqi;
              const aqiSource = aqiQuality.aqiSource || (item.source || 'station_sensor');
              const dataSource = item.source || (item.sensor_id ? 'CAMPUS_IOT_SENSOR' : (item.is_modeled ? 'Modeled Forecast' : 'Station Sensor'));
              const maxDuration =
                safeDecision === 'MOVE_INDOORS'
                  ? 0
                  : safeDecision === 'UNKNOWN'
                    ? null
                    : evaluated.maxDurationMinutes ?? null;

              return {
                available: safeDecision !== 'UNKNOWN',
                school_id: schoolId,
                school_name: item.school_name || schoolId,
                status: safeStatus,
                decision: safeDecision,
                matched_activity: activityMatch.matchedActivityNameEn || activityMatch.matchedActivityNameBn || null,
                matched_activity_bn: activityMatch.matchedActivityNameBn,
                matched_activity_en: activityMatch.matchedActivityNameEn,
                evaluated_intensity: activityMatch.matchedIntensity,
                activity_match_source: activityMatch.matchedBy,
                heat_index_c: validHeat,
                aqi,
                aqi_data_status: aqiQuality.status,
                pm25_ugm3: pm25,
                source: dataSource,
                data_source: dataSource,
                aqi_source: aqiSource,
                primary_reasons: evaluated.reasons || [],
                reason_codes: [
                  ...(evaluated.reasonCodes || []),
                  ...(aqiQuality.reasonCode ? [aqiQuality.reasonCode] : []),
                ],
                requires_shade: evaluated.requiresShade,
                max_duration_minutes: maxDuration,
                is_stale: aqiQuality.isStale,
                is_modeled: item.is_modeled ?? false,
                last_updated: rawTs || item.timestamp,
                provenance: {
                  source: item.sensor_id ? `${schoolId}/${item.sensor_id}` : `${schoolId}/sensor-01`,
                  timestamp: rawTs || item.timestamp || new Date().toISOString(),
                  calculationStandard: 'US-EPA-PM2.5-2024',
                  age_minutes: aqiQuality.ageMinutes,
                  max_age_minutes: STALE_READING_THRESHOLD_MINUTES,
                },
              };
            }
          } catch {
            // Fallthrough to unavailable response
          }
        }

        // Real fail-closed data contract: no invented numbers if record absent
        return {
          available: false,
          school_id: schoolId,
          status: 'UNKNOWN',
          decision: 'UNKNOWN',
          message: `No real-time decision recorded for school "${schoolId}".`,
          last_updated: null
        };
      }

      case 'get_sensor_readings':
      case 'get_sensor_sites': {
        const rawLoc = typeof args.location_type === 'string' ? args.location_type.trim() : '';
        const requestedLoc = rawLoc ? normalizeSensorLocation(rawLoc) : null;
        if (name === 'get_sensor_readings' && !requestedLoc) {
          return {
            available: false,
            school_id: schoolId,
            location_type: rawLoc ? rawLoc.toUpperCase() : null,
            requested_location: rawLoc || null,
            sites: [],
            readings: null,
            message: rawLoc
              ? `Unsupported or unknown sensor location "${rawLoc}". Telemetry from other campus locations cannot be substituted.`
              : 'Requested sensor location (location_type: FIELD, COURTYARD, or CLASSROOM) is required.',
          };
        }
        if (rawLoc && !requestedLoc) {
          return [];
        }

        const siteDisplayNames: Record<SensorLocationType, string> = {
          FIELD: 'Playground (খেলার মাঠ)',
          COURTYARD: 'School Courtyard (স্কুল উঠান)',
          CLASSROOM: 'Classroom (শ্রেণিকক্ষ)',
          ROOFTOP: 'Rooftop Station (ছাদ স্টেশন)',
        };

        // Real-time sensor readings for school (strictly matched per physical location)
        if (this.docClient) {
          try {
            const result = await this.docClient.send(
              new QueryCommand({
                TableName: this.tableName,
                KeyConditionExpression: 'school_id = :sid',
                ExpressionAttributeValues: { ':sid': schoolId },
                ScanIndexForward: false,
                Limit: 50
              })
            );

            const validItems = (result.Items || []).filter(
              item => !isHeartbeatOrSeed(item, true, true) && hasActualReadings(item)
            );

            const perLocationItems = new Map<SensorLocationType, any>();
            for (const item of validItems) {
              const loc = inferSensorLocation(item);
              if (!loc) continue;
              const existing = perLocationItems.get(loc);
              if (!existing) {
                perLocationItems.set(loc, item);
                continue;
              }
              const itemIsLatest = String(item.timestamp || '').startsWith('LATEST#');
              const existingIsLatest = String(existing.timestamp || '').startsWith('LATEST#');
              const itemTs = Date.parse(item.observed_at || item.timestamp || '') || 0;
              const existingTs = Date.parse(existing.observed_at || existing.timestamp || '') || 0;
              if ((itemIsLatest && !existingIsLatest) || (itemIsLatest === existingIsLatest && itemTs > existingTs)) {
                perLocationItems.set(loc, item);
              }
            }

            const sites = Array.from(perLocationItems.entries()).map(([loc, item]) => {
              const observedAt = item.observed_at || (!String(item.timestamp || '').startsWith('LATEST#') ? item.timestamp : null) || null;
              const siteAqiQuality = resolveAqiReadingQuality({
                pm25: item.readings?.pm25_ugm3 ?? item.readings?.pm25,
                aqi: item.readings?.aqi,
                observedAt,
                isExplicitlyStale: Boolean(item.evaluation?.isStale),
                rawSource: item.source,
              });
              const sitePm25 = siteAqiQuality.pm25;
              const siteAqi = siteAqiQuality.aqi;
              const siteSource = item.source || (item.sensor_id ? 'CAMPUS_IOT_SENSOR' : (item.is_modeled ? 'Open-Meteo (modeled)' : 'Station Sensor'));
              const siteAqiSource = sitePm25 != null ? 'calculated_from_pm25' : (item.source || 'station_sensor');
              const siteSlug = loc.toLowerCase();
              return {
                site_id: item.sensor_id || `${schoolId}-${siteSlug}`,
                name: siteDisplayNames[loc],
                location_type: loc,
                temperature_c: item.readings?.temperature_c ?? null,
                humidity_pct: item.readings?.relative_humidity_pct ?? item.readings?.humidity ?? null,
                heat_index_c: item.readings?.heat_index_c ?? null,
                pm25_ugm3: sitePm25,
                aqi: siteAqi,
                aqi_data_status: siteAqiQuality.status,
                source: siteSource,
                data_source: siteSource,
                aqi_source: siteAqiSource,
                is_modeled: Boolean(item.is_modeled),
                is_stale: siteAqiQuality.isStale,
                status: siteAqiQuality.isStale ? 'STALE' : 'ONLINE',
                observed_at: observedAt,
                timestamp: item.timestamp,
                provenance: {
                  source: `${schoolId}/${item.sensor_id || `${schoolId}-${siteSlug}`}`,
                  timestamp: observedAt || new Date().toISOString(),
                  calculationStandard: 'US-EPA-PM2.5-2024',
                },
              };
            });

            if (requestedLoc) {
              const filtered = sites.filter(s => s.location_type === requestedLoc);
              if (filtered.length > 0) {
                return filtered;
              }
              if (name === 'get_sensor_readings') {
                return {
                  available: false,
                  school_id: schoolId,
                  location_type: requestedLoc,
                  requested_location: requestedLoc,
                  sites: [],
                  readings: null,
                  message: `No verified sensor reading available for requested location "${requestedLoc}". Telemetry from other campus locations cannot be substituted.`,
                };
              }
              return [];
            }
            return sites;
          } catch {
            // Fallthrough to fail-closed unavailable response below
          }
        }

        if (name === 'get_sensor_readings' && requestedLoc) {
          return {
            available: false,
            school_id: schoolId,
            location_type: requestedLoc,
            requested_location: requestedLoc,
            sites: [],
            readings: null,
            message: `No verified sensor reading available for requested location "${requestedLoc}". Telemetry from other campus locations cannot be substituted.`,
          };
        }
        return [];
      }

      case 'get_outdoor_policy':
      case 'get_school_guidelines': {
        const policyDoc = {
          policy_name: 'Model School Outdoor Activity Policy',
          version: 'v1.2',
          doc_id: 'airsafe-policy-v1.2',
          effective_date: '2026-10-01',
          authority: 'Model School Environmental Health & Safety Protocol',
          citation: 'Policy v1.2, Appendix A: Environmental Decision Matrix',
          sections: {
            AQI_THRESHOLDS: [
              { range: '0-50', level: 'Good', light: 'PROCEED', moderate: 'PROCEED', vigorous: 'PROCEED', citation: 'Table 1.1' },
              { range: '51-100', level: 'Moderate', light: 'PROCEED', moderate: 'PROCEED', vigorous: 'PROCEED_WITH_PRECAUTIONS', citation: 'Table 1.2' },
              { range: '101-150', level: 'Unhealthy for Sensitive Groups', light: 'PROCEED_WITH_PRECAUTIONS', moderate: 'PROCEED_WITH_PRECAUTIONS', vigorous: 'MODIFY (max 30m, shade required)', citation: 'Table 1.3' },
              { range: '151-200', level: 'Unhealthy', light: 'MODIFY (max 15m)', moderate: 'MODIFY (max 15m)', vigorous: 'MOVE_INDOORS', citation: 'Table 1.4' },
              { range: '201+', level: 'Very Unhealthy / Hazardous', light: 'MOVE_INDOORS', moderate: 'MOVE_INDOORS', vigorous: 'MOVE_INDOORS', citation: 'Table 1.5' }
            ],
            HEAT_THRESHOLDS: [
              { heat_index_c: '<27°C', light: 'PROCEED', moderate: 'PROCEED', vigorous: 'PROCEED', shade_required: false, citation: 'Table 2.1' },
              { heat_index_c: '27-31.9°C', light: 'PROCEED', moderate: 'PROCEED_WITH_PRECAUTIONS', vigorous: 'PROCEED_WITH_PRECAUTIONS', shade_required: false, citation: 'Table 2.2' },
              { heat_index_c: '32-38.9°C', light: 'PROCEED_WITH_PRECAUTIONS', moderate: 'MODIFY (max 30m)', vigorous: 'MODIFY (max 30m)', shade_required: true, citation: 'Table 2.3' },
              { heat_index_c: '39-50.9°C', light: 'MODIFY (max 15m)', moderate: 'MOVE_INDOORS', vigorous: 'MOVE_INDOORS', shade_required: true, citation: 'Table 2.4' },
              { heat_index_c: '>=51°C', light: 'MOVE_INDOORS', moderate: 'MOVE_INDOORS', vigorous: 'MOVE_INDOORS', shade_required: true, citation: 'Table 2.5' }
            ],
            DATA_QUALITY_CAPS: [
              { rule: 'Rule 3 (Modeled Data Cap)', description: 'Decisions relying on modeled forecast data cannot be better than PROCEED_WITH_PRECAUTIONS.', citation: 'Section 4.1' },
              { rule: 'Rule 4 (Stale Data Cap)', description: 'Sensor readings older than 90 minutes cannot be better than PROCEED_WITH_PRECAUTIONS.', citation: 'Section 4.2' }
            ],
            SENSITIVE_GROUPS: [
              { rule: 'Rule 5 (Asthma / Respiratory)', description: 'For students with active respiratory condition or asthma, AQI band must be treated as one tier higher.', citation: 'Section 5.3' }
            ]
          }
        };

        if (args.section && args.section !== 'ALL' && (policyDoc.sections as any)[args.section]) {
          return {
            policy_version: policyDoc.version,
            doc_id: policyDoc.doc_id,
            section: args.section,
            rules: (policyDoc.sections as any)[args.section],
            citation: policyDoc.citation
          };
        }

        return policyDoc;
      }

      default:
        throw new HttpError(404, `Unknown MCP tool: "${name}"`);
    }
  }

  /**
   * Complete JSON-RPC 2.0 Dispatcher (initialize, tools/list, tools/call)
   */
  public async handleJsonRpcMessage(message: any, headers: Record<string, string | undefined> = {}): Promise<any> {
    const id = message?.id ?? null;

    if (!message || message.jsonrpc !== '2.0') {
      return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request: missing jsonrpc 2.0 version' } };
    }

    try {
      switch (message.method) {
        case 'initialize': {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: MCP_SERVER_INFO.protocolVersion,
              serverInfo: MCP_SERVER_INFO,
              capabilities: {
                tools: { listChanged: false }
              }
            }
          };
        }

        case 'tools/list': {
          const ctx = this.authenticate(headers);
          const rateKey = ctx.schoolId || headers['x-forwarded-for'] || 'client';
          this.checkRateLimit(rateKey);
          if (!process.argv.includes('--test')) {
            console.info(JSON.stringify({ event: 'MCP_REQUEST', method: message.method, school_id: ctx.schoolId, status: 'OK' }));
          }
          return {
            jsonrpc: '2.0',
            id,
            result: { tools: MCP_TOOLS }
          };
        }

        case 'tools/call': {
          const ctx = this.authenticate(headers);
          const rateKey = ctx.schoolId || headers['x-forwarded-for'] || 'client';
          this.checkRateLimit(rateKey);
          if (!process.argv.includes('--test')) {
            console.info(JSON.stringify({ event: 'MCP_REQUEST', method: message.method, school_id: ctx.schoolId, status: 'OK' }));
          }

          const params = message.params || {};
          const toolName = params.name;
          const toolArgs = params.arguments || {};

          const toolResult = await this.handleToolCall(toolName, toolArgs, ctx);
          if (!process.argv.includes('--test')) {
            console.info(JSON.stringify({ event: 'MCP_TOOL_CALL', method: 'tools/call', tool: toolName, school_id: ctx.schoolId, status: 'OK' }));
          }
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(toolResult, null, 2) }]
            }
          };
        }

        default:
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${message.method}` }
          };
      }
    } catch (err: any) {
      if (err instanceof HttpError) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: err.statusCode === 401 ? -32001 : err.statusCode === 403 ? -32003 : err.statusCode === 429 ? -32000 : -32603,
            message: err.message,
            data: { statusCode: err.statusCode }
          }
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err.message || 'Internal error' }
      };
    }
  }
}

/**
 * AWS Lambda HTTP Handler (API Gateway / Bedrock Agent MCP adapter - F-22 Deployable)
 */
let sharedServerInstance: AirSafeMcpServer | null = null;
let cachedMcpSecret: string | null = null;
let cachedMcpSecretLoadedAt = 0;
let ssmClientOverride: SSMClient | null = null;
const MCP_SECRET_CACHE_TTL_MS = 5 * 60 * 1000;

export function setMcpSsmClientOverride(client: SSMClient | null): void {
  ssmClientOverride = client;
}

export function resetMcpSecretCache(): void {
  cachedMcpSecret = null;
  cachedMcpSecretLoadedAt = 0;
  sharedServerInstance = null;
}

async function getOrFetchMcpSecret(): Promise<string> {
  const isLambdaRuntime = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  const cacheFresh = cachedMcpSecret && (Date.now() - cachedMcpSecretLoadedAt < MCP_SECRET_CACHE_TTL_MS);
  if (cacheFresh) return cachedMcpSecret!;
  // P2-05: In AWS Lambda runtime, always read MCP secret from SSM Parameter Store (never Lambda env vars)
  if (!isLambdaRuntime && process.env.MCP_JWT_SECRET && process.env.MCP_JWT_SECRET.trim() !== '') {
    const s = process.env.MCP_JWT_SECRET.trim();
    cachedMcpSecret = s;
    cachedMcpSecretLoadedAt = Date.now();
    return s;
  }
  const paramName = process.env.MCP_JWT_SECRET_PARAM_NAME || '/airsafe/dev/mcp-jwt-secret';
  try {
    const ssm = ssmClientOverride && typeof (ssmClientOverride as any).send === 'function' ? ssmClientOverride : new SSMClient({ region: process.env.PROJECT_REGION || process.env.AWS_REGION || 'ap-southeast-2' });
    const res = await ssm.send(new GetParameterCommand({ Name: paramName, WithDecryption: true }));
    const val = res.Parameter?.Value?.trim();
    if (val) {
      cachedMcpSecret = val;
      cachedMcpSecretLoadedAt = Date.now();
      return val;
    }
  } catch (err: any) {
    console.warn('[SSM MCP] Failed to retrieve MCP secret:', err?.message || err);
  }
  throw new HttpError(401, 'Unauthorized: MCP authentication secret unavailable');
}

export const handler = async (event: any) => {
  const headers = event?.headers || {};
  const corsHeaders = {
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-school-id',
  };

  if (event?.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: corsHeaders, body: '' };
  }

  // 1. Mandatory Fail-Closed Authentication: Missing or empty Authorization header returns HTTP 401
  const authHeader = headers['authorization'] || headers['Authorization'];
  if (!authHeader || authHeader.trim() === '') {
    return {
      statusCode: 401,
      headers: corsHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32001,
          message: 'Unauthorized: Missing Authorization header (Bearer token required)',
          data: { statusCode: 401 }
        }
      })
    };
  }

  // 2. Parse request body
  let body: any;
  try {
    body = typeof event.body === 'string' ? JSON.parse(event.body) : event.body;
  } catch {
    return {
      statusCode: 400,
      headers: corsHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    };
  }

  // 3. Initialize or retrieve MCP Server instance with runtime SSM secret (supports TTL rotation)
  let server: AirSafeMcpServer;
  try {
    const secret = await getOrFetchMcpSecret();
    if (!sharedServerInstance) {
      sharedServerInstance = new AirSafeMcpServer({ jwtSecret: secret });
    } else {
      sharedServerInstance.updateJwtSecret(secret);
    }
    server = sharedServerInstance;
  } catch (initErr: any) {
    const statusCode = initErr instanceof HttpError ? initErr.statusCode : 401;
    return {
      statusCode,
      headers: corsHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: body?.id ?? null,
        error: {
          code: -32001,
          message: initErr.message || 'Unauthorized: MCP Server authentication error',
          data: { statusCode }
        }
      })
    };
  }

  const response = await server.handleJsonRpcMessage(body, headers);
  const statusCode = response.error
    ? (response.error.code === -32001
        ? 401
        : response.error.code === -32003
        ? 403
        : response.error.code === -32000
        ? 429
        : 400)
    : 200;
  if (response.error && !process.argv.includes('--test')) {
    console.warn(JSON.stringify({ event: 'MCP_REQUEST_ERROR', method: body?.method || 'unknown', statusCode, code: response.error.code, error: response.error.message }));
  }

  return {
    statusCode,
    headers: corsHeaders,
    body: JSON.stringify(response)
  };
};

/**
 * Automated Verification Suite (Rigorous Hard Gate 2, Policy S-5 & MCP protocol validation)
 */
if (process.argv.includes('--test')) {
  console.log('Running AirSafe MCP Server Verification (Hard Gates 1, 2 & Policy S-5 Rate Limiting)...');
  
  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, msg: string) {
    if (condition) {
      console.log(`  ✅ ${msg}`);
      passed++;
    } else {
      console.error(`  ❌ FAILED: ${msg}`);
      failed++;
    }
  }

  // Hard Gate 1: Fail closed if MCP_JWT_SECRET is absent
  try {
    delete process.env.MCP_JWT_SECRET;
    new AirSafeMcpServer();
    assert(false, 'T0: Missing MCP_JWT_SECRET must throw fatal error');
  } catch (err: any) {
    assert(err.message.includes('MCP_JWT_SECRET is missing'), 'T0: Hard Gate 1: Missing secret throws fatal error (fail-closed)');
  }

  const testSecret = '0'.repeat(32);
  const server = new AirSafeMcpServer({ jwtSecret: testSecret, dynamoClient: { send: async () => ({ Items: [] }) } as any });

  (async () => {
    // Test 1: Fail-Closed without Authorization Header
    try {
      server.authenticate({});
      assert(false, 'T1: Missing header must throw 401');
    } catch (e: any) {
      assert(e.statusCode === 401, 'T1: Missing header throws 401 (fail-closed)');
    }

    // Test 2: Forged Token Signature Rejection
    const fHeader = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const fPayload = Buffer.from(JSON.stringify({ school_id: 'school-dhaka-999' })).toString('base64url');
    const forgedToken = `${fHeader}.${fPayload}.fakeSignatureHere`;
    try {
      server.authenticate({ authorization: `Bearer ${forgedToken}` });
      assert(false, 'T2: Forged signature must throw 401');
    } catch (e: any) {
      assert(e.statusCode === 401, 'T2: Forged signature rejected with 401');
    }

    // Test 3: Token with missing school_id claim
    const tokenNoSchool = server.createToken({ school_id: '' });
    try {
      server.authenticate({ authorization: `Bearer ${tokenNoSchool}` });
      assert(false, 'T3: Token without school_id must throw 403');
    } catch (e: any) {
      assert(e.statusCode === 403, 'T3: Missing school_id rejected with 403');
    }

    // Test 4: Expired Token Rejection
    const expiredToken = server.createToken({ school_id: 'school-dhaka-001', exp: Math.floor(Date.now() / 1000) - 60 });
    try {
      server.authenticate({ authorization: `Bearer ${expiredToken}` });
      assert(false, 'T4: Expired token must throw 401');
    } catch (e: any) {
      assert(e.statusCode === 401, 'T4: Expired token rejected with 401');
    }

    // Test 4.1: Token missing exp claim must throw 401
    const tokenNoExp = server.createToken({ school_id: 'school-dhaka-001', exp: undefined as any });
    const partsNoExp = tokenNoExp.split('.');
    const pNoExp = JSON.parse(Buffer.from(partsNoExp[1], 'base64url').toString());
    delete pNoExp.exp;
    const bHeader = partsNoExp[0];
    const bPayload = Buffer.from(JSON.stringify(pNoExp)).toString('base64url');
    const bSig = crypto.createHmac('sha256', testSecret).update(`${bHeader}.${bPayload}`).digest('base64url');
    try {
      server.authenticate({ authorization: `Bearer ${bHeader}.${bPayload}.${bSig}` });
      assert(false, 'T4.1: Missing exp must throw 401');
    } catch (e: any) {
      assert(e.statusCode === 401, 'T4.1: Token missing exp rejected with 401');
    }

    // Test 4.2: Token with lifetime > 5 min (300s) must throw 401
    const now = Math.floor(Date.now() / 1000);
    const longToken = server.createToken({ school_id: 'school-dhaka-001', iat: now, exp: now + 3600 });
    try {
      server.authenticate({ authorization: `Bearer ${longToken}` });
      assert(false, 'T4.2: Lifetime > 5m must throw 401');
    } catch (e: any) {
      assert(e.statusCode === 401, 'T4.2: Lifetime > 5 minutes rejected with 401 (Section A-6)');
    }

    // Test 4.3: Token with invalid issuer must throw 401
    const wrongIssToken = server.createToken({ school_id: 'school-dhaka-001', iss: 'rogue-service' });
    try {
      server.authenticate({ authorization: `Bearer ${wrongIssToken}` });
      assert(false, 'T4.3: Wrong issuer must throw 401');
    } catch (e: any) {
      assert(e.statusCode === 401, 'T4.3: Issuer other than airsafe-chat rejected with 401');
    }

    // Test 4.4: Token with invalid audience must throw 401
    const wrongAudToken = server.createToken({ school_id: 'school-dhaka-001', aud: 'rogue-service' });
    try {
      server.authenticate({ authorization: `Bearer ${wrongAudToken}` });
      assert(false, 'T4.4: Wrong audience must throw 401');
    } catch (e: any) {
      assert(e.statusCode === 401, 'T4.4: Audience other than airsafe-mcp rejected with 401');
    }

    // Test 5: Valid Scoped Token Scoping & Tenant Isolation
    const schoolAToken = server.createToken({ school_id: 'school-dhaka-001' });
    const ctxA = server.authenticate({ authorization: `Bearer ${schoolAToken}` });
    assert(ctxA.schoolId === 'school-dhaka-001', 'T5.1: Context extracted strictly from token claim');

    // Test 6: Policy S-5 Rate Limiting (60 requests/minute exceeded throws 429)
    server.resetRateLimits();
    let rateLimitThrown = false;
    try {
      for (let i = 0; i < 65; i++) {
        server.checkRateLimit('rate-test-tenant', 60);
      }
    } catch (e: any) {
      if (e instanceof HttpError && e.statusCode === 429) {
        rateLimitThrown = true;
      }
    }
    assert(rateLimitThrown, 'T6.1: Policy S-5 Rate Limiting: 61st request in 1 minute throws 429 Too Many Requests');

    // Test 6.2: JSON-RPC tools/call handles rate limiting gracefully
    server.resetRateLimits();
    let jsonRpc429Seen = false;
    for (let i = 0; i < 65; i++) {
      const resp = await server.handleJsonRpcMessage(
        { jsonrpc: '2.0', id: i, method: 'tools/list' },
        { authorization: `Bearer ${schoolAToken}` }
      );
      if (resp.error?.code === -32000) {
        jsonRpc429Seen = true;
        break;
      }
    }
    assert(jsonRpc429Seen, 'T6.2: JSON-RPC tools/list returns error code -32000 (HTTP 429) when rate limit exceeded');
    server.resetRateLimits();

    // Test 7: Cross-Tenant Protection (Passing school-b in args is IGNORED, scoped strictly to school A)
    const resA = await server.handleToolCall('get_school_decision', { school_id: 'school-chittagong-002' }, ctxA);
    assert(resA.school_id === 'school-dhaka-001', 'T7.1: Cross-tenant arg ignored; scoped strictly to token school_id');
    assert(resA.status === 'UNKNOWN' && resA.decision === 'UNKNOWN', 'T7.2: get_school_decision returns UNKNOWN when no data exists (fail-closed)');

    // Test 8: Policy tool returns v1.2 citation and structured tables (authenticated)
    const policy = await server.handleToolCall('get_outdoor_policy', { section: 'AQI_THRESHOLDS' }, ctxA);
    assert(policy.policy_version === 'v1.2' && policy.doc_id === 'airsafe-policy-v1.2', 'T8: Policy tool returns official v1.2 citation metadata');

    // Test 9: JSON-RPC initialize
    const initRes = await server.handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    assert(initRes.result.serverInfo.name === 'airsafe-mcp-server', 'T9.1: JSON-RPC initialize succeeds');

    // Test 9.2: tools/list without token throws 401
    const listNoAuth = await server.handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert(listNoAuth.error?.code === -32001, 'T9.2: JSON-RPC tools/list without token rejected with 401');

    // Test 9.3: tools/list with token succeeds
    const listAuth = await server.handleJsonRpcMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, { authorization: `Bearer ${schoolAToken}` });
    assert(listAuth.result?.tools?.length === 3, 'T9.3: JSON-RPC tools/list with valid token returns 3 tools');

    // Test 9.4: get_outdoor_policy via tools/call without token throws 401
    const policyNoAuth = await server.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'get_outdoor_policy', arguments: {} }
    });
    assert(policyNoAuth.error?.code === -32001, 'T9.4: get_outdoor_policy without token rejected with 401');

    // Test 9.5: handler called without Authorization header returns HTTP 401
    const hNoAuth = await handler({
      headers: {},
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' })
    });
    assert(hNoAuth.statusCode === 401, 'T9.5: MCP Lambda handler without token returns HTTP 401 (fail-closed)');

    // Test 9.6: handler called with valid token returns HTTP 200
    process.env.MCP_JWT_SECRET = testSecret;
    const hAuth = await handler({
      headers: { authorization: 'Bearer ' + schoolAToken },
      body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/list' })
    });
    assert(hAuth.statusCode === 200, 'T9.6: MCP Lambda handler with valid token returns HTTP 200');

    // Test 10: P1-05 Location Isolation (FIELD vs COURTYARD never cross-contaminate)
    const mockLocDdb: any = {
      send: async () => ({
        Items: [
          {
            school_id: 'school-dhaka-001',
            timestamp: 'LATEST#dhk-001-courtyard-1',
            sensor_id: 'dhk-001-courtyard-1',
            location_type: 'COURTYARD',
            observed_at: new Date().toISOString(),
            readings: { temperature_c: 29.0, relative_humidity_pct: 68, heat_index_c: 31.8, pm25_ugm3: 22.0, aqi: 75 }
          },
          {
            school_id: 'school-dhaka-001',
            timestamp: 'LATEST#dhk-001-field-1',
            sensor_id: 'dhk-001-field-1',
            location_type: 'FIELD',
            observed_at: new Date().toISOString(),
            readings: { temperature_c: 35.0, relative_humidity_pct: 62, heat_index_c: 41.0, pm25_ugm3: 60.0, aqi: 153 }
          }
        ]
      })
    };
    const locServer = new AirSafeMcpServer({ jwtSecret: testSecret, dynamoClient: mockLocDdb });
    const fieldOnly = await locServer.handleToolCall('get_sensor_readings', { location_type: 'FIELD' }, ctxA);
    assert(Array.isArray(fieldOnly) && fieldOnly.length === 1 && fieldOnly[0].location_type === 'FIELD' && fieldOnly[0].aqi === 153, 'T10.1: get_sensor_readings returns strictly FIELD telemetry when FIELD requested');
    const courtyardOnly = await locServer.handleToolCall('get_sensor_readings', { location_type: 'COURTYARD' }, ctxA);
    assert(Array.isArray(courtyardOnly) && courtyardOnly.length === 1 && courtyardOnly[0].location_type === 'COURTYARD' && courtyardOnly[0].aqi === 75, 'T10.2: get_sensor_readings returns strictly COURTYARD telemetry when COURTYARD requested');
    const classroomMissing = await locServer.handleToolCall('get_sensor_readings', { location_type: 'CLASSROOM' }, ctxA);
    assert(classroomMissing && classroomMissing.available === false && classroomMissing.readings === null, 'T10.3: get_sensor_readings fails closed when requested location has no data');
    const noLocResult = await locServer.handleToolCall('get_sensor_readings', {}, ctxA);
    assert(noLocResult && noLocResult.available === false && noLocResult.readings === null, 'T10.4: get_sensor_readings requires explicit location_type');

    // Test 11: P2-01 AI Decision Tool matches current routine & requested activity instead of reusing saved VIGOROUS evaluation
    const mockActDdb: any = {
      send: async (cmd: any) => {
        const tbl = cmd?.input?.TableName || '';
        if (tbl.includes('Decisions')) {
          return {
            Items: [
              { school_id: 'school-dhaka-001', activity_id: 'ROUTINE#current', activity_name_en: 'Drawing Class', intensity: 'light' },
              { school_id: 'school-dhaka-001', activity_id: 'ACTIVITY#act-2', name_en: 'Morning Assembly', intensity: 'MODERATE', is_current: false },
            ]
          };
        }
        return {
          Items: [
            {
              school_id: 'school-dhaka-001',
              timestamp: new Date().toISOString(),
              observed_at: new Date().toISOString(),
              is_modeled: false,
              intensity: 'VIGOROUS',
              evaluation: { decision: 'MOVE_INDOORS' },
              readings: { temperature_c: 26.0, heat_index_c: 26.5, pm25_ugm3: 68.0, aqi: 160 }
            }
          ]
        };
      }
    };
    const actServer = new AirSafeMcpServer({ jwtSecret: testSecret, dynamoClient: mockActDdb });
    const decLightCurrent = await actServer.handleToolCall('get_school_decision', {}, ctxA);
    assert(decLightCurrent.decision === 'MODIFY' && decLightCurrent.evaluated_intensity === 'LIGHT' && decLightCurrent.max_duration_minutes === 15, 'T11.1: get_school_decision uses current LIGHT routine instead of saved VIGOROUS MOVE_INDOORS evaluation');
    const decAssembly = await actServer.handleToolCall('get_school_decision', { activity_name: 'Morning Assembly' }, ctxA);
    assert(decAssembly.decision === 'MODIFY' && decAssembly.evaluated_intensity === 'MODERATE' && decAssembly.matched_activity === 'Morning Assembly', 'T11.2: get_school_decision matches scheduled Morning Assembly activity');
    const decPe = await actServer.handleToolCall('get_school_decision', { activity_name: 'Football PE' }, ctxA);
    assert(decPe.decision === 'MOVE_INDOORS' && decPe.evaluated_intensity === 'VIGOROUS' && decPe.max_duration_minutes === 0, 'T11.3: get_school_decision escalates Football PE to VIGOROUS MOVE_INDOORS (0m)');

    // Test 12: P2-05 Runtime SSM secret fetch in Lambda (ignores stale env MCP_JWT_SECRET)
    const origLambdaFn = process.env.AWS_LAMBDA_FUNCTION_NAME;
    const origEnvSecret = process.env.MCP_JWT_SECRET;
    try {
      resetMcpSecretCache();
      process.env.AWS_LAMBDA_FUNCTION_NAME = 'airsafe-mcp-dev';
      process.env.MCP_JWT_SECRET = 'stale-env-secret-must-not-be-used';
      const ssmSecretValue = 'ssm-rotated-mcp-secret-for-lambda-test-64bytes';
      const mockSsm: any = {
        send: async (cmd: any) => (cmd?.input?.WithDecryption === true ? { Parameter: { Value: ssmSecretValue } } : {})
      };
      const ssmSigner = new AirSafeMcpServer({ jwtSecret: ssmSecretValue });
      const validSsmToken = ssmSigner.createToken({ school_id: 'school-dhaka-001', iss: 'airsafe-chat', aud: 'airsafe-mcp' });
      const staleEnvToken = server.createToken({ school_id: 'school-dhaka-001', iss: 'airsafe-chat', aud: 'airsafe-mcp' });
      setMcpSsmClientOverride(mockSsm);
      const hStaleRejected = await handler({ headers: { authorization: 'Bearer ' + staleEnvToken }, body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }) });
      assert(hStaleRejected.statusCode === 401, 'T12.1: Stale env MCP_JWT_SECRET token rejected with 401 when running in Lambda SSM mode');
      const hSsmAccepted = await handler({ headers: { authorization: 'Bearer ' + validSsmToken }, body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/list' }) });
      assert(hSsmAccepted.statusCode === 200, 'T12.2: Token signed with runtime SSM Parameter Store secret returns HTTP 200');
    } finally {
      setMcpSsmClientOverride(null);
      if (origLambdaFn === undefined) delete process.env.AWS_LAMBDA_FUNCTION_NAME;
      else process.env.AWS_LAMBDA_FUNCTION_NAME = origLambdaFn;
      process.env.MCP_JWT_SECRET = origEnvSecret;
      resetMcpSecretCache();
    }

    console.log(`\nMCP Verification Summary: ${passed} Passed, ${failed} Failed.`);
    if (failed > 0) process.exit(1);
  })();
}
