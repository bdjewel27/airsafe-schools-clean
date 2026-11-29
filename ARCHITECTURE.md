# AirSafe Schools — Cloud & System Architecture Documentation

> **Status:** Authoritative Architectural Specification  
> **Revision:** 2.0 (Step 6.3 Update)  
> **Region:** AWS Sydney (`ap-southeast-2`)  
> **Target Environment:** 100% Serverless, Zero-Idle-Spend Architecture  

---

## 1. Executive Architectural Summary

**AirSafe Schools** provides a policy-grounded decision engine and mobile application designed to protect schoolchildren across Bangladesh from extreme heatwaves and toxic air pollution. Operating in resource-constrained environments with intermittent cellular connectivity, the system delivers sub-2-second environmental safety determinations (**SAFE**, **CAUTION**, **MOVE INDOORS**) governed by the authoritative *Model School Outdoor Activity Policy v1.2*.

The cloud architecture is designed from first principles to guarantee:
1. **Zero-Idle-Spend Guarantee:** Complies with a strict **$100 total AWS credit budget** with projected recurring costs of **$5.28/month for 100 schools** ($0.00 standing idle cost).
2. **Monotonic Policy Floor:** Mathematical safety invariants ensure AI recommendations and human coordinator overrides can tighten restrictions, but can never soften them below official health thresholds.
3. **Offline-First Resilience:** Zero-lag UI rendering on physical Android devices backed by local SQLite/Room caching and network transition awareness.

---

## 2. System Architecture & Component Topology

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
        SQSLambda["SQS Processor Lambda (Batch 10, Partial Batch Failures)"]
        PollerLambda["Poller Lambda (Scheduled External Ingestion)"]
        EventBridge["Amazon EventBridge Rule (airsafe-hourly-poller-env, rate(1 hour))"]
        DDB[("DynamoDB: AirSafe-Readings & AirSafe-Decisions (On-Demand, 30-Day TTL)")]
        APIGW["Amazon API Gateway (REST API with Cognito Authorizer)"]
        APILambda["API Lambda (REST Endpoints + Buffered Chat)"]
        ChatStreamLambda["Chat Stream Lambda + Function URL (RESPONSE_STREAM SSE, gpt-6-luna)"]
        MCPServer["MCP Server Lambda (Read-Only Policy & Sensor Tools)"]
        SSM["AWS Systems Manager Parameter Store (SecureString Secrets)"]
        Cognito["Amazon Cognito (Invite-Only User Pool)"]
        S3Bucket[("Amazon S3 (Safety Reports & Export Assets)")]
    end

    subgraph AndroidClient["Android Client (Kotlin + Jetpack Compose)"]
        direction TB
        DecisionCard["Decision Card (Safe / Caution / Move Indoors)"]
        AIAssistant["Grounded AI Assistant (SSE Stream + Citations)"]
        ConnMgr["ConnectivityManager (Network Awareness)"]
        OfflineCache["Local Cache & Storage (SQLite / DataStore)"]
        AnalyticsScreen["Weekly Safety Analytics & Share Sheet"]
    end

    Simulator -->|100+ ev/s Ingestion| SQS
    EventBridge -->|rate(1 hour)| PollerLambda
    OpenAQ & OpenMeteo --> PollerLambda
    SQS -->|Batch Ingestion| SQSLambda
    SQS -.->|Poisoned Payloads maxReceive: 3| DLQ
    SQSLambda -->|Validated Telemetry & Idempotency| DDB
    PollerLambda -->|Evaluated Decisions| DDB
    SSM -.->|Decrypt Secrets| PollerLambda & APILambda & ChatStreamLambda & MCPServer
    APIGW --> APILambda
    AIAssistant -->|HTTPS SSE Lambda Function URL| ChatStreamLambda
    APILambda -->|Invoke Lambda| MCPServer
    ChatStreamLambda -->|HMAC-SHA256 Token <= 5m via Lambda Invoke| MCPServer
    DDB --> APILambda
    DDB --> MCPServer
    APILambda -->|JSON Decision & Analytics| DecisionCard
    APILambda -->|Generate Reports| S3Bucket
    ChatStreamLambda -->|Server-Sent Events SSE| AIAssistant
    Cognito -->|JWT Claims & Tenant Scoping| AndroidClient
    ConnMgr --> OfflineCache
    OfflineCache --> DecisionCard
    APILambda --> AnalyticsScreen
```

---

## 3. Advanced AWS Services: Integration Status Matrix

The following matrix documents the implementation status and architectural rationale for every evaluated AWS service in the AirSafe Schools ecosystem:

| AWS Service | Category | Integration Status | Architectural Role & Implementation Scope |
| :--- | :--- | :---: | :--- |
| **Amazon DynamoDB** | Database | **Fully Integrated** | Core single-table storage (`AirSafe-Readings-dev` and `AirSafe-Decisions-dev`) in `PAY_PER_REQUEST` on-demand capacity mode. Employs 30-day automatic Time-To-Live (TTL) expiration, idempotent deduplication markers (`EVENT#<id>`), immutable override audit logs (`OVERRIDE_AUDIT#<iso>`), and composite primary keys. Zero idle cost. |
| **AWS Lambda** | Compute | **Partial CDK (`dev` Drift)** | Defines all 5 backend compute functions in CDK (`infra/lib/*.ts`), **however live `dev` is NOT a 100% CDK-only deployment**: `airsafe-chat-stream-dev` and its Function URL were created out-of-band (`2026-11-21`) and are **not** managed inside the live `AirSafe-Api-Dev` CloudFormation stack (`AirSafe-ChatStreamUrl-dev` is absent from `aws cloudformation list-exports`). Clean 4-stack CDK creation (`AirSafe-ChatStreamUrl-verify` + all 5 Lambdas) was separately verified via `-c env=verify` (`2026-11-26T01:03Z`). |
| **Amazon API Gateway (REST API)** | API Management | **Fully Integrated** | Front-door REST ingress (`AirSafe-Api-${env}`) with Cognito JWT authorizer (`AirSafeCognitoAuthorizer`), CORS validation, `POST /mcp`, and REST routing for `/schools/{schoolId}/*` (`airsafe-api-${env}`). |
| **Amazon S3** | Object Storage | **Fully Integrated** | Encrypted S3 bucket (`airsafe-policy-vectors-${env}`, AES-256) provisioned in `StorageStack` for compliance assets and report staging. *(Titan vector RAG is disabled while regional quota is `0`.)* |
| **Generative AI (`OpenAI gpt-6-luna` / Bedrock OFF)** | Generative AI | **OpenAI Active (`BEDROCK_ENABLED=false`)** | **Amazon Bedrock is explicitly disabled (`BEDROCK_ENABLED=false`, `USE_TITAN_EMBEDDINGS=false`)** because Nova quotas in `ap-southeast-2` are `0` ([ADR-001](docs/adr/001-bedrock-model-fallback.md)). Live AI chat runs on OpenAI Responses API (`gpt-6-luna`) with remote `airsafe-mcp-${env}` Lambda tool calls (`MCP_LAMBDA_FUNCTION_NAME`) and deterministic Policy v1.2/v1.3 rule-engine fallback (`0` tokens) offline or on quota/API failure. |
| **Amazon EventBridge Rules** | Event Orchestration | **Utilized (`rate(1 hour)`)** | Uses a scheduled **EventBridge Rule** (`airsafe-hourly-poller-${env}`, `rate(1 hour)` — *not* EventBridge Scheduler, where `0` schedules exist) to trigger `airsafe-poller-${env}` once per hour (`~3,600s` cadence verified in CloudWatch Logs), staying well within Open-Meteo limits while honoring the 90-minute staleness threshold. *(Client foreground refresh polls every 10–15 minutes independently.)* |
| **REST Streaming (SSE)** | API Streaming | **Utilized (Lambda Function URL)** | True token-by-token SSE streaming runs over the dedicated **`airsafe-chat-stream-${env}` Lambda Function URL** (`InvokeMode: RESPONSE_STREAM`, `AuthType: NONE` with in-lambda Cognito/JWT enforcement & tenant isolation) in [`ApiStack`](infra/lib/api-stack.ts); API Gateway `/schools/{schoolId}/assistant/chat` provides buffered REST/SSE fallback via `airsafe-api-${env}`. |
| **GitHub Actions OIDC Deployment** | DevOps & Security | **Not Configured** | **AWS IAM OIDC Identity Provider is NOT configured** (`aws iam list-open-id-connect-providers` returns `[]` on Account `570088430516`), and `.github/workflows/ci.yml` executes Gitleaks, lint, tests, Android build, and `npx cdk synth` only (no automated OIDC `cdk deploy` job). Deployments are executed manually from authenticated AWS CLI sessions. |
| **Amazon CloudWatch** | Logging, Metrics & Alarms | **Utilized** | Captures structured JSON logs (`school_id`, `request_id`, `LLM_TOKEN_COST_AUDIT`, `CHAT_REMOTE_MCP_CALL`, `POLLER_RUN_REPORT`) and enforces freshness, Poller failure, and DLQ alarms. |

---

### Live `dev` AWS Resource Provisioning Audit: CDK vs Out-of-Band (P3-28)

| AWS Component | Defined in CDK (`infra/lib/*.ts`) | Managed in Live `dev` CloudFormation? | Verified Status (`cdk diff --all` & `list-stack-resources`) |
| :--- | :---: | :---: | :--- |
| **`AirSafe-Auth-Dev` (Cognito User Pool, Client, Groups)** | Yes | Yes (`UPDATE_COMPLETE`) | **In Sync** (`There were no differences`) |
| **`AirSafe-Storage-Dev` (DynamoDB Tables, S3 Bucket)** | Yes | Partial (Base tables & bucket) | **Drifted:** `district-feed-index`, `activity-id-index` GSIs exist in AWS out-of-band outside `AirSafe-Storage-Dev` CFN |
| **`AirSafe-Ingestion-Dev` (SQS, DLQ, Poller, SQS Processor, EventBridge Rule)** | Yes | Partial | **Drifted:** `PollerFailureAlarm`, `DlqMessages*Alarm`, `EventInvokeConfig`, and `HourlyPollerRule` DLQ/retry diffs pending in `cdk diff` |
| **`AirSafe-Api-Dev` (REST API Gateway, `airsafe-api-dev`, `airsafe-mcp-dev`)** | Yes | Yes (without `ChatStream`) | **In Sync for REST/MCP**, *except* code/GSI-IAM env diffs pending |
| **`ChatStreamFunction` (`airsafe-chat-stream-dev`) + Function URL** | Yes ([`ApiStack`](infra/lib/api-stack.ts)) | **No (Out-of-Band)** | Created manually (`2026-11-21`); **absent** from `AirSafe-Api-Dev` resources & `list-exports` (`ChatStreamUrlOutput`). **Not a complete `dev` CDK deployment.** |
| **SSM Parameters & Secrets Manager Credentials** | No | No (CLI / Script) | Provisioned out-of-band via `rotate-jwt-secret.ps1` and AWS CLI |

## 4. Architectural Rationale: Polling vs. Persistent WebSockets for Telemetry Updates

A foundational architectural decision in AirSafe Schools is the selection of **deterministic HTTP polling** (supplemented by REST Server-Sent Events and FCM push notifications) over persistent WebSocket connections for environmental telemetry and decision card updates.

This design choice is driven by four concrete engineering, economic, and operational factors:

### 1. Strict Adherence to the $100 AWS Credit Budget Ceiling
- **Idle Cost Elimination:** Managed WebSocket services charge for active connection hours and heartbeat messages. Maintaining persistent connections across hundreds of active mobile clients creates continuous background spend even when schools are closed, on vacation, or asleep.
- **AWS Free Tier Maximization:** API Gateway HTTP/REST APIs include **1,000,000 free requests per month**. Polling every 10–15 minutes across 100 schools accounts for approximately **432,000 requests/month**, resulting in **$0.00 API Gateway and Lambda compute costs** within free tier allowances.
- **Zero Idle Capacity:** When schools close at 4:00 PM Asia/Dhaka, query volume drops naturally to zero, resulting in a standing cost of exactly **$0.00/hour**.

### 2. Physical Network Realities in Bangladesh (Intermittent 3G/4G Cellular)
- **High Packet Loss & Frequent Disconnects:** Mobile networks in suburban and rural Bangladesh frequently experience signal attenuation, high jitter, and cell tower handoffs. Persistent TCP WebSockets suffer frequent connection drops, requiring continuous exponential-backoff reconnect storms, heartbeat pings, and connection state recovery.
- **Offline Resilience:** REST polling decouples data retrieval from UI rendering. The Android app caches the latest verified decision locally using Room/SQLite. When connectivity drops, Android's `ConnectivityManager` immediately signals offline status and displays the cached policy decision with a clear "অফলাইন ক্যাশ" (Offline Cache) banner, rather than spinning on broken WebSocket handshakes.

### 3. Temporal Frequency of Environmental Data
- **Physical Sensor Update Cadence:** Ambient air quality (PM2.5, AQI) and meteorological conditions (Heat Index, temperature, relative humidity) change over minutes and hours, not milliseconds. Ground stations and Open-Meteo models update at intervals between **10 and 60 minutes**.
- **Bandwidth & Battery Conservation:** Pushing real-time frames over a WebSocket multiple times per minute transmits 99.9% identical data points, draining student and teacher smartphone batteries and consuming metered cellular data plans with zero improvement to school safety decisions.

### 4. API Gateway REST Payload & Caching Predictability
- **HTTP Caching & Compression:** REST endpoints leverage standard HTTP semantics (`Cache-Control`, `If-Modified-Since`, `ETag`) and gzip compression, reducing mobile payload sizes to under 1.5 KB per decision response.
- **Deterministic Timeout Limits:** REST request-response cycles execute under predictable 29-second API Gateway execution ceilings. This eliminates memory leaks, orphaned socket handles, and connection table bloat on serverless Lambda containers.

---

## 5. Security & Multi-Tenant Isolation Architecture

AirSafe Schools enforces multi-tenant isolation across all architectural layers in accordance with five strict **Hard Gates**:

1. **Hard Gate 1 (Fail-Closed Secrets):** Missing secrets (JWT secrets, API keys, MCP authentication credentials) throw immediate startup exceptions rather than defaulting to hardcoded or insecure fallbacks.
2. **Hard Gate 2 (Cryptographic Tenant Isolation):** Every inbound request requires a valid JWT with an immutable `custom:school_id` claim. Cross-tenant queries (e.g., School A token accessing School B records) are rejected with HTTP 403 Forbidden.
3. **Hard Gate 3 (Server-Controlled RBAC):** Roles (`COORDINATOR`, `TEACHER`, `PUBLIC`) are validated strictly from server-side Cognito user group tokens; client-supplied role parameters are discarded.
4. **Hard Gate 4 (Monotonic Policy Floor):** The policy decision engine enforces that AI recommendations and coordinator overrides can strictly increase protective actions (e.g., `PROCEED` -> `MODIFY` -> `MOVE_INDOORS`), but can **never relax the policy floor** (e.g., `MOVE_INDOORS` cannot be relaxed to `PROCEED` during hazardous AQI > 150).
5. **Hard Gate 5 (Anti-Fabrication & Telemetry Provenance):** Missing or unavailable sensor data is explicitly reported as `null` / `UNAVAILABLE`. The backend strictly rejects simulated dummy fallbacks (such as fake 28°C or 35 AQI).

---

## 6. Verification & Automated Testing Matrix

The architecture is verified across code, CDK synthesis, live Fresh Deployment, and automated suites:

- **Fresh 4-Stack CDK Deployment (`2026-11-26T01:03Z`):** Deployed `AirSafe-Storage-Verify`, `AirSafe-Auth-Verify`, `AirSafe-Ingestion-Verify`, and `AirSafe-Api-Verify` from scratch (`CREATE_COMPLETE`) in `ap-southeast-2`; verified `GET /health` (`HTTP 200`), CDK-managed `ChatStreamFunction` Function URL (`RESPONSE_STREAM`, `HTTP 401` unauthenticated fail-closed), and EventBridge Rule `rate(1 hour)` (`ENABLED`), then destroyed cleanly (`Zero-Idle-Spend`).
- **`infra` CDK Unit Tests:** Jest assertions validating all 4 stacks, `ChatStreamFunction`, `HourlyPollerRule` (`rate(1 hour)`), and DynamoDB GSIs.
- **`services/api`:** `192/192` unit and integration tests passing (`8/8` suites).
- **`services/poller`:** `119/119` unit and property tests passing (`8/8` suites).
- **`services/mcp` & `mcp`:** `30/30` tool execution and schema validation checks passing.
- **`simulator`:** `8/8` tests passing; `88,700/88,700` live SQS -> Lambda -> DynamoDB cloud load verification passing (`PASSED_ZERO_DATA_LOSS`).

---
*AirSafe Schools — Architecture Documentation v2.0*
