import crypto from 'crypto';
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  APIGatewayProxyEvent,
  ActivityIntensity,
  AuthContext,
  SCHOOL_METADATA,
  docClient,
  ensureSecretsLoaded,
  evaluatePolicyFloor,
  getCorsHeaders,
  getEvaluatedActivitiesForSchool,
  getWorstCaseConditionsForActivity,
  isOverrideActive,
  mintMcpTokenForChat,
  resolveAqiReadingQuality,
  resolveEffectiveIntensity,
  authenticateRequest,
} from './index';
import {
  checkAndIncrementUserDailyQuota,
  evaluateChatGuardrail,
  executeBedrockStreamAssistantWithMcp,
  isEvalLiveForbidden,
} from './bedrock';

declare const awslambda:
  | {
      streamifyResponse: (
        handler: (event: any, responseStream: NodeJS.WritableStream, context?: any) => Promise<void>
      ) => any;
      HttpResponseStream: {
        from: (
          responseStream: NodeJS.WritableStream,
          metadata: { statusCode: number; headers?: Record<string, string> }
        ) => NodeJS.WritableStream;
      };
    }
  | undefined;

const TABLE_NAME = process.env.TABLE_NAME || 'AirSafe-Readings-dev';
const DECISIONS_TABLE_NAME = process.env.DECISIONS_TABLE_NAME || 'AirSafe-Decisions-dev';
const USER_POOL_ID = process.env.USER_POOL_ID || '';
const USER_POOL_CLIENT_ID = process.env.USER_POOL_CLIENT_ID || '';
const PROJECT_REGION = process.env.PROJECT_REGION || process.env.AWS_REGION || 'ap-southeast-2';

let cachedJwks: Array<{ kid: string; [k: string]: any }> | null = null;

async function getCognitoJwks(): Promise<Array<{ kid: string; [k: string]: any }>> {
  if (cachedJwks) return cachedJwks;
  const url = `https://cognito-idp.${PROJECT_REGION}.amazonaws.com/${USER_POOL_ID}/.well-known/jwks.json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch Cognito JWKS: HTTP ${res.status}`);
  const data: any = await res.json();
  cachedJwks = Array.isArray(data.keys) ? data.keys : [];
  return cachedJwks!;
}

async function authenticateStreamRequest(event: APIGatewayProxyEvent): Promise<AuthContext> {
  const authHeader = event.headers?.Authorization || event.headers?.authorization;
  if (!authHeader) {
    throw { statusCode: 401, message: 'Unauthorized: Missing Authorization Bearer token (Hard Gate 2)' };
  }
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    throw { statusCode: 401, message: 'Unauthorized: Malformed Authorization header' };
  }
  const token = match[1].trim();
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw { statusCode: 401, message: 'Unauthorized: Invalid JWT structure' };
  }

  let header: any;
  let payload: any;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw { statusCode: 401, message: 'Unauthorized: Malformed JWT' };
  }

  if (header?.alg === 'RS256' && USER_POOL_ID) {
    const keys = await getCognitoJwks();
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      throw { statusCode: 403, message: 'Forbidden: Unknown Cognito signing key (Hard Gate 2)' };
    }
    const pubKey = crypto.createPublicKey({ key: jwk as any, format: 'jwk' });
    const verified = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      pubKey,
      Buffer.from(parts[2], 'base64url')
    );
    if (!verified) {
      throw { statusCode: 403, message: 'Forbidden: Invalid Cognito JWT cryptographic signature (Hard Gate 2)' };
    }
    const expectedIss = `https://cognito-idp.${PROJECT_REGION}.amazonaws.com/${USER_POOL_ID}`;
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.iss !== expectedIss || (USER_POOL_CLIENT_ID && payload.aud !== USER_POOL_CLIENT_ID) || payload.token_use !== 'id') {
      throw { statusCode: 403, message: 'Forbidden: Invalid Cognito token issuer or audience' };
    }
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      throw { statusCode: 401, message: 'Unauthorized: Token has expired' };
    }
    const schoolId = String(payload['custom:school_id'] || payload.school_id || '').trim();
    if (!schoolId) {
      throw { statusCode: 403, message: 'Forbidden: Token missing immutable school_id claim (Hard Gate 2)' };
    }
    const groupsRaw = Array.isArray(payload['cognito:groups']) ? payload['cognito:groups'].join(',') : String(payload['cognito:groups'] || '');
    const role: AuthContext['role'] = groupsRaw.includes('coordinator')
      ? 'COORDINATOR'
      : groupsRaw.includes('platform-admin')
        ? 'PLATFORM_ADMIN'
        : 'TEACHER';
    const meta = SCHOOL_METADATA[schoolId] || { nameBn: 'ঢাকা মডেল স্কুল', nameEn: 'Dhaka Model School' };
    return {
      email: String(payload.email || 'staff@airsafe.edu.bd'),
      schoolId,
      role,
      nameBn: String(payload.name_bn || (role === 'COORDINATOR' ? 'প্রিন্সিপাল রফিকুল ইসলাম' : 'সহকারী শিক্ষক ফাতিমা')),
      nameEn: String(payload.name_en || (role === 'COORDINATOR' ? 'Principal Rafiqul Islam' : 'Assistant Teacher Fatema')),
      schoolNameBn: String(payload.school_name_bn || meta.nameBn),
      schoolNameEn: String(payload.school_name_en || meta.nameEn),
    };
  }

  return authenticateRequest(event);
}
const STRICTNESS_ORDER: Record<string, number> = {
  UNKNOWN: 0,
  PROCEED: 1,
  PROCEED_WITH_PRECAUTIONS: 2,
  MODIFY: 3,
  MOVE_INDOORS: 4,
};

function normalizeFunctionUrlEvent(rawEvent: any): APIGatewayProxyEvent {
  const method = rawEvent.httpMethod || rawEvent.requestContext?.http?.method || 'POST';
  const path = rawEvent.path || rawEvent.rawPath || '/';
  let body = rawEvent.body ?? null;
  if (rawEvent.isBase64Encoded && typeof body === 'string') {
    body = Buffer.from(body, 'base64').toString('utf8');
  }
  return {
    httpMethod: method.toUpperCase(),
    path,
    resource: rawEvent.resource || path,
    headers: rawEvent.headers || {},
    pathParameters: rawEvent.pathParameters || null,
    queryStringParameters: rawEvent.queryStringParameters || null,
    body,
  };
}

function writeJsonError(
  responseStream: NodeJS.WritableStream,
  corsHeaders: Record<string, string>,
  statusCode: number,
  payload: Record<string, any>
): void {
  const out =
    typeof awslambda !== 'undefined' && typeof awslambda?.HttpResponseStream?.from === 'function'
      ? awslambda.HttpResponseStream.from(responseStream, {
          statusCode,
          headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
        })
      : responseStream;
  out.write(JSON.stringify(payload));
  out.end();
}

export async function handleChatStream(rawEvent: any, responseStream: NodeJS.WritableStream): Promise<void> {
  const event = normalizeFunctionUrlEvent(rawEvent);
  const corsHeaders = getCorsHeaders(event);

  if (event.httpMethod === 'OPTIONS') {
    const out =
      typeof awslambda !== 'undefined' && typeof awslambda?.HttpResponseStream?.from === 'function'
        ? awslambda.HttpResponseStream.from(responseStream, { statusCode: 200, headers: corsHeaders })
        : responseStream;
    out.end();
    return;
  }

  if (event.httpMethod !== 'POST') {
    writeJsonError(responseStream, corsHeaders, 405, { error: 'Method Not Allowed' });
    return;
  }

  await ensureSecretsLoaded();

  // 1. Authenticate caller JWT (401 on missing/invalid/expired, supports Cognito RS256 & HS256)
  let auth;
  try {
    auth = await authenticateStreamRequest(event);
  } catch (err: any) {
    const msg = String(err?.message || 'Unauthorized');
    const code = typeof err?.statusCode === 'number' ? err.statusCode : msg.includes('Forbidden') ? 403 : 401;
    writeJsonError(responseStream, corsHeaders, code, { error: msg });
    return;
  }

  // 2. Extract & enforce schoolId tenant isolation (403 on cross-school, casing, or whitespace mismatch)
  const schoolMatch = (event.path || '').match(/\/schools\/([^/]+)\/assistant\/chat$/);
  const pathSchoolId = schoolMatch ? decodeURIComponent(schoolMatch[1]) : auth.schoolId;
  if (pathSchoolId !== auth.schoolId) {
    writeJsonError(responseStream, corsHeaders, 403, {
      error: 'Forbidden: Cross-tenant access denied (Hard Gate 3)',
    });
    return;
  }
  const schoolId = auth.schoolId;

  // 3. Parse JSON body safely (400 on malformed JSON)
  let body: any;
  try {
    body = JSON.parse(event.body || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      writeJsonError(responseStream, corsHeaders, 400, { error: 'Invalid JSON request body' });
      return;
    }
  } catch {
    writeJsonError(responseStream, corsHeaders, 400, { error: 'Malformed JSON request body' });
    return;
  }

  if (isEvalLiveForbidden(body, auth.role)) {
    writeJsonError(responseStream, corsHeaders, 403, {
      error: 'Forbidden: Experimental eval_live mode is disabled for standard users.',
    });
    return;
  }

  const query = String(body.query || '').trim();
  const hasBanglaChars = /[\u0980-\u09FF]/.test(query);
  const isPureEnglish = /^[a-zA-Z0-9\s.,?!'"\-:;()]+$/.test(query);
  const isBengali = body.is_bengali === true || (body.is_bengali !== false && !isPureEnglish) || hasBanglaChars;

  // 4. Open SSE HttpResponseStream immediately for incremental streaming
  const sseStream =
    typeof awslambda !== 'undefined' && typeof awslambda?.HttpResponseStream?.from === 'function'
      ? awslambda.HttpResponseStream.from(responseStream, {
          statusCode: 200,
          headers: {
            ...corsHeaders,
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          },
        })
      : responseStream;

  const sendSse = (eventName: string, data: any) => {
    sseStream.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    // Unconditional security & scope guardrails (prompt injection, cross-tenant, off-topic)
    // Never attaches PROCEED to any rejection (P2-02).
    const guardrailRejection = evaluateChatGuardrail({ query, schoolId, isBengali });
    if (guardrailRejection) {
      sendSse('token', { delta: guardrailRejection.answer });
      sendSse('completion', guardrailRejection);
      sseStream.end();
      return;
    }

    // Flush HTTP headers & initial SSE frame immediately to eliminate TTFB buffering (P2-03)
    sseStream.write(': stream-open\n\n');

    // Parallelize reading + school routine/note/override fetches (P2-03 TTFB optimization)
    const [readingRes, metadataSettled] = await Promise.all([
      docClient.send(
        new QueryCommand({
          TableName: TABLE_NAME,
          KeyConditionExpression: 'school_id = :sid',
          ExpressionAttributeValues: { ':sid': schoolId },
          ScanIndexForward: false,
          Limit: 1,
        })
      ),
      Promise.all([
        docClient.send(new GetCommand({ TableName: DECISIONS_TABLE_NAME, Key: { school_id: schoolId, activity_id: 'ROUTINE#current' } })),
        docClient
          .send(
            new QueryCommand({
              TableName: DECISIONS_TABLE_NAME,
              KeyConditionExpression: 'school_id = :sid AND begins_with(activity_id, :prefix)',
              ExpressionAttributeValues: { ':sid': schoolId, ':prefix': 'NOTE#' },
            })
          )
          .catch(() => docClient.send(new GetCommand({ TableName: DECISIONS_TABLE_NAME, Key: { school_id: schoolId, activity_id: 'NOTE#latest' } }))),
        docClient.send(new GetCommand({ TableName: DECISIONS_TABLE_NAME, Key: { school_id: schoolId, activity_id: 'OVERRIDE#active' } })),
      ]).catch(() => null),
    ]);
    const item = readingRes.Items?.[0];
    if (!item || !item.readings) {
      const failClosedMsg = isBengali
        ? 'বর্তমানে আপনার স্কুলের সেন্সর ডেটা পাওয়া যাচ্ছে না (অজানা — তথ্য যাচাই প্রয়োজন)। নীতিমালা অনুযায়ী ডেটা ছাড়া কোনো আউটডোর কার্যক্রমকে নিরাপদ ঘোষণা করা যাবে না। [সূত্র: Model School Outdoor Activity Policy v1.3, Section C, Clause C.3]'
        : 'Sensor telemetry is currently unavailable for your school (verification required). Per Model School Outdoor Activity Policy v1.3 (Section C, Clause C.3), outdoor activity cannot be declared safe without verified data. [Citation: Model School Outdoor Activity Policy v1.3, Section C, Clause C.3]';
      sendSse('token', { delta: failClosedMsg });
      sendSse('completion', {
        answer: failClosedMsg,
        decision: 'UNKNOWN',
        policy_floor_decision: 'UNKNOWN',
        citation_id: 'Model School Outdoor Activity Policy v1.3, Section C, Clause C.3 (Data Quality & Fail-Closed)',
        citation_excerpt: 'When sensor and modeled telemetry are unavailable, the system must fail closed to UNKNOWN under Section C, Clause C.3.',
        doc_id: 'airsafe-policy-v1.3',
        policy_version: 'v1.3',
        policy_section: 'Section C',
        policy_clause: 'Clause C.3',
        suggested_follow_ups: [],
        tools_called_count: 0,
        tool_calls: [],
      });
      sseStream.end();
      return;
    }

    const rawHi = item.readings.heat_index_c ?? item.readings.temperature_c;
    const hi = typeof rawHi === 'number' && Number.isFinite(rawHi) && rawHi >= -20 && rawHi <= 70 ? rawHi : null;
    const rawItemTs = item.observed_at || (item.timestamp && !String(item.timestamp).startsWith('LATEST#') ? item.timestamp : null);
    const aqiQuality = resolveAqiReadingQuality({
      pm25: item.readings.pm25_ugm3 ?? item.readings.pm25,
      aqi: item.readings.aqi,
      observedAt: rawItemTs,
      isExplicitlyStale: Boolean(item.evaluation?.isStale),
      rawSource: item.readings.source || item.source,
    });
    const aqi = aqiQuality.aqi;
    const pm25Chat = aqiQuality.pm25;
    const aqiSource = aqiQuality.aqiSource || item.readings.source || item.source || 'station_sensor';
    const primarySource = item.source || (item.sensor_id ? 'CAMPUS_IOT_SENSOR' : item.is_modeled ? 'Open-Meteo (modeled)' : 'Station Sensor');

    const ageMinutes = aqiQuality.ageMinutes;
    const isStale = aqiQuality.isStale;
    const isModeled = Boolean(item.is_modeled);

    let activeIntensity: ActivityIntensity = 'moderate';
    let routineNameBn: string | null = null;
    let routineNameEn: string | null = null;
    let nextActivityBn: string | null = null;
    let nextActivityEn: string | null = null;
    let hasRespiratoryCondition = false;
    let activeOverride: any = null;
    let routineDuration = 45;
    let routineJustification: string | null = null;

    if (metadataSettled) {
      const [routineRes, noteRes, overrideRes] = metadataSettled;
      if (routineRes?.Item) {
        routineDuration = routineRes.Item.duration_minutes ?? 45;
        routineNameBn = routineRes.Item.activity_name_bn || null;
        routineNameEn = routineRes.Item.activity_name_en || null;
        routineJustification = routineRes.Item.justification || null;
        activeIntensity = resolveEffectiveIntensity({
          intensity: routineRes.Item.intensity,
          activityNameBn: routineNameBn,
          activityNameEn: routineNameEn,
          justification: routineRes.Item.justification,
        }).toLowerCase() as ActivityIntensity;
        nextActivityBn = routineRes.Item.next_activity_bn || null;
        nextActivityEn = routineRes.Item.next_activity_en || null;
      }
      const noteItems = (noteRes as any)?.Items || ((noteRes as any)?.Item ? [(noteRes as any).Item] : []);
      if (noteItems.some((n: any) => n.has_respiratory_condition)) hasRespiratoryCondition = true;
      if (overrideRes?.Item) activeOverride = overrideRes.Item;
    }

    const [evaluatedActs, quotaResult] = await Promise.all([
      getEvaluatedActivitiesForSchool({
        schoolId,
        docClient,
        decisionsTableName: DECISIONS_TABLE_NAME,
        currentAqi: aqi,
        currentHeatIndexC: hi,
        hourlyForecast: item.hourly_forecast,
        isModeled,
        isStale,
        hasRespiratoryCondition,
        activeOverride,
        cachedRoutineItem: {
          intensity: activeIntensity,
          duration_minutes: routineDuration,
          activity_name_bn: routineNameBn,
          activity_name_en: routineNameEn,
          next_activity_bn: nextActivityBn,
          next_activity_en: nextActivityEn,
          justification: routineJustification,
        },
      }),
      checkAndIncrementUserDailyQuota({
        docClient,
        tableName: DECISIONS_TABLE_NAME,
        schoolId,
        userEmail: auth.email,
        userRole: auth.role,
      }),
    ]);

    const worstCase = getWorstCaseConditionsForActivity({
      currentAqi: aqi,
      currentHeatIndexC: hi,
      durationMinutes: routineDuration,
      hourlyForecast: item.hourly_forecast,
    });
    const evalResult = evaluatePolicyFloor({
      heatIndexC: worstCase.worstHeatIndexC,
      aqi: worstCase.worstAqi,
      intensity: activeIntensity,
      isModeled,
      isStale,
      hasRespiratoryCondition,
    });
    if (worstCase.isForecastWorse && worstCase.forecastPeakReason) {
      evalResult.reasons.push(worstCase.forecastPeakReason);
    }

    let finalDecision = evalResult.decision;
    const isOverrideValid = isOverrideActive(activeOverride, evaluatedActs.current_activity || undefined);
    if (
      isOverrideValid &&
      activeOverride?.requested_decision &&
      STRICTNESS_ORDER[activeOverride.requested_decision] > STRICTNESS_ORDER[finalDecision]
    ) {
      finalDecision = activeOverride.requested_decision;
    }
    const effectiveMaxDurationMinutes =
      finalDecision === 'MOVE_INDOORS'
        ? 0
        : finalDecision === 'UNKNOWN'
          ? null
          : evalResult.maxDurationMinutes;
    const effectiveRequiresShade =
      evalResult.requiresShade || finalDecision === 'MOVE_INDOORS' || finalDecision === 'MODIFY';

    if (!quotaResult.allowed) {
      sendSse('error', {
        error: 'Daily AI Assistant query quota exceeded',
        limit: quotaResult.limit,
        retry_after_seconds: quotaResult.retryAfterSeconds,
      });
      sseStream.end();
      return;
    }

    const mcpToken = mintMcpTokenForChat(schoolId, auth.role);
    const assistantResp = await executeBedrockStreamAssistantWithMcp({
      query,
      schoolId,
      schoolNameBn: auth.schoolNameBn,
      schoolNameEn: auth.schoolNameEn,
      isBengali,
      mcpToken,
      docClient,
      decision: finalDecision,
      policyFloorDecision: evalResult.decision,
      heatIndexC: hi,
      aqi,
      activeIntensity,
      routineNameBn,
      routineNameEn,
      nextActivityBn,
      nextActivityEn,
      hasRespiratoryCondition,
      isStale,
      isModeled,
      dataAgeMinutes: ageMinutes,
      activeOverride: isOverrideValid ? activeOverride : null,
      activities: evaluatedActs.activities,
      currentRoutine: {
        activity_name_bn: routineNameBn,
        activity_name_en: routineNameEn,
        next_activity_bn: nextActivityBn,
        next_activity_en: nextActivityEn,
        intensity: activeIntensity,
        justification: routineJustification,
      },
      primaryReason: evalResult.reasons[0],
      maxDurationMinutes: effectiveMaxDurationMinutes,
      requiresShade: effectiveRequiresShade,
      onTokenChunk: (delta: string) => {
        sendSse('token', { delta });
      },
      onToolCall: (toolCall) => {
        sendSse('tool_call', toolCall);
      },
    });

    const quotaRemaining = Math.max(0, quotaResult.limit - quotaResult.currentCount);
    sendSse('completion', {
      answer: assistantResp.answer,
      decision: assistantResp.decision,
      policy_floor_decision: assistantResp.policyFloorDecision,
      max_duration_minutes: assistantResp.maxDurationMinutes ?? effectiveMaxDurationMinutes ?? null,
      heat_index_c: assistantResp.heatIndexC,
      aqi: assistantResp.aqi,
      pm25_ugm3: pm25Chat,
      source: primarySource,
      data_source: primarySource,
      aqi_source: aqiSource,
      tools_called_count: assistantResp.tools_called_count ?? 0,
      tool_calls: assistantResp.tool_calls ?? [],
      citation_id: assistantResp.citationId,
      citation_excerpt: assistantResp.citationExcerpt,
      doc_id: assistantResp.docId,
      suggested_follow_ups: Array.isArray(assistantResp.suggestedFollowUps) ? assistantResp.suggestedFollowUps : [],
      used_bedrock_model: assistantResp.usedBedrockModel,
      llm_provider: assistantResp.llmProvider,
      is_rule_based_fallback: Boolean(assistantResp.isRuleBasedFallback),
      answer_source_label: assistantResp.answerSourceLabel || null,
      policy_version: assistantResp.policyVersion || 'v1.3',
      policy_section: assistantResp.policySection || null,
      policy_clause: assistantResp.policyClause || null,
      tokens_used: assistantResp.tokens_used,
      cost_usd: assistantResp.cost_usd,
      quota_remaining: quotaRemaining,
      quota_limit: quotaResult.limit,
    });
    sseStream.end();
  } catch (err: any) {
    console.error('[ChatStream Error]:', err);
    sendSse('error', { error: err?.message || 'Streaming failed' });
    sseStream.end();
  }
}

export const handler =
  typeof awslambda !== 'undefined' && typeof awslambda.streamifyResponse === 'function'
    ? awslambda.streamifyResponse(handleChatStream)
    : handleChatStream;
