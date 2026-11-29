# ADR 001: Amazon Bedrock Regional Quota Limitation, Fallback Strategy & Scope Accounting

## Status
Accepted — **Bedrock Runtime Feature Status: DISABLED (`BEDROCK_ENABLED=false`)**

> [!IMPORTANT]
> **Current Production Feature Flag Status (P2-08):** Amazon Bedrock (Nova Micro/Lite/Pro and Titan Embeddings) is **explicitly disabled (`BEDROCK_ENABLED=false`, `USE_TITAN_EMBEDDINGS=false`)** in Poller, SQS Processor, RAG, and Chat Lambdas while `ap-southeast-2` quota remains `0.0`. No failed Bedrock API calls or retry backoffs occur on live requests. Chat runs via OpenAI (`LLM_PROVIDER=openai`, `gpt-6-luna`) with deterministic Policy v1.2/v1.3 fallback, and Poller/SQS run deterministic policy floor + heuristic plausibility in `<1ms`. Re-enabling Bedrock requires only setting `BEDROCK_ENABLED=true` (and `LLM_PROVIDER=bedrock` if switching away from OpenAI) after AWS grants non-zero quota.

## 1. Context & Problem Statement
On Day 1 capabilities verification in AWS Sydney (`ap-southeast-2`), the engineering team conducted automated model accessibility and service quota checks using `scripts/day1-check.sh`. 

The audit established that:
1. **Amazon Nova Models (`amazon.nova-micro-v1:0` and `amazon.nova-lite-v1:0`):** Default service quotas on the AWS Builder Tier in `ap-southeast-2` are set to **`0.0 tokens/minute`**. Direct API calls via `aws bedrock-runtime converse` or AWS SDK immediately fail with:
   ```text
   An error occurred (ThrottlingException) when calling the Converse operation: Service quota reached (0.0 tokens/min) for model amazon.nova-micro-v1:0 in region ap-southeast-2.
   ```
2. **Titan Text Express (`amazon.titan-text-express-v1`):** End-of-Life / legacy restricted in `ap-southeast-2`.
3. **Titan Embeddings (`amazon.titan-embed-text-v1` / `v2`):** Unavailable in region (`0.0` TPM quota / EoL); hash-based pseudo-vector search and RAG claims are removed in favor of concise direct policy prompt injection with bilingual lexical grounding.

### Quota Increase Request & Account Verification Evidence (P3-21)
Auditing live AWS `service-quotas` and `support` APIs for AWS Account `570088430516` in `ap-southeast-2` at `2026-11-26T00:10:09.370Z` established:
- **Verified AWS Account ID:** `570088430516`
- **Target Region:** `ap-southeast-2` (Sydney)
- **Verified Amazon Bedrock Nova Quota Codes (`aws service-quotas`):**
  - `L-CFA4FA0D` (*On-demand Nova Micro tokens/min*): `0` — **`Adjustable: false`**
  - `L-70423BF8` (*On-demand Nova Lite tokens/min*): `0` — **`Adjustable: false`**
  - `L-DC7FF66C` (*Cross-region Nova Micro tokens/min*): `0` — **`Adjustable: true`**
  - `L-7C42E72A` (*Cross-region Nova Lite tokens/min*): `0` — **`Adjustable: true`**
  - *(Earlier placeholder codes `L-404B67F0` / `L-D524DE68` returned `NoSuchResourceException` in `ap-southeast-2` and are superseded by the live codes above.)*
- **Quota Change History (`list-requested-service-quota-change-history`):** `[]` (`0` requests submitted in `ap-southeast-2` and `us-east-1`).
- **AWS Support Cases (`describe-cases`):** `SubscriptionRequiredException` (*Amazon Web Services Premium Support Subscription is required to use this service*).
- **Quota Request Submission Status:** **NOT SUBMITTED (`claim_quota_request_submitted: false`).** Because On-Demand Nova quotas (`L-CFA4FA0D`, `L-70423BF8`) are `0` and `Adjustable: false`, and `list-requested-service-quota-change-history` returns `[]` with zero AWS Support Case or Change Request ID on file, **no quota increase request is claimed as submitted**, and Bedrock remains unprovisioned in `ap-southeast-2`.
- **Reproducible Verification Script:** [`scripts/verify-bedrock-quota.js`](../../scripts/verify-bedrock-quota.js) (run with `--write` while `aws login` is active)
- **Live Raw Audit JSON:** [`docs/bedrock-quota-audit-raw.json`](../bedrock-quota-audit-raw.json) & historical CLI notes in [`docs/day1-checks.md`](../day1-checks.md)

---

## 2. Decision & Architecture Strategy

### A. Decision Engine Hybrid Implementation (A-1)
Rather than abandoning the Nova integration or relying purely on static mocks, the production poller implements a resilient hybrid decision engine (`services/poller/src/decisionEngine.ts`):
1. **Tool Choice Enforcement:** Bedrock calls invoke `ConverseCommand` with strictly enforced `toolChoice: { tool: { name: 'record_decision' } }` using the `RECORD_DECISION_TOOL_SPEC` schema.
2. **Monotonic Safety Dominance (`max(floor, ai)`):** The decision engine computes the deterministic policy floor (`policy.ts` / Policy v1.2) as ground truth. The final decision is calculated as `max(floor, ai)` across safety severity tiers (`PROCEED < PROCEED_WITH_PRECAUTIONS < MODIFY < MOVE_INDOORS`). AI can tighten recommendations but **can never relax safety below the policy floor**.
3. **Low Confidence Flagging:** If AI returns a confidence score below 0.6 (`confidence < 0.6`), the record is flagged (`flagged_low_confidence: true`) with reason code `LOW_CONFIDENCE_FLAG`.
4. **Metadata Preservation:** Both `modelVersion` (`amazon.nova-micro-v1:0`) and `policyVersion` (`v1.2`) are stamped into every decision record.
5. **Deterministic Policy Fallback:** When Bedrock throws `ThrottlingException` (due to regional quota 0.0), the engine safely catches the error and falls back to the deterministic policy floor with `decision_source: 'DETERMINISTIC_POLICY_FALLBACK'`.

### B. Project Brief & Hard Gate 5 Compliance (Honest Scope Accounting)
Per the Project Brief evaluation guidelines (Gate 5 - Cost Discipline & Evaluation Honesty):
> *à¦•à§‹à¦¨à§‹ Must à¦¬à¦¾à¦¦ à¦¦à¦¿à¦²à§‡ à¦¤à¦¾ "done" à¦¨à¦¯à¦¼, "à¦¬à¦¾à¦¦, à¦•à¦¾à¦°à¦£à¦¸à¦¹" à¦¹à¦¿à¦¸à§‡à¦¬à§‡ à¦¦à§‡à¦–à¦¾à¦¤à§‡ à¦¹à¦¯à¦¼à¥¤*

Therefore, to maintain 100% audit integrity across all documents:
- In `STATUS.md` and `docs/STATUS.md`, requirement **F-05** is uniformly marked as **"à¦¬à¦¾à¦¦, à¦•à¦¾à¦°à¦£à¦¸à¦¹"** rather than claiming an unverified "done" or ambiguous "partial".
- In `docs/device-test.md`, Journey J-2 is explicitly designated as **"à¦¬à¦¾à¦¦, à¦•à¦¾à¦°à¦£à¦¸à¦¹ (ADR-001 à¦¡à¦¿à¦Ÿà¦¾à¦°à¦®à¦¿à¦¨à¦¿à¦¸à§à¦Ÿà¦¿à¦• à¦ªà¦²à¦¿à¦¸à¦¿ à¦«à¦²à¦¬à§à¦¯à¦¾à¦•)"**, confirming that while live cloud model tokens are omitted due to quota 0.0, the grounded deterministic safety fallback runs crash-free on physical hardware.
- The raw terminal execution log is permanently recorded in `docs/day1-checks.md`.

---

## 3. Consequences & Verification
- **Positive:** System guarantees zero student safety regressions regardless of cloud AI model availability.
- **Positive:** Unit tests (`services/poller/src/__tests__/decisionEngine.test.ts`) verify all 6 cases: toolChoice enforcement, `max(floor, ai)` dominance, confidence < 0.6 flagging, model & policy version preservation, fail-closed telemetry guards, and fallback on quota 0.0.
- **Negative:** Live Amazon Bedrock invocation in `ap-southeast-2` (`value: 0.0`, `Adjustable: False`) cannot run until AWS enables non-zero Nova quotas on Account `570088430516`; no AWS Support Case or quota-increase request has been verified/submitted yet (`scripts/verify-bedrock-quota.js`).
