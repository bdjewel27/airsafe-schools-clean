/**
 * Remote Model Context Protocol (MCP) Client for AirSafe API Service (A-3)
 *
 * Connects to deployed Remote MCP Server (POST /mcp) with short-lived scoped Bearer token,
 * enforces max 4 tool calls per response, and eliminates hardcoded constant telemetry.
 */

import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import {
  policyV12 as policyConfig,
  evaluatePolicy,
  resolveAqiReadingQuality,
  resolveRequestedActivityMatch,
  SensorLocationType,
  normalizeSensorLocation,
  inferSensorLocation,
} from '@airsafe/policy';
import { S3VectorStore } from './ragIngest';
import { sanitizeRawDecisionCodesInText } from './shared/decisionLabels';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: string;
    properties: Record<string, any>;
    required?: string[];
  };
}

export interface BedrockToolDefinition {
  toolSpec: {
    name: string;
    description: string;
    inputSchema: {
      json: Record<string, any>;
    };
  };
}

export interface McpToolCallLog {
  id: string;
  name: string;
  input: Record<string, any>;
  durationMs: number;
  status: 'success' | 'error';
  result?: any;
}

export const MAX_MCP_TOOL_CALLS = 4;

export const DEFAULT_MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: 'get_school_decision',
    description:
      '[READ-ONLY] Fetch real-time environmental safety decision and metrics for the authenticated school, matched to the requested activity/intensity or current routine.',
    inputSchema: {
      type: 'object',
      properties: {
        activity_name: {
          type: 'string',
          description: 'Optional activity name from the question or schedule (e.g., Football PE, Morning Assembly, Science Fair)',
        },
        intensity: {
          type: 'string',
          description: 'Optional activity intensity override when evaluating a specific question activity',
          enum: ['LIGHT', 'MODERATE', 'VIGOROUS'],
        },
      },
      required: [],
    },
  },
  {
    name: 'get_sensor_readings',
    description:
      '[READ-ONLY] Retrieve real-time microclimate sensor telemetry (temperature, humidity, heat index, PM2.5, AQI) for a SPECIFIC campus location (FIELD, COURTYARD, or CLASSROOM). Always specify location_type and NEVER substitute telemetry from a different location.',
    inputSchema: {
      type: 'object',
      properties: {
        location_type: {
          type: 'string',
          description: 'Required campus sensor location filter (FIELD, COURTYARD, CLASSROOM, or ROOFTOP)',
          enum: ['FIELD', 'COURTYARD', 'CLASSROOM', 'ROOFTOP'],
        },
      },
      required: ['location_type'],
    },
  },
  {
    name: 'get_outdoor_policy',
    description:
      '[READ-ONLY] Retrieve official safety rules, threshold tables, and versioned citations from Model School Outdoor Activity Policy.',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          description: 'Optional section filter',
          enum: ['ALL', 'AQI_THRESHOLDS', 'HEAT_THRESHOLDS', 'DATA_QUALITY_CAPS', 'SENSITIVE_GROUPS'],
        },
      },
      required: [],
    },
  },
];

export interface McpLambdaInvoker {
  send(command: any): Promise<any>;
}

let sharedLambdaClient: LambdaClient | null = null;
function getSharedLambdaClient(): LambdaClient {
  if (!sharedLambdaClient) {
    sharedLambdaClient = new LambdaClient({
      region: process.env.PROJECT_REGION || process.env.AWS_REGION || 'ap-southeast-2',
    });
  }
  return sharedLambdaClient;
}

export class McpClient {
  private scopedToken: string;
  private docClient?: DynamoDBDocumentClient;
  private tableName: string;
  private decisionsTableName: string;
  private remoteMcpUrl?: string;
  private mcpLambdaFunctionName?: string;
  private lambdaClient?: McpLambdaInvoker;
  private toolCallHistory: McpToolCallLog[] = [];

  constructor(options: {
    scopedToken: string;
    docClient?: DynamoDBDocumentClient;
    tableName?: string;
    decisionsTableName?: string;
    remoteMcpUrl?: string;
    mcpLambdaFunctionName?: string;
    lambdaClient?: McpLambdaInvoker;
  }) {
    this.scopedToken = options.scopedToken;
    this.docClient = options.docClient;
    this.tableName = options.tableName || process.env.TABLE_NAME || 'AirSafe-Readings-dev';
    this.decisionsTableName = options.decisionsTableName || process.env.DECISIONS_TABLE_NAME || 'AirSafe-Decisions-dev';
    const configuredUrl = options.remoteMcpUrl ?? process.env.MCP_SERVER_URL ?? '';
    this.remoteMcpUrl = configuredUrl.trim() !== '' ? configuredUrl.trim() : undefined;
    const configuredLambda = options.mcpLambdaFunctionName ?? process.env.MCP_LAMBDA_FUNCTION_NAME ?? '';
    this.mcpLambdaFunctionName = configuredLambda.trim() !== '' ? configuredLambda.trim() : undefined;
    this.lambdaClient = options.lambdaClient;
  }

  private extractTokenContext(): { schoolId: string; role: string } {
    try {
      const parts = this.scopedToken.split('.');
      if (parts.length === 3) {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        return {
          schoolId: payload.school_id || 'school-dhaka-001',
          role: payload.role || 'TEACHER',
        };
      }
    } catch {
      // Fallback
    }
    return { schoolId: 'school-dhaka-001', role: 'TEACHER' };
  }

  private async invokeRemoteJsonRpc(method: 'tools/list' | 'tools/call', params?: Record<string, any>): Promise<any> {
    const tStart = Date.now();
    const rpcId = this.toolCallHistory.length + 1;
    const rpcPayload = {
      jsonrpc: '2.0',
      id: rpcId,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    if (this.remoteMcpUrl) {
      const res = await fetch(this.remoteMcpUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.scopedToken}`,
        },
        body: JSON.stringify(rpcPayload),
      });
      const durationMs = Date.now() - tStart;
      console.info(JSON.stringify({
        event: 'CHAT_REMOTE_MCP_CALL',
        transport: 'http',
        target: this.remoteMcpUrl,
        method,
        tool: params?.name,
        statusCode: res.status,
        durationMs,
      }));
      if (!res.ok) {
        throw new Error(`Remote MCP HTTP ${res.status}`);
      }
      const rpcJson: any = await res.json();
      if (rpcJson?.error) {
        throw new Error(rpcJson.error.message || 'Remote MCP JSON-RPC error');
      }
      return rpcJson;
    }

    if (this.mcpLambdaFunctionName) {
      const client = this.lambdaClient || getSharedLambdaClient();
      const invokeEvent = {
        httpMethod: 'POST',
        path: '/mcp',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.scopedToken}`,
        },
        body: JSON.stringify(rpcPayload),
      };
      const lambdaRes = await client.send(
        new InvokeCommand({
          FunctionName: this.mcpLambdaFunctionName,
          InvocationType: 'RequestResponse',
          Payload: Buffer.from(JSON.stringify(invokeEvent), 'utf8'),
        })
      );
      const durationMs = Date.now() - tStart;
      if (lambdaRes?.FunctionError) {
        throw new Error(`Remote MCP Lambda error: ${lambdaRes.FunctionError}`);
      }
      const rawPayload = lambdaRes?.Payload
        ? Buffer.from(lambdaRes.Payload).toString('utf8')
        : '{}';
      const apigwRes = JSON.parse(rawPayload || '{}');
      const statusCode = Number(apigwRes?.statusCode ?? 200);
      const rpcJson = typeof apigwRes?.body === 'string'
        ? JSON.parse(apigwRes.body || '{}')
        : (apigwRes?.body || apigwRes);

      console.info(JSON.stringify({
        event: 'CHAT_REMOTE_MCP_CALL',
        transport: 'lambda',
        target: this.mcpLambdaFunctionName,
        method,
        tool: params?.name,
        statusCode,
        durationMs,
      }));

      if (statusCode >= 400 || rpcJson?.error) {
        throw new Error(rpcJson?.error?.message || `Remote MCP Lambda HTTP ${statusCode}`);
      }
      return rpcJson;
    }

    throw new Error('Remote MCP transport is not configured');
  }

  public async listTools(): Promise<McpToolDefinition[]> {
    if (this.remoteMcpUrl || this.mcpLambdaFunctionName) {
      try {
        const data = await this.invokeRemoteJsonRpc('tools/list');
        if (Array.isArray(data?.result?.tools) && data.result.tools.length > 0) {
          return data.result.tools;
        }
      } catch (err: any) {
        console.warn(`[Remote MCP tools/list fallback]: ${err?.message || err}`);
      }
    }

    return DEFAULT_MCP_TOOL_DEFINITIONS;
  }

  public async getBedrockToolConfig(): Promise<{ tools: BedrockToolDefinition[] }> {
    const mcpTools = await this.listTools();
    const tools: BedrockToolDefinition[] = mcpTools.map((tool) => ({
      toolSpec: {
        name: tool.name,
        description: tool.description,
        inputSchema: {
          json: {
            type: 'object',
            properties: tool.inputSchema.properties,
            required: tool.inputSchema.required || [],
          },
        },
      },
    }));
    return { tools };
  }

  public async callTool(name: string, inputArgs: Record<string, any> = {}): Promise<any> {
    if (this.toolCallHistory.length >= MAX_MCP_TOOL_CALLS) {
      throw new Error(`Maximum ${MAX_MCP_TOOL_CALLS} MCP tool calls per response exceeded`);
    }

    const startTime = Date.now();
    const ctx = this.extractTokenContext();
    const callId = `call_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    try {
      let result: any;

      if (this.remoteMcpUrl || this.mcpLambdaFunctionName) {
        const remoteToolName =
          name === 'get_sensor_sites'
            ? 'get_sensor_readings'
            : name === 'get_school_guidelines'
              ? 'get_outdoor_policy'
              : name;
        const rpcJson = await this.invokeRemoteJsonRpc('tools/call', {
          name: remoteToolName,
          arguments: inputArgs,
        });
        const rawText = rpcJson?.result?.content?.[0]?.text;
        result = rawText ? JSON.parse(rawText) : rpcJson?.result;
      } else if (name === 'get_school_decision') {
        result = await this.executeGetSchoolDecision(ctx.schoolId, inputArgs);
      } else if (name === 'get_sensor_readings' || name === 'get_sensor_sites') {
        result = await this.executeGetSensorReadings(ctx.schoolId, inputArgs.location_type);
      } else if (name === 'get_outdoor_policy' || name === 'get_school_guidelines') {
        result = this.executeGetOutdoorPolicy(inputArgs.section);
      } else {
        throw new Error(`Unknown MCP tool: ${name}`);
      }

      const durationMs = Date.now() - startTime;
      this.toolCallHistory.push({
        id: callId,
        name,
        input: inputArgs,
        durationMs,
        status: 'success',
        result,
      });
      return result;
    } catch (err: any) {
      const durationMs = Date.now() - startTime;
      this.toolCallHistory.push({
        id: callId,
        name,
        input: inputArgs,
        durationMs,
        status: 'error',
        result: { error: err.message },
      });
      throw err;
    }
  }

  public getToolCallHistory(): McpToolCallLog[] {
    return [...this.toolCallHistory];
  }

  public getToolCallCount(): number {
    return this.toolCallHistory.length;
  }

  private async executeGetSchoolDecision(schoolId: string, inputArgs: Record<string, any> = {}): Promise<any> {
    if (this.docClient) {
      try {
        const res = await this.docClient.send(
          new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: 'school_id = :sid',
            ExpressionAttributeValues: { ':sid': schoolId },
            ScanIndexForward: false,
            Limit: 5,
          })
        );
        const item = (res.Items || []).find((i: any) => i && i.readings);
        if (item && item.readings) {
          // Fetch current routine, scheduled activities, and teacher respiratory notes cleanly (P2-01)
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
            const validDecItems = decItems.filter(
              (d: any) => typeof d?.activity_id === 'string' && !d.readings
            );
            currentRoutine = validDecItems.find((d: any) => d.activity_id === 'ROUTINE#current') || null;
            scheduledActivities = validDecItems.filter((d: any) =>
              String(d.activity_id).startsWith('ACTIVITY#')
            );
            hasRespiratoryCondition = validDecItems.some(
              (d: any) => String(d.activity_id).startsWith('NOTE#') && Boolean(d.has_respiratory_condition)
            );
          } catch {
            // Optional decisions metadata fallback when docClient only mocks readings table
          }

          const activityMatch = resolveRequestedActivityMatch({
            requestedActivityName: inputArgs?.activity_name ?? inputArgs?.activity,
            requestedIntensity: inputArgs?.intensity,
            activities: scheduledActivities,
            currentRoutine,
          });

          const activePolicy = S3VectorStore.getInstance().getActivePolicyCitation();
          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          const rawTs = item.observed_at || (item.timestamp && !String(item.timestamp).startsWith('LATEST#') ? item.timestamp : null);
          const parsedTs = rawTs ? Date.parse(rawTs) : NaN;
          const ageMinutes = Number.isFinite(parsedTs) ? Math.max(0, Math.floor((nowMs - parsedTs) / 60000)) : null;
          const ageSeconds = Number.isFinite(parsedTs) ? Math.max(0, Math.floor((nowMs - parsedTs) / 1000)) : null;
          const isStale = Boolean(item.evaluation?.isStale) || ageMinutes === null || ageMinutes > 90;
          const isModeled = Boolean(item.is_modeled);

          const aqiQuality = resolveAqiReadingQuality({
            pm25: item.readings?.pm25_ugm3 ?? item.readings?.pm25,
            aqi: item.readings?.aqi,
            observedAt: rawTs,
            isExplicitlyStale: isStale,
            rawSource: item.readings?.source || item.source,
          });
          const rawHeat = item.readings?.heat_index_c ?? item.readings?.temperature_c;
          const validHeat =
            typeof rawHeat === 'number' && Number.isFinite(rawHeat) && rawHeat >= -20 && rawHeat <= 70 ? rawHeat : null;

          if (aqiQuality.aqi === null || validHeat === null) {
            return {
              available: false,
              school_id: schoolId,
              decision: 'UNKNOWN',
              status: 'UNKNOWN',
              matched_activity: activityMatch.matchedActivityNameEn || activityMatch.matchedActivityNameBn || null,
              evaluated_intensity: activityMatch.matchedIntensity,
              activity_match_source: activityMatch.matchedBy,
              heat_index_c: validHeat,
              aqi: null,
              pm25_ugm3: null,
              aqi_data_status: aqiQuality.status,
              primary_reason: 'Air quality or thermal telemetry is unavailable or invalid (fail-closed to UNKNOWN).',
              reason_codes: ['DATA_UNAVAILABLE', ...(aqiQuality.reasonCode ? [aqiQuality.reasonCode] : [])],
              requires_shade: true,
              is_stale: true,
              is_modeled: isModeled,
              observed_at: rawTs || null,
            };
          }

          const effectiveIsStale = isStale || aqiQuality.isStale;
          const evaluated = evaluatePolicy(
            aqiQuality.aqi,
            validHeat,
            activityMatch.matchedIntensity,
            isModeled,
            effectiveIsStale,
            hasRespiratoryCondition
          );

          return {
            available: true,
            school_id: schoolId,
            decision: evaluated.decision,
            matched_activity: activityMatch.matchedActivityNameEn || activityMatch.matchedActivityNameBn || null,
            matched_activity_bn: activityMatch.matchedActivityNameBn,
            matched_activity_en: activityMatch.matchedActivityNameEn,
            evaluated_intensity: activityMatch.matchedIntensity,
            activity_match_source: activityMatch.matchedBy,
            heat_index_c: validHeat,
            temperature_c: item.readings?.temperature_c ?? null,
            relative_humidity_pct: item.readings?.relative_humidity_pct ?? item.readings?.humidity ?? null,
            pm25_ugm3: item.readings?.pm25_ugm3 ?? item.readings?.pm25 ?? null,
            aqi: aqiQuality.aqi,
            aqi_data_status: aqiQuality.status,
            primary_reason: sanitizeRawDecisionCodesInText(evaluated.reasons?.[0] || 'Evaluated against active policy thresholds', false),
            reason_codes: [
              ...(evaluated.reasonCodes || []),
              ...(aqiQuality.reasonCode ? [aqiQuality.reasonCode] : []),
            ],
            requires_shade: evaluated.requiresShade,
            max_duration_minutes: evaluated.maxDurationMinutes ?? null,
            is_stale: effectiveIsStale,
            is_modeled: isModeled,
            data_source: item.readings?.data_source || (isModeled ? 'Modeled Weather Feed' : 'Local Ground Sensor on School Field (Measured)'),
            policy_version: activePolicy.version,
            observed_at: rawTs || null,
            current_time_utc: nowIso,
            data_age_minutes: ageMinutes,
            data_age_seconds: ageSeconds,
            data_age_summary:
              ageMinutes === null
                ? 'Reading timestamp unavailable (treated as STALE)'
                : ageMinutes === 0
                  ? `Updated ${ageSeconds} seconds ago (less than 1 minute ago, fresh)`
                  : `Updated ${ageMinutes} minutes ago (${isStale ? 'STALE > 90 minutes' : 'fresh'})`,
          };
        }
      } catch {
        // Fail-closed below
      }
    }

    return {
      available: false,
      school_id: schoolId,
      decision: 'UNKNOWN',
      message: `No real-time telemetry recorded for school "${schoolId}" (fail-closed).`,
      observed_at: null,
    };
  }

  private async executeGetSensorReadings(schoolId: string, locationType?: string): Promise<any> {
    const rawLoc = typeof locationType === 'string' ? locationType.trim() : '';
    const requestedLoc: SensorLocationType | null = normalizeSensorLocation(rawLoc);
    if (!requestedLoc) {
      return {
        available: false,
        school_id: schoolId,
        location_type: rawLoc ? rawLoc.toUpperCase() : null,
        requested_location: rawLoc || null,
        sensor_id: null,
        readings: null,
        is_online: false,
        message: rawLoc
          ? `Unsupported or unknown sensor location "${rawLoc}". Telemetry from other campus locations cannot be substituted.`
          : 'Requested sensor location (location_type: FIELD, COURTYARD, or CLASSROOM) is required. Telemetry from an unspecified location cannot be substituted.',
        observed_at: null,
      };
    }

    const locationLabels: Record<SensorLocationType, string> = {
      FIELD: 'Local Ground Sensor on School Field (Measured)',
      COURTYARD: 'Local Ground Sensor in School Courtyard (Measured)',
      CLASSROOM: 'Indoor Classroom Sensor (Measured)',
      ROOFTOP: 'Rooftop Weather Station Sensor (Measured)',
    };

    if (this.docClient) {
      try {
        const res = await this.docClient.send(
          new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: 'school_id = :sid',
            ExpressionAttributeValues: { ':sid': schoolId },
            ScanIndexForward: false,
            Limit: 50,
          })
        );
        const candidates = (res.Items || []).filter((i: any) => {
          if (!i || !i.readings || typeof i.readings !== 'object') return false;
          if (i.is_heartbeat || i.heartbeat || i.is_seed || i.is_seed_data || i.seed) return false;
          const tsKey = String(i.timestamp || '');
          if (tsKey.startsWith('HEARTBEAT#') || tsKey.startsWith('SEED#')) return false;
          return inferSensorLocation(i) === requestedLoc;
        });

        // Prefer LATEST# snapshot for the requested location or newest observed_at
        candidates.sort((a: any, b: any) => {
          const aLatest = String(a.timestamp || '').startsWith('LATEST#') ? 1 : 0;
          const bLatest = String(b.timestamp || '').startsWith('LATEST#') ? 1 : 0;
          if (aLatest !== bLatest) return bLatest - aLatest;
          const aTs = Date.parse(a.observed_at || a.timestamp || '') || 0;
          const bTs = Date.parse(b.observed_at || b.timestamp || '') || 0;
          return bTs - aTs;
        });

        const item = candidates[0];
        if (item && item.readings) {
          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          const rawTs = item.observed_at || (item.timestamp && !String(item.timestamp).startsWith('LATEST#') ? item.timestamp : null);
          const parsedTs = rawTs ? Date.parse(rawTs) : NaN;
          const ageMinutes = Number.isFinite(parsedTs) ? Math.max(0, Math.floor((nowMs - parsedTs) / 60000)) : null;
          const ageSeconds = Number.isFinite(parsedTs) ? Math.max(0, Math.floor((nowMs - parsedTs) / 1000)) : null;
          const isStale = Boolean(item.evaluation?.isStale) || ageMinutes === null || ageMinutes > 90;
          const isModeled = Boolean(item.is_modeled);
          const aqiQuality = resolveAqiReadingQuality({
            pm25: item.readings.pm25_ugm3 ?? item.readings.pm25,
            aqi: item.readings.aqi,
            observedAt: rawTs,
            isExplicitlyStale: isStale,
            rawSource: item.readings.source || item.source,
            referenceTimeMs: nowMs,
          });

          return {
            available: true,
            school_id: schoolId,
            location_type: requestedLoc,
            requested_location: requestedLoc,
            readings: {
              temperature_c: item.readings.temperature_c ?? null,
              relative_humidity_pct: item.readings.relative_humidity_pct ?? item.readings.humidity ?? null,
              humidity_pct: item.readings.relative_humidity_pct ?? item.readings.humidity ?? null,
              heat_index_c: item.readings.heat_index_c ?? null,
              pm25_ugm3: aqiQuality.pm25,
              aqi: aqiQuality.aqi,
            },
            aqi_data_status: aqiQuality.status,
            sensor_id: item.sensor_id || `${schoolId}-${requestedLoc.toLowerCase()}-01`,
            is_online: !isStale && !aqiQuality.isStale,
            is_modeled: isModeled,
            is_stale: isStale || aqiQuality.isStale,
            data_source: item.readings.data_source || (isModeled ? 'Modeled Weather Feed' : locationLabels[requestedLoc]),
            observed_at: rawTs || null,
            current_time_utc: nowIso,
            data_age_minutes: ageMinutes,
            data_age_seconds: ageSeconds,
            data_age_summary:
              ageMinutes === null
                ? 'Reading timestamp unavailable (treated as STALE)'
                : ageMinutes === 0
                  ? `Updated ${ageSeconds} seconds ago (less than 1 minute ago, fresh)`
                  : `Updated ${ageMinutes} minutes ago (${isStale ? 'STALE > 90 minutes' : 'fresh'})`,
          };
        }
      } catch {
        // Fail-closed below
      }
    }

    return {
      available: false,
      school_id: schoolId,
      location_type: requestedLoc,
      requested_location: requestedLoc,
      sensor_id: `${schoolId}-${requestedLoc.toLowerCase()}-01`,
      readings: null,
      is_online: false,
      message: `No live sensor reading available for requested location "${requestedLoc}". Telemetry from other campus locations cannot be substituted.`,
      observed_at: null,
    };
  }

  private executeGetOutdoorPolicy(section?: string): any {
    const activePolicy = S3VectorStore.getInstance().getActivePolicyCitation();
    const activeVersion = activePolicy?.version || policyConfig.version || 'v1.2';
    const activeDocId = activePolicy?.doc_id || `airsafe-policy-${activeVersion}`;
    const sectionKey = String(section || '').toUpperCase().trim();
    const sectionClause =
      sectionKey.includes('HEAT') || sectionKey.includes('SHADE')
        ? { section: 'Section B', clause: 'Clause B.1–B.4', suffix: 'Section B, Clause B.1–B.4 (Heat Index, Shade & Hydration)' }
        : sectionKey.includes('DATA') || sectionKey.includes('STALE') || sectionKey.includes('C')
        ? { section: 'Section C', clause: 'Clause C.1–C.3', suffix: 'Section C, Clause C.1–C.3 (Data Quality & Telemetry Governance)' }
        : sectionKey.includes('ASTHMA') || sectionKey.includes('RESPIRATORY') || sectionKey.includes('D-1')
        ? { section: 'Section D-1', clause: 'Clause D.1', suffix: 'Section D-1, Clause D.1 (Sensitive Groups & Respiratory Protection)' }
        : sectionKey.includes('OVERRIDE') || sectionKey.includes('D-2')
        ? { section: 'Section D-2', clause: 'Clause D.2', suffix: 'Section D-2, Clause D.2 (Coordinator Override Governance)' }
        : { section: 'Section A', clause: 'Clause A.1–A.5', suffix: 'Section A, Clause A.1–A.5 (AQI Thresholds & Activity Limits)' };
    const citationId =
      activePolicy?.citation_id && (!sectionKey || activePolicy.citation_id.includes(activeVersion))
        ? sectionKey
          ? `Model School Outdoor Activity Policy ${activeVersion}, ${sectionClause.suffix}`
          : activePolicy.citation_id
        : `Model School Outdoor Activity Policy ${activeVersion}, ${sectionClause.suffix}`;
    return {
      policy_name: activePolicy?.title || policyConfig.name || 'Model School Outdoor Activity Policy',
      policy_version: activeVersion,
      doc_id: activeDocId,
      citation_id: citationId,
      policy_section: sectionClause.section,
      policy_clause: sectionClause.clause,
      requested_section: section || 'ALL',
      clauses: {
        'Section A, Clause A.1': 'AQI 0–50: Safe outdoor clearance for all activity intensities.',
        'Section A, Clause A.2': 'AQI 51–100: Light/moderate proceed normally; vigorous requires precautions (step up 1 tier if asthma sensitive).',
        'Section A, Clause A.3': 'AQI 101–150: Vigorous outdoor activity capped at 30 minutes with mandatory shade & hydration; light/moderate proceed with precautions.',
        'Section A, Clause A.4': 'AQI 151–200: Vigorous/PE must Move Indoors (0 minutes outdoors); light/moderate capped at 15 minutes with shade.',
        'Section A, Clause A.5': 'AQI 201+: Very Unhealthy/Hazardous — Move Indoors (0 minutes outdoors) for all activities.',
        'Section B, Clause B.1': 'Heat Index < 32.0°C: <27°C normal; 27.0–31.9°C requires hydration and monitoring for moderate/vigorous.',
        'Section B, Clause B.2': 'Heat Index 32.0–38.9°C: Mandatory shade & 15-min hydration breaks; moderate/vigorous capped at 30 minutes.',
        'Section B, Clause B.3': 'Heat Index 39.0–50.9°C: Moderate/vigorous Move Indoors (0 mins); light max 15 mins in shade (>=41°C moves all indoors).',
        'Section B, Clause B.4': 'Heat Index >= 51.0°C: Extreme danger — Move Indoors (0 minutes outdoors) for all classes.',
        'Section C, Clause C.1': 'Stale Data (>90 minutes old): Full PROCEED forbidden; capped at Proceed with Precautions until fresh sensor arrives.',
        'Section C, Clause C.2': 'Modeled-Only Telemetry: Without live local sensor, full PROCEED forbidden; capped at Proceed with Precautions.',
        'Section C, Clause C.3': 'Missing Telemetry Fail-Closed: Without verified or modeled telemetry, status fails closed to UNKNOWN.',
        'Section D-1, Clause D.1': 'Asthma/Respiratory Protection: Step up 1 stricter tier, mandatory shade, hydration, and reliever inhaler readiness.',
        'Section D-2, Clause D.2': 'Coordinator Override Governance: Only Coordinators may submit audited overrides with written justification; safety floors cannot be relaxed.',
      },
      aqi_101_150_vigorous_rule: 'At AQI 101-150 (e.g., AQI 120), vigorous outdoor activity is restricted to a maximum of 30 minutes (৩০ মিনিট) with mandatory shade and hydration breaks.',
      aqi_thresholds: {
        '0_50_good': 'Safe for normal outdoor activity across all intensities.',
        '51_100_moderate': 'Light/Moderate: normal outdoor activity; Vigorous (running, football): Proceed with Precautions (monitor sensitive students, water breaks). If asthma/respiratory sensitive students are present (e.g. AQI 85), tighten by 1 tier to Modified Activity (max 30 mins, shade/hydration breaks, keep inhaler accessible).',
        '101_150_unhealthy_for_sensitive_groups': 'Light/Moderate: Proceed with Precautions (reduce prolonged exertion, monitor sensitive students); Vigorous: Modified Activity, strictly capped at 30 minutes (৩০ মিনিট) with mandatory shade and 15-minute hydration breaks.',
        '150_vs_151_boundary': 'At exactly AQI 150, vigorous exercise is allowed under Modified Activity up to 30 minutes (৩০ মিনিট) with shade and hydration breaks. At AQI 151 (151-200 band), vigorous outdoor exercise must Move Indoors (0 minutes outdoors), and light/moderate activity is capped at 15 minutes.',
        '201_plus_very_unhealthy': 'Move Indoors (0 minutes outdoors) for all outdoor activities and sports.',
      },
      heat_index_thresholds: {
        'under_27C': 'Safe for normal outdoor activity; shade optional.',
        '27_to_31.9C': 'Light: normal outdoor activity; Moderate/Vigorous: Proceed with Precautions and hydration.',
        '32_to_38.9C_including_35C': 'Mandatory shade (requiresShade = true) and 15-minute water/hydration breaks for ALL outdoor classes. Light activity (e.g., walking class at 35°C): Proceed with Precautions in mandatory shade. Moderate/Vigorous activity (e.g., at 35°C or 38.9°C): Modified Activity capped at 30 minutes (৩০ মিনিট) in shade with 15-minute hydration breaks.',
        '38.9C_vs_39.0C_boundary': 'At 38.9°C, moderate/vigorous activity is Modified Activity (capped at 30 minutes in shade). Reaching 39.0°C (39.0–50.9°C band) triggers Move Indoors (0 minutes outdoors) for all moderate and vigorous activities (including PE and football), while light activity is capped at 15 minutes in shade (and >= 41°C requires Move Indoors for all activities).',
        '51C_plus_extreme': 'Move Indoors immediately (0 minutes outdoors) under all circumstances.',
      },
      data_quality_and_governance: {
        stale_data_over_90m: 'If sensor telemetry is older than 90 minutes (e.g., 95 minutes old), full clearance is forbidden; the decision is capped at Proceed with Precautions until fresh ground sensor readings arrive.',
        modeled_data_only: 'When only modeled weather/AQI data is available (no local ground sensor), full clearance is forbidden; the decision is capped at Proceed with Precautions.',
        multi_hazard_conflict_rule: 'When AQI and Heat Index conflict (e.g., AQI 50 Good vs Heat Index 41°C Dangerous, or 15-min heat limit vs 30-min AQI limit), the STRICTEST safety rule always wins (Move Indoors at 41°C; 15 minutes max when 15m vs 30m).',
        override_governance: 'Teachers CANNOT override or cancel a Move Indoors decision on their own. Only a Coordinator can submit an override, a mandatory written justification note is required, and no override can ever relax a deterministic safety floor.',
        three_core_principles: '1. Deterministic Safety Floor & Stricter-Wins Monotonicity (AI/overrides can only tighten, never relax safety limits under US EPA AQI & NOAA Heat Index bands). 2. Verified Ground-Truth & Fail-Closed Data Governance (stale >90m or modeled-only data caps clearance at Proceed with Precautions; missing data fails closed). 3. Vulnerable Student Protection & Role-Gated Accountability (automatic 1-tier step-up for asthma/respiratory students, mandatory shade/hydration intervals, and Coordinator-only audited overrides with mandatory justification).',
      },
      summary:
        'Four-tier safety decision matrix (PROCEED, PROCEED_WITH_PRECAUTIONS, MODIFY, MOVE_INDOORS). Hard monotonicity safety floor enforced under US EPA AQI and NOAA Heat Index bands.',
      citation_excerpt:
        activePolicy?.citation_excerpt ||
        'Decisions strictly bound by active Policy safety floors; AI assistant can only explain or tighten limits, never relax them.',
    };
  }
}