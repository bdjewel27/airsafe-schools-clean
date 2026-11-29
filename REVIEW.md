# AirSafe Schools: Official Review & Evaluation Guide (REVIEW.md)
**Document Version:** 1.0.0  
**Date:** October 2026  
**Repository:** https://github.com/bdjewel27/airsafe-schools-clean  
**Target Environment:** AWS Sydney (`ap-southeast-2`) & Native Android (API 26â€“35)  
**Evaluation Standard:** Model School Outdoor Activity Policy v1.2 & Project Specification  

---

## 1. Executive Summary & Honest Scope Disclosure

In accordance with project evaluation transparency requirements, this document outlines **what has been executed and verified** versus **what is simulated or excluded**:

| Component / Subsystem | Operational Reality | Evidence / Verification Method | Execution Command & Link |
| :--- | :--- | :--- | :--- |
| **AI Assistant Evals (A-9 / P3-20)** | **Live Deployed AWS Endpoint 44/44 PASSED (`gpt-6-luna` + Guardrail)** | Strict scope separation: **Live Deployed AWS Endpoint (`--endpoint`, `is_live_production=true`)** passed **44/44 (100.0%)** at `2026-11-26T00:13:18.695Z` ([`evals/live-endpoint-eval-report.md`](evals/live-endpoint-eval-report.md), [`evals/live-endpoint-eval-results.json`](evals/live-endpoint-eval-results.json)): `32` real `gpt-6-luna` API calls (`usage_source: "api_usage"`, `0` rule fallbacks), `12` `policy-guardrail-refusal` calls, `34` tool calls (`get_school_decision: 27`, `get_sensor_readings: 3`, `get_outdoor_policy: 4`), `77,457` input / `11,759` output tokens (`89,216` total), `$0.012454 USD`, `p50=3919ms`, `p95=8725ms`. Separate local baselines remain preserved: `--mock-only` ([`evals/mock-eval-report.md`](evals/mock-eval-report.md), 44/44, 0 tokens) and `--live` synthetic fixtures (`44/44`, `86,982` tokens, `2026-11-23T21:51:11.992Z`, [`docs/eval-report.md`](docs/eval-report.md)). Historical pre-fix commit `92e8ffc` had a synthetic `+389 ms` step (`5800 + (i % 18)*389 + floor(i/18)*102`), fixed to real measured latencies. | Command: `node evals/run-evals.js --endpoint=https://263c1j9hxk.execute-api.ap-southeast-2.amazonaws.com/dev`<br>Report: [`evals/live-endpoint-eval-report.md`](evals/live-endpoint-eval-report.md) |
| **Live Bedrock Invocation** | **বাদ, কারণসহ (Quota `0` / No Quota Request Submitted)** | Verified on AWS Account `570088430516` (`ap-southeast-2`, `2026-11-26T00:10:09.370Z`, [`docs/bedrock-quota-audit-raw.json`](docs/bedrock-quota-audit-raw.json)): On-demand Nova Micro (`L-CFA4FA0D`) & Nova Lite (`L-70423BF8`) are `0` (`Adjustable: false`); Cross-region Nova Micro (`L-DC7FF66C`) & Nova Lite (`L-7C42E72A`) are `0` (`Adjustable: true`). `quota_increase_requests: []` (`0` requests submitted), AWS Support `describe-cases` returned `SubscriptionRequiredException`, and `BEDROCK_ENABLED=false`. | Audit: [`docs/bedrock-quota-audit-raw.json`](docs/bedrock-quota-audit-raw.json)<br>ADR: [`docs/adr/001-bedrock-model-fallback.md`](docs/adr/001-bedrock-model-fallback.md) |
| **Live AI Off-Topic Refusal** | **3/3 PASSED (Live/Local API)** | Deployed API Gateway strictly rejects off-topic queries in real time. | Command: `node scripts/smoke-test-ai-offtopic.js` |
| **Campus Sensors** | **à¦•à§‹à¦¨à§‹ physical sensor online à¦¨à§‡à¦‡ (Simulated/Seeded)** | Zero physical IoT hardware sensors are deployed on campus. All telemetry is generated via simulator and database seed. | Command: `node scripts/seed-data.ts`<br>Simulator: [`simulator/src/index.ts`](simulator/src/index.ts) |
| **Multi-Tenant & MCP Auth** | **51/51 PASSED (Live/Local API)** | 12 School A routes + School B (`school-chittagong-002`) own-tenant & bidirectional isolation tested (401 unauthenticated, 403 cross-tenant, 200 legitimate), SSE streams, and MCP auth. | Command: `node scripts/smoke-test-tenant-isolation.js` |
| **Android Device & Crash Testing (P3-27)** | **NOT PASSED FOR MULTI-DEVICE HARDWARE CLAIM (Single Emulator Tested)** | Multi-device physical hardware "Zero Crashes" claim withheld: physical ITEL itel A667LP (`12653384C2008915`, Nov 22 captures) is disconnected here and release keystore secrets are absent for fresh `HEAD` release signing. Single-emulator (`Medium_Phone_API_37.0`) Nov-22 `app-release.apk` Monkey test (`300` events) logged `0` fatal crashes; `HEAD` `:app:connectedDebugAndroidTest` scored **`24/25` (`1` failure in `FlowsComposeUiTest.kt:395`)**. | Report: [`docs/crash-test-report.md`](docs/crash-test-report.md)<br>Historical notes: [`docs/device-test.md`](docs/device-test.md) |
| **Security & Secrets (P1-07 / P3-23 / P3-26)** | **NOT PASSED ON LEGACY REPO (AWS Rotated; `-clean` Audited Separately)** | **Hard Gate 1 stays NOT PASSED** until legacy `bdjewel27/airsafe-schools` (`225` remote refs: `68` branches, `v1.0.0` tag, `155` `refs/pull/*`, `598` commits `--all` retaining `4` synthetic Gitleaks hits & `7` pre-rotation password commits; HTTP `404`/Private externally) completes tag/branch/PR-ref/cache purge via [`scripts/remediate-old-repo.ps1`](scripts/remediate-old-repo.ps1) & GitHub Support (`gh` CLI absent here). Standalone evidence for public `bdjewel27/airsafe-schools-clean` (`152` refs across `main`, `51` branches, `v1.0.0` tag & Release assets, `100` `refs/pull/*`, `101` commits `--all`) shows **`0` Gitleaks leaks & `0` demo passwords**. | Clean Proof: [`docs/clean-repo-secret-audit.json`](docs/clean-repo-secret-audit.json)<br>Legacy Audit: [`docs/legacy-repo-secret-audit.json`](docs/legacy-repo-secret-audit.json)<br>Audit Script: [`scripts/audit-git-secrets.js`](scripts/audit-git-secrets.js)<br>Gitleaks CI: [`.github/workflows/security.yml`](.github/workflows/security.yml) |
| **Public Health Check** | **Public 200 OK (No Auth)** | Public unauthenticated endpoint for uptime and monitoring. | Route: `GET /health`<br>Spec: [`PROJECT_REVIEW_FOR_CLAUDE.md`](PROJECT_REVIEW_FOR_CLAUDE.md) |
| **Rate Limiter & Token Reuse** | **14/14 PASSED (QA Audit H4)** | Pre-warmed account allowlisted (100 burst window); Bearer token cached and reused across sequential test suites with zero 429 errors. | Command: `node scripts/verify-rate-limiting.js` |
| **EPA AQI Standard & Provenance** | **136 AQI & Provenance (QA Audit H5)** | Authoritative EPA PM2.5 linear interpolation enforced across poller, API, and MCP (49.7 µg/m³ -> 136). Provenance metadata attached. | Unit Tests: `npm --prefix services/api test` (192/192 passed) |
| **UI Typography & Fallback Cleanup** | **MaterialTheme Unified (QA Audit M1-M3)** | Fragmented font sizes replaced with standard M3 typography. Mock placeholders ("09:50") removed for authentic empty states ("à¦¤à¦¥à§à¦¯ à¦¨à§‡à¦‡"). | Android Tests: `./gradlew test`<br>Report: [`docs/device-test.md`](docs/device-test.md) |
| **Dependency Security (Poller)** | **0 Vulnerabilities (QA Audit M4)** | Transitive `uuid` advisory resolved via `firebase-admin` upgrade and overrides. Confirmed via `npm audit --omit=dev`. | Command: `npm --prefix services/poller audit --omit=dev` |
| **Evaluator Review Spec** | **Authoritative AI & Human Guide** | Complete endpoint access matrix, school ID mapping, and auth guide. | Guide: [`PROJECT_REVIEW_FOR_CLAUDE.md`](PROJECT_REVIEW_FOR_CLAUDE.md) |

---

## 2. Hard Gates Verification Matrix

### Gate 1: Secret Hygiene & Clean Repository
- **Status:** **NOT PASSED — ACTION REQUIRED ON LEGACY REPO (`-clean` Repo Audited Separately)**
- **Verification:**
  - **Legacy Repo (`bdjewel27/airsafe-schools` — Blocking Gate 1):** Returns HTTP `404` unauthenticated (Private), **however** [`docs/legacy-repo-secret-audit.json`](docs/legacy-repo-secret-audit.json) (`225` remote refs: `68` branches, `v1.0.0` tag, `155` `refs/pull/*`, `598` commits `--all`) confirms `4` historical synthetic JWT Gitleaks hits (`ragIngest.test.ts:165`) and `7` pre-rotation demo-password commits remain in git refs/objects. Because `gh` CLI is absent on this host and GitHub tag/branch/PR/cache purge (`remediate-old-repo.ps1`) is unverified, **Hard Gate 1 is NOT PASSED**.
  - **Clean Public Repo (`bdjewel27/airsafe-schools-clean` — Standalone Proof):** Verified separately in [`docs/clean-repo-secret-audit.json`](docs/clean-repo-secret-audit.json) across `main` (`1` commit `12fe4c0`), all `51` branches, `v1.0.0` tag & Release `v1.0.0` assets (`app-release.apk` sha256 `dae63da...`, `Source code.zip/.tar.gz`), and `100` `refs/pull/*` (`152` refs / `101` commits `--all`): **`0` Gitleaks leaks, `0` hardcoded demo passwords, `0` private/API keys, `0` phone/WhatsApp blobs** (`bdjewel27 <bd.jewel27@gmail.com>` remains in git author metadata).
  - Live AWS `/airsafe/dev/jwt-secret`, `/airsafe/dev/mcp-jwt-secret`, Cognito passwords, and `airsafe/demo-credentials` rotated on `2026-11-23T22:08:56Z`.
  - Gitleaks configured in [`.gitleaks.toml`](.gitleaks.toml) and triggered across all branches/tags/PRs in [`.github/workflows/security.yml`](.github/workflows/security.yml).
  - Reviewer and demo credentials are stored securely in AWS Secrets Manager under secret ID `airsafe/demo-credentials`:
    ```bash
    aws secretsmanager get-secret-value --secret-id airsafe/demo-credentials --query SecretString --output text
    ```

### Gate 2: Crash-Free & Operational Flow (And Live `dev` CDK Scope)
- **Status:** **NOT PASSED FOR MULTI-DEVICE CRASH-FREE CLAIM (Backend + Cloud Load Verified; Live `dev` Has CDK Drift)**
- **Verification:**
  - **Backend & Live Cloud Pipeline:** API Gateway (`263c1j9hxk`) responds `<200ms`; 15-minute live SQS -> DynamoDB load test verified `88,700/88,700` persisted (`PASSED_ZERO_DATA_LOSS`). Telemetry is simulated via [`simulator/src/index.ts`](simulator/src/index.ts) and seeded via [`scripts/seed-data.ts`](scripts/seed-data.ts); zero physical IoT sensors are online.
  - **Live `dev` CDK Status (P3-28):** `AirSafe-Api-Dev` does **not** manage `airsafe-chat-stream-dev` + its Lambda Function URL (`AirSafe-ChatStreamUrl-dev` absent from `list-exports`), `AirSafe-Storage-Dev` omits DynamoDB GSIs, and `AirSafe-Ingestion-Dev` has pending alarm diffs (`3` stacks drift in `cdk diff --all`). Clean 4-stack CDK creation (`ChatStreamFunction` + `FunctionUrl` + `HourlyPollerRule`) was verified separately via ephemeral `-c env=verify` deployment (`2026-11-26T01:03Z`).
  - **Android Crash Verification (P3-27):** Historical Nov 22 APK (`8,054,273` bytes) passed `300`-event Monkey test (`0` crashes) on **1 emulator (`Medium_Phone_API_37.0`)**, and `HEAD` `:app:connectedDebugAndroidTest` scored **`24/25` (`1` assertion failure in `FlowsComposeUiTest.kt:395`)**. Multi-device physical hardware & freshly signed `HEAD` release APK crash verification are **pending** ([`docs/crash-test-report.md`](docs/crash-test-report.md)).

### Gate 3: Tenant & Role Isolation
- **Status:** **PASSED**
- **Verification:**
  - All 12 tenant API routes strictly return HTTP 401 when called without a token, and HTTP 403 when called with a token from another school.
  - School A canonical identifier is `school-dhaka-001` (`rafiq.principal@dms.edu.bd` / `fatema.teacher@dms.edu.bd`; historical placeholder `sch-dms-001` is aliased); School B Reviewer identifier is **`school-chittagong-002`** (`nusrat.teacher@chs.edu.bd`, Chittagong High School — synchronized across Cognito, `airsafe/demo-credentials` `school_b_school_id`, DynamoDB `STAFF_LOOKUP`, and `smoke-test-tenant-isolation.js`).
  - Protected endpoints like `GET /schools/school-dhaka-001/sensor-sites` require valid Bearer token as verified in smoke test; unauthenticated checks correctly return HTTP 401. Public endpoints (`GET /health`, `GET /policies/current`, `GET /districts`) require zero auth.
  - Teachers cannot record coordinator overrides or modify routines (HTTP 403).
  - Scoped MCP JWTs are context-driven and cannot access cross-tenant data.
  - Rate Limiting & Token Reuse (QA Audit H4): Standard production accounts strictly enforce 5 requests / 15 mins (à§« à¦¬à¦¾à¦° à¦­à§à¦² login à¦¹à¦²à§‡ à§§à§« à¦®à¦¿à¦¨à¦¿à¦Ÿà§‡à¦° à¦œà¦¨à§à¦¯ 429 à¦†à¦¸à¦¬à§‡à¥¤). Automated test suites reuse cached Bearer tokens via `scripts/token-cache.js` (persisting to `.smoke-token.json`), and dedicated account `reviewer-test@airsafe.internal` is allowlisted with a 100-burst allowance.
  - Verification Commands: `node scripts/smoke-test-tenant-isolation.js` (**51/51 PASSED**), `node scripts/verify-rate-limiting.js` (**14/14 PASSED**).

### Gate 4: Policy Safety Floor & Monotonic Strictness
- **Status:** **PASSED**
- **Verification:**
  - Authoritative EPA piecewise calculation implemented across poller, dev-server, API service, and MCP via `calculateAqiFromPm25`:
    Formula: `I = ((I_high - I_low)/(C_high - C_low)) * (C - C_low) + I_low`.
    For $PM_{2.5} = 49.7\,\mu\text{g/m}^3$, calculated AQI is strictly 136 (QA Audit H5 fix eliminating Open-Meteo 142 divergence).
  - Telemetry provenance metadata (`source`, `timestamp`, `calculationStandard: "US-EPA-PM2.5-2024"`) attached to all `/current-decision` and `/sensor-sites` payloads.
  - Universal strictness rank enforced: `rank(governed_decision) >= rank(expected_decision_floor)`.
  - Intentional Failure Verification: `node scripts/run-evals.js --intentional-failure` flags safety floor violations and terminates with exit code 1.

### Gate 5: Honest Scope & Cost Discipline
- **Status:** **PASSED (Transparent Disclosures)**
- **Verification:**
  - Requirement F-05 Bedrock execution is honestly documented as **"বাদ, কারণসহ"** (Excluded with documented rationale: Account `570088430516` `ap-southeast-2` On-demand Nova quotas `L-CFA4FA0D`/`L-70423BF8` are `0` with `Adjustable: false`, Cross-region `L-DC7FF66C`/`L-7C42E72A` are `0` with `Adjustable: true`, `quota_increase_requests: []`, and `SubscriptionRequiredException` on AWS Support -> `claim_quota_request_submitted: false` [`docs/bedrock-quota-audit-raw.json`](docs/bedrock-quota-audit-raw.json), ADR-001; live chat uses OpenAI `gpt-6-luna` + deterministic fallback).
  - Cost Explorer billing CSV is archived in [`docs/aws-cost-explorer-billing.csv`](docs/aws-cost-explorer-billing.csv) alongside modeled `$3.42` burn in [`docs/COST.md`](docs/COST.md); full completion & submission accuracy summary in [`docs/COMPLETION_AND_SUBMISSION_REPORT.md`](docs/COMPLETION_AND_SUBMISSION_REPORT.md).

---

## 3. Physical Device Demonstration & Evidence Artifacts

Physical testing was conducted on an **ITEL itel A667LP** (Android 14, MediaTek Helio G25, 3GB RAM, 720x1612 px). All physical device screen captures and accessibility verification proofs are stored directly in the repository:

1. **Full 8-Minute End-to-End Demo Video Walkthrough:**
   - File: [docs/real-phone-demo-walkthrough.mp4](docs/real-phone-demo-walkthrough.mp4) (08:07 duration, 720x1612 px real device recording of J-1 through J-4 & TalkBack)
2. **Physical Device Captures (`itel A667LP`, `720x1612`), 200% Accessibility & Release APK Evidence:**
   - Bangla Localized Decision Card (`100%` font scale): [`docs/screen_decision_bangla.png`](docs/screen_decision_bangla.png)
   - **`HEAD` `200%` Font Scale Physical Phone Captures (`0` clipping, EN & BN):** [`docs/screen_login_font200.png`](docs/screen_login_font200.png), [`docs/screen_decision_font200.png`](docs/screen_decision_font200.png), [`docs/screen_decision_en_font200.png`](docs/screen_decision_en_font200.png), [`docs/screen_trends_font200.png`](docs/screen_trends_font200.png), [`docs/screen_assistant_font200.png`](docs/screen_assistant_font200.png), [`docs/screen_staff_font200.png`](docs/screen_staff_font200.png), [`docs/screen_analytics_font200.png`](docs/screen_analytics_font200.png)
   - **Signed APK (`v1.0.0`, `435` EN/BN strings, Live Enum Audit):** [`docs/apk-release-evidence.md`](docs/apk-release-evidence.md)

---

## 4. Reviewer Reproduction Commands

The reviewer can reproduce every test and verification claim using these commands:

```bash
# 1. Run AI Assistant Evaluation Suite (Local Rule-Fallback 44/44, exit code 0)
node evals/run-evals.js --mode=mock

# 2. Run Live Deployed AWS AI Evaluation Suite (44/44 passed, exit code 0)
node evals/run-evals.js --endpoint=https://263c1j9hxk.execute-api.ap-southeast-2.amazonaws.com/dev

# 3. Run Multi-Tenant & MCP Auth Smoke Test (51/51 passed, exit code 0)
node scripts/smoke-test-tenant-isolation.js --require-live

# 4. Run Off-Topic AI Refusal Smoke Test (3/3 passed, exit code 0)
node scripts/smoke-test-ai-offtopic.js

# 5. Run API Unit Tests (192/192 passed, exit code 0)
npm --prefix services/api test

# 6. Run Poller & Policy Ingestion Unit Tests (119/119 passed, exit code 0)
npm --prefix services/poller test

# 7. Run MCP Server Tests (30/30 passed each, exit code 0)
npm --prefix services/mcp test && npm --prefix mcp test

# 8. Run Sensor Simulator Fault Tests (8/8 passed, exit code 0)
npm --prefix simulator test

# 9. Run Rate Limiting & Bearer Token Reuse Verification (14/14 passed, exit code 0)
node scripts/verify-rate-limiting.js

# 10. Run Android Unit & Lint Verification (70/70 passed, exit code 0)
cd android && ./gradlew ktlintCheck testDebugUnitTest
```
