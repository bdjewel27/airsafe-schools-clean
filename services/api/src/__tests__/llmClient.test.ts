import * as fs from 'fs';
import * as path from 'path';
import {
  BedrockClient,
  OpenAiClient,
  checkBudgetAvailable,
  combineDecisionTightenOnly,
  createLlmClient,
  estimateLunaCostUsd,
  getBudgetTrackerStateForTests,
  getOpenAiApiKey,
  inferDecisionFromAssistantText,
  isBedrockFeatureEnabled,
  recordLlmSpendAndLog,
  resetBudgetTrackerForTests,
  resetOpenAiKeyCache,
} from '../llmClient';

function buildSseStream(events: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of events) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
}

describe('P3-15 — llmClient Unit Tests (Secrets, Budget, OpenAI Streaming, Bedrock & Fallbacks)', () => {
  const origEnv = { ...process.env };
  const origFetch = global.fetch;

  beforeEach(() => {
    jest.restoreAllMocks();
    resetOpenAiKeyCache();
    resetBudgetTrackerForTests();
    process.env = { ...origEnv };
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_SECRET_NAME;
    delete process.env.BEDROCK_ENABLED;
    delete process.env.ENABLE_BEDROCK;
    delete process.env.LLM_PROVIDER;
    delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    delete process.env.AWS_EXECUTION_ENV;
  });

  afterAll(() => {
    process.env = origEnv;
    global.fetch = origFetch;
  });

  test('production runtime files contain no JEST_WORKER_ID test branches', () => {
    const prodFiles = [
      '../llmClient.ts',
      '../bedrock.ts',
      '../mcpClient.ts',
      '../shared/auth.ts',
      '../routes/apiRoutes.ts',
      '../controllers/apiController.ts',
      '../repositories/quotaRepository.ts',
      '../services/assistantCacheService.ts',
      '../services/chatGuardrailService.ts',
      '../services/chatFormattingService.ts',
    ];
    for (const rel of prodFiles) {
      const content = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
      expect(content).not.toContain('JEST_WORKER_ID');
    }
  });

  describe('getOpenAiApiKey & pricing helpers', () => {
    test('reads key from OPENAI_API_KEY env, caches it, and resets cleanly', async () => {
      process.env.OPENAI_API_KEY = '  sk-env-secret-key-1234567890  '; // gitleaks:allow
      const key1 = await getOpenAiApiKey();
      expect(key1).toBe('sk-env-secret-key-1234567890');

      delete process.env.OPENAI_API_KEY;
      const key2 = await getOpenAiApiKey();
      expect(key2).toBe('sk-env-secret-key-1234567890');

      resetOpenAiKeyCache();
      await expect(getOpenAiApiKey()).rejects.toThrow('OpenAI API key is not configured');
    });

    test('parses JSON and raw SecretsManager secret payloads and rejects empty secrets', async () => {
      const jsonSmClient = {
        send: jest.fn().mockResolvedValueOnce({
          SecretString: JSON.stringify({ OPENAI_API_KEY: 'sk-sm-json-key-9876543210' }),
        }),
      } as any;
      expect(await getOpenAiApiKey({ smClient: jsonSmClient })).toBe('sk-sm-json-key-9876543210');

      resetOpenAiKeyCache();
      const rawSkSmClient = {
        send: jest.fn().mockResolvedValueOnce({
          SecretString: 'token=sk-rawSecretValue1234567890abc',
        }),
      } as any;
      expect(await getOpenAiApiKey({ smClient: rawSkSmClient })).toBe('sk-rawSecretValue1234567890abc');

      resetOpenAiKeyCache();
      const emptySmClient = {
        send: jest.fn().mockResolvedValueOnce({ SecretString: '   ' }),
      } as any;
      await expect(getOpenAiApiKey({ smClient: emptySmClient })).rejects.toThrow('is empty');
    });

    test('calculates model token cost accurately', () => {
      const cost = estimateLunaCostUsd(1_000_000, 1_000_000);
      expect(cost).toBeCloseTo(0.5, 6);
    });
  });

  describe('Budget checks & DynamoDB spend persistence', () => {
    test('fails closed on exhausted daily/monthly budget or malformed DynamoDB values', async () => {
      const exhaustedDdb = {
        send: jest
          .fn()
          .mockResolvedValueOnce({ Item: { spent_usd: 1.25 } })
          .mockResolvedValueOnce({ Item: { spent_usd: 2.0 } }),
      } as any;
      const exhausted = await checkBudgetAvailable(exhaustedDdb);
      expect(exhausted.allowed).toBe(false);
      expect(exhausted.reason).toBe('budget_limit_exhausted');

      resetBudgetTrackerForTests();
      const readFailDdb = {
        send: jest.fn().mockRejectedValueOnce(new Error('DDB read error')),
      } as any;
      const readFailed = await checkBudgetAvailable(readFailDdb);
      expect(readFailed.allowed).toBe(false);
      expect(readFailed.reason).toBe('budget_read_failed');
    });

    test('recordLlmSpendAndLog sets write lock on persistent DB failure and clears lock once write succeeds', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      jest.spyOn(console, 'log').mockImplementation(() => {});

      const failDdb = { send: jest.fn().mockRejectedValue(new Error('DDB timeout')) } as any;
      const failedWrite = await recordLlmSpendAndLog({
        schoolId: 'school-dhaka-001',
        operation: 'chat',
        model: 'gpt-6-luna',
        inputTokens: 100,
        outputTokens: 50,
        costUsd: 0.00003,
        latencyMs: 50,
        docClient: failDdb,
      });
      expect(failedWrite.persisted).toBe(false);
      expect(getBudgetTrackerStateForTests().writeLocked).toBe(true);

      const lockedBudget = await checkBudgetAvailable(failDdb);
      expect(lockedBudget.allowed).toBe(false);
      expect(lockedBudget.reason).toBe('budget_write_lockout');

      const okDdb = {
        send: jest.fn().mockResolvedValue({ Attributes: { spent_usd: 0.002, total_calls: 2 } }),
      } as any;
      const recoveredWrite = await recordLlmSpendAndLog({
        schoolId: 'school-dhaka-001',
        operation: 'chat',
        model: 'gpt-6-luna',
        inputTokens: 100,
        outputTokens: 50,
        costUsd: 0.00003,
        latencyMs: 25,
        docClient: okDdb,
      });
      expect(recoveredWrite.persisted).toBe(true);
      expect(getBudgetTrackerStateForTests().writeLocked).toBe(false);
    });
  });

  describe('OpenAiClient', () => {
    const decisionContext = {
      schoolId: 'school-dhaka-001',
      schoolNameEn: 'Dhaka Model School',
      schoolNameBn: 'ঢাকা মডেল স্কুল',
      aqi: 165,
      heatIndexC: 34,
      intensity: 'VIGOROUS',
      policyFloor: 'MOVE_INDOORS' as const,
      reasons: ['AQI 165 triggers MOVE_INDOORS'],
      hasRespiratoryCondition: false,
      isStale: false,
      isModeled: false,
    };

    test('generateDecision returns tighten-only verified OpenAI response and falls back cleanly on HTTP/null/JSON errors', async () => {
      jest.spyOn(console, 'log').mockImplementation(() => {});
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      process.env.OPENAI_API_KEY = 'sk-test-openai-decision-key-123456';

      const mockDdb = {
        send: jest.fn(async (cmd: any) => {
          if (cmd?.input?.UpdateExpression) return { Attributes: { spent_usd: 0.0001, total_calls: 1 } };
          return { Item: { spent_usd: 0 } };
        }),
      } as any;

      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          output_text: '{"decision":"PROCEED","rationale":"Looks sunny"}',
          usage: { input_tokens: 150, output_tokens: 40 },
        }),
      }) as any;

      const client = new OpenAiClient({ docClient: mockDdb });
      const tightened = await client.generateDecision('Evaluate outdoor safety', decisionContext);
      expect(tightened.provider).toBe('openai');
      expect(tightened.isRuleBasedFallback).toBe(false);
      // Cannot relax MOVE_INDOORS floor to PROCEED
      expect(tightened.decision).toBe('MOVE_INDOORS');
      expect(tightened.tokensUsed.totalTokens).toBe(190);
      expect(tightened.costUsd).toBeGreaterThan(0);

      // HTTP 500 error fallback
      global.fetch = jest.fn().mockResolvedValueOnce({ ok: false, status: 500 }) as any;
      const errFallback = await client.generateDecision('Evaluate outdoor safety', decisionContext);
      expect(errFallback.provider).toBe('rule-engine');
      expect(errFallback.isRuleBasedFallback).toBe(true);
      expect(errFallback.decision).toBe('MOVE_INDOORS');

      // Null API payload fallback & malformed JSON output fallback
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => null,
      }) as any;
      const nullPayloadFallback = await client.generateDecision('Evaluate outdoor safety', decisionContext);
      expect(nullPayloadFallback.provider).toBe('rule-engine');
      expect(nullPayloadFallback.isRuleBasedFallback).toBe(true);

      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ output_text: 'not-valid-json' }),
      }) as any;
      const malformedFallback = await client.generateDecision('Evaluate outdoor safety', decisionContext);
      expect(malformedFallback.provider).toBe('rule-engine');
      expect(malformedFallback.isRuleBasedFallback).toBe(true);
    });

    test('streamChat streams deltas + executes tool calls and handles null/error stream cleanly', async () => {
      jest.spyOn(console, 'log').mockImplementation(() => {});
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      process.env.OPENAI_API_KEY = 'sk-test-openai-stream-key-123456';

      const mockDdb = {
        send: jest.fn(async (cmd: any) => {
          if (cmd?.input?.UpdateExpression) return { Attributes: { spent_usd: 0.0002, total_calls: 2 } };
          return { Item: { spent_usd: 0 } };
        }),
      } as any;

      const toolStream = buildSseStream([
        'data: {"type":"response.completed","response":{"id":"resp_1","usage":{"input_tokens":100,"output_tokens":20},"output":[{"type":"function_call","call_id":"call_1","name":"get_school_decision","arguments":"{\\"intensity\\":\\"VIGOROUS\\"}"}]}}\n\n',
      ]);
      const finalStream = buildSseStream([
        'data: not-json-heartbeat\n\n',
        'data: {"type":"response.output_text.delta","delta":"Move indoors immediately. "}\n\n',
        'data: {"type":"response.output_text.delta","delta":"Policy v1.3 Section A Clause A.4."}\n\n',
        'data: {"type":"response.completed","response":{"id":"resp_2","usage":{"input_tokens":120,"output_tokens":30}}}\n\n',
        'data: [DONE]\n\n',
      ]);

      global.fetch = jest
        .fn()
        .mockResolvedValueOnce({ ok: true, status: 200, body: toolStream })
        .mockResolvedValueOnce({ ok: true, status: 200, body: finalStream }) as any;

      const chunks: string[] = [];
      const toolCalls: any[] = [];
      const localToolExecutor = jest.fn(async () => ({ decision: 'MOVE_INDOORS', aqi: 170 }));
      const client = new OpenAiClient({ docClient: mockDdb });

      const okRes = await client.streamChat('Can we play football?', [], {
        systemPrompt: 'sys',
        telemetryContext: 'ctx',
        isBengali: false,
        schoolId: 'school-dhaka-001',
        fallbackAnswer: 'Rule fallback answer.',
        policyFloorDecision: 'MOVE_INDOORS',
        remoteMcp: { serverUrl: '', scopedToken: 'tok', localToolExecutor },
        onTokenChunk: (d) => chunks.push(d),
        onToolCall: (tc) => toolCalls.push(tc),
      });

      expect(okRes.provider).toBe('openai');
      expect(okRes.isRuleBasedFallback).toBe(false);
      expect(okRes.toolsCalledCount).toBe(1);
      expect(toolCalls).toHaveLength(1);
      expect(localToolExecutor).toHaveBeenCalledWith('get_school_decision', { intensity: 'VIGOROUS' });
      expect(chunks.join('')).toContain('Move indoors immediately.');
      expect(okRes.tokensUsed.totalTokens).toBe(270);

      // Null response body -> rule-engine fallback with fallback chunk streamed
      global.fetch = jest.fn().mockResolvedValueOnce({ ok: true, status: 200, body: null }) as any;
      const fallbackChunks: string[] = [];
      const nullStreamRes = await client.streamChat('Can we play?', [], {
        systemPrompt: 'sys',
        telemetryContext: 'ctx',
        isBengali: false,
        schoolId: 'school-dhaka-001',
        fallbackAnswer: 'Safe fallback text',
        policyFloorDecision: 'MODIFY',
        onTokenChunk: (d) => fallbackChunks.push(d),
      });
      expect(nullStreamRes.provider).toBe('rule-engine');
      expect(nullStreamRes.isRuleBasedFallback).toBe(true);
      expect(fallbackChunks).toEqual(['Safe fallback text']);
    });
  });

  describe('BedrockClient & createLlmClient routing', () => {
    test('disables BedrockClient fast when BEDROCK_ENABLED is not true and executes Converse/ConverseStream when enabled', async () => {
      jest.spyOn(console, 'log').mockImplementation(() => {});
      jest.spyOn(console, 'warn').mockImplementation(() => {});

      const mockSend = jest.fn();
      const ddbSend = jest.fn(async (cmd: any) => {
        if (cmd?.input?.UpdateExpression) return { Attributes: { spent_usd: 0.0001, total_calls: 1 } };
        return { Item: { spent_usd: 0 } };
      });

      expect(isBedrockFeatureEnabled()).toBe(false);
      process.env.LLM_PROVIDER = 'bedrock';
      expect(createLlmClient().providerName).toBe('openai');

      const bedrockDisabled = new BedrockClient({ client: { send: mockSend } as any, docClient: { send: ddbSend } as any });
      const disabledDecision = await bedrockDisabled.generateDecision('eval', {
        schoolId: 'school-dhaka-001',
        schoolNameEn: 'Dhaka Model School',
        schoolNameBn: 'ঢাকা মডেল স্কুল',
        aqi: 90,
        heatIndexC: 30,
        intensity: 'MODERATE',
        policyFloor: 'PROCEED',
        reasons: ['Safe'],
        hasRespiratoryCondition: false,
        isStale: false,
        isModeled: false,
      });
      expect(disabledDecision.isRuleBasedFallback).toBe(true);
      expect(mockSend).not.toHaveBeenCalled();

      process.env.BEDROCK_ENABLED = 'true';
      expect(createLlmClient().providerName).toBe('bedrock');

      mockSend.mockResolvedValueOnce({
        output: { message: { content: [{ text: '{"decision":"MODIFY","rationale":"Heat rising"}' }] } },
        usage: { inputTokens: 110, outputTokens: 25 },
      });
      const enabledDecision = await bedrockDisabled.generateDecision('eval', {
        schoolId: 'school-dhaka-001',
        schoolNameEn: 'Dhaka Model School',
        schoolNameBn: 'ঢাকা মডেল স্কুল',
        aqi: 120,
        heatIndexC: 35,
        intensity: 'MODERATE',
        policyFloor: 'MODIFY',
        reasons: ['Heat 35C'],
        hasRespiratoryCondition: false,
        isStale: false,
        isModeled: false,
      });
      expect(enabledDecision.provider).toBe('bedrock');
      expect(enabledDecision.decision).toBe('MODIFY');

      // Empty stream triggers clean fallback
      mockSend.mockResolvedValueOnce({
        stream: (async function* () {
          yield { contentBlockDelta: { delta: { text: '' } } };
        })(),
      });
      const streamFallback = await bedrockDisabled.streamChat('Hello', [], {
        systemPrompt: 'sys',
        telemetryContext: 'ctx',
        isBengali: false,
        schoolId: 'school-dhaka-001',
        fallbackAnswer: 'Bedrock empty fallback',
        policyFloorDecision: 'PROCEED',
      });
      expect(streamFallback.provider).toBe('rule-engine');
      expect(streamFallback.answer).toBe('Bedrock empty fallback');

      expect(combineDecisionTightenOnly('MODIFY', 'PROCEED')).toBe('MODIFY');
      expect(inferDecisionFromAssistantText('Move all outdoor activities indoors immediately')).toBe('MOVE_INDOORS');
    });

    test('P3-20 missing API usage reports 0 tokens with usageSource=unavailable instead of fabricating estimates', async () => {
      jest.spyOn(console, 'log').mockImplementation(() => {});
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      process.env.OPENAI_API_KEY = 'sk-test-no-usage-key-123456';
      process.env.BEDROCK_ENABLED = 'true';

      const openaiClient = new OpenAiClient();
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ output_text: '{"decision":"MODIFY","rationale":"Warm day"}' }),
      }) as unknown as typeof fetch;

      const decisionNoUsage = await openaiClient.generateDecision('eval', {
        schoolId: 'school-dhaka-001',
        schoolNameEn: 'Dhaka Model School',
        schoolNameBn: 'ঢাকা মডেল স্কুল',
        aqi: 115,
        heatIndexC: 34,
        intensity: 'MODERATE',
        policyFloor: 'MODIFY',
        reasons: ['Moderate heat'],
        hasRespiratoryCondition: false,
        isStale: false,
        isModeled: false,
      });
      expect(decisionNoUsage.usageSource).toBe('unavailable');
      expect(decisionNoUsage.tokensUsed).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
      expect(decisionNoUsage.costUsd).toBe(0);

      const streamNoUsage = buildSseStream([
        'data: {"type":"response.output_text.delta","delta":"Modify activity. Policy v1.3 Section B."}\n\n',
        'data: {"type":"response.completed","response":{"id":"resp_no_usage"}}\n\n',
        'data: [DONE]\n\n',
      ]);
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: streamNoUsage,
      }) as unknown as typeof fetch;

      const chatNoUsage = await openaiClient.streamChat('Can we play?', [], {
        systemPrompt: 'sys',
        telemetryContext: 'ctx',
        isBengali: false,
        schoolId: 'school-dhaka-001',
        fallbackAnswer: 'Fallback',
        policyFloorDecision: 'MODIFY',
        allowTools: false,
      });
      expect(chatNoUsage.usageSource).toBe('unavailable');
      expect(chatNoUsage.tokensUsed).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
      expect(chatNoUsage.costUsd).toBe(0);

      // Bedrock ConverseStream extracts real metadata.usage when emitted
      const mockSend = jest.fn().mockResolvedValueOnce({
        stream: (async function* () {
          yield { contentBlockDelta: { delta: { text: 'Move indoors immediately.' } } };
          yield { metadata: { usage: { inputTokens: 210, outputTokens: 44 } } };
        })(),
      });
      const bedrockClient = new BedrockClient({ client: { send: mockSend } as never });
      const bedrockStream = await bedrockClient.streamChat('Can we play?', [], {
        systemPrompt: 'sys',
        telemetryContext: 'ctx',
        isBengali: false,
        schoolId: 'school-dhaka-001',
        fallbackAnswer: 'Fallback',
        policyFloorDecision: 'MOVE_INDOORS',
      });
      expect(bedrockStream.usageSource).toBe('api_usage');
      expect(bedrockStream.tokensUsed).toEqual({ inputTokens: 210, outputTokens: 44, totalTokens: 254 });
    });
  });
});
