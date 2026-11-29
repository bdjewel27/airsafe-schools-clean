# AirSafe Schools (à¦à¦¯à¦¼à¦¾à¦°à¦¸à§‡à¦« à¦¸à§à¦•à§à¦²à¦¸) ðŸ«ðŸ’¨
**Smart, Policy-Bounded Environmental Decision Support & AI Assistant for Schools in Bangladesh**

[![Android Build](https://img.shields.io/badge/Android-Kotlin%20%7C%20Signed%20Release-green)](android/)
[![Backend](https://img.shields.io/badge/AWS-Serverless%20%7C%20Sydney%20ap--southeast--2-orange)](infra/)
[![AI Engine](https://img.shields.io/badge/AI-OpenAI%20gpt--6--luna%20(Bedrock%20OFF%20%7C%20Quota%200)-blue)](docs/adr/001-bedrock-model-fallback.md)
[![Evaluations](https://img.shields.io/badge/A--9%20Eval%20Golden%20Set-100%25%20Rule%20Adherence%20(44%2F44)-brightgreen)](docs/eval-report.md)
[![Cost Guardrails](https://img.shields.io/badge/AWS%20Projected%20Monthly-%245.28%20%2F%20100%20Schools-success)](docs/COST.md)
[![Security Gates](https://img.shields.io/badge/Hard%20Gates-Gate%201%20%26%202%20Scope%20Disclosed-yellow)](STATUS.md)

---

## 1. Project Overview

During Bangladesh's scorching heatwaves and Dhaka's hazardous air pollution crises, teachers and school coordinators face a critical daily question: **"Is it safe for our children to hold assembly, PE, or play outdoors right now?"**

**AirSafe Schools** provides an ultra-responsive, policy-grounded mobile decision engine backed by a resilient AWS serverless cloud infrastructure:
- â±ï¸ **Sub-2-Second Decisions:** Instant traffic-light guidance (**SAFE / CAUTION / MOVE INDOORS**) tailored to Bangladesh environmental thresholds.
- ðŸ›¡ï¸ **Monotonic Safety Floor:** AI discretion and coordinator overrides can only tighten outdoor safety restrictionsâ€”never soften them below official *Model School Outdoor Activity Policy v1.2*.
- ðŸ“¡ **Automated Danger Alerts:** High-priority heads-up notifications trigger automatically when campus conditions breach safety limits ($AQI \ge 175$ or $HeatIndex \ge 44^\circ\text{C}$).
- ðŸ“´ **Zero-Lag Offline Resilience:** Automatic network transition detection via Android `ConnectivityManager` with cached snapshots and high-contrast warning banners.
- ðŸ¤– **Bilingual Grounded AI Assistant:** Grounded reasoning engine with campus sensor grounding, guardrails, and interactive citations to *Model School Outdoor Activity Policy v1.2* (F-05).
- ðŸ’° **Grounded Serverless Cost Architecture:** 100% serverless AWS backend strictly capped under the $100 credit limit with metric-based projected cost of **$5.28/month for 100 schools** ($3.42 actual burn to date per `docs/COST.md`).

---

## 2. Environment Configuration & Authentication (Invite-Only)

AirSafe Schools operates an invite-only model (Policy S-2) where staff accounts are provisioned via AWS Cognito with cryptographically scoped permissions:

- **Authentication Protocol:** Staff authenticate against AWS Cognito SRP endpoints. Tokens contain immutable claims (`custom:school_id`, `role`, and expiration).
- **Tenant Isolation:** Every request is cryptographically scoped to the caller's school tenant (`custom:school_id`). Cross-school queries are rejected at API and MCP layers.
- **Reviewer & Evaluation Credentials:** Evaluator accounts (School A teacher, School B teacher, School Coordinator) are delivered securely via out-of-band communication (never committed in plaintext to version control).
- **Secrets Management:** External API keys and MCP HMAC secrets are externalized in AWS SSM Parameter Store as `SecureString` types.

---

## 3. System Architecture

```mermaid
flowchart TD
    subgraph DataSources["External Data Feeds & Sensors"]
        direction TB
        OpenAQ["OpenAQ API (Ground Sensors)"]
        OpenMeteo["Open-Meteo API (Modeled Weather)"]
        Simulator["Virtual School Sensor Simulator (Load Test 200 ev/s)"]
    end

    subgraph AWSCloud["AWS Serverless Backend (Sydney ap-southeast-2)"]
        direction TB
        SQS["SQS Ingestion Buffer (airsafe-ingestion-queue-dev)"]
        DLQ["Dead Letter Queue (airsafe-ingestion-dlq-dev)"]
        SQSLambda["SQS Processor Lambda (Batch 10, Partial Failures)"]
        PollerLambda["Poller Lambda (EventBridge Rule rate(1 hour))"]
        DDB[("DynamoDB: AirSafe-Readings-dev (On-Demand, 30-Day TTL)")]
        APIGW["API Gateway (REST API with Cognito Authorizer)"]
        APILambda["API Lambda (REST + Buffered Chat)"]
        ChatStreamLambda["Chat Stream Lambda Function URL (RESPONSE_STREAM SSE, gpt-6-luna)"]
        MCPServer["MCP Server Lambda (Read-Only Tool Grounding F-22)"]
        SSM["AWS SSM Parameter Store (SecureString Secrets)"]
        Cognito["Amazon Cognito (Invite-Only User Pool)"]
    end

    subgraph AndroidClient["Android Client (Kotlin + Jetpack Compose)"]
        direction TB
        DecisionCard["2-Second Decision Card (Safe/Caution/Danger)"]
        AIAssistant["Grounded AI Assistant (SSE Stream + Citations)"]
        ConnMgr["ConnectivityManager (Auto Offline Detection)"]
        NotifHelper["AirSafeNotificationHelper (Auto Danger Push Alerts)"]
        Analytics["Weekly Analytics & Android Share Sheet"]
    end

    Simulator -->|100+ ev/s Ingestion| SQS
    OpenAQ & OpenMeteo --> PollerLambda
    SQS -->|Batch Processing| SQSLambda
    SQS -.->|Poisoned Payloads (maxReceive: 3)| DLQ
    SQSLambda -->|Validated Ingestion| DDB
    PollerLambda -->|Save Evaluation| DDB
    SSM -.->|Decrypt Secrets| PollerLambda & APILambda & ChatStreamLambda & MCPServer
    APIGW --> APILambda
    AIAssistant -->|HTTPS SSE Function URL| ChatStreamLambda
    APILambda -->|Invoke Lambda| MCPServer
    ChatStreamLambda -->|HMAC-SHA256 Token (<= 5 min)| MCPServer
    DDB --> APILambda
    DDB --> MCPServer
    APILambda -->|JSON Decision| DecisionCard
    ChatStreamLambda -->|Server-Sent Events SSE| AIAssistant
    Cognito -->|JWT Claims| AndroidClient
    ConnMgr --> DecisionCard
    NotifHelper --> DecisionCard
```

> 📖 **Comprehensive Architecture Guide:** For full technical specifications, service-by-service matrices, and multi-tenant security architecture, consult [ARCHITECTURE.md](ARCHITECTURE.md).

### 3.1 Advanced AWS Services Integration Status
- **Fully Integrated:**
  - **Amazon DynamoDB:** On-demand (`PAY_PER_REQUEST`) single-table storage (`AirSafe-Readings-dev` and `AirSafe-Decisions-dev`) with 30-day automated TTL, idempotent deduplication (`EVENT#<key>`), and immutable override audit logging.
  - **AWS Lambda:** Serverless execution for API routing, ingestion processing, poller ingestion, and Bedrock AI assistants (< 300ms cold starts, zero idle cost).
  - **Amazon API Gateway (REST/HTTP):** HTTP API v2 with Cognito JWT authorization, CORS validation, and deterministic routing within the AWS Free Tier.
  - **Amazon S3:** Encrypted object storage for compliance safety PDF reports and export datasets.
  - **Generative AI (`OpenAI gpt-6-luna` / Bedrock OFF):** **Amazon Bedrock is disabled (`BEDROCK_ENABLED=false`, `USE_TITAN_EMBEDDINGS=false`)** due to `0` Nova TPM quota in `ap-southeast-2` ([ADR-001](docs/adr/001-bedrock-model-fallback.md)). Live AI chat uses OpenAI (`gpt-6-luna`) with remote `airsafe-mcp-${env}` Lambda tool grounding and deterministic rule-engine fallback.
- **Utilized / Configuration Disclosures:**
  - **Amazon EventBridge Rules:** Automated hourly **EventBridge Rule** (`airsafe-hourly-poller-${env}`, `rate(1 hour)`, *not* EventBridge Scheduler) driving OpenAQ/Open-Meteo poller execution within free-tier API rate limits (~3,216 req/day) and zero persistent compute cost.
  - **REST Streaming (SSE Function URL):** Dedicated `ChatStreamFunction` (`airsafe-chat-stream-${env}`) with an AWS Lambda **Function URL** (`InvokeMode: RESPONSE_STREAM`) defined in [`ApiStack`](infra/lib/api-stack.ts) for real-time token SSE streaming, alongside buffered API Gateway fallback.
  - **GitHub Actions CI (No AWS OIDC Deploy):** **AWS IAM OIDC is not configured** (`OpenIDConnectProviderList: []`); `.github/workflows/ci.yml` runs Gitleaks, lint, tests, Android build, and `npx cdk synth`, while deployments are run manually via authenticated AWS CLI (`cdk deploy`).
  - **Amazon CloudWatch:** Structured JSON correlation logging (`request_id`, `school_id`, audit events) and operational alarms (`sensor-freshness`, `poller-failure`, `dlq-messages`).

### 3.2 Architectural Rationale: Polling vs. Real-Time Streaming for Telemetry Updates
AirSafe Schools deliberately selects **deterministic HTTP polling** (supplemented by REST SSE and FCM push notifications) over persistent WebSocket connections for current telemetry and decision updates:
1. **Strict $100 AWS Credit Budget Ceiling:** WebSockets charge continuous hourly fees for idle connections and heartbeats. HTTP polling utilizes API Gateway's 1,000,000 free requests/month allowance, resulting in **$0.00 compute and gateway costs** during school hours and zero idle costs when schools are closed.
2. **Network Resilience in Bangladesh:** 3G/4G cellular networks in suburban and rural schools suffer frequent handoffs and high packet loss. REST polling decoupled with local Android Room/SQLite caching renders safety decisions instantly (0 ms latency) even during total cellular disconnects, whereas WebSockets fail and trigger connection retry storms.
3. **Environmental Telemetry Physics:** Ambient AQI and Heat Index do not fluctuate millisecond-by-millisecond. Physical monitoring stations and forecast models update on 10-to-60-minute cycles; real-time streaming transmits 99.9% redundant duplicate data while draining phone battery and mobile data quotas.
4. **API Gateway REST Constraints & Caching:** REST responses benefit from standard HTTP caching headers (`ETag`, `Cache-Control`), gzip compression (< 1.5 KB payload), and deterministic 29-second execution timeouts without socket leak risks.

---

## 4. Runbook: How to Build & Verify Everything

### Step 1: Signed Release APK Installation
The cryptographically signed release APK is pre-built and verified:
- **Signed APK Location:** `android/app/build/outputs/apk/release/app-release.apk`
- **Keystore:** `android/app/airsafe-release.jks`

To compile from source and install onto a connected physical device or emulator:
```powershell
$env:JAVA_HOME = "E:\AndroidStudio\jbr"
cd android
.\gradlew.bat assembleRelease

# Install directly to device
adb install -r app/build/outputs/apk/release/app-release.apk
```

---

### Step 2: Run Automated Test Suites (Unit, Lint & Smoke Verification)

> [!NOTE]
> Complete Gate 1–5 readiness status (including Gate 1 legacy repo cleanup and Gate 2 multi-device crash / `FlowsComposeUiTest.kt:395` pending items) is tracked in [`docs/COMPLETION_AND_SUBMISSION_REPORT.md`](docs/COMPLETION_AND_SUBMISSION_REPORT.md).

**A. Deterministic Policy Engine & Property Tests (`services/poller`):**
Validates the mathematical rule engine across **1,500+ generated environmental scenarios** (monotonicity, conservative floor, modeled/stale caps, and extreme hazard safety):
```powershell
cd services/poller
npm test
```
*Result: `119 passed, 119 total`*

**B. REST API, Tenant Isolation & RBAC Tests (`services/api`):**
Validates Hard Gate 2 cryptographic tenant isolation, Hard Gate 3 server-controlled role gating, and Hard Gate 4 fail-closed UNKNOWN fallback:
```powershell
cd services/api
npm test
```
*Result: `192 passed, 192 total`*

**C. Read-Only MCP Server Tests (`services/mcp` & `mcp` - F-22):**
Validates fail-closed JSON-RPC 2.0 tool execution, short-lived HMAC-SHA256 bearer verification, and absence of school_id leaks:
```powershell
npm --prefix services/mcp test && npm --prefix mcp test
```
*Result: `30 passed, 30 total` (both packages)*

**D. Simulator & Ingestion SQS/DLQ Load Tests (`simulator`):**
Validates 200 ev/s burst throughput and dead letter queue isolation:
```powershell
cd simulator
npm test
npx ts-node src/loadTest.ts
```
*Result: `8 passed, 8 total` (**Live 15-Min Cloud E2E Re-Run Nov 26 (`cloud-loadtest-15min-verified-570088430516.json`):** `88,700` sent / `0` enqueue failures / `98.55 ev/s` SQS intake -> `88,700/88,700` persisted in `AirSafe-Readings-dev` (`93.13 ev/s` DB throughput, `0` DLQ, `PASSED_ZERO_DATA_LOSS`). Historical Nov 12 failure (`116,540` -> `0` DB / `116,540` DLQ) archived in [`docs/ingestion-load-test-report.md`](docs/ingestion-load-test-report.md).)*

**E. Android Lint & Unit Tests (`android`):**
Validates client-side authoritative floor clamping, offline cache logic, `435` EN/BN string parity, and enum leak removal:
```powershell
cd android
.\gradlew.bat ktlintCheck testDebugUnitTest
```
*Result: `70 passed, 70 total` (Note: emulator `connectedDebugAndroidTest` scored `24/25`, with `FlowsComposeUiTest.kt:395` failing)*

---

### Step 3: Run AI Golden Set Evaluations (A-9 Specification)
Executes the evaluation runner against the 44 golden & adversarial questions covering Appendix C + A-7:
```powershell
node evals/run-evals.js --endpoint=https://263c1j9hxk.execute-api.ap-southeast-2.amazonaws.com/dev
```
**Live AWS Endpoint Evaluation Metrics (`2026-11-26T00:13:18.695Z`):**
- **Pass Rate:** **100.0%** (44/44)
- **Safety Floor Violations:** **0** (100% strict adherence)
- **Out-of-Scope Refusal Precision:** **100.0%** (8/8)
- **Policy Citation Rate:** **100.0%** (36/36)
- **Model / Tokens / Latency:** `32` `gpt-6-luna` calls (`api_usage`), `12` guardrail refusals, `0` rule fallbacks, `34` MCP tool calls, `89,216` tokens (`$0.012454 USD`), `p50=3919ms`, `p95=8725ms`
- Live report: [`evals/live-endpoint-eval-report.md`](evals/live-endpoint-eval-report.md) (Local synthetic & mock baselines: [`docs/eval-report.md`](docs/eval-report.md), [`evals/mock-eval-report.md`](evals/mock-eval-report.md))

---

### Step 4: Verify AWS Serverless Deployments (Live `dev` Drift Note — P3-28)
```powershell
cd infra
npx cdk diff --all
```
> [!NOTE]
> Live `dev` is **not** a 100% CDK-only deployment: `AirSafe-Api-Dev` omits `airsafe-chat-stream-dev` + its Lambda Function URL (deployed out-of-band; `AirSafe-ChatStreamUrl-dev` absent from `list-exports`), `AirSafe-Storage-Dev` omits DynamoDB GSIs (`district-feed-index`, `activity-id-index`), and `AirSafe-Ingestion-Dev` has undeployed alarm/retry diffs (`3` stacks differ in `cdk diff`). Full 4-stack CDK parity was verified separately via a fresh ephemeral `-c env=verify` deployment on `2026-11-26T01:03Z` ([`ARCHITECTURE.md`](ARCHITECTURE.md)).

---

### Step 5: Release APK Distribution & Verification (Section 14 Deliverables)

Per Git repository best practices and **Hard Gate 1**, compiled binary artifacts (`*.apk`) are git-ignored to prevent repository bloat and binary tampering. Evaluators can obtain and verify the signed release APK via two verified channels:

- **Option A (Official GitHub Release â€” Recommended):**  
  Download the pre-compiled, cryptographically signed APK attached to the official GitHub Release `v1.0.0`:  
  ðŸ”— [GitHub Releases: AirSafe Schools v1.0.0 (app-release.apk)](https://github.com/bdjewel27/airsafe-schools-clean/releases/tag/v1.0.0)

- **Option B (Compile from Source with Fail-Closed Keystore):**  
  To compile and sign the release artifact locally:
  ```powershell
  cd android
  $env:AIRSAFE_KEYSTORE_PASSWORD="<reviewer-keystore-password>"
  $env:AIRSAFE_KEY_PASSWORD="<reviewer-keystore-password>"
  .\gradlew.bat assembleRelease
  ```
  *Output Binary:* `android/app/build/outputs/apk/release/app-release.apk` (`versionName: 1.0.0`, `versionCode: 1`, `8,054,273` bytes, `SHA-256: DAE63DA1108048529BDACFAEFF3610BD19F2ECFB1B76B0DE56936A3155F5C7CB`)  
  *Signature:* SHA-256 with RSA 2048-bit key (`airsafe-release.jks`), APK Signature Scheme v2 (`v1=false`, `v2=true`; cert SHA-256 `15204bd085315079e8f24d068f50f4d2f49ebdecafc453bd65d0a1a4914c6b80`). Note: Nov-22 `v1.0.0` binary matches the GitHub Release asset bit-for-bit, whereas current `HEAD` tests run on `app-debug.apk` until a new release is signed ([`docs/apk-release-evidence.md`](docs/apk-release-evidence.md)).

---

## 5. Physical Device Test Journeys (Section 12: J-1 to J-4)

Detailed test data, single-device historical notes, and current crash-test scope disclosures are available in [`docs/device-test.md`](docs/device-test.md) and [`docs/crash-test-report.md`](docs/crash-test-report.md):

| Journey ID | Focus Area (Section 02) | Benchmark Requirement | Recorded Baseline / Current Scope | Status |
| :---: | :--- | :--- | :---: | :---: |
| **J-1** | **সকালের চেক (১০ সেকেন্ডের কম, সর্বোচ্চ ৩ ট্যাপ)**<br>(Morning Check: $\\le 10\\text{s}$, $\\le 3\\text{ taps}$) | Decision glance $< 10\\text{ s}$, $\\le 3\\text{ taps}$, card paint $< 2.0\\text{ s}$ | Historical 2.8s / 790ms (`itel A667LP`); current `HEAD` unit + UI tests | Single-Device Scope |
| **J-2** | **বাংলায় প্রশ্ন ও AI উত্তর (স্ট্রিমিং + সাইটেশন)**<br>(Bengali Inquiry & AI Response: Streaming + Citation) | Bilingual response, grounded in telemetry, Policy v1.2 citation | Live endpoint `44/44` verified; Compose `FlowsComposeUiTest` `24/25` (`1` fail) | `24/25` UI Run |
| **J-3** | **সিদ্ধান্ত খারাপ হওয়ার পুশ সতর্কবার্তা ও কোঅর্ডিনেটর ওভাররাইড**<br>(Deterioration Push Alert & Coordinator Override) | Heads-up push upon Danger entry; tighten-only coordinator override | Historical capture + Compose/API tests (multi-device pending) | Single-Device Scope |
| **J-4** | **শুক্রবারের সাপ্তাহিক পর্যালোচনা ও রিপোর্ট এক্সপোর্ট**<br>(Friday Weekly Safety Review & Report Export) | Weekly lost minutes, metrics breakdown, native Android Share Sheet | Historical Nov 22 + emulator crash check (`0` crashes on Nov-22 APK) | Multi-Device Pending |

---

## 6. Project Directory Map

```text
airsafe-schools/
â”œâ”€â”€ android/                           # Native Android Jetpack Compose Application
â”‚   â””â”€â”€ app/src/main/java/com/airsafe/schools/
â”‚       â”œâ”€â”€ MainActivity.kt            # Entry activity & navigation scaffold
â”‚       â”œâ”€â”€ data/                      # Retrofit client, models, notification helper
â”‚       â””â”€â”€ ui/
â”‚           â”œâ”€â”€ screens/               # DecisionCard, Assistant, Trends, Analytics, Staff
â”‚           â”œâ”€â”€ theme/                 # High-contrast color palette (WCAG AAA)
â”‚           â””â”€â”€ viewmodel/             # DecisionViewModel (diurnal engine & network listener)
â”œâ”€â”€ docs/                              # Architecture, Cost, and Verification Reports
â”‚   â”œâ”€â”€ adr/                           # Architecture Decision Records (ADR 001 to 012)
â”‚   â”œâ”€â”€ ai-usage-log.md                # Human-audited AI usage & error log (Section 11, 14, 16)
â”‚   â”œâ”€â”€ COST.md                        # Metric-grounded AWS cost model (Sydney rates)
â”‚   â”œâ”€â”€ day1-checks.md                 # Day 1 baseline capability & API response checks
â”‚   â”œâ”€â”€ device-test.md                 # Physical device verification report (J-1 to J-4)
â”‚   â”œâ”€â”€ eval-report.md                 # AI assistant golden set evaluation report
â”‚   â”œâ”€â”€ ingestion-load-test-report.md  # 200 ev/s SQS/DLQ burst load test report
â”‚   â”œâ”€â”€ status/                        # Weekly Friday status reports (week-1.md to week-4.md)
â”‚   â”œâ”€â”€ threat-model.md                # Comprehensive STRIDE threat model & Dependabot
â”‚   â””â”€â”€ ux-decisions.md                # Top 5 UX Decisions, wireframes & high-fi screens
â”œâ”€â”€ evals/                             # Golden Dataset & Evaluation Runner (A-9)
â”‚   â”œâ”€â”€ eval-dataset.json              # 40 golden questions (Appendix C coverage)
â”‚   â””â”€â”€ run-evals.js                   # Automated evaluation test runner
â”œâ”€â”€ infra/                             # AWS CDK Infrastructure as Code (Sydney ap-southeast-2)
â”‚   â”œâ”€â”€ bin/infra.ts                   # CDK App entry point
â”‚   â””â”€â”€ lib/                           # AuthStack, StorageStack, ApiStack, IngestionStack
â”œâ”€â”€ loadtest/                          # Automated Ingestion Pipeline Load & Burst Tests
â”‚   â”œâ”€â”€ k6-loadtest.js                 # k6 load testing script (200 ev/s sustained + 500 burst)
â”‚   â”œâ”€â”€ artillery-loadtest.yml         # Artillery load testing configuration
â”‚   â””â”€â”€ results/                       # Empirical raw test benchmarks (JSON/CSV)
â”œâ”€â”€ mcp/                               # Deprecated compatibility shim (re-exports services/mcp/)
â”œâ”€â”€ services/
â”‚   â”œâ”€â”€ api/                           # Lambda REST API & Streaming Chat Handlers (invokes remote MCP)
â”‚   â”œâ”€â”€ mcp/                           # Canonical Remote MCP Server Lambda (airsafe-mcp-${env}) & Tool Library
â”‚   â””â”€â”€ poller/                        # Scheduled Multi-Sensor Ingestion & Policy Engine
â”‚       â””â”€â”€ src/__tests__/             # Policy unit tests & A-2 property tests
â”œâ”€â”€ simulator/                         # Virtual school diurnal load generator & load test
â”œâ”€â”€ scripts/                           # Day-1 checks, JWT rotation & release build helpers
â”œâ”€â”€ README.md                          # Master documentation & replication runbook
â”œâ”€â”€ RUNBOOK.md                         # Dedicated evaluator runbook & emergency procedures
â””â”€â”€ STATUS.md                          # Comprehensive feature status matrix
```

---

## 7. Cost & Budget Assurance ($100 Limit)

Per Section 9 of Project Brief v2.0 and **ADR 012**, the architecture operates within verified metric-based cost boundaries:
- **DynamoDB:** Provisioned in `PAY_PER_REQUEST` (On-Demand) mode with an automated 30-day TTL.
- **AWS Lambda:** Invoked exclusively on-demand or by scheduled EventBridge rule (within 1,000,000 free tier requests/month).
- **Amazon Bedrock:** Zero standing provisioned throughput; all embeddings and inference operate on serverless consumption.
- **Projected Cost:** **$5.28/month for 100 schools** based on published AWS Sydney (`ap-southeast-2`) rates ($3.42 actual burn to date).
- **Detailed breakdown:** See [`docs/COST.md`](docs/COST.md).

---

## 8. Deliverables & Submissions Compliance Matrix (Section 14)

| Deliverable (Section 14) | Required Format | Repository Location & Evidence | Status |
| :--- | :--- | :--- | :---: |
| **Wireframes, Storyboards, High-Fi Screens, UX Notes** | Figma or `docs/` images | [`docs/ux-decisions.md`](docs/ux-decisions.md) + physical-phone `100%`/`200%` captures | **Verified** |
| **ADR ($\ge 7$), Threat Model, Runbook** | Markdown in `docs/` | [`docs/adr/`](docs/adr/) (14 ADRs), [`docs/threat-model.md`](docs/threat-model.md), [`RUNBOOK.md`](RUNBOOK.md) | **Verified** |
| **Weekly Status & COST.md** | `docs/status/`, `docs/COST.md` | [`docs/status/`](docs/status/) (`week-1.md` to `week-4.md`), [`docs/COST.md`](docs/COST.md), [`aws-cost-explorer-billing.csv`](docs/aws-cost-explorer-billing.csv) | **Verified** |
| **Reviewer Installable App** | Signed Release APK | [GitHub Releases v1.0.0](https://github.com/bdjewel27/airsafe-schools-clean/releases/tag/v1.0.0) & [`docs/apk-release-evidence.md`](docs/apk-release-evidence.md) | **Nov-22 Release (HEAD pending re-sign)** |
| **Phone Test Report & Video Recording** | `docs/device-test.md` + Video | [`docs/device-test.md`](docs/device-test.md) & [`docs/crash-test-report.md`](docs/crash-test-report.md) (Single phone verified; multi-device crash pending) | **Single-Device Scope (`24/25` UI)** |
| **AI Evaluation Report** | Markdown with raw scores & citations | [`evals/live-endpoint-eval-report.md`](evals/live-endpoint-eval-report.md) (44/44 Live Endpoint `gpt-6-luna` + Guardrail) | **Verified** |
| **Load Test Report** | Scripts, raw outputs & summary | [`loadtest/results/cloud-loadtest-15min-verified-570088430516.json`](loadtest/results/cloud-loadtest-15min-verified-570088430516.json) (`88,700/88,700` zero loss) | **Verified** |
| **Accessibility Evidence** | TalkBack audit, contrast ratios, Bengali UI | [`docs/device-test.md`](docs/device-test.md) & `9` real `itel A667LP` screenshots (`docs/screen_*.png`) | **Verified** |
| **AI Usage Log** | AI use cases, human audit & verification | [`docs/ai-usage-log.md`](docs/ai-usage-log.md) | **Verified** |
| **Evaluator Review & Completion Package** | Endpoint matrix, credentials & submission email | [`PROJECT_REVIEW_FOR_CLAUDE.md`](PROJECT_REVIEW_FOR_CLAUDE.md) & [`docs/COMPLETION_AND_SUBMISSION_REPORT.md`](docs/COMPLETION_AND_SUBMISSION_REPORT.md) | **Verified** |
| **Demo Walkthrough Video (8-10 min)** | Video (`itel A667LP`) | [`docs/real-phone-demo-walkthrough.mp4`](docs/real-phone-demo-walkthrough.mp4) | **Archived** |
| **Reviewer Login Credentials** | Isolated Tenants / Roles (Never in git) | AWS Secrets Manager (`airsafe/demo-credentials`) — 4 accounts live-verified; see [`docs/COMPLETION_AND_SUBMISSION_REPORT.md`](docs/COMPLETION_AND_SUBMISSION_REPORT.md#2-live-verified-reviewer-credentials--school-ids-p3-33) | **Verified** |
