# AirSafe Schools — Accurate Completion Report & Evidence-Based Submission Package (P3-32 / P3-33 / P3-34 / P3-35)

**Audit & Verification Date:** November 28, 2026 (`22:45 +06:00`)  
**Overall Release Verdict:** **CONDITIONAL EVALUATION SUBMISSION — NOT PRODUCTION-READY**  
> Live backend APIs, multi-tenant isolation, 15-minute SQS -> DynamoDB persistence, live `gpt-6-luna` AI evaluations, `435`-string bilingual parity, and physical-phone (`itel A667LP`) `100%`/`200%` accessibility layouts are verified. However, **Production-Ready** cannot be claimed until **Hard Gate 1** (legacy private repository ref/history purge), **Hard Gate 2** (re-signing `HEAD` into a new Release APK, multi-device physical crash testing, resolving live `dev` CDK drift, and fixing `FlowsComposeUiTest.kt:395`), and **FCM `google-services.json`** integration are closed.

---

## 📌 Pinned Next Actions (Timing & Ownership)

| # | Action Item | When to Execute | Command / Reference |
| :---: | :--- | :--- | :--- |
| **1** | **Enable Signed Commits (`Verified` badge)** | **Before making any future commits** (or before enabling *"Require signed commits"* on GitHub) | Register `~/.ssh/id_ed25519.pub` on GitHub Signing Keys, then run `.\scripts\setup-signed-commits.ps1 -Format ssh -EnableLocally` |
| **2** | **Push Local Atomic Commits to Public `-clean` Mirror** | **Before sending the Submission Email** | Push the local `main` atomic commits + updated screenshots & docs to `bdjewel27/airsafe-schools-clean` |
| **3** | **Purge Legacy Repo Refs (`Gate 1`) & Sign Fresh `HEAD` Release APK (`v1.0.1`+)** | **Before claiming Production-Ready / All-Gates PASSED** *(otherwise keep Conditional Evaluation disclosures)* | Run `.\scripts\remediate-old-repo.ps1` + GitHub PR-ref/cache purge; build signed Release APK with `AIRSAFE_KEYSTORE_PASSWORD` + pass multi-device crash & `25/25` UI tests |

---

## 1. Fixed vs. Tested vs. Verified vs. Pending Matrix (`P3-32`)

### A. Fixed (Implemented in `HEAD`)
| Area | What Was Fixed & Root Cause Resolved | Primary Files |
| :--- | :--- | :--- |
| **Raw Enum Leak Removal (`P3-29`)** | Removed human-facing `MOVE_INDOORS` / `PROCEED_WITH_PRECAUTIONS` leaks from `GET /policies/current` (`RULE-4`), `primary_reason`, Android danger notifications, and `stripRawEnumTokens(...)` while preserving canonical protocol fields (`status`, `decision`, `reason_codes`, `policy_floor_decision`); redeployed `airsafe-api-dev` and `airsafe-chat-stream-dev`. | [`decisionLabels.ts`](../services/api/src/shared/decisionLabels.ts), [`publicHandlers.ts`](../services/api/src/handlers/publicHandlers.ts), [`decisionHandlers.ts`](../services/api/src/handlers/decisionHandlers.ts), [`decisionService.ts`](../services/api/src/services/decisionService.ts), [`mcpClient.ts`](../services/api/src/mcpClient.ts), [`assistantHandlers.ts`](../services/api/src/handlers/assistantHandlers.ts), [`DecisionModels.kt`](../android/app/src/main/java/com/airsafe/schools/data/model/DecisionModels.kt), [`DashboardViewModel.kt`](../android/app/src/main/java/com/airsafe/schools/ui/viewmodel/DashboardViewModel.kt) |
| **200% Font Scaling & Zero Clipping (`P3-30`)** | Fixed bottom-nav `"পরিসং..."` clipping with a horizontally scrollable `128.dp` tab row when `fontScale >= 1.4f` (keeping `BottomNavLabel` font unshrunk) and fixed dual-axis digit/degree clipping (`২০` -> `২০০`, missing `°`) via `widthIn(min = 34.dp)` + `softWrap = false`. | [`MainActivity.kt`](../android/app/src/main/java/com/airsafe/schools/MainActivity.kt), [`TrendsScreen.kt`](../android/app/src/main/java/com/airsafe/schools/ui/screens/TrendsScreen.kt) |
| **Live Eval Telemetry & Cloud Ingestion (`P3-20` / `P3-22`)** | Replaced pre-fix synthetic `+389ms` latency calculation with measured per-request timing/token usage and fixed SQS batch partial-failure persistence (`88,700/88,700` zero-loss re-run). | [`evals/run-evals.js`](../evals/run-evals.js), [`sqsProcessor.ts`](../services/poller/src/sqsProcessor.ts) |

### B. Tested (Executed Automated & Device Suites)
| Check / Suite | Scope | Latest Result | Notes / Artifact |
| :--- | :--- | :---: | :--- |
| **TypeScript ESLint (`npm run lint`)** | `shared/policy`, `services/*`, `mcp`, `simulator`, `infra` | **PASSED (`exit 0`)** | Clean after latest backend edits |
| **API Jest (`services/api`)** | 8 suites | **192/192 PASSED** | Includes `P3-29` `RULE-4` & `primary_reason` assertions |
| **Poller & Policy Jest (`services/poller`)** | 8 suites | **119/119 PASSED** | Deterministic policy & ingestion tests |
| **MCP Suites (`services/mcp` & `mcp`)** | Both packages | **30/30 PASSED** (each) | JSON-RPC 2.0 tool execution & HMAC auth |
| **Simulator Jest (`simulator`)** | 2 suites | **8/8 PASSED** | Fault injection & SQS batching |
| **Infra CDK Jest (`infra`)** | 1 suite | **5/5 PASSED** | Validates 4-stack synthesis & `ChatStreamFunction` |
| **Local Eval Benchmark (`npm run test:evals`)** | 44 queries (`is_live_production=false`) | **44/44 PASSED** | Rule-engine fallback (`0` LLM tokens) |
| **Android Lint & Unit (`ktlintCheck testDebugUnitTest`)** | 8 test classes (`app-debug`) | **70/70 PASSED** | Verifies `EN=435` / `BN=435` XML parity & zero raw enums |
| **Android Instrumented UI (`connectedDebugAndroidTest`)** | `Medium_Phone_API_37.0` (25 tests) | **24/25 PASSED, 1 FAILED** | `FlowsComposeUiTest.kt:395` (`assistantScreen_submitsQuestionStreamsAnswerAndHandlesOfflineFallback`) failed `AssertionError: The component is not displayed` |
| **Single-Emulator Monkey (`CT-01`, Nov-22 `app-release.apk`)** | `Medium_Phone_API_37.0` (`300` events) | **0 Fatal Crashes** | Single emulator only; not run on `HEAD` Release APK ([`crash-test-report.md`](crash-test-report.md)) |

### C. Verified (Live Cloud, Credentials, Security & Physical Hardware Visuals)
- **Live AWS Tenant & MCP Isolation:** **`51/51 PASSED`** via `node scripts/smoke-test-tenant-isolation.js --require-live` (`School A: school-dhaka-001` & `School B: school-chittagong-002` bidirectional `200`/`401`/`403`, SSE streams, `/mcp`).
- **Live Deployed AWS AI Evaluation:** **`44/44 PASSED`** at `2026-11-26T00:13:18.695Z` (`is_live_production=true`, `32` `gpt-6-luna` `api_usage` calls, `12` guardrail calls, `0` rule fallbacks, `34` tool calls, `89,216` tokens, `$0.012454 USD`, `p50=3919ms`, `p95=8725ms` — [`live-endpoint-eval-report.md`](../evals/live-endpoint-eval-report.md)).
- **Live 15-Minute Cloud Load Test:** **`88,700/88,700` persisted** (`PASSED_ZERO_DATA_LOSS`, `0` DLQ events, `98.55 ev/s` SQS intake, `93.13 ev/s` DB throughput, `p50=336ms`, `p95=472ms`, `p99=992ms` — [`cloud-loadtest-15min-verified-570088430516.json`](../loadtest/results/cloud-loadtest-15min-verified-570088430516.json)).
- **Clean Public Repository Secret Audit (`bdjewel27/airsafe-schools-clean`):** **`0` Gitleaks leaks, `0` hardcoded demo passwords, `0` private/API keys** across `152` refs / `101` commits `--all` (`2026-11-26T01:23:34.581Z` — [`clean-repo-secret-audit.json`](clean-repo-secret-audit.json); git author `bdjewel27 <bd.jewel27@gmail.com>` remains in commit headers).
- **Physical Phone Accessibility & UI Visual Verification (`itel A667LP`, `12653384C2008915`, `720×1612` px Android 14, `HEAD` `app-debug.apk`):** All **9 real phone screenshots** captured and inspected (`font_scale = 1.0` & `2.0`) with zero clipping across School Name, Role, scrollable Navigation Tabs, and dual Trends axes ([`screen_decision_bangla.png`](screen_decision_bangla.png), [`screen_login_font200.png`](screen_login_font200.png), [`screen_decision_font200.png`](screen_decision_font200.png), [`screen_trends_font200.png`](screen_trends_font200.png), [`screen_analytics_font200.png`](screen_analytics_font200.png)).
- **Live Bedrock Quota & AWS Account State:** Verified `QUOTA_ZERO` on Account `570088430516` (`ap-southeast-2`, `L-CFA4FA0D`, `L-70423BF8`, `L-DC7FF66C`, `L-7C42E72A` = `0`, `quota_increase_requests: []`, `claim_quota_request_submitted: false` — [`bedrock-quota-audit-raw.json`](bedrock-quota-audit-raw.json)).
- **Signed Release APK Metadata (`v1.0.0`, Nov 22):** `com.airsafe.schools`, `versionName="1.0.0"`, `versionCode=1`, `8,054,273` bytes, APK Signature Scheme `v2`, `SHA-256: DAE63DA1108048529BDACFAEFF3610BD19F2ECFB1B76B0DE56936A3155F5C7CB` — matches GitHub Release `v1.0.0` bit-for-bit ([`apk-release-evidence.md`](apk-release-evidence.md)).

### D. Pending / Blocked / Not Run (Never Claimed as Verified)
1. **Hard Gate 1 — Legacy Private Repo History/Ref Purge:** `bdjewel27/airsafe-schools` (`Private / HTTP 404` externally) retains `225` remote refs (`4` synthetic Gitleaks hits in `ragIngest.test.ts:165` + `7` pre-rotation password commits across `598` commits — [`legacy-repo-secret-audit.json`](legacy-repo-secret-audit.json)). Pending owner execution of [`remediate-old-repo.ps1`](../scripts/remediate-old-repo.ps1) + GitHub Support cache purge (`gh` CLI absent on host).
2. **Hard Gate 2 — Fresh `HEAD` Release Signing & Multi-Device Physical Crash Testing:** `AIRSAFE_KEYSTORE_PASSWORD` and `AIRSAFE_KEY_PASSWORD` are absent on this host (`android/app/build.gradle.kts` fails closed), so a re-signed `HEAD` Release APK (`v1.0.1`+) has **not** been compiled or uploaded to GitHub Releases. Multi-device physical crash suite (`CT-03`) has **not** been executed; Compose UI `FlowsComposeUiTest.kt:395` failed (`24/25`).
3. **Hard Gate 2 — Live `dev` CDK Drift & Live Sensors:** Live `dev` has out-of-band resources (`airsafe-chat-stream-dev`/Function URL & GSIs outside CFN; clean 4-stack creation verified on `-c env=verify`), and campus telemetry is simulated/seeded (zero physical IoT hardware sensors online).
4. **Live Bedrock Nova & Remote FCM Push:** `BEDROCK_ENABLED=false` (live chat runs OpenAI `gpt-6-luna` + deterministic fallback) and `google-services.json` is absent on Android (in-app local `AirSafeNotificationHelper` alerts used instead of remote FCM).
5. **AWS Billing Export Reconciliation:** [`docs/aws-cost-explorer-billing.csv`](aws-cost-explorer-billing.csv) is archived, while [`docs/COST.md`](COST.md) retains `$3.42` estimated modeling notes pending final monthly statement closure.

---

## 2. Live-Verified Reviewer Credentials & School IDs (`P3-33`)

Verified live against AWS Cognito User Pool `ap-southeast-2_2j6ZkQJ2N`, Secrets Manager secret `airsafe/demo-credentials` (rotated `2026-11-23T22:08:56Z`), and `POST https://263c1j9hxk.execute-api.ap-southeast-2.amazonaws.com/dev/auth/login` on **2026-11-28**:

| Account Email | Secrets Manager Keys (`airsafe/demo-credentials`) | Role | Canonical `custom:school_id` (`id` JWT & API User) | Live Auth (`POST /auth/login`) | Own School Decision (`GET /current-decision`) | Cross-Tenant Decision (`GET /current-decision`) |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| **`reviewer-test@airsafe.internal`** | `reviewer_email`, `reviewer_password` | `COORDINATOR` | `school-dhaka-001` | **200 OK** | **200 OK** (`school-dhaka-001`) | **403 Forbidden** (`school-chittagong-002`) |
| **`rafiq.principal@dms.edu.bd`** | `principal_email`, `principal_password` | `COORDINATOR` | `school-dhaka-001` | **200 OK** | **200 OK** (`school-dhaka-001`) | **403 Forbidden** (`school-chittagong-002`) |
| **`fatema.teacher@dms.edu.bd`** | `teacher_email`, `teacher_password` | `TEACHER` | `school-dhaka-001` | **200 OK** | **200 OK** (`school-dhaka-001`) | **403 Forbidden** (`school-chittagong-002`) |
| **`nusrat.teacher@chs.edu.bd`** | `school_b_teacher_email`, `school_b_teacher_password` | `TEACHER` | `school-chittagong-002` | **200 OK** | **200 OK** (`school-chittagong-002`) | **403 Forbidden** (`school-dhaka-001`) |

> [!CAUTION]
> **Accounts NOT Provisioned / Excluded from Reviewer Credentials:**  
> Live `aws cognito-idp list-users` shows only `5` Cognito users in `ap-southeast-2_2j6ZkQJ2N` (the `4` verified accounts above plus `kamal.teacher@dms.edu.bd` for `school-dhaka-001`, which has no key in `airsafe/demo-credentials`). Seeded/code-only template addresses `kamal.coordinator@chs.edu.bd` (`school-chattogram-001`), `salma.coordinator@rps.edu.bd` (`school-rajshahi-001`), and `tareq.teacher@rps.edu.bd` (`school-rajshahi-001`) return **HTTP 401** on live `/auth/login` and must **never** be sent to reviewers. Note also that School B's canonical ID is **`school-chittagong-002`** (`school-chattogram-001` is a separate seeded campus, and `sch-dms-001` is an API alias normalized to `school-dhaka-001`).

Retrieve reviewer passwords out-of-band via:
```powershell
aws secretsmanager get-secret-value --secret-id airsafe/demo-credentials --region ap-southeast-2 --query SecretString --output text
```

---

## 3. Repository Visibility & Release APK Link Verification (`P3-34`)

Verified via HTTP checks against GitHub API & web endpoints on **2026-11-28**:

| Artifact / Link | URL | Verified Visibility | Scope & Honest Notes |
| :--- | :--- | :---: | :--- |
| **Clean Public Submission Repo** | `https://github.com/bdjewel27/airsafe-schools-clean` | **Public (`HTTP 200`)** | Audited across `152` refs / `101` commits (`0` Gitleaks leaks, `0` demo passwords; [`clean-repo-secret-audit.json`](clean-repo-secret-audit.json)). Latest local `HEAD` fixes (including `P3-29`..`P3-35`) should be pushed before tagging a new release. |
| **Legacy Working Repo (`git origin`)** | `https://github.com/bdjewel27/airsafe-schools` | **Private (`HTTP 404` externally)** | Retains historical synthetic leaks/pre-rotation passwords in `598` commits (`225` remote refs) pending owner purge ([`legacy-repo-secret-audit.json`](legacy-repo-secret-audit.json)). |
| **Signed Release APK (`v1.0.0`)** | `https://github.com/bdjewel27/airsafe-schools-clean/releases/tag/v1.0.0` | **Public (`HTTP 200`)** | Asset: `app-release.apk` (`versionName=1.0.0`, `versionCode=1`, `8,054,273` bytes, v2 cert `15204bd0...`, APK `SHA-256: DAE63DA1108048529BDACFAEFF3610BD19F2ECFB1B76B0DE56936A3155F5C7CB`). **Built Nov 22, 2026** — differs from `HEAD` (`app-debug.apk` used for `P3-29`/`P3-30` fixes pending keystore release signing). |

---

## 4. Evidence-Based Submission Email (`P3-35`)

```text
Subject: AirSafe Schools — Evaluation Submission (Verified Live API/Evals, Scope & Pending Gate Disclosures)

Dear Evaluation Team,

Please find our submission package for AirSafe Schools (AWS Region: ap-southeast-2 / Android API 26–35). In accordance with engineering transparency standards, every claim below links directly to its raw verification artifact and explicitly separates verified functionality from incomplete/blocked items.

1. REPOSITORY & SIGNED APK ACCESS
- Public Submission Repository (Clean Mirror): https://github.com/bdjewel27/airsafe-schools-clean (Visibility: Public, HTTP 200 verified)
- Development/Legacy Repository: https://github.com/bdjewel27/airsafe-schools (Visibility: Private, HTTP 404 externally — retained private; see Gate 1 note below)
- Signed Release APK (v1.0.0, built Nov 22, 2026): https://github.com/bdjewel27/airsafe-schools-clean/releases/tag/v1.0.0 (Public, HTTP 200)
  * Package: com.airsafe.schools | versionName: 1.0.0 | versionCode: 1 | Size: 8,054,273 bytes
  * APK Signature Scheme: v2 (RSA 2048-bit cert SHA-256: 15204bd085315079e8f24d068f50f4d2f49ebdecafc453bd65d0a1a4914c6b80)
  * APK SHA-256: DAE63DA1108048529BDACFAEFF3610BD19F2ECFB1B76B0DE56936A3155F5C7CB
  * Scope Note: Release v1.0.0 APK matches the Nov 22 artifact bit-for-bit, whereas subsequent HEAD fixes (P3-29 raw-enum sanitization and P3-30 200% font-scaling fixes) were verified on app-debug.apk pending release keystore credentials to assemble v1.0.1+.

2. LIVE REVIEWER CREDENTIALS & MULTI-TENANT VERIFICATION
- API Base URL: https://263c1j9hxk.execute-api.ap-southeast-2.amazonaws.com/dev
- AWS Secrets Manager (ap-southeast-2): secret ID `airsafe/demo-credentials` (rotated 2026-11-23T22:08:56Z; passwords never committed to Git)
- Live-Verified Cognito Reviewer Accounts (tested 2026-11-28 against /auth/login & /current-decision):
  1) Pre-Warmed Reviewer (100 req/15m): reviewer-test@airsafe.internal | COORDINATOR | custom:school_id = school-dhaka-001 (200 own / 403 cross-tenant)
  2) School A Principal: rafiq.principal@dms.edu.bd | COORDINATOR | custom:school_id = school-dhaka-001 (200 own / 403 cross-tenant)
  3) School A Teacher: fatema.teacher@dms.edu.bd | TEACHER | custom:school_id = school-dhaka-001 (200 own / 403 cross-tenant)
  4) School B Teacher: nusrat.teacher@chs.edu.bd | TEACHER | custom:school_id = school-chittagong-002 (200 own / 403 cross-tenant)
- Live Tenant Isolation & MCP Proof: 51/51 PASSED (`node scripts/smoke-test-tenant-isolation.js --require-live`).

3. VERIFIED EVIDENCE SUMMARY
- Security Secret Audit:
  * Public `-clean` repo: 0 Gitleaks findings, 0 demo passwords across 152 refs / 101 commits (docs/clean-repo-secret-audit.json).
  * Legacy private repo: Gate 1 remains NOT PASSED (4 synthetic test-fixture Gitleaks hits + 7 pre-rotation password commits remain across 598 historical commits / 225 remote refs until GitHub ref/cache purge completes — docs/legacy-repo-secret-audit.json). Live AWS JWT/MCP secrets and Cognito passwords were rotated on 2026-11-23T22:08:56Z.
- Cloud Load Test (15-Minute Live SQS -> Lambda -> DynamoDB):
  * 88,700/88,700 events persisted (`PASSED_ZERO_DATA_LOSS`), 0 DLQ failures, 98.55 ev/s SQS intake, 93.13 ev/s DB write throughput, p50=336ms, p95=472ms (loadtest/results/cloud-loadtest-15min-verified-570088430516.json). Campus sensors are simulated/seeded (zero physical IoT sensors deployed).
- AI Assistant Evaluation (44-Query Golden + Adversarial Suite):
  * Live AWS Endpoint (`evals/live-endpoint-eval-report.md`, 2026-11-26T00:13:18.695Z): 44/44 PASSED (100.0%), 32 real `gpt-6-luna` calls (`api_usage`), 12 guardrail refusals, 0 rule fallbacks, 34 MCP tool calls, 89,216 tokens, $0.012454 USD, p50=3919ms, p95=8725ms.
  * Bedrock Status: `BEDROCK_ENABLED=false` (live AWS Service Quotas verify 0 quota in ap-southeast-2 and 0 submitted increase requests — docs/bedrock-quota-audit-raw.json).
- Unit, Lint & Crash / Accessibility Verification:
  * Backend & Infra: ESLint PASSED; services/api 192/192 PASSED; services/poller 119/119 PASSED; services/mcp 30/30 PASSED; mcp 30/30 PASSED; simulator 8/8 PASSED; infra 5/5 PASSED; local rule-fallback evals 44/44 PASSED.
  * Android Unit/Lint: ktlintCheck PASSED; testDebugUnitTest 70/70 PASSED (EN=435 / BN=435 XML strings, zero raw enum leaks on live API/UI).
  * Android Crash & UI Testing: Nov-22 Release APK Monkey run (300 events, 1 emulator) logged 0 crashes; HEAD `connectedDebugAndroidTest` scored 24/25 PASSED, 1 FAILED (`FlowsComposeUiTest.kt:395`). Multi-device physical crash testing on a freshly signed HEAD Release APK is pending (docs/crash-test-report.md).
  * Physical Device Accessibility: Verified on ITEL itel A667LP (12653384C2008915, Android 14, 720x1612 px) across 9 captures at 100% and 200% font scales with zero clipping (docs/screen_*.png).

4. EXPLICIT PENDING ITEMS (NOT CLAIMED AS COMPLETE)
1) Purging historical git refs/caches on the legacy private `bdjewel27/airsafe-schools` repository (Hard Gate 1 blocker).
2) Re-signing HEAD into a v1.0.1+ Release APK (once keystore credentials are available) and running multi-device crash scenarios + fixing `FlowsComposeUiTest.kt:395` (Hard Gate 2).
3) Reconciling out-of-band live `dev` Lambda Function URL / GSIs into CDK (fresh 4-stack creation verified on `-c env=verify`) and adding `google-services.json` for remote FCM push (currently local heads-up notifications only).

Best regards,
AirSafe Schools Engineering Team
```
