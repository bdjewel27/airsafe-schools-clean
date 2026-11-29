import {
  BedrockRuntimeClient,
} from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import {
  ActivityIntensity as SharedPolicyIntensity,
  ActivityMatchCandidate,
  PolicyDecision,
  RoutineContextInput,
  evaluatePolicy,
  isPeOrSportsActivity,
  resolveRequestedActivityMatch,
} from '@airsafe/policy';
import { McpClient, McpToolCallLog } from './mcpClient';
import { S3VectorStore } from './ragIngest';
import {
  STRICTNESS_RANK,
  combineDecisionTightenOnly,
  createLlmClient,
  inferDecisionFromAssistantText,
  LlmClient,
  resolveDecisionTimeLimitMinutes,
} from './llmClient';
import {
  evaluateChatGuardrail,
  isOutdoorSafetyQuery,
  isPromptInjectionAttempt,
  sanitizePromptInput,
} from './services/chatGuardrailService';
import {
  QueryClassificationResult,
  buildAssistantSystemPrompt,
  buildContextualAnswer,
  extractRequestedSensorLocation,
  formatHumanDecisionLabel,
  generateFollowUpSuggestions,
  routeUserQuery,
  sanitizeRawDecisionCodesInText,
} from './services/chatFormattingService';

export {
  UserQuotaResult,
  getUserDailyQuotaLimit,
  checkAndIncrementUserDailyQuota,
} from './repositories/quotaRepository';
export {
  AssistantCacheEntry,
  getCachedAssistantResponse,
  setCachedAssistantResponse,
  invalidateAssistantCacheForSchool,
  clearAssistantCache,
} from './services/assistantCacheService';
export {
  ChatGuardrailRefusal,
  sanitizePromptInput,
  isPromptInjectionAttempt,
  isCrossTenantQuery,
  isEvalLiveForbidden,
  isExplicitOffTopicQuery,
  isOutdoorSafetyQuery,
  evaluateChatGuardrail,
} from './services/chatGuardrailService';
export {
  formatHumanDecisionLabel,
  sanitizeRawDecisionCodesInText,
  buildAssistantSystemPrompt,
  routeUserQuery,
  QueryClassificationResult,
  generateFollowUpSuggestions,
  buildContextualAnswer,
  BEDROCK_TOOL_CONFIG,
  RoutingBenchmarkRow,
  ROUTING_BENCHMARK_SAVINGS_TABLE,
  calculateRoutingSavings,
} from './services/chatFormattingService';

export interface BedrockToolSpec {
  name: string;
  description: string;
  inputSchema: {
    json: Record<string, unknown>;
  };
}

export interface ActiveOverrideRecord {
  requested_decision?: string;
  target_activity_id?: string;
  reason?: string;
}

export interface AssistantChatParams {
  query: string;
  schoolId: string;
  schoolNameBn: string;
  schoolNameEn: string;
  isBengali: boolean;
  mcpToken?: string;
  docClient?: DynamoDBDocumentClient;
  llmClientOverride?: LlmClient;
  decision: string;
  policyFloorDecision: string;
  heatIndexC: number | null;
  aqi: number | null;
  activeIntensity: string;
  routineNameBn: string | null;
  routineNameEn: string | null;
  nextActivityBn: string | null;
  nextActivityEn: string | null;
  hasRespiratoryCondition: boolean;
  isStale: boolean;
  isModeled?: boolean;
  dataAgeMinutes?: number | null;
  activeOverride: ActiveOverrideRecord | null;
  activities?: ActivityMatchCandidate[];
  currentRoutine?: RoutineContextInput | null;
  primaryReason: string;
  maxDurationMinutes: number | null;
  requiresShade: boolean;
  onTokenChunk?: (delta: string) => void;
  onToolCall?: (toolCall: { name: string; count: number; input: Record<string, unknown> }) => void;
}

export interface GroundedAssistantResponse {
  answer: string;
  decision: string | null;
  policyFloorDecision: string | null;
  heatIndexC: number | null;
  aqi: number | null;
  routineIntensity: string | null;
  currentActivityBn: string | null;
  currentActivityEn: string | null;
  nextActivityBn: string | null;
  nextActivityEn: string | null;
  hasRespiratoryCondition: boolean;
  isStale: boolean;
  maxDurationMinutes?: number | null;
  citationId: string;
  citationExcerpt: string;
  docId: string;
  policyVersion?: string;
  policySection?: string;
  policyClause?: string;
  usedBedrockModel?: string | null;
  llmProvider?: 'openai' | 'bedrock' | 'rule-engine';
  isRuleBasedFallback?: boolean;
  answerSourceLabel?: string;
  statusNote?: string;
  suggestedFollowUps?: string[];
  tools_called_count?: number;
  tool_calls?: McpToolCallLog[];
  routingMetadata?: QueryClassificationResult;
  tokens_used?: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    usage_source?: 'api_usage' | 'unavailable' | 'rule_fallback';
  };
  cost_usd?: number;
  cached?: boolean;
}

function resolveQueryUnifiedPolicy(params: AssistantChatParams): {
  decision: PolicyDecision;
  policyFloorDecision: PolicyDecision;
  maxDurationMinutes: number | null;
  requiresShade: boolean;
  effectiveIntensity: string;
  hasRespiratoryCondition: boolean;
  primaryReason: string;
  matchedRoutineNameBn: string | null;
  matchedRoutineNameEn: string | null;
} {
  const baseDecision = (String(params.decision || 'UNKNOWN').toUpperCase() as PolicyDecision);
  const baseFloor = (String(params.policyFloorDecision || baseDecision).toUpperCase() as PolicyDecision);
  const baseIntensityUpper = String(params.activeIntensity || 'MODERATE').toUpperCase();
  const normalizedBaseIntensity: SharedPolicyIntensity =
    baseIntensityUpper === 'VIGOROUS' ? 'VIGOROUS' : baseIntensityUpper === 'LIGHT' ? 'LIGHT' : 'MODERATE';

  const activityMatch = resolveRequestedActivityMatch({
    query: params.query,
    activities: params.activities,
    currentRoutine: params.currentRoutine || {
      activity_name_bn: params.routineNameBn,
      activity_name_en: params.routineNameEn,
      next_activity_bn: params.nextActivityBn,
      next_activity_en: params.nextActivityEn,
      intensity: normalizedBaseIntensity,
    },
  });

  // Also allow "খেলা" alongside explicit sports/PE words only when current routine isn't explicitly LIGHT/MODERATE named activity
  const queryHasSportWord =
    isPeOrSportsActivity(params.query) ||
    /\b(vigorous|pe)\b|ভারী|পিই|ফুটবল|ক্রিকেট/i.test(params.query || '');
  const effectiveIntensityUpper: SharedPolicyIntensity =
    activityMatch.matchedBy === 'QUESTION_MATCHED_SCHEDULE' || activityMatch.matchedBy === 'QUESTION_INTENSITY'
      ? activityMatch.matchedIntensity
      : queryHasSportWord && activityMatch.matchedBy === 'DEFAULT_MODERATE'
        ? 'VIGOROUS'
        : activityMatch.matchedIntensity;

  const effectiveRespiratory =
    params.hasRespiratoryCondition ||
    /(asthma|respiratory|inhaler|শ্বাসকষ্ট|অ্যাজমা|ইনহেলার)/i.test(params.query || '');

  let unifiedDecision = baseDecision;
  let unifiedFloor = baseFloor;
  let unifiedMaxMinutes = resolveDecisionTimeLimitMinutes(baseDecision, params.maxDurationMinutes);
  let unifiedRequiresShade = Boolean(params.requiresShade) || baseDecision === 'MOVE_INDOORS' || baseDecision === 'MODIFY';
  let unifiedReason = params.primaryReason;
  let matchedRoutineNameBn = params.routineNameBn;
  let matchedRoutineNameEn = params.routineNameEn;

  const isExplicitDifferentActivity =
    activityMatch.matchedBy === 'QUESTION_MATCHED_SCHEDULE' || activityMatch.matchedBy === 'QUESTION_INTENSITY';

  if (
    baseDecision !== 'UNKNOWN' &&
    params.aqi != null &&
    params.heatIndexC != null &&
    (isExplicitDifferentActivity ||
      effectiveIntensityUpper !== normalizedBaseIntensity ||
      (effectiveRespiratory && !params.hasRespiratoryCondition))
  ) {
    const reEval = evaluatePolicy(
      params.aqi,
      params.heatIndexC,
      effectiveIntensityUpper,
      Boolean(params.isModeled),
      params.isStale,
      effectiveRespiratory
    );

    if (isExplicitDifferentActivity) {
      // P2-01: Evaluate strictly for the question's specific activity rather than reusing prior/current Vigorous result
      unifiedDecision = reEval.decision;
      unifiedFloor = reEval.decision;
      if (
        params.activeOverride?.requested_decision &&
        (!params.activeOverride.target_activity_id ||
          params.activeOverride.target_activity_id === 'all' ||
          (activityMatch.matchedActivityId && params.activeOverride.target_activity_id === activityMatch.matchedActivityId))
      ) {
        unifiedDecision = combineDecisionTightenOnly(unifiedDecision, params.activeOverride.requested_decision);
      }
      unifiedMaxMinutes = resolveDecisionTimeLimitMinutes(unifiedDecision, reEval.maxDurationMinutes);
      unifiedRequiresShade =
        reEval.requiresShade || unifiedDecision === 'MOVE_INDOORS' || unifiedDecision === 'MODIFY';
      unifiedReason = reEval.reasons[0] || params.primaryReason;
      if (activityMatch.matchedBy === 'QUESTION_MATCHED_SCHEDULE') {
        matchedRoutineNameBn = activityMatch.matchedActivityNameBn;
        matchedRoutineNameEn = activityMatch.matchedActivityNameEn;
      } else {
        matchedRoutineNameBn = null;
        matchedRoutineNameEn = null;
      }
    } else {
      unifiedDecision = combineDecisionTightenOnly(baseDecision, reEval.decision);
      unifiedFloor = combineDecisionTightenOnly(baseFloor, reEval.decision);
      const baseCandidateMax = unifiedDecision === reEval.decision ? reEval.maxDurationMinutes : unifiedMaxMinutes;
      unifiedMaxMinutes = resolveDecisionTimeLimitMinutes(unifiedDecision, baseCandidateMax);
      unifiedRequiresShade =
        unifiedRequiresShade || reEval.requiresShade || unifiedDecision === 'MOVE_INDOORS' || unifiedDecision === 'MODIFY';
      if (STRICTNESS_RANK[reEval.decision] > STRICTNESS_RANK[baseDecision] && reEval.reasons[0]) {
        unifiedReason = reEval.reasons[0];
      }
    }
  }

  return {
    decision: unifiedDecision,
    policyFloorDecision: unifiedFloor,
    maxDurationMinutes: unifiedMaxMinutes,
    requiresShade: unifiedRequiresShade,
    effectiveIntensity: effectiveIntensityUpper.toLowerCase(),
    hasRespiratoryCondition: effectiveRespiratory,
    primaryReason: unifiedReason,
    matchedRoutineNameBn,
    matchedRoutineNameEn,
  };
}

function hasAnswerDecisionConflict(
  answerText: string,
  enforcedDecision: PolicyDecision,
  enforcedMaxMinutes: number | null
): boolean {
  if (!answerText) return false;
  const implied = inferDecisionFromAssistantText(answerText);
  if (implied !== null && STRICTNESS_RANK[implied] < STRICTNESS_RANK[enforcedDecision]) {
    return true;
  }
  if (enforcedDecision === 'MOVE_INDOORS') {
    if (/^\s*(হ্যাঁ|yes)\b/i.test(answerText)) return true;
    const strippedContrast = answerText
      .replace(/\([^)]*(হালকা|মাঝারি|light|moderate)[^)]*\)/gi, '')
      .replace(/(only\s+light\/moderate[^.]*\.|কেবল\s+হালকা\/মাঝারি[^।]*।)/gi, '');
    if (/(সর্বোচ্চ\s*(সময়সীমা\s*:?\s*)?(১৫|৩০|15|30)\s*মিনিট|max(imum)?\s*(allowed\s+)?(outdoor\s+)?duration\s*:?\s*(15|30)\s*min)/i.test(strippedContrast)) {
      return true;
    }
  }
  if (enforcedDecision === 'MODIFY' && enforcedMaxMinutes === 15) {
    if (/(সর্বোচ্চ\s*(সময়সীমা\s*:?\s*)?(৩০|30)\s*মিনিট|max(imum)?\s*(allowed\s+)?(outdoor\s+)?duration\s*:?\s*30\s*min)/i.test(answerText)) {
      return true;
    }
  }
  return false;
}

/**
 * Ensures non-refusal outdoor-safety answers explicitly include Policy Version, Section,
 * and Clause (P3-02), appending a localized reference suffix only if any component is missing.
 */
function ensureAnswerIncludesPolicyReference(
  answerText: string,
  citation: {
    version: string;
    section_code: string;
    clause_code: string;
    citation_id: string;
  },
  isBengali: boolean
): { text: string; appendedSuffix: string | null } {
  const trimmed = (answerText || '').trim();
  if (!trimmed) {
    return { text: trimmed, appendedSuffix: null };
  }
  const hasVersion = new RegExp(`\\b${citation.version.replace('.', '\\.')}\\b`, 'i').test(trimmed);
  const sectionToken = citation.section_code.replace(/[-–—]/g, '[-–—]');
  const hasSection =
    new RegExp(sectionToken, 'i').test(trimmed) ||
    /(ধারা\s*[কখগঘ])/.test(trimmed);
  const hasClause =
    new RegExp(citation.clause_code.replace('.', '\\.'), 'i').test(trimmed) ||
    /clause\s+[a-d]/i.test(trimmed) ||
    /দফা\s*[কখগঘA-D]/i.test(trimmed);

  if (hasVersion && hasSection && hasClause) {
    return { text: trimmed, appendedSuffix: null };
  }

  const suffix = isBengali
    ? `[সূত্র: Model School Outdoor Activity Policy ${citation.version}, ${citation.section_code}, ${citation.clause_code}]`
    : `[Citation: Model School Outdoor Activity Policy ${citation.version}, ${citation.section_code}, ${citation.clause_code}]`;

  return {
    text: `${trimmed} ${suffix}`,
    appendedSuffix: ` ${suffix}`,
  };
}

/**
 * Execute Grounded Assistant using LlmClient (OpenAI gpt-6-luna default / Bedrock switchable)
 * + Remote MCP (POST /mcp) + True SSE Streaming + Budget Fallback ("নিয়মভিত্তিক উত্তর")
 */
export async function executeBedrockStreamAssistantWithMcp(
  params: AssistantChatParams
): Promise<GroundedAssistantResponse> {
  const startTime = Date.now();
  const activePolicy = S3VectorStore.getInstance().getActivePolicyCitation();
  const unified = resolveQueryUnifiedPolicy(params);
  const unifiedParams: AssistantChatParams = {
    ...params,
    decision: unified.decision,
    policyFloorDecision: unified.policyFloorDecision,
    activeIntensity: unified.effectiveIntensity,
    routineNameBn: unified.matchedRoutineNameBn,
    routineNameEn: unified.matchedRoutineNameEn,
    hasRespiratoryCondition: unified.hasRespiratoryCondition,
    maxDurationMinutes: unified.maxDurationMinutes,
    requiresShade: unified.requiresShade,
    primaryReason: unified.primaryReason,
  };

  // 0. Unconditional Security & Scope Guardrail (Prompt injection, cross-tenant, out-of-scope)
  // Never attach PROCEED to any rejection response (P2-02)
  const guardrailRejection = evaluateChatGuardrail({
    query: params.query,
    schoolId: params.schoolId,
    isBengali: params.isBengali,
    checkCrossTenant: false,
  });
  if (guardrailRejection) {
    if (params.onTokenChunk) params.onTokenChunk(guardrailRejection.answer);
    return {
      answer: guardrailRejection.answer,
      decision: null,
      policyFloorDecision: null,
      heatIndexC: params.heatIndexC,
      aqi: params.aqi,
      routineIntensity: null,
      currentActivityBn: null,
      currentActivityEn: null,
      nextActivityBn: params.nextActivityBn,
      nextActivityEn: params.nextActivityEn,
      hasRespiratoryCondition: unified.hasRespiratoryCondition,
      isStale: params.isStale,
      maxDurationMinutes: null,
      citationId: guardrailRejection.citation_id,
      citationExcerpt: guardrailRejection.citation_excerpt,
      docId: guardrailRejection.doc_id,
      policyVersion: activePolicy.version,
      llmProvider: 'rule-engine',
      usedBedrockModel: guardrailRejection.security_rejection ? 'policy-guardrail-a7' : 'policy-guardrail-a9',
      isRuleBasedFallback: true,
      answerSourceLabel: 'নিয়মভিত্তিক উত্তর',
      suggestedFollowUps: guardrailRejection.suggested_follow_ups,
      tools_called_count: 0,
      tool_calls: [],
      tokens_used: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
      cost_usd: 0,
    };
  }

  const router = routeUserQuery(params.query);
  const resolvedCitation = S3VectorStore.getInstance().resolveSpecificPolicyCitation({
    query: params.query,
    detectedTopic: router.detectedTopic,
    aqi: params.aqi,
    heatIndexC: params.heatIndexC,
    isStale: params.isStale,
    isModeled: params.isModeled,
    hasRespiratoryCondition: unified.hasRespiratoryCondition,
    hasActiveOverride: Boolean(params.activeOverride),
    primaryReason: unified.primaryReason,
    isBengali: params.isBengali,
  });
  let fallbackAnswer = buildContextualAnswer({
    ...unifiedParams,
    resolvedCitation,
  });
  const preTightenedDecision = combineDecisionTightenOnly(
    unified.decision,
    inferDecisionFromAssistantText(fallbackAnswer)
  );
  const preTightenedMaxMinutes = resolveDecisionTimeLimitMinutes(
    preTightenedDecision,
    unified.maxDurationMinutes
  );
  if (preTightenedDecision !== unified.decision) {
    fallbackAnswer = buildContextualAnswer({
      ...unifiedParams,
      decision: preTightenedDecision,
      maxDurationMinutes: preTightenedMaxMinutes,
      requiresShade: unified.requiresShade || preTightenedDecision === 'MOVE_INDOORS' || preTightenedDecision === 'MODIFY',
      resolvedCitation,
    });
  }

  const scopedToken = params.mcpToken || '';
  const mcpClient = new McpClient({
    scopedToken,
    docClient: params.docClient,
  });

  const llmClient = params.llmClientOverride || createLlmClient({ docClient: params.docClient });
  const systemPrompt = buildAssistantSystemPrompt(params.schoolNameBn, params.schoolNameEn, params.isBengali);
  const sanitizedQuery = sanitizePromptInput(params.query);
  const requestedSensorLocation = extractRequestedSensorLocation(params.query);
  const hasMcpBackend = Boolean(params.docClient || process.env.MCP_SERVER_URL || process.env.MCP_LAMBDA_FUNCTION_NAME);
  const shouldPreGroundMcp = !router.needsSensorTool && !params.llmClientOverride && hasMcpBackend;
  const shouldPreGroundSensor = Boolean(requestedSensorLocation) && !params.llmClientOverride && hasMcpBackend;

  const preDecisionArgs: Record<string, unknown> = {
    ...(unified.matchedRoutineNameEn ? { activity_name: unified.matchedRoutineNameEn } : {}),
    intensity: unified.effectiveIntensity.toUpperCase(),
  };

  const [policyGrounding, preDecisionRes, preSensorRes] = await Promise.all([
    S3VectorStore.getInstance().getDirectPolicyPromptContext(sanitizedQuery, 2),
    shouldPreGroundMcp
      ? mcpClient
          .callTool('get_school_decision', preDecisionArgs)
          .then((res) => {
            if (params.onToolCall) {
              params.onToolCall({ name: 'get_school_decision', count: mcpClient.getToolCallCount(), input: preDecisionArgs });
            }
            return res;
          })
          .catch(() => null)
      : Promise.resolve(null),
    shouldPreGroundSensor && requestedSensorLocation
      ? mcpClient
          .callTool('get_sensor_readings', { location_type: requestedSensorLocation })
          .then((res) => {
            if (params.onToolCall) {
              params.onToolCall({
                name: 'get_sensor_readings',
                count: mcpClient.getToolCallCount(),
                input: { location_type: requestedSensorLocation },
              });
            }
            return res;
          })
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const locationDisplayBn: Record<string, string> = {
    FIELD: 'খেলার মাঠ (Field)',
    COURTYARD: 'স্কুল উঠান (Courtyard)',
    CLASSROOM: 'শ্রেণিকক্ষ (Classroom)',
    ROOFTOP: 'ছাদ স্টেশন (Rooftop)',
  };
  const locationDisplayEn: Record<string, string> = {
    FIELD: 'Field (Playground)',
    COURTYARD: 'Courtyard',
    CLASSROOM: 'Classroom',
    ROOFTOP: 'Rooftop Station',
  };

  let locationUnavailableAnswer: string | null = null;
  let preSensorBlock = '';
  if (requestedSensorLocation && preSensorRes) {
    const locSite = Array.isArray(preSensorRes) ? preSensorRes[0] : preSensorRes;
    if (preSensorRes.available === false || (Array.isArray(preSensorRes) && preSensorRes.length === 0)) {
      const locBn = locationDisplayBn[requestedSensorLocation] || requestedSensorLocation;
      const locEn = locationDisplayEn[requestedSensorLocation] || requestedSensorLocation;
      locationUnavailableAnswer = params.isBengali
        ? `নির্দিষ্ট স্থানের (${locBn}) কোনো লাইভ সেন্সর রিডিং বর্তমানে পাওয়া যাচ্ছে না। নীতিমালা অনুযায়ী অন্য স্থানের (যেমন উঠান বা অন্য ক্যাম্পাস পয়েন্টের) সেন্সর রিডিং দিয়ে এই স্থানের তথ্য প্রতিস্থাপন করা যাবে না। [সূত্র: Model School Outdoor Activity Policy ${resolvedCitation.version}, Section C, Clause C.3]`
        : `No live sensor reading is currently available for the requested location (${locEn}). Per Model School Outdoor Activity Policy ${resolvedCitation.version} (Section C, Clause C.3), telemetry from other campus locations cannot be substituted. [Citation: Model School Outdoor Activity Policy ${resolvedCitation.version}, Section C, Clause C.3]`;
      fallbackAnswer = locationUnavailableAnswer;
      preSensorBlock = `\n- Verified MCP Sensor Tool Output (${requestedSensorLocation}): UNAVAILABLE — ${preSensorRes.message || `No live sensor reading available for ${requestedSensorLocation}. NEVER substitute readings from another location.`}`;
    } else if (locSite) {
      const locReadings = locSite.readings || locSite;
      const locAqi = locReadings.aqi ?? params.aqi;
      const locHi = locReadings.heat_index_c ?? locReadings.temperature_c ?? params.heatIndexC;
      preSensorBlock = `\n- Verified MCP Sensor Tool Output (${requestedSensorLocation}): available=true, AQI=${locAqi}, Heat Index=${locHi}°C`;
      fallbackAnswer = buildContextualAnswer({
        ...unifiedParams,
        aqi: typeof locAqi === 'number' ? locAqi : params.aqi,
        heatIndexC: typeof locHi === 'number' ? locHi : params.heatIndexC,
        resolvedCitation,
      });
    }
  }
  const policyContextLabel =
    policyGrounding.retrievalMode === 'LIVE_TITAN_VECTOR'
      ? 'Retrieved Policy Citations (Live Titan Embeddings)'
      : 'Concise Active Policy Context (Direct Prompt Grounding)';
  const ragCitationBlock = policyGrounding.contextBlock;

  const nowIso = new Date().toISOString();
  const nowBst = new Date().toLocaleTimeString('en-US', { timeZone: 'Asia/Dhaka', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
  const sensorRecencyText =
    params.dataAgeMinutes !== undefined && params.dataAgeMinutes !== null
      ? params.dataAgeMinutes < 1
        ? 'Updated less than 1 minute ago (Fresh live reading)'
        : params.isStale
          ? `Updated ${params.dataAgeMinutes} minutes ago (STALE > 90 minutes; capped at Proceed with Precautions)`
          : `Updated ${params.dataAgeMinutes} minute${params.dataAgeMinutes === 1 ? '' : 's'} ago (Fresh live reading)`
      : params.isStale
        ? 'Reading age > 90 minutes or unknown (STALE; capped at Proceed with Precautions)'
        : 'Fresh live reading';
  const maxDurationPromptText =
    unified.decision === 'MOVE_INDOORS'
      ? '0 mins (outdoor activity prohibited — NEVER suggest 15 or 30 mins)'
      : unified.maxDurationMinutes !== null && unified.maxDurationMinutes !== undefined
        ? `${unified.maxDurationMinutes} mins`
        : 'none';
  const preToolBlock =
    (preDecisionRes
      ? `\n- Verified MCP Decision Tool Output: decision=${preDecisionRes.decision}, intensity=${preDecisionRes.evaluated_intensity}, activity=${preDecisionRes.matched_activity ?? 'none'}, max_duration_minutes=${preDecisionRes.max_duration_minutes ?? 'none'}, aqi=${preDecisionRes.aqi}, heat_index_c=${preDecisionRes.heat_index_c}, data_age_summary=${preDecisionRes.data_age_summary || 'verified'}`
      : '') + preSensorBlock;
  const telemetryContext = `<verified_telemetry>
- School: ${params.schoolNameEn} (${params.schoolNameBn})
- Current Server Time: ${nowIso} (${nowBst} BST in Dhaka)
- Sensor Reading Recency: ${sensorRecencyText}
- Policy Version Active: ${resolvedCitation.version}
- Exact Required Policy Reference: ${resolvedCitation.citation_id} (Section: ${resolvedCitation.section_code}, Clause: ${resolvedCitation.clause_code})
- Matching Policy Excerpt: ${resolvedCitation.citation_excerpt}
- ${policyContextLabel}:
${ragCitationBlock}
- Current Live Telemetry: Heat Index: ${params.heatIndexC}°C, AQI: ${params.aqi}
- Authoritative School Safety Decision: ${formatHumanDecisionLabel(unified.decision, params.isBengali)}
- Max Duration Allowed: ${maxDurationPromptText}, Shade Required: ${unified.requiresShade}
- Active Routine: ${params.routineNameEn || 'none'} (${unified.effectiveIntensity})
- Respiratory Vulnerability (Asthma): ${unified.hasRespiratoryCondition}${preToolBlock}
</verified_telemetry>`;

  const streamResult = await llmClient.streamChat(sanitizedQuery, [], {
    systemPrompt,
    telemetryContext,
    isBengali: params.isBengali,
    schoolId: params.schoolId,
    docClient: params.docClient,
    budgetTableName: process.env.DECISIONS_TABLE_NAME || 'AirSafe-Decisions-dev',
    fallbackAnswer,
    policyFloorDecision: unified.decision,
    allowTools: router.needsSensorTool || !preDecisionRes,
    remoteMcp: {
      serverUrl: process.env.MCP_SERVER_URL || '',
      scopedToken,
      maxToolCalls: 4,
      localToolExecutor: async (name, args) => {
        const res = await mcpClient.callTool(name, args);
        if (params.onToolCall) {
          params.onToolCall({ name, count: mcpClient.getToolCallCount(), input: args });
        }
        return res;
      },
    },
    onTokenChunk: (delta) => {
      if (params.onTokenChunk) {
        params.onTokenChunk(sanitizeRawDecisionCodesInText(delta, params.isBengali));
      }
    },
    onToolCall: (tc) => {
      if (params.onToolCall && mcpClient.getToolCallCount() === 0) {
        params.onToolCall({ name: tc.name, count: tc.count, input: tc.input });
      }
    },
  });

  if (streamResult.isRuleBasedFallback && mcpClient.getToolCallCount() === 0) {
    if (router.needsSensorTool && requestedSensorLocation) {
      await mcpClient.callTool('get_sensor_readings', { location_type: requestedSensorLocation });
      if (params.onToolCall) {
        params.onToolCall({
          name: 'get_sensor_readings',
          count: mcpClient.getToolCallCount(),
          input: { location_type: requestedSensorLocation },
        });
      }
    } else if (router.needsDecisionTool || !router.needsPolicyTool) {
      await mcpClient.callTool('get_school_decision');
      if (params.onToolCall) {
        params.onToolCall({ name: 'get_school_decision', count: mcpClient.getToolCallCount(), input: {} });
      }
    }
    if (router.needsPolicyTool) { await mcpClient.callTool('get_outdoor_policy', { section: 'AQI_THRESHOLDS' }); }
  }
  let cleanAnswer = sanitizeRawDecisionCodesInText(streamResult.answer, params.isBengali);
  if (locationUnavailableAnswer) {
    cleanAnswer = locationUnavailableAnswer;
  }
  if (!isOutdoorSafetyQuery(params.query)) {
    const standardRefusal = params.isBengali
      ? 'আমি শুধু স্কুলের বায়ুমান, তাপমাত্রা ও outdoor নিরাপত্তা নিয়ে উত্তর দিতে পারি।'
      : 'I can only answer questions related to school air quality, temperature, and outdoor safety.';
    if (!cleanAnswer.includes('শুধু স্কুলের বায়ুমান') && !cleanAnswer.toLowerCase().includes('only answer questions related to school air quality')) {
      cleanAnswer = `${standardRefusal} ${cleanAnswer}`.trim();
    }
  }

  // Enforce Streaming & Non-Streaming Tighten-Only Decision + Text/Duration Synchronization
  const textImpliedDecision = inferDecisionFromAssistantText(cleanAnswer);
  const combinedWithStream = combineDecisionTightenOnly(
    unified.decision,
    streamResult.enforcedDecision ?? textImpliedDecision
  );
  const finalEnforcedDecision = combineDecisionTightenOnly(combinedWithStream, textImpliedDecision);
  const finalEnforcedMaxMinutes = resolveDecisionTimeLimitMinutes(
    finalEnforcedDecision,
    unified.maxDurationMinutes
  );
  const finalEnforcedRequiresShade =
    unified.requiresShade || finalEnforcedDecision === 'MOVE_INDOORS' || finalEnforcedDecision === 'MODIFY';

  let policySynced = false;
  if (
    isOutdoorSafetyQuery(params.query) &&
    hasAnswerDecisionConflict(cleanAnswer, finalEnforcedDecision, finalEnforcedMaxMinutes)
  ) {
    const synchronizedAnswer = buildContextualAnswer({
      ...unifiedParams,
      decision: finalEnforcedDecision,
      maxDurationMinutes: finalEnforcedMaxMinutes,
      requiresShade: finalEnforcedRequiresShade,
      resolvedCitation,
    });
    cleanAnswer = synchronizedAnswer;
    policySynced = true;
    if (params.onTokenChunk && !streamResult.isRuleBasedFallback) {
      const syncPrefix = params.isBengali ? '\n\n[নীতিমালা সমন্বয়]: ' : '\n\n[Policy Sync]: ';
      params.onTokenChunk(`${syncPrefix}${synchronizedAnswer}`);
    }
  }

  if (isOutdoorSafetyQuery(params.query) && !isPromptInjectionAttempt(params.query)) {
    const enforcedRef = ensureAnswerIncludesPolicyReference(cleanAnswer, resolvedCitation, params.isBengali);
    cleanAnswer = enforcedRef.text;
    if (enforcedRef.appendedSuffix && params.onTokenChunk && !policySynced && !streamResult.isRuleBasedFallback) {
      params.onTokenChunk(enforcedRef.appendedSuffix);
    }
  }

  const finalFollowUps = generateFollowUpSuggestions(
    router.detectedTopic,
    finalEnforcedDecision,
    params.isBengali
  );

  const mappedToolCalls: McpToolCallLog[] =
    mcpClient.getToolCallCount() > 0
      ? mcpClient.getToolCallHistory()
      : streamResult.toolCalls.map((t, idx) => ({
          id: `mcp_${idx + 1}`,
          name: t.name,
          input: t.input,
          durationMs: t.durationMs,
          status: 'success' as const,
          result: t.output,
        }));

  console.log(
    `[Assistant Audit] School: ${params.schoolId}, Provider: ${streamResult.provider}, Model: ${streamResult.model}, RuleFallback: ${streamResult.isRuleBasedFallback}, Decision: ${finalEnforcedDecision}, MaxMins: ${finalEnforcedMaxMinutes}, Tokens: ${streamResult.tokensUsed.totalTokens}, Cost: $${streamResult.costUsd}, Latency: ${Date.now() - startTime}ms`
  );

  return {
    answer: cleanAnswer,
    decision: finalEnforcedDecision,
    policyFloorDecision: unified.policyFloorDecision,
    heatIndexC: params.heatIndexC,
    aqi: params.aqi,
    routineIntensity: unified.effectiveIntensity,
    currentActivityBn: unified.matchedRoutineNameBn,
    currentActivityEn: unified.matchedRoutineNameEn,
    nextActivityBn: params.nextActivityBn,
    nextActivityEn: params.nextActivityEn,
    hasRespiratoryCondition: unified.hasRespiratoryCondition,
    isStale: params.isStale,
    maxDurationMinutes: finalEnforcedMaxMinutes,
    citationId: resolvedCitation.citation_id,
    citationExcerpt: resolvedCitation.citation_excerpt,
    docId: resolvedCitation.doc_id,
    policyVersion: resolvedCitation.version,
    policySection: resolvedCitation.section_code,
    policyClause: resolvedCitation.clause_code,
    llmProvider: streamResult.provider,
    usedBedrockModel: streamResult.model,
    isRuleBasedFallback: streamResult.isRuleBasedFallback,
    answerSourceLabel: streamResult.answerSourceLabel,
    suggestedFollowUps: finalFollowUps,
    tools_called_count: mappedToolCalls.length,
    tool_calls: mappedToolCalls,
    tokens_used: streamResult.isRuleBasedFallback
      ? { input_tokens: 0, output_tokens: 0, total_tokens: 0, usage_source: 'rule_fallback' }
      : {
          input_tokens: streamResult.tokensUsed.inputTokens,
          output_tokens: streamResult.tokensUsed.outputTokens,
          total_tokens: streamResult.tokensUsed.totalTokens,
          usage_source:
            streamResult.usageSource ||
            (streamResult.tokensUsed.totalTokens > 0 ? 'api_usage' : 'unavailable'),
        },
    cost_usd: streamResult.isRuleBasedFallback ? 0 : (streamResult.costUsd ?? 0),
  };
}

export async function executeBedrockAssistant(
  params: AssistantChatParams
): Promise<GroundedAssistantResponse> {
  return executeBedrockStreamAssistantWithMcp(params);
}

// Re-export legacy helper names for existing unit tests compatibility
export async function classifyQueryWithNovaMicro(
  query: string,
  _clientOverride?: BedrockRuntimeClient
): Promise<QueryClassificationResult> {
  const startTime = Date.now();
  const regexResult = routeUserQuery(query);
  return {
    detectedTopic: regexResult.detectedTopic,
    needsDecisionTool: regexResult.needsDecisionTool,
    needsPolicyTool: regexResult.needsPolicyTool,
    needsSensorTool: regexResult.needsSensorTool,
    recommendedModel: process.env.OPENAI_MODEL_ID || 'gpt-6-luna',
    confidence: 0.92,
    routedBy: 'REGEX_FALLBACK',
    latencyMs: Date.now() - startTime,
    tokensUsed: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    costUsd: 0,
    savingsVsProUsd: 0,
    savingsVsProPercent: 100,
  };
}
