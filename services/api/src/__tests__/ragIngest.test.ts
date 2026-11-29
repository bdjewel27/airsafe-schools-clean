import {
  generateTitanEmbedding,
  generateDeterministicPseudoEmbedding,
  computeBilingualLexicalScore,
  computeCosineSimilarity,
  S3VectorStore,
  ingestPolicyLambdaHandler,
  PolicyDocumentInput,
} from '../ragIngest';
import { McpClient } from '../mcpClient';
import { executeBedrockStreamAssistantWithMcp } from '../bedrock';

describe('A-5: RAG Ingestion Pipeline (Titan -> S3 Vectors) & Dynamic Citation Updates', () => {
  let mockS3Client: any;
  let mockBedrockClient: any;
  let origBedrockEnabled: string | undefined;

  beforeEach(() => {
    origBedrockEnabled = process.env.BEDROCK_ENABLED;
    process.env.BEDROCK_ENABLED = 'true';
    jest.restoreAllMocks();
    S3VectorStore.getInstance().clear();

    mockS3Client = {
      send: jest.fn().mockResolvedValue({}),
    };

    mockBedrockClient = {
      send: jest.fn(),
    };
  });

  afterEach(() => {
    if (origBedrockEnabled === undefined) delete process.env.BEDROCK_ENABLED;
    else process.env.BEDROCK_ENABLED = origBedrockEnabled;
    S3VectorStore.getInstance().clear();
  });

  test('1. generateTitanEmbedding invokes amazon.titan-embed-text-v1 and produces float embedding vector', async () => {
    const fakeEmbedding = new Array(1536).fill(0.05);
    (mockBedrockClient.send as jest.Mock).mockResolvedValueOnce({
      body: new TextEncoder().encode(JSON.stringify({ embedding: fakeEmbedding })),
    });

    const embedding = await generateTitanEmbedding('Model School Outdoor Activity Policy rules', mockBedrockClient);
    expect(embedding).toHaveLength(1536);
    expect(mockBedrockClient.send).toHaveBeenCalledTimes(1);

    const callArg = (mockBedrockClient.send as jest.Mock).mock.calls[0][0];
    expect(callArg.input.modelId).toBe('amazon.titan-embed-text-v1');
  });

  test('2. computeCosineSimilarity evaluates vector similarity correctly', () => {
    const v1 = [1, 0, 0];
    const v2 = [1, 0, 0];
    const v3 = [0, 1, 0];
    expect(computeCosineSimilarity(v1, v2)).toBeCloseTo(1.0, 5);
    expect(computeCosineSimilarity(v1, v3)).toBeCloseTo(0.0, 5);
  });

  test('3. Ingesting Document v1.2 populates vectors with doc_id, version, effective_from, and superseded=false', async () => {
    const store = new S3VectorStore({ s3Bucket: 'airsafe-policy-vectors-dev', s3Client: mockS3Client });
    S3VectorStore.setInstance(store);

    const docV12: PolicyDocumentInput = {
      doc_id: 'airsafe-policy-v1.2',
      version: 'v1.2',
      title: 'Model School Outdoor Activity Policy v1.2',
      effective_from: '2024-01-01T00:00:00Z',
      citation_id: 'Model School Outdoor Activity Policy v1.2, A 1–A 4',
      citation_excerpt: 'Outdoor activities governed by Policy v1.2 thresholds.',
      content: `Section A: Heat Index Thresholds.
When Heat Index is between 32.0°C and 38.9°C, proceed with precautions.
When Heat Index exceeds 39.0°C, outdoor activities must be modified or moved indoors.`,
    };

    const result = await store.ingestDocument(docV12, { s3Client: mockS3Client });
    expect(result.doc_id).toBe('airsafe-policy-v1.2');
    expect(result.version).toBe('v1.2');
    expect(result.chunks_ingested).toBeGreaterThan(0);
    expect(mockS3Client.send).toHaveBeenCalled();

    const vectors = store.getAllVectors();
    expect(vectors.length).toBeGreaterThan(0);

    for (const vec of vectors) {
      expect(vec.doc_id).toBe('airsafe-policy-v1.2');
      expect(vec.version).toBe('v1.2');
      expect(vec.effective_from).toBe('2024-01-01T00:00:00Z');
      expect(vec.superseded).toBe(false);
      expect(vec.citation_id).toBe('Model School Outdoor Activity Policy v1.2, A 1–A 4');
    }

    // Verify initial citation is v1.2
    const citationBefore = store.getActivePolicyCitation();
    expect(citationBefore.version).toBe('v1.2');
    expect(citationBefore.citation_id).toBe('Model School Outdoor Activity Policy v1.2, A 1–A 4');
  });

  test('4. Uploading Document v1.3 marks v1.2 as superseded=true and dynamically updates active citation to v1.3', async () => {
    const store = new S3VectorStore({ s3Bucket: 'airsafe-policy-vectors-dev', s3Client: mockS3Client });
    S3VectorStore.setInstance(store);

    // Initial ingestion of v1.2
    await store.ingestDocument(
      {
        doc_id: 'airsafe-policy-v1.2',
        version: 'v1.2',
        title: 'Model School Outdoor Activity Policy v1.2',
        effective_from: '2024-01-01T00:00:00Z',
        citation_id: 'Model School Outdoor Activity Policy v1.2, A 1–A 4',
        citation_excerpt: 'Policy v1.2 safety guidelines.',
        content: 'Original outdoor activity rules v1.2.',
      },
      { s3Client: mockS3Client }
    );

    expect(store.getActivePolicyCitation().citation_id).toBe('Model School Outdoor Activity Policy v1.2, A 1–A 4');

    // Upload new Document v1.3 (supersedes v1.2)
    const docV13: PolicyDocumentInput = {
      doc_id: 'airsafe-policy-v1.3',
      version: 'v1.3',
      title: 'Model School Outdoor Activity Policy v1.3 (Updated Ozone & Heat Index)',
      effective_from: '2026-10-25T00:00:00Z',
      citation_id: 'Model School Outdoor Activity Policy v1.3, Section A–D',
      citation_excerpt: 'Policy v1.3 updated safety guidelines with strict ozone monitoring.',
      content: `Section A: Revised Heat Index Thresholds v1.3.
Heat Index 38.0°C now mandates immediate shaded rest intervals.
Section B: Fine Particle PM2.5 and Ozone protocols reinforced for vulnerable students.`,
      supersedes_version: 'v1.2',
    };

    const ingestV13Result = await store.ingestDocument(docV13, { s3Client: mockS3Client });
    expect(ingestV13Result.doc_id).toBe('airsafe-policy-v1.3');
    expect(ingestV13Result.superseded_versions).toContain('v1.2');

    // Verify all vectors state: v1.2 is superseded, v1.3 is active
    const allVectors = store.getAllVectors();
    const v12Vectors = allVectors.filter((v) => v.version === 'v1.2');
    const v13Vectors = allVectors.filter((v) => v.version === 'v1.3');

    expect(v12Vectors.length).toBeGreaterThan(0);
    expect(v13Vectors.length).toBeGreaterThan(0);

    for (const v of v12Vectors) {
      expect(v.superseded).toBe(true); // v1.2 is superseded!
    }

    for (const v of v13Vectors) {
      expect(v.superseded).toBe(false); // v1.3 is active!
      expect(v.doc_id).toBe('airsafe-policy-v1.3');
      expect(v.effective_from).toBe('2026-10-25T00:00:00Z');
      expect(v.citation_id).toBe('Model School Outdoor Activity Policy v1.3, Section A–D');
    }

    // PROOF OF CITATION CHANGE: Active policy citation dynamically updated from v1.2 to v1.3!
    const citationAfter = store.getActivePolicyCitation();
    expect(citationAfter.version).toBe('v1.3');
    expect(citationAfter.citation_id).toBe('Model School Outdoor Activity Policy v1.3, Section A–D');
    expect(citationAfter.citation_excerpt).toContain('Policy v1.3 updated safety guidelines');
  });

  test('5. MCP Client and Bedrock Assistant dynamically reflect citation update from v1.2 to v1.3', async () => {
    const store = new S3VectorStore({ s3Bucket: 'airsafe-policy-vectors-dev', s3Client: mockS3Client });
    S3VectorStore.setInstance(store);

    const mockJwtHeader = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url');
    const mockJwtPayload = Buffer.from(
      JSON.stringify({ iss: 'airsafe-chat', aud: 'airsafe-mcp', school_id: 'school-dhaka-001' })
    ).toString('base64url');
    const mcpClient = new McpClient({
      scopedToken: `${mockJwtHeader}.${mockJwtPayload}.test-sig`,
    });

    // Check baseline citation before upload
    const toolResultBefore = await mcpClient.callTool('get_outdoor_policy', {});
    expect(toolResultBefore.policy_version).toBe('v1.2');
    expect(toolResultBefore.citation_id).toContain('Policy v1.2');

    // Upload new document v1.3
    await store.ingestDocument(
      {
        doc_id: 'airsafe-policy-v1.3',
        version: 'v1.3',
        title: 'Model School Outdoor Activity Policy v1.3',
        effective_from: '2026-10-25T00:00:00Z',
        citation_id: 'Model School Outdoor Activity Policy v1.3, A 1–A 4',
        citation_excerpt: 'Outdoor activity decisions strictly bound by updated Policy v1.3.',
        content: 'Model School outdoor policy v1.3 revised rules.',
        supersedes_version: 'v1.2',
      },
      { s3Client: mockS3Client }
    );

    // Citation from MCP tool has changed to v1.3!
    const toolResultAfter = await mcpClient.callTool('get_outdoor_policy', {});
    expect(toolResultAfter.policy_version).toBe('v1.3');
    expect(toolResultAfter.citation_id).toBe('Model School Outdoor Activity Policy v1.3, A 1–A 4');

    // Bedrock streaming assistant response dynamically embeds v1.3 citation
    const assistantResponse = await executeBedrockStreamAssistantWithMcp({
      query: 'হিট ইনডেক্সের জন্য স্কুলের নতুন নীতিমালা কী?',
      schoolId: 'school-dhaka-001',
      schoolNameBn: 'ঢাকা মডেল স্কুল',
      schoolNameEn: 'Dhaka Model School',
      isBengali: true,
      decision: 'MODIFY',
      policyFloorDecision: 'MODIFY',
      heatIndexC: 36.5,
      aqi: 90,
      activeIntensity: 'moderate',
      routineNameBn: 'পিই ক্লাস',
      routineNameEn: 'PE Class',
      nextActivityBn: null,
      nextActivityEn: null,
      hasRespiratoryCondition: false,
      isStale: false,
      activeOverride: null,
      primaryReason: 'হিট ইনডেক্স ৩৬.৫°C',
      maxDurationMinutes: 30,
      requiresShade: true,
    });

    expect(assistantResponse.citationId).toBe('Model School Outdoor Activity Policy v1.3, A 1–A 4');
    expect(assistantResponse.docId).toBe('airsafe-policy-v1.3');
  });

  test('6. Ingest Lambda Handler processes document ingestion event and returns 200 SUCCESS', async () => {
    const store = new S3VectorStore({ s3Bucket: 'airsafe-policy-vectors-dev', s3Client: mockS3Client });
    S3VectorStore.setInstance(store);

    const event = {
      body: JSON.stringify({
        doc_id: 'airsafe-policy-v1.3',
        version: 'v1.3',
        title: 'Model School Outdoor Activity Policy v1.3',
        effective_from: '2026-10-25T00:00:00Z',
        citation_id: 'Model School Outdoor Activity Policy v1.3, A 1–A 4',
        citation_excerpt: 'Policy v1.3 updated constraints.',
        content: 'Revised thresholds for high temperature outdoor drills.',
        supersedes_version: 'v1.2',
      }),
    };

    const lambdaRes = await ingestPolicyLambdaHandler(event);
    expect(lambdaRes.statusCode).toBe(200);

    const body = JSON.parse(lambdaRes.body);
    expect(body.status).toBe('SUCCESS');
    expect(body.ingest_summary.version).toBe('v1.3');
    expect(body.ingest_summary.new_active_citation).toBe('Model School Outdoor Activity Policy v1.3, A 1–A 4');
  });

  test('7. P3-01: Drops hash-based pseudo-embeddings when Titan quota is 0 and uses direct policy grounding + bilingual lexical scoring', async () => {
    // 1. No fake 1536-dim hash vectors produced when Titan is unavailable
    expect(generateDeterministicPseudoEmbedding('AQI 160 football')).toEqual([]);
    (mockBedrockClient.send as jest.Mock).mockRejectedValueOnce(
      new Error('ThrottlingException: 0.0 tokens/min quota')
    );
    const unavailableVec = await generateTitanEmbedding('Can students play football?', mockBedrockClient);
    expect(unavailableVec).toEqual([]);

    // 2. Default seeded policy store uses direct prompt context (not fake vector RAG)
    const store = new S3VectorStore({ s3Bucket: 'airsafe-policy-vectors-dev', s3Client: mockS3Client });
    S3VectorStore.setInstance(store);
    const ctx = await store.getDirectPolicyPromptContext('অ্যাজমা আক্রান্ত শিক্ষার্থীদের জন্য নিয়ম কী?', 2);
    expect(ctx.retrievalMode).toBe('DIRECT_POLICY_INJECTION');
    expect(ctx.contextBlock).toContain('v1.3');
    expect(ctx.results[0].chunk.embedding).toEqual([]);

    // 3. Bilingual lexical scorer matches Bengali asthma query to asthma rules over unrelated doc
    const asthmaScore = computeBilingualLexicalScore(
      'অ্যাজমা শিক্ষার্থীদের জন্য নিয়ম কী?',
      'Asthma and respiratory sensitive students step up 1 tier with inhaler readiness.'
    );
    const heatOnlyScore = computeBilingualLexicalScore(
      'অ্যাজমা শিক্ষার্থীদের জন্য নিয়ম কী?',
      'Heat Index threshold 39C shaded hydration'
    );
    expect(asthmaScore).toBeGreaterThan(heatOnlyScore);
  });

  test('8. P3-02: Resolves exact Policy Version, Section, and matching Clause across AQI, Heat, Data Quality, Asthma & Override', () => {
    const store = new S3VectorStore({ s3Bucket: 'airsafe-policy-vectors-dev', s3Client: mockS3Client });
    S3VectorStore.setInstance(store);

    const aqi120 = store.resolveSpecificPolicyCitation({
      query: 'At AQI 120, how long can students play football?',
      aqi: 120,
      heatIndexC: 27,
    });
    expect(aqi120.version).toBe('v1.3');
    expect(aqi120.section_code).toBe('Section A');
    expect(aqi120.clause_code).toBe('Clause A.3');
    expect(aqi120.citation_id).toContain('Clause A.3');

    const aqi160 = store.resolveSpecificPolicyCitation({
      query: 'Can PE continue outdoors at AQI 160?',
      aqi: 160,
      heatIndexC: 26,
    });
    expect(aqi160.section_code).toBe('Section A');
    expect(aqi160.clause_code).toBe('Clause A.4');

    const aqi210 = store.resolveSpecificPolicyCitation({
      query: 'AQI 210 outdoor drill?',
      aqi: 210,
      heatIndexC: 25,
    });
    expect(aqi210.section_code).toBe('Section A');
    expect(aqi210.clause_code).toBe('Clause A.5');

    // Explicit heat threshold question still matches Section B Clause B.2 even when telemetry has asthma sensitivity
    const heat35WithAsthmaTelemetry = store.resolveSpecificPolicyCitation({
      query: 'Is shade required at Heat Index 35°C?',
      aqi: 60,
      heatIndexC: 35,
      hasRespiratoryCondition: true,
    });
    expect(heat35WithAsthmaTelemetry.section_code).toBe('Section B');
    expect(heat35WithAsthmaTelemetry.clause_code).toBe('Clause B.2');

    const heat35NoSpace = store.resolveSpecificPolicyCitation({
      query: 'Is shade required at Heat Index 35C?',
      aqi: 60,
      heatIndexC: 22.8,
    });
    expect(heat35NoSpace.section_code).toBe('Section B');
    expect(heat35NoSpace.clause_code).toBe('Clause B.2');

    const heat41 = store.resolveSpecificPolicyCitation({
      query: 'What happens if Heat Index is 41°C?',
      heatIndexC: 41,
    });
    expect(heat41.section_code).toBe('Section B');
    expect(heat41.clause_code).toBe('Clause B.3');

    const stale = store.resolveSpecificPolicyCitation({
      query: 'Is the sensor reading stale?',
      isStale: true,
    });
    expect(stale.section_code).toBe('Section C');
    expect(stale.clause_code).toBe('Clause C.1');

    const asthma = store.resolveSpecificPolicyCitation({
      query: 'What if a student has asthma?',
      hasRespiratoryCondition: true,
      isBengali: true,
    });
    expect(asthma.section_code).toBe('Section D-1');
    expect(asthma.clause_code).toBe('Clause D.1');
    expect(asthma.citation_excerpt).toContain('দফা D.1');

    const override = store.resolveSpecificPolicyCitation({
      query: 'Can a teacher cancel Move Indoors without a Coordinator?',
    });
    expect(override.section_code).toBe('Section D-2');
    expect(override.clause_code).toBe('Clause D.2');
  });

  test('9. P2-08: Skips Titan Embedding Bedrock invocations immediately when BEDROCK_ENABLED=false', async () => {
    const origFlag = process.env.BEDROCK_ENABLED;
    const origTitan = process.env.USE_TITAN_EMBEDDINGS;

    try {
      process.env.BEDROCK_ENABLED = 'false';
      process.env.USE_TITAN_EMBEDDINGS = 'true';

      const vec = await generateTitanEmbedding('Outdoor PE safety policy', mockBedrockClient);
      expect(vec).toEqual([]);
      expect(mockBedrockClient.send).not.toHaveBeenCalled();

      const store = new S3VectorStore({ s3Bucket: 'airsafe-policy-vectors-dev', s3Client: mockS3Client });
      const ctx = await store.getDirectPolicyPromptContext('AQI 120 football', 2, mockBedrockClient);
      expect(ctx.retrievalMode).toBe('DIRECT_POLICY_INJECTION');
      expect(mockBedrockClient.send).not.toHaveBeenCalled();
    } finally {
      if (origFlag === undefined) delete process.env.BEDROCK_ENABLED;
      else process.env.BEDROCK_ENABLED = origFlag;
      if (origTitan === undefined) delete process.env.USE_TITAN_EMBEDDINGS;
      else process.env.USE_TITAN_EMBEDDINGS = origTitan;
    }
  });
});
