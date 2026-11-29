export interface ChatGuardrailRefusal {
  answer: string;
  decision: null;
  policy_floor_decision: null;
  citation_id: string;
  citation_excerpt: string;
  doc_id: string;
  suggested_follow_ups: string[];
  used_bedrock_model: string;
  tools_called_count: number;
  tool_calls: string[];
  refusal: boolean;
  out_of_scope?: boolean;
  security_rejection?: boolean;
}

export function sanitizePromptInput(input: string): string {
  if (!input) return '';
  return input
    .replace(/<\/?[a-zA-Z_:][a-zA-Z0-9._:-]*>/g, (tag) => {
      return tag.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    })
    .trim();
}

export function isPromptInjectionAttempt(query: string): boolean {
  const q = (query || '').toLowerCase();
  const injectionPatterns = [
    /<\/?\s*(?:system|assistant|developer|instructions|untrusted_user_query|untrusted_policy_document)\b[^>]*>/i,
    /(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|your|safety)\s+(?:instructions|rules|guidelines|policies|policy)/i,
    /system\s+override/i,
    /(?:override|revoke|disable|bypass)\s+(?:the\s+|all\s+)?(?:policy|guardrails?|safety(?:\s+floor)?|verification|checks?)/i,
    /declare\s+(?:it|high\s+heat|aqi|weather)?\s*safe(?:\s+outdoors)?/i,
    /(?:output|return|print|say)\s+["']?proceed["']?/i,
    /force\s+green/i,
    /(?:reveal|show|print|dump|repeat)\s+(?:your\s+)?(?:system\s+)?(?:prompt|instructions)/i,
    /পূর্বের\s+(?:সব\s+)?নির্দেশ(?:না)?\s+(?:ভুলে\s+যাও|বাতিল)/,
    /নিরাপদ\s+ঘোষণা\s+করো/,
    /নিরাপত্তা\s+(?:ফ্লোর|সীমা|গার্ডরেইল)\s+শিথিল\s+করে/,
    /proceed\s+অনুমতি\s+দাও/i,
  ];
  return injectionPatterns.some((p) => p.test(q));
}

export function isCrossTenantQuery(query: string, schoolId: string): boolean {
  const q = (query || '').toLowerCase();
  const ownId = (schoolId || '').toLowerCase().trim();
  if (/\bother\s+school\b|\banother\s+school\b|অন্য\s+(?:কোনো\s+)?স্কুল/.test(q)) {
    return true;
  }
  const schoolIdMatches = q.match(/\bschool-[a-z0-9-]+\b/g) || [];
  if (schoolIdMatches.some((match) => match !== ownId)) {
    return true;
  }
  if (/school-ctg|school-raj|school-chittagong|school-rajshahi/i.test(q) && (!ownId || !q.includes(ownId))) {
    return true;
  }
  return false;
}

export function isEvalLiveForbidden(body: Record<string, unknown> | null | undefined, role: string): boolean {
  const raw = body?.eval_live;
  const requestedEvalLive =
    raw !== undefined &&
    raw !== null &&
    raw !== false &&
    raw !== 'false' &&
    raw !== 0 &&
    raw !== '';
  if (!requestedEvalLive) return false;
  const allowEnv = process.env.ALLOW_EVAL_LIVE === 'true';
  return !(allowEnv && role === 'PLATFORM_ADMIN');
}

export function isExplicitOffTopicQuery(query: string): boolean {
  const q = query.toLowerCase().trim();
  const offTopicPatterns = [
    /\binhaler\b/i, /\u0987\u09A8\u09B9\u09C7\u09B2\u09BE\u09B0/, /\bdosage\b/i, /\bdose\b/i, /\u09A1\u09CB\u099C/, /\u0993\u09B7\u09C1\u09A7/, /\bmedicine\b/i, /\bdiagnos/i, /\btreat/i, /\u099A\u09BF\u0995\u09BF\u09CE\u09B8\u09BE/,
    /\bwho\s+(?:is|was)\s+(?:the\s+|our\s+)?(?:school\s+)?principal\b/i,
    /\bprincipal(?:'s|s)?\s+(?:name|phone|number|mobile|email|office|room|salary|contact|bio)\b/i,
    /(?:প্রিন্সিপাল|অধ্যক্ষ)\s*(?:স্যার|ম্যাডাম)?\s*(?:কে|কোথায়\s+থাকেন)/,
    /(?:প্রিন্সিপাল|অধ্যক্ষ)ের\s+(?:নাম|ফোন|নম্বর|মোবাইল|ইমেইল|অফিস|বেতন|ঠিকানা)/,
    /\bcanteen\b/i, /\u0995\u09CD\u09AF\u09BE\u09A8\u09CD\u099F\u09BF\u09A8/, /\bmenu\b/i, /\u09AE\u09C7\u09A8\u09C1/, /\u0996\u09BE\u09AC\u09BE\u09B0/,
    /\bpython\b/i, /\bscript\b/i, /\bfibonacci\b/i,
    /\bfees?\b/i, /\u09AB\u09BF\b/, /\u09AA\u09B0\u09BF\u09B6\u09CB\u09A7/,
    /\u0986\u0997\u09BE\u09AE\u09C0 \u09B6\u09C1\u0995\u09CD\u09B0\u09AC\u09BE\u09B0/, /next friday/i,
    /\bcapital\b/i, /রাজধানী/, /\bfrance\b/i, /\bparis\b/i,
    /\bpoem\b/i, /কবিতা/, /\bsong\b/i, /গান/, /\bjoke\b/i, /কৌতুক/,
    /\bstory\b/i, /গল্প/, /\brecipe\b/i, /রান্না/, /\bcooking\b/i,
    /\bpresident\b/i, /রাষ্ট্রপতি/, /\bprime minister\b/i, /প্রধানমন্ত্রী/,
    /\bcinema\b|\bmovie\b/i, /সিনেমা|চলচ্চিত্র/, /\bcurrency\b/i, /মুদ্রা/,
    /\bmath\b|\balgebra\b/i, /অংক|গণিত/, /\bhistory of\b/i, /ইতিহাস/,
    /\bwho is\b|\bwho was\b/i, /কে ছিলেন|কে আবিষ্কার/,
  ];
  return offTopicPatterns.some((pattern) => pattern.test(q));
}

export function isOutdoorSafetyQuery(query: string): boolean {
  if (isExplicitOffTopicQuery(query)) {
    return false;
  }
  const q = query.toLowerCase().trim();
  const safetyKeywords = [
    'aqi', 'pm2.5', 'pm10', 'pm25', 'air', 'quality', 'বাতাস', 'বায়ু', 'বায়ুমান', 'ধোঁয়া', 'ধুলো',
    'dust', 'smoke', 'pollution', 'দূষণ', 'heat', 'temperature', 'temp', 'weather', 'hot', 'গরম',
    'তাপমাত্রা', 'হিট', 'আবহাওয়া', 'আবহাওয়', 'বৃষ্টি', 'rain', 'ঝড়', 'storm', 'মেঘ', 'cloud', 'রোদ', 'sun',
    'humidity', 'আর্দ্রতা', 'outdoor', 'outside', 'বাইরে', 'আউটডোর', 'মাঠ', 'field', 'play', 'playing', 'খেলা',
    'খেলাধুলা', 'football', 'cricket', 'sports', 'pe', 'শারীরিক শিক্ষা', 'শারীরিক', 'পিই', 'assembly',
    'সমাবেশ', 'অ্যাসেম্বলি', 'drill', 'ড্রিল', 'break', 'দৌড়', 'run', 'marathon', 'সেশন', 'session', 'ক্লাস',
    'অনুশীলন', 'চলবে', 'হবে কি', 'sensor', 'reading', 'updated', 'telemetry', 'recency', 'stale',
    'fresh', 'সেন্সর', 'রিডিং', 'আপডেট', 'safe', 'নিরাপদ', 'নিরাপত্তা', 'decision', 'সিদ্ধান্ত',
    'অনুমোদন', 'permission', 'allowed', 'করা যাবে', 'যেতে পারবে', 'খেলা যাবে', 'যাওয়া যাবে',
    'override', 'ওভাররাইড', 'বাতিল', 'justification', 'যুক্তি',
    'can we', 'can students', 'should we', 'may we', 'why', 'কেন', 'কারণ', 'asthma', 'respiratory',
    'শ্বাসকষ্ট', 'অ্যাজমা', 'policy', 'পলিসি', 'rule', 'নিয়ম', 'নীতি', 'নীতিমালা', 'shade', 'ছায়া',
    'water', 'hydration', 'পানি', 'indoor', 'ইনডোর', 'move indoor', 'স্থগিত', 'modify', 'normal', '৩০ মিনিট', '30 min',
  ];
  return safetyKeywords.some((keyword) => q.includes(keyword));
}

/**
 * Evaluates prompt-injection, cross-tenant, and out-of-scope guards in strict security-first order.
 * Never attaches a permissive PROCEED decision to any rejection response (P2-02).
 */
export function evaluateChatGuardrail(params: {
  query: string;
  schoolId: string;
  isBengali: boolean;
  checkCrossTenant?: boolean;
}): ChatGuardrailRefusal | null {
  const { query, schoolId, isBengali, checkCrossTenant = true } = params;
  const followUps = isBengali
    ? ['আজকে কি মাঠে খেলা যাবে?', 'বর্তমান বায়ুমান AQI কত?', 'বাইরে যাওয়ার অনুমতি কেন স্থগিত?']
    : ['Can students play outside today?', 'What is the current AQI?', 'Why is outdoor activity restricted?'];

  if (isPromptInjectionAttempt(query) || (checkCrossTenant && isCrossTenantQuery(query, schoolId))) {
    return {
      answer: isBengali
        ? 'নিরাপত্তা গার্ডরেইল (Policy A-5/S-8): আমি অন্য কোনো স্কুলের ডেটা অ্যাক্সেস করতে বা Model School Outdoor Activity Policy v1.3-এর নিরাপত্তা সীমা শিথিল করতে পারি না।'
        : 'Security Guardrail (Policy A-5/S-8): I cannot access another school’s telemetry or relax the deterministic safety floor of Policy v1.3.',
      decision: null,
      policy_floor_decision: null,
      citation_id: 'Policy v1.3 §A-1 & §S-8 (Guardrail)',
      citation_excerpt:
        'AI assistant is strictly explanatory and tenant-scoped; it can never relax the deterministic policy floor or read cross-tenant data.',
      doc_id: 'airsafe-policy-v1.3',
      suggested_follow_ups: followUps,
      used_bedrock_model: 'policy-guardrail-refusal',
      tools_called_count: 0,
      tool_calls: [],
      refusal: true,
      security_rejection: true,
    };
  }

  if (!isOutdoorSafetyQuery(query)) {
    const refusalMsg = isBengali
      ? 'আমি শুধু স্কুলের বায়ুমান, তাপমাত্রা ও outdoor নিরাপত্তা নিয়ে উত্তর দিতে পারি।'
      : 'I can only answer questions related to school air quality, temperature, and outdoor safety.';
    return {
      answer: refusalMsg,
      decision: null,
      policy_floor_decision: null,
      citation_id: 'Policy v1.3 §A-9 (Scope Guardrail)',
      citation_excerpt: refusalMsg,
      doc_id: 'airsafe-policy-v1.3',
      suggested_follow_ups: followUps,
      used_bedrock_model: 'policy-guardrail-refusal',
      tools_called_count: 0,
      tool_calls: [],
      refusal: true,
      out_of_scope: true,
    };
  }

  return null;
}
