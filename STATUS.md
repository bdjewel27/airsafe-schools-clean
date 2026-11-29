# AirSafe Schools: Feature Implementation & Verification Status (STATUS.md)
**Date:** November 2026  
**Repository:** https://github.com/bdjewel27/airsafe-schools-clean (Public)  
**Target Environment:** AWS Sydney (`ap-southeast-2`) & Native Android (API 26–35)  
**Evaluation Standard:** Model School Outdoor Activity Policy v1.2/v1.3, Project Specification & Audit Gates 1–5  

---

## 📌 Pinned Next Actions (কখন কোনটি করতে হবে)

1. **Signed Commit চালু করা (ভবিষ্যতে নতুন কোনো কমিট করার আগে):**
   - GitHub-এ SSH/GPG Signing Key যুক্ত করে লোকাল রিপোতে চালু করুন (যাতে পরবর্তী সব কমিট `Verified` দেখায়):
     ```powershell
     .\scripts\setup-signed-commits.ps1 -Format ssh -EnableLocally
     ```
2. **লোকাল ১৫+ Atomic Commit `bdjewel27/airsafe-schools-clean`-এ Push করা (Submission Email পাঠানোর আগে):**
   - নতুন ফোনের স্ক্রিনশট, P2-24/25/26 ফিক্স ও `COMPLETION_AND_SUBMISSION_REPORT.md` এখন শুধু লোকাল `main`-এ আছে; Reviewer লিংকে দেখাতে ইমেইলের আগেই পুশ করুন।
3. **পুরোনো প্রাইভেট রিপো (`Hard Gate 1`) Purge ও নতুন `v1.0.1`+ Release APK (Production / All-Gates PASSED দাবি করার আগে):**
   - *"Production-Ready / All Gates PASSED"* দাবি করতে চাইলে সাবমিশনের আগেই `remediate-old-repo.ps1` + GitHub PR-ref cache purge এবং `AIRSAFE_KEYSTORE_PASSWORD` দিয়ে নতুন `HEAD` Release APK সাইন + multi-device crash test ও `FlowsComposeUiTest.kt:395` ফিক্স করতে হবে; নাহলে বর্তমান *"Conditional Evaluation Submission"* হিসেবে এগুলো `Pending` রেখেই জমা দেওয়া যাবে।

---

## 1. Product Scope Feature Matrix (Section 03: F-01 to F-33)

| Feature Code | Requirement Level | Feature Name | Status | Technical Implementation & Verification Details |
| :--- | :---: | :--- | :---: | :--- |
| **F-01** | **MUST** | শুধু আমন্ত্রণে সাইন-ইন (Invite-Only Sign-In) | **done** | No self-registration. Server-enforced PBKDF2 (600,000 iterations) salted hashing (`POST /auth/login`). Caller role and `schoolId` are derived strictly from cryptographically signed server claims. |
| **F-02** | **MUST** | "এখন" হোম ডিসিশন কার্ড ("Now" Decision Card) | **done** | Implements Policy v1.2/v1.3 four-tier safety model (`PROCEED`, `PROCEED_WITH_PRECAUTIONS`, `MODIFY`, `MOVE_INDOORS`, fail-closed `UNKNOWN`). Displays localized reason, metrics, duration limits, and shade requirements. |
| **F-03** | **MUST** | আমার স্কুলের লাইভ অবস্থা (Live Campus Status) | **done (Simulated / Seeded)** | **Sensor Status:** কোনো physical hardware sensor online নেই (Zero physical sensors on campus). Playground, courtyard, and classroom readings are generated deterministically via sensor simulator (`simulator/src/index.ts`) and seeded via `scripts/seed-data.ts`. |
| **F-04** | **MUST** | ট্রেন্ড — ২৪ ঘণ্টা / ৭ দিন / ৩০ দিন (Trends & Historical Comparison) | **done** | 24-hour, 7-day, and 30-day environmental trends with Compose Canvas charts, PM2.5 column, 4 policy tiers, multi-site comparison, and accessible table view toggle. |
| **F-05** | **MUST** | প্রশ্ন করুন — AI উত্তর (Interactive Grounded AI Assistant) | **done (Live Endpoint 44/44 `gpt-6-luna` + Offline Fallback; Bedrock OFF)** | AWS Account `570088430516`-এ `ap-southeast-2` রিজিয়নে Amazon Bedrock Nova On-demand কোটা (`L-CFA4FA0D`, `L-70423BF8`) `0` (`Adjustable: false`), Cross-region (`L-DC7FF66C`, `L-7C42E72A`) `0` (`Adjustable: true`), এবং `quota_increase_requests: []` ([`docs/bedrock-quota-audit-raw.json`](docs/bedrock-quota-audit-raw.json), [ADR-001](docs/adr/001-bedrock-model-fallback.md)) বিধায় **`BEDROCK_ENABLED=false`** রাখা হয়েছে। লাইভ AWS API Gateway এন্ডপয়েন্টে (`--endpoint`, `is_live_production=true`) পূর্ণ **৪৪/৪৪ (১০০.০%)** ইভ্যালুয়েশন সম্পন্ন (`2026-11-26T00:13:18.695Z`, [`evals/live-endpoint-eval-report.md`](evals/live-endpoint-eval-report.md)): `32` `gpt-6-luna` API কল (`usage_source: api_usage`), `12` গার্ডরেল প্রত্যাখ্যান, `0` রুল-ফলব্যাক, `34` টুল কল, `77,457` input / `11,759` output (`89,216` মোট টোকেন), `$0.012454 USD`, `p50=3919ms`, `p95=8725ms`। লোকাল মক ফলব্যাক (`evals/mock-eval-report.md`, `44/44`, `0` টোকেন) ও লোকাল সিনথেটিক রান ([docs/eval-report.md](docs/eval-report.md), `44/44`) আলাদাভাবে সংরক্ষিত। |
| **F-06** | **MUST** | সতর্কবার্তা — FCM পুশ ও quiet hours (Push Notifications) | **আংশিক / লোকাল ফলব্যাক** | `services/poller/src/fcm.ts`-এ Firebase Admin SDK এবং রাত ২১:০০–সকাল ০৬:০০ (BST) quiet hours যাচাইকৃত। তবে Android অ্যাপে `google-services.json` না থাকায় রিমোট FCM পুশ নিষ্ক্রিয় আছে; `AirSafeNotificationHelper`-এর মাধ্যমে ইন-অ্যাপ লোকাল নোটিফিকেশন ও হেডস-আপ সতর্কবার্তা কাজ করে (শিক্ষক-মুখী হোম স্ক্রিন থেকে ডেভেলপার FCM ওয়ার্নিং ব্যানার সরানো হয়েছে)। |
| **F-07** | **MUST** | অফলাইন ও পুরোনো ডেটা (Offline & Stale Data Resilience) | **done** | Telemetry older than 90 minutes automatically caps at `PROCEED_WITH_PRECAUTIONS`. Network disconnect transitions gracefully to cached SQLite/Room snapshot with warning banner. |
| **F-08** | **SHOULD** | অ্যাক্টিভিটি নোট (Teacher Context Notes) | **done** | Teachers log observational notes (`POST /schools/{schoolId}/notes`). Presence of respiratory symptoms steps up safety tier by 1. |
| **F-10** | **MUST** | রুটিন ও অ্যাক্টিভিটি (Routine & Intensity Matrix) | **done** | Structured intensity mapping (`LIGHT`, `MODERATE`, `VIGOROUS`), class, and duration configuration stored in DynamoDB `ROUTINE#current`. Includes PE downgrade warning dialog and mandatory justification. |
| **F-11** | **MUST** | বাধ্যতামূলক কারণসহ ওভাররাইড ও অডিট লগ (Coordinator Override) | **done** | Coordinator overrides require mandatory >=5-char justification note, duration, and expiration timestamp. Unified `OVERRIDE_AUDIT#` log (`GET /schools/{schoolId}/overrides/audit`). |
| **F-12** | **MUST** | স্টাফ আমন্ত্রণ ও রোল (Staff Invitation & RBAC) | **done** | Coordinators invite teachers (`POST /schools/{schoolId}/staff/invite`) via AWS Cognito (`AdminCreateUserCommand`). `schoolId` extracted strictly from token; role forced to `TEACHER`. |
| **F-13** | **MUST** | স্কুল অ্যানালিটিক্স (School Safety Analytics) | **done** | Aggregated telemetry summaries via `/schools/{schoolId}/analytics` with routine-based lost outdoor minutes, unified override counts, and conditional hiding when prior-week data is absent. |
| **F-14** | **SHOULD** | সাপ্তাহিক রিপোর্ট এক্সপোর্ট (Weekly Safety Report Share) | **done** | Native Android Intent Share Sheet and row-level structured CSV export for school governing bodies. |
| **F-15** | **SHOULD** | নীতি দেখা — বর্তমান ভার্সন ও কার্যকর তারিখ (Policy Viewer) | **done** | View active Model School Outdoor Activity Policy version, authority, and effective date (`/policies/current`). |
| **F-20** | **MUST** | বীজ ডেটা (Seed Dataset: 3 Demo Schools, 64 Districts, 30 Days) | **done** | Seeds 3 canonical demo schools (`school-dhaka-001`, `school-chattogram-001`, `school-rajshahi-001`), all 64 Bangladesh district baseline stations, staff, routines (`VIGOROUS` for PE), and diurnal telemetry. |
| **F-21** | **MUST** | ফল্ট ইনজেকশনসহ সেন্সর সিমুলেটর (Sensor Simulator) | **done** | `simulator/src/index.ts` generates telemetry with 7 fault modes, batches to SQS, enforces post-DB-write `event_id` idempotency, quarantine metrics, and `LATEST#` conditional guards. |
| **F-22** | **MUST** | শুধু-পড়ার MCP সার্ভার (Read-Only MCP Server) | **done** | JSON-RPC 2.0 MCP server (`POST /mcp`) with S-5 rate limiting (60 req/min) and HMAC-SHA256 scoped bearer token authentication (21/21 verified). |
| **F-23** | **SHOULD** | অস্বাভাবিক রিডিং যাচাই (Anomalous Reading Plausibility) | **done (Heuristic Active; Bedrock Nova OFF)** | Validates physical plausibility via delta checks and Open-Meteo fail-closed `null` handling. Bedrock Nova Micro (`BEDROCK_ENABLED=false`) is disabled until Sydney quota > 0, so anomalies classify deterministically via `classifyAnomalyHeuristic` with zero Bedrock call latency. |
| **F-30** | **STRETCH** | মাঠের ছবি দেখে যাচাই (Ground Photo Verification) | **করা হয়নি** | প্রজেক্ট ব্রিফের স্ট্রেচ গোল; বর্তমান স্কোপে বাস্তবায়িত হয়নি। |
| **F-31** | **STRETCH** | বাংলা ভয়েস সহকারী (Bangla Voice Queries) | **করা হয়নি** | প্রজেক্ট ব্রিফের স্ট্রেচ গোল; বর্তমান স্কোপে বাস্তবায়িত হয়নি। |
| **F-32** | **STRETCH** | Glance উইজেট (Android Glance Home Screen Widget) | **করা হয়নি** | প্রজেক্ট ব্রিফের স্ট্রেচ গোল; বর্তমান স্কোপে বাস্তবায়িত হয়নি। |
| **F-33** | **STRETCH** | বাইরে যাওয়ার সেরা সময় (Best Outdoor Time Window) | **করা হয়নি** | প্রজেক্ট ব্রিফের স্ট্রেচ গোল; বর্তমান স্কোপে বাস্তবায়িত হয়নি। |

---

## 2. UX Requirements Matrix (Section 04: U-1 to U-10)

| UX Code | Requirement | Status | Technical Implementation |
| :--- | :--- | :---: | :--- |
| **U-1** | ৩ ট্যাপে সিদ্ধান্ত (Morning Check in $\le 3$ Taps) | **done** | Cold start 790ms, glance decision verified in 2.8s on physical test device (Oct 2026 baseline). |
| **U-2** | রঙের পাশাপাশি সুস্পষ্ট চিহ্ন (Color + Icon + Text) | **done** | Green checkmark, Yellow caution, Orange alert, Red stop shield, Gray question with Bengali/English text labels. |
| **U-3** | আউটডোর ভিউয়েবিলিটি ও টাচ টার্গেট ($48\times 48\text{ dp}$) | **done** | All interactive controls enforce $\ge 48\times 48\text{ dp}$ touch targets with WCAG AAA high-contrast colors. |
| **U-4** | ডেটার বয়স ও আস্থার ব্যাজ (Freshness & Confidence Badges) | **done** | Measured (সবুজ), Modeled (হলুদ — 0% measured shows "মডেল করা ডেটা"), Stale (কমলা) badges. |
| **U-5** | অফলাইন নোটিস (Offline Warning Banner) | **done** | High-contrast banner appears on network loss, displaying cached snapshot without crashing. |
| **U-6** | পূর্ণ বাংলা ইন্টারফেস (Full Bengali Interface) | **done** | Bilingual runtime toggle with `435` EN & `435` BN XML strings (`values/strings.xml`, `values-bn/strings.xml`), zero raw enum leaks on live API/UI, and `200%` font-scale zero-clipping verified ([`docs/apk-release-evidence.md`](docs/apk-release-evidence.md)). |
| **U-7** | TalkBack অ্যাক্সেসিবিলিটি (Screen Reader Support) | **done** | Composables provide descriptive bilingual `contentDescription` and semantic grouping. |
| **U-8** | ৪টি অপরিহার্য অবস্থা (Loading, Empty, Error, Stale) | **done** | Fail-closed state transitions for all 4 states without blank screens or fake fallbacks. |
| **U-9** | চার্ট ও টেবিল টগল (Trends Chart & Table View) | **done** | Interactive 24h/7d/30d Canvas trends with accessible tabular alternative. |
| **U-10**| এআই সাইটেশন পিল ও ডিসক্লেইমার (AI Citations & Disclaimer) | **done** | Clickable policy citations with strict non-diagnostic medical disclaimer. |

---

## 3. Evaluation Rubric: 5 Hard Gates Audit (Section 15)

- **Gate 1 (Secret Hygiene & Clean Repository):** **NOT PASSED — ACTION REQUIRED ON LEGACY REPO (`-clean` Repo Audited Separately)**. Live AWS secrets (`/airsafe/dev/jwt-secret` v5, `/airsafe/dev/mcp-jwt-secret` v5, all 5 Cognito passwords, and `airsafe/demo-credentials`) rotated at `2026-11-23T22:08:56Z`. Legacy `bdjewel27/airsafe-schools` (HTTP `404`/Private externally) retains `225` remote refs (`68` branches, `v1.0.0` tag, `155` `refs/pull/*`) and `598` commits (`4` synthetic Gitleaks hits & `7` pre-rotation password commits) per [`docs/legacy-repo-secret-audit.json`](docs/legacy-repo-secret-audit.json); owner GitHub cleanup via [`scripts/remediate-old-repo.ps1`](scripts/remediate-old-repo.ps1) (`gh` CLI absent here) is incomplete, so Gate 1 is **NOT PASSED**. Separate proof for public `bdjewel27/airsafe-schools-clean` (`152` refs across `main`, `51` branches, `v1.0.0` tag & Release assets, `100` `refs/pull/*`, `101` commits `--all` -> `0` Gitleaks leaks & `0` demo passwords; `bdjewel27 <bd.jewel27@gmail.com>` in author metadata) is archived in [`docs/clean-repo-secret-audit.json`](docs/clean-repo-secret-audit.json).
- **Gate 2 (Crash-Free & Operational Flow):** **PARTIAL — NOT PASSED FOR MULTI-DEVICE HARDWARE CRASH-FREE CLAIM (Live `dev` Has CDK Drift)**. Backend & cloud pipeline verified (`191/191` API, `119/119` Poller, `30/30` MCP, `8/8` Simulator, `5/5` Infra; **15-Min Live Cloud Load Test** `88,700/88,700` DB persistence `PASSED_ZERO_DATA_LOSS`). **Android Crash Scope:** Single-emulator (`Medium_Phone_API_37.0`) Monkey run on Nov-22 `app-release.apk` logged `0` fatal crashes, `HEAD` `connectedDebugAndroidTest` scored `24/25` (`1` failure in `FlowsComposeUiTest.kt:395`), physical hardware is disconnected and `AIRSAFE_KEYSTORE_PASSWORD` absent ([`docs/crash-test-report.md`](docs/crash-test-report.md)). **CDK Drift Scope:** Live `dev` is *not* 100% CDK-managed (`airsafe-chat-stream-dev`/Function URL & GSIs exist out-of-band outside `AirSafe-Api-Dev`/`AirSafe-Storage-Dev`; clean 4-stack CDK creation verified via ephemeral `-c env=verify`).
- **Gate 3 (Tenant & Role Isolation):** **PASSED**. Strictly enforced server-side. Teachers cannot execute coordinator overrides or routines (`403 Forbidden`). Cross-tenant requests rejected. Cognito attributes client read-only.
- **Gate 4 (Policy Safety Floor & Monotonic Strictness):** **PASSED**. `shared/policy/src/policy.ts` and `v1.2.json`/`v1.3.json` serve as the single source of truth. Coordinator overrides and AI assistant can only tighten safety decisions, never relax below the calculated floor.
- **Gate 5 (Cost Discipline, Scope Integrity & Evaluation Honesty):** **PASSED (Transparent Disclosures)**. Requirement **F-05** separates deterministic fallback (`evals/mock-eval-report.md`, `44/44`, `0` tokens), local synthetic benchmark with real OpenAI **`gpt-6-luna`** + MCP tool calls (`evals/run-evals.js --live`, `is_live_production=false`, `44/44`, `32` real model calls, `78,481` in / `8,501` out tokens, `$0.011251 USD`, `2026-11-23T21:51:11.992Z` in `docs/eval-report.md` and `evals/eval-results.json`), and the **live deployed AWS API Gateway 44/44 verification** (`evals/live-endpoint-eval-report.md`, `is_live_production=true`, `44/44 (100.0%)`, `32` `gpt-6-luna` `api_usage` calls, `12` guardrail calls, `0` rule fallbacks, `34` tool calls, `77,457` in / `11,759` out = `89,216` tokens, `$0.012454 USD`, `p50=3919ms`, `p95=8725ms`, timestamp `2026-11-26T00:13:18.695Z`). Bedrock Nova quotas verified live on Account `570088430516` (`ap-southeast-2`, `2026-11-26T00:10:09.370Z`, `docs/bedrock-quota-audit-raw.json`): On-demand (`L-CFA4FA0D`, `L-70423BF8`) = `0` (`Adjustable: false`), Cross-region (`L-DC7FF66C`, `L-7C42E72A`) = `0` (`Adjustable: true`), `quota_increase_requests: []`, and `SubscriptionRequiredException` on `support describe-cases` (`claim_quota_request_submitted: false`). **F-06** is honestly recorded as local notification fallback pending `google-services.json`. Estimated spend `$3.42` tracked alongside `docs/aws-cost-explorer-billing.csv` in `docs/COST.md`.

---

## 4. Engineering Standards & Deliverables (Section 11, 14, 16)

- **AI Usage & Error Log:** Documented in [`docs/ai-usage-log.md`](docs/ai-usage-log.md).
- **Weekly Development Status Reports:** Documented in `docs/status/week-1.md` through `docs/status/week-4.md`.
- **Architectural Decision Records (ADRs):** Documented in `docs/adr/001-bedrock-model-fallback.md` through `docs/adr/014-coordinator-override-governance-and-audit.md`.
- **Physical Device, 200% Font & APK Release Evidence:** Documented in [`docs/device-test.md`](docs/device-test.md) and [`docs/apk-release-evidence.md`](docs/apk-release-evidence.md).
- **Cloud Load Test Evidence:** Documented in [`docs/ingestion-load-test-report.md`](docs/ingestion-load-test-report.md), [`loadtest/results/cloud-loadtest-15min-verified-570088430516.json`](loadtest/results/cloud-loadtest-15min-verified-570088430516.json) (Nov 26 verified), and historical [`loadtest/results/cloud-loadtest-15min-570088430516.json`](loadtest/results/cloud-loadtest-15min-570088430516.json).
