import { sanitizeAssistantOutputText } from '../services/chatFormattingService';
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { resolveEffectiveIntensity, resolveAqiReadingQuality } from '@airsafe/policy';
import {
  executeBedrockStreamAssistantWithMcp,
  checkAndIncrementUserDailyQuota,
  getCachedAssistantResponse,
  setCachedAssistantResponse,
  evaluateChatGuardrail,
  isEvalLiveForbidden,
} from '../bedrock';
import {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
  TABLE_NAME,
  DECISIONS_TABLE_NAME,
  docClient,
  getCorsHeaders,
  parseJsonBody,
} from '../shared/runtime';
import { AuthContext, mintMcpTokenForChat } from '../shared/auth';
import { sanitizeRawDecisionCodesInText } from '../shared/decisionLabels';
import {
  PolicyDecision,
  ActivityIntensity,
  STRICTNESS_ORDER,
  ORDERED_DECISIONS,
  isOverrideActive,
  getWorstCaseConditionsForActivity,
  evaluatePolicyFloor,
  getEvaluatedActivitiesForSchool,
} from '../services/decisionService';

/**
 * POST /schools/{schoolId}/assistant/chat (F-05, A-1, A-5, A-7 — Grounded AI Assistant).
 */
export async function handleAssistantChat(
  event: APIGatewayProxyEvent,
  auth: AuthContext,
  schoolId: string
): Promise<APIGatewayProxyResult> {
  const parsedChat = parseJsonBody(event);
  if (!parsedChat.ok) return parsedChat.response;
  const body = parsedChat.data;
  if (isEvalLiveForbidden(body, auth.role)) {
    return {
      statusCode: 403,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        error: 'Forbidden: Experimental eval_live mode is disabled for standard users.',
      }),
    };
  }
  const query = String(body.query || '').trim();
  const hasBanglaChars = /[\u0980-\u09FF]/.test(query);
  const isPureEnglish = /^[a-zA-Z0-9\s.,?!'"\-:;()]+$/.test(query);
  const isBengali = body.is_bengali === true || (body.is_bengali !== false && !isPureEnglish) || hasBanglaChars;

  const isSse =
    body.stream === true || (event.headers?.accept || event.headers?.Accept || '').includes('text/event-stream');

  const guardrailRejection = evaluateChatGuardrail({ query, schoolId, isBengali });
  if (guardrailRejection) {
    if (isSse) {
      const sseBody =
        'event: token\ndata: ' +
        JSON.stringify({ delta: guardrailRejection.answer }) +
        '\n\nevent: completion\ndata: ' +
        JSON.stringify(guardrailRejection) +
        '\n\n';
      return {
        statusCode: 200,
        headers: {
          ...getCorsHeaders(event),
          'Content-Type': 'text/event-stream; charset=utf-8',
          'content-type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        },
        body: sseBody,
      };
    }
    return {
      statusCode: 200,
      headers: getCorsHeaders(event),
      body: JSON.stringify(guardrailRejection),
    };
  }

  const readingRes = await docClient.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'school_id = :sid',
      ExpressionAttributeValues: { ':sid': schoolId },
      ScanIndexForward: false,
      Limit: 1,
    })
  );
  const item = readingRes.Items?.[0];
  if (!item || !item.readings) {
    const failClosedMsg = isBengali
      ? 'বর্তমানে আপনার স্কুলের সেন্সর ডেটা পাওয়া যাচ্ছে না (অজানা — তথ্য যাচাই প্রয়োজন)। নীতিমালা অনুযায়ী ডেটা ছাড়া কোনো আউটডোর কার্যক্রমকে নিরাপদ ঘোষণা করা যাবে না। [সূত্র: Model School Outdoor Activity Policy v1.3, Section C, Clause C.3]'
      : 'Sensor telemetry is currently unavailable for your school (verification required). Per Model School Outdoor Activity Policy v1.3 (Section C, Clause C.3), outdoor activity cannot be declared safe without verified data. [Citation: Model School Outdoor Activity Policy v1.3, Section C, Clause C.3]';

    if (isSse) {
      const sseBody =
        'event: token\ndata: ' +
        JSON.stringify({ delta: failClosedMsg }) +
        '\n\nevent: completion\ndata: ' +
        JSON.stringify({
          answer: sanitizeAssistantOutputText(failClosedMsg),
          decision: 'UNKNOWN',
          policy_floor_decision: 'UNKNOWN',
          citation_id: 'Model School Outdoor Activity Policy v1.3, Section C, Clause C.3 (Data Quality & Fail-Closed)',
          citation_excerpt: 'When sensor and modeled telemetry are unavailable, the system must fail closed to UNKNOWN.',
          doc_id: 'airsafe-policy-v1.3',
          policy_version: 'v1.3',
          policy_section: 'Section C',
          policy_clause: 'Clause C.3',
          tools_called_count: 0,
          tool_calls: [],
          suggested_follow_ups: [],
        }) +
        '\n\n';

      return {
        statusCode: 200,
        headers: {
          ...getCorsHeaders(event),
          'Content-Type': 'text/event-stream; charset=utf-8',
          'content-type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        },
        body: sseBody,
      };
    }

    return {
      statusCode: 200,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        answer: sanitizeAssistantOutputText(failClosedMsg),
        citation_id: 'Model School Outdoor Activity Policy v1.3, Section C, Clause C.3 (Data Quality & Fail-Closed)',
        citation_excerpt: 'When sensor and modeled telemetry are unavailable, the system must fail closed to UNKNOWN.',
        doc_id: 'airsafe-policy-v1.3',
        policy_version: 'v1.3',
        policy_section: 'Section C',
        policy_clause: 'Clause C.3',
        tools_called_count: 0,
        tool_calls: [],
        suggested_follow_ups: [],
      }),
    };
  }

  const rawChatHi = item.readings.heat_index_c ?? item.readings.temperature_c;
  const hi = typeof rawChatHi === 'number' && Number.isFinite(rawChatHi) && rawChatHi >= -20 && rawChatHi <= 70 ? rawChatHi : null;
  const rawItemTs = item.observed_at || (item.timestamp && !String(item.timestamp).startsWith('LATEST#') ? item.timestamp : null);
  const chatAqiQuality = resolveAqiReadingQuality({
    pm25: item.readings.pm25_ugm3 ?? item.readings.pm25,
    aqi: item.readings.aqi,
    observedAt: rawItemTs,
    isExplicitlyStale: Boolean(item.evaluation?.isStale),
    rawSource: item.readings.source || item.source,
  });
  const aqi = chatAqiQuality.aqi;
  const pm25Chat = chatAqiQuality.pm25;
  const aqiSource = chatAqiQuality.aqiSource || item.readings.source || item.source || 'station_sensor';
  const primarySource =
    item.source || (item.sensor_id ? 'CAMPUS_IOT_SENSOR' : item.is_modeled ? 'Open-Meteo (modeled)' : 'Station Sensor');
  const ageMinutes = chatAqiQuality.ageMinutes;
  const isStale = chatAqiQuality.isStale;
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

  try {
    const [routineRes, noteRes, overrideRes] = await Promise.all([
      docClient.send(
        new GetCommand({
          TableName: DECISIONS_TABLE_NAME,
          Key: { school_id: schoolId, activity_id: 'ROUTINE#current' },
        })
      ),
      docClient
        .send(
          new QueryCommand({
            TableName: DECISIONS_TABLE_NAME,
            KeyConditionExpression: 'school_id = :sid AND begins_with(activity_id, :prefix)',
            ExpressionAttributeValues: {
              ':sid': schoolId,
              ':prefix': 'NOTE#',
            },
          })
        )
        .catch(() =>
          docClient.send(
            new GetCommand({
              TableName: DECISIONS_TABLE_NAME,
              Key: { school_id: schoolId, activity_id: 'NOTE#latest' },
            })
          )
        ),
      docClient.send(
        new GetCommand({
          TableName: DECISIONS_TABLE_NAME,
          Key: { school_id: schoolId, activity_id: 'OVERRIDE#active' },
        })
      ),
    ]);

    if (routineRes.Item) {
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
    const noteItems1 = (noteRes as any).Items || ((noteRes as any).Item ? [(noteRes as any).Item] : []);
    if (noteItems1.some((n: any) => n.has_respiratory_condition)) {
      hasRespiratoryCondition = true;
    }
    if (overrideRes.Item) {
      activeOverride = overrideRes.Item;
    }
  } catch {
    // Optional metadata query failed; continue with deterministic evaluation
  }

  const evaluatedActs = await getEvaluatedActivitiesForSchool({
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
  });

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
    evalResult.reasonCodes.push('FORECAST_WORST_CASE_PEAK');
  }

  let finalDecision = evalResult.decision;
  const isOverrideValid = isOverrideActive(activeOverride, evaluatedActs.current_activity || undefined);
  if (isOverrideValid && activeOverride?.requested_decision) {
    const reqDec = activeOverride.requested_decision as PolicyDecision;
    if (ORDERED_DECISIONS.includes(reqDec) && STRICTNESS_ORDER[reqDec] > STRICTNESS_ORDER[finalDecision]) {
      finalDecision = reqDec;
    }
  }
  const effectiveMaxDurationMinutes =
    finalDecision === 'MOVE_INDOORS' ? 0 : finalDecision === 'UNKNOWN' ? null : evalResult.maxDurationMinutes;
  const effectiveRequiresShade = evalResult.requiresShade || finalDecision === 'MOVE_INDOORS' || finalDecision === 'MODIFY';

  const activitiesSig = (evaluatedActs.activities || []).map((a: any) => `${a.id}:${a.intensity}:${a.is_current ? 1 : 0}`).join(',');
  const activityCacheKey = `${routineNameEn || routineNameBn || 'none'}|${activeIntensity}|${hasRespiratoryCondition ? 1 : 0}|${activeOverride?.requested_decision || 'none'}|${activeOverride?.target_activity_id || 'all'}|${activitiesSig}`;
  const rawCached = getCachedAssistantResponse(schoolId, query, aqi, hi, activityCacheKey);
  const cached =
    rawCached &&
    (rawCached.routineIntensity && rawCached.routineIntensity !== activeIntensity
      ? true
      : (STRICTNESS_ORDER[rawCached.decision as PolicyDecision] ?? -1) >= STRICTNESS_ORDER[finalDecision])
      ? rawCached
      : null;

  if (cached) {
    console.log(`[Cache Hit (A-8)] Returning cached assistant response for school ${schoolId}, query: "${query}"`);
    if (isSse) {
      const sseBody =
        'event: token\ndata: ' +
        JSON.stringify({ delta: cached.answer }) +
        '\n\nevent: completion\ndata: ' +
        JSON.stringify({
          ...cached,
          suggested_follow_ups: Array.isArray(cached.suggestedFollowUps) ? cached.suggestedFollowUps : [],
          cached: true,
        }) +
        '\n\n';
      return {
        statusCode: 200,
        headers: {
          ...getCorsHeaders(event),
          'Content-Type': 'text/event-stream',
          'content-type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Cache': 'HIT',
        },
        body: sseBody,
      };
    }
    return {
      statusCode: 200,
      headers: {
        ...getCorsHeaders(event),
        'X-Cache': 'HIT',
      },
      body: JSON.stringify({
        answer: sanitizeAssistantOutputText(cached.answer),
        decision: cached.decision,
        policy_floor_decision: cached.policyFloorDecision,
        max_duration_minutes: cached.maxDurationMinutes ?? effectiveMaxDurationMinutes ?? null,
        heat_index_c: hi,
        aqi,
        pm25_ugm3: pm25Chat,
        source: primarySource,
        data_source: primarySource,
        aqi_source: aqiSource,
        tools_called_count: cached.tools_called_count ?? 0,
        tool_calls: cached.tool_calls ?? [],
        routine_intensity: cached.routineIntensity ?? (routineNameBn ? activeIntensity : null),
        current_activity_bn:
          cached.routineIntensity && cached.routineIntensity !== activeIntensity
            ? cached.currentActivityBn ?? null
            : cached.currentActivityBn ?? routineNameBn,
        activities: evaluatedActs.activities,
        current_activity: evaluatedActs.current_activity,
        next_activity: evaluatedActs.next_activity,
        current_activity_en:
          cached.routineIntensity && cached.routineIntensity !== activeIntensity
            ? cached.currentActivityEn ?? null
            : cached.currentActivityEn ?? routineNameEn,
        next_activity_bn: nextActivityBn,
        next_activity_en: nextActivityEn,
        has_respiratory_condition: hasRespiratoryCondition,
        is_stale: isStale,
        citation_id: cached.citationId,
        citation_excerpt: cached.citationExcerpt,
        doc_id: cached.docId,
        suggested_follow_ups: Array.isArray(cached.suggestedFollowUps) ? cached.suggestedFollowUps : [],
        used_bedrock_model: cached.usedBedrockModel,
        is_rule_based_fallback: Boolean(cached.isRuleBasedFallback),
        answer_source_label: cached.answerSourceLabel || null,
        cached: true,
      }),
    };
  }

  const quotaResult = await checkAndIncrementUserDailyQuota({
    docClient,
    tableName: DECISIONS_TABLE_NAME,
    schoolId,
    userEmail: auth.email,
    userRole: auth.role,
  });

  if (!quotaResult.allowed) {
    console.warn(
      `[Quota Exceeded (A-8)] User ${auth.email} (${auth.role}) reached query #${quotaResult.currentCount} (limit: ${quotaResult.limit}). Returning HTTP 429.`
    );
    return {
      statusCode: 429,
      headers: {
        ...getCorsHeaders(event),
        'Retry-After': String(quotaResult.retryAfterSeconds),
        'X-RateLimit-Limit': String(quotaResult.limit),
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': String(quotaResult.resetEpoch),
      },
      body: JSON.stringify({
        error: 'Daily AI Assistant query quota exceeded',
        message: isBengali
          ? `আপনার দৈনিক AI অ্যাসিস্ট্যান্ট কোটা (${quotaResult.limit}টি প্রশ্ন) শেষ হয়ে গেছে। অনুগ্রহ করে অপেক্ষা করুন।`
          : `Daily assistant query quota exceeded (${quotaResult.limit} queries allowed for role ${auth.role}). Please try again later.`,
        limit: quotaResult.limit,
        current_count: quotaResult.currentCount,
        role: auth.role,
        retry_after_seconds: quotaResult.retryAfterSeconds,
      }),
    };
  }

  const mcpToken = mintMcpTokenForChat(schoolId, auth.role);
  let sseBody = '';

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
    primaryReason: sanitizeRawDecisionCodesInText(evalResult.reasons[0], isBengali),
    maxDurationMinutes: effectiveMaxDurationMinutes,
    requiresShade: effectiveRequiresShade,
    onTokenChunk: (delta: string) => {
      if (isSse) {
        sseBody += 'event: token\ndata: ' + JSON.stringify({ delta }) + '\n\n';
      }
    },
    onToolCall: (toolCall) => {
      if (isSse) {
        sseBody += 'event: tool_call\ndata: ' + JSON.stringify(toolCall) + '\n\n';
      }
    },
  });

  if (assistantResp.decision !== null && assistantResp.policyFloorDecision !== null) {
    setCachedAssistantResponse(
      schoolId,
      query,
      aqi,
      hi,
      {
        answer: sanitizeAssistantOutputText(assistantResp.answer),
        decision: assistantResp.decision,
        policyFloorDecision: assistantResp.policyFloorDecision,
        maxDurationMinutes: assistantResp.maxDurationMinutes ?? effectiveMaxDurationMinutes ?? null,
        routineIntensity: assistantResp.routineIntensity ?? null,
        currentActivityBn: assistantResp.currentActivityBn ?? null,
        currentActivityEn: assistantResp.currentActivityEn ?? null,
        citationId: assistantResp.citationId,
        citationExcerpt: assistantResp.citationExcerpt,
        docId: assistantResp.docId,
        suggestedFollowUps: assistantResp.suggestedFollowUps,
        tools_called_count: assistantResp.tools_called_count,
        tool_calls: assistantResp.tool_calls,
        usedBedrockModel: assistantResp.usedBedrockModel,
        isRuleBasedFallback: assistantResp.isRuleBasedFallback,
        answerSourceLabel: assistantResp.answerSourceLabel,
      },
      activityCacheKey
    );
  }

  const quotaRemaining = Math.max(0, quotaResult.limit - quotaResult.currentCount);

  if (isSse) {
    sseBody +=
      'event: completion\ndata: ' +
      JSON.stringify({
        answer: sanitizeAssistantOutputText(assistantResp.answer),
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
      }) +
      '\n\n';

    return {
      statusCode: 200,
      headers: {
        ...getCorsHeaders(event),
        'Content-Type': 'text/event-stream',
        'content-type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-RateLimit-Limit': String(quotaResult.limit),
        'X-RateLimit-Remaining': String(quotaRemaining),
        'X-RateLimit-Reset': String(quotaResult.resetEpoch),
      },
      body: sseBody,
    };
  }

  return {
    statusCode: 200,
    headers: {
      ...getCorsHeaders(event),
      'X-RateLimit-Limit': String(quotaResult.limit),
      'X-RateLimit-Remaining': String(quotaRemaining),
      'X-RateLimit-Reset': String(quotaResult.resetEpoch),
    },
    body: JSON.stringify({
      answer: sanitizeAssistantOutputText(assistantResp.answer),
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
      routine_intensity: assistantResp.routineIntensity ?? (routineNameBn ? activeIntensity : null),
      current_activity_bn:
        assistantResp.routineIntensity && assistantResp.routineIntensity !== activeIntensity
          ? assistantResp.currentActivityBn ?? null
          : assistantResp.currentActivityBn ?? routineNameBn,
      activities: evaluatedActs.activities,
      current_activity: evaluatedActs.current_activity,
      next_activity: evaluatedActs.next_activity,
      current_activity_en:
        assistantResp.routineIntensity && assistantResp.routineIntensity !== activeIntensity
          ? assistantResp.currentActivityEn ?? null
          : assistantResp.currentActivityEn ?? routineNameEn,
      next_activity_bn: nextActivityBn,
      next_activity_en: nextActivityEn,
      has_respiratory_condition: hasRespiratoryCondition,
      is_stale: isStale,
      citation_id: assistantResp.citationId,
      citation_excerpt: assistantResp.citationExcerpt,
      doc_id: assistantResp.docId,
      suggested_follow_ups: assistantResp.suggestedFollowUps,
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
    }),
  };
}
