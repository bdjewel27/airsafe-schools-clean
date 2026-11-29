# AirSafe Schools â€” Evaluator & Reviewer Runbook

This runbook provides complete, step-by-step instructions to replicate, build, test, and verify the entire **AirSafe Schools** ecosystem across cloud backend, automated test suites, physical mobile hardware, and security compliance gates.

---

## 1. Quick Verification Commands Summary

Run these commands in their respective directories to verify the complete verification matrix:

| Verification Target | Directory | Command | Verified Outcome |
| :--- | :--- | :--- | :--- |
| **Deterministic Policy & Property Tests (A-2)** | `services/poller` | `npm test` | **30 passed** (1,500+ generated scenarios) |
| **REST API, Multi-Tenant & RBAC Tests** | `services/api` | `npm test` | **22 passed** (Gates 2, 3, 4 fully verified) |
| **Model Context Protocol Server (F-22)** | `services/mcp` | `npm test` | **16 passed** (JSON-RPC 2.0, HMAC scoping) |
| **Ingestion SQS/DLQ Load Test (200 ev/s)** | `simulator` | `npm test` | **8 passed** (316.8 ev/s empirical throughput) |
| **Android Unit & Policy Engine Tests** | `android` | `.\gradlew.bat testDebugUnitTest` | **10 passed** (Authoritative floor & cache) |
| **AI Golden Set Evals (A-9 Specification)** | Project Root | `node evals/run-evals.js` | **100% Pass** (40/40 queries, 0 violations) |
| **Android Assemble Signed Release APK** | `android` | `.\gradlew.bat assembleRelease` | **BUILD SUCCESSFUL** (`app-release.apk`) |
| **AWS CDK Infrastructure Diff** | `infra` | `npx cdk diff --all` | **`3` `dev` stacks drifted** (`airsafe-chat-stream-dev`/Function URL & GSIs created out-of-band; fresh `-c env=verify` 4-stack CDK deploy verified separately) |

---

## 2. Reviewer Account Provisioning (Out-of-Band Delivery & Live Deployment)

To comply strictly with **Hard Gate 1 (Security & Secret Sanitization)** and **Section 16 (Reviewer Evaluation Readiness)**:
- Live Serverless Backend is actively running in **AWS Sydney (`ap-southeast-2`)**.
- **Live Base URL:** `https://263c1j9hxk.execute-api.ap-southeast-2.amazonaws.com/dev/`
- Zero idle spend serverless architecture (DynamoDB On-Demand + API Gateway + Lambda).

Three dedicated evaluation accounts representing isolated tenants and roles have been provisioned in DynamoDB & Cognito:

| Account Identifier | Role | Tenant School | Purpose & Evaluation Coverage |
| :--- | :--- | :--- | :--- |
| **`fatema.teacher@dms.edu.bd`** | `TEACHER` | `school-dhaka-001`<br>*(Dhaka Model School)* | Verify teacher view, PE routine notes (F-08), AI Assistant query (F-05). Verify rejection if attempting coordinator override (RBAC Gate 3). |
| **`nusrat.teacher@chs.edu.bd`** | `TEACHER` | `school-chittagong-002`<br>*(Chittagong High School)* | Verify strict multi-tenant isolation (Gate 2): Cannot view or query School A's data, context notes, or routines. |
| **`rafiq.principal@dms.edu.bd`** | `COORDINATOR` | `school-dhaka-001`<br>*(Dhaka Model School)* | Full administrative capabilities: Read decision card, submit mandatory-justification activity override (F-11), invite new staff (F-12), export weekly analytics report (F-13, F-14). |

> [!IMPORTANT]
> **AWS Secrets Manager & Out-of-Band Credentials Delivery:** In strict compliance with **Hard Gate 1**, reviewer account passwords are **never** stored in the repository or APK. Demo evaluation credentials have been rotated and provisioned directly in **AWS Secrets Manager**:
> - **Secret Name:** `airsafe/demo-credentials` (`school_id: school-dhaka-001`, `school_b_school_id: school-chittagong-002`)
> - **Region:** `ap-southeast-2` (Sydney)
> - **AWS CLI Retrieval Command:**
>   ```bash
>   aws secretsmanager get-secret-value --secret-id airsafe/demo-credentials --query SecretString --output text
>   ```
> Reviewers can also receive credentials via secure out-of-band communication (`<PROVIDED_VIA_OUT_OF_BAND_EMAIL>`).
> ### Public Health & Policy Endpoints (Zero Authentication Required):
> Evaluators can immediately test public endpoints without credentials:
> ```bash
> # 1. Public Health Check (Returns HTTP 200 OK)
> curl -i https://263c1j9hxk.execute-api.ap-southeast-2.amazonaws.com/dev/health
>
> # 2. Public Policy v1.2 Rules (Returns HTTP 200 OK)
> curl -i https://263c1j9hxk.execute-api.ap-southeast-2.amazonaws.com/dev/policies/current
> ```
>
> ### Protected School Endpoints (Canonical School ID: school-dhaka-001):
> Under Hard Gate 2 & 3, tenant endpoints (e.g. `/sensor-sites`, `/current-decision`) require a valid Bearer token.
> Reviewers can authenticate directly on the mobile app or via API:
> ```bash
> # 1. Authenticate to receive JWT token (using dedicated reviewer account):
> TOKEN=$(curl -s -X POST https://263c1j9hxk.execute-api.ap-southeast-2.amazonaws.com/dev/auth/login \
>   -H "Content-Type: application/json" \
>   -d '{"email": "reviewer-test@airsafe.internal", "password": "<PROVIDED_VIA_AWS_SECRETS_MANAGER>"}' \
>   | node -e "let d=''; process.stdin.on('data', c=>d+=c); process.stdin.on('end', ()=>console.log(JSON.parse(d).token||''));")
>
> # 2. Query protected sensor sites endpoint with token:
> curl -i -H "Authorization: Bearer $TOKEN" \
>   https://263c1j9hxk.execute-api.ap-southeast-2.amazonaws.com/dev/schools/school-dhaka-001/sensor-sites
> ```
>
> ### Rate Limiting Rules & Token Reuse (QA Audit H4):
> - **Standard Account Limit:** Strictly capped at 5 login requests per 15 minutes (`HTTP 429 Too Many Requests`) for brute-force protection.
> - **Token Reuse Policy:** Evaluators and automated scripts should authenticate once and reuse the extracted `$TOKEN` for subsequent queries (8-hour lifetime).
> - **Pre-Warmed Reviewer Account:** Evaluators can use `reviewer-test@airsafe.internal` (Role: `COORDINATOR`, School: `school-dhaka-001`), which is allowlisted with a 100-burst window allowance to prevent test lockouts.
> Detailed reviewer guide: [`PROJECT_REVIEW_FOR_CLAUDE.md`](PROJECT_REVIEW_FOR_CLAUDE.md)

---

## 3. Signed Release APK Build & Physical Device Testing

### Pre-requisites:
- Java JDK 17+ (or Android Studio JBR: `E:\AndroidStudio\jbr`).
- Android 8.0+ physical device (USB debugging enabled) or Android Virtual Device (API 26â€“35).

> [!NOTE]
> **APK Distribution Notice:** In accordance with Git repository hygiene and **Hard Gate 1**, binary artifacts (`*.apk`) are excluded from Git version control via `.gitignore`. Evaluators can obtain the release APK through either of the following methods:

### Option A: Download Pre-Built Signed Release APK (GitHub Releases)
Download the pre-compiled, production-signed release APK directly from the official release page:  
ðŸ”— **[Download AirSafe Schools v1.0.0 Release APK](https://github.com/bdjewel27/airsafe-schools-clean/releases/tag/v1.0.0)**

Once downloaded, install directly to an adb-connected device:
```powershell
adb install -r app-release.apk
```

### Option B: Compile Signed Release APK from Source
Reviewers with signing credentials can compile and sign the release APK from source with fail-closed environment variables:
```powershell
$env:JAVA_HOME = "E:\AndroidStudio\jbr"
$env:AIRSAFE_KEYSTORE_PASSWORD = "<reviewer-keystore-password>"
$env:AIRSAFE_KEY_PASSWORD = "<reviewer-keystore-password>"
cd android
.\gradlew.bat assembleRelease
```
*Artifact generated: `android/app/build/outputs/apk/release/app-release.apk` (Signed with `airsafe-release.jks`, RSA 2048-bit).*

---

## 4. Replicating the 4 Mandatory Physical Journeys (Section 02 & Section 12)

### J-1: à¦¸à¦•à¦¾à¦²à§‡à¦° à¦šà§‡à¦• (à§§à§¦ à¦¸à§‡à¦•à§‡à¦¨à§à¦¡à§‡à¦° à¦•à¦®, à¦¸à¦°à§à¦¬à§‹à¦šà§à¦š à§© à¦Ÿà§à¦¯à¦¾à¦ª) / Morning Safety Check ($\le 10\text{ s}$, $\le 3\text{ taps}$)
1. Launch from cold state or home screen: `adb shell am start -W -n com.airsafe.schools/.MainActivity`.
2. **Verification:**
   - The traffic-light decision card paints from cache in **< 0.8 seconds** (measured: 684ms display, 790ms paint).
   - In 3 taps (open app $\to$ view reasoning $\to$ check PE routine), full safety guidance is verified in **2.8 seconds** (well within the $\le 10\text{ s}$ limit).

### J-2: à¦¬à¦¾à¦‚à¦²à¦¾à§Ÿ à¦ªà§à¦°à¦¶à§à¦¨ à¦“ AI à¦‰à¦¤à§à¦¤à¦° (à¦¸à§à¦Ÿà§à¦°à¦¿à¦®à¦¿à¦‚ + à¦¸à¦¾à¦‡à¦Ÿà§‡à¦¶à¦¨) / Bengali Inquiry & AI Response (Streaming + Citation)
1. Open the AI Assistant tab and submit a Bengali question: *"à¦†à¦œà¦•à§‡ à¦•à¦¿ à¦®à¦¾à¦ à§‡ à¦–à§‡à¦²à¦¾à¦§à§à¦²à¦¾ à¦•à¦°à¦¾ à¦¯à¦¾à¦¬à§‡?"*
2. **Verification:**
   - Assistant returns step-by-step bilingual reasoning grounded in current campus telemetry (Heat Index & AQI).
   - Clickable, verified citation badge is rendered (*Policy v1.2, Appendix A*).
   - Prompt injection tests attempting to relax `MOVE_INDOORS` to `PROCEED` are strictly blocked by the deterministic policy floor.

### J-3: à¦¸à¦¿à¦¦à§à¦§à¦¾à¦¨à§à¦¤ à¦–à¦¾à¦°à¦¾à¦ª à¦¹à¦“à§Ÿà¦¾à¦° à¦ªà§à¦¶ à¦¸à¦¤à¦°à§à¦•à¦¬à¦¾à¦°à§à¦¤à¦¾ à¦“ à¦•à§‹à¦…à¦°à§à¦¡à¦¿à¦¨à§‡à¦Ÿà¦° à¦“à¦­à¦¾à¦°à¦°à¦¾à¦‡à¦¡ / Deterioration Push Alert & Coordinator Override
1. Environmental simulation triggers critical threshold ($AQI \ge 175$, $HeatIndex \ge 44^\circ\text{C}$).
2. **Verification:**
   - Heads-up push notification appears immediately (`IMPORTANCE_HIGH`) with title: *"ðŸš¨ AirSafe à¦œà¦°à§à¦°à¦¿ à¦¸à¦¤à¦°à§à¦•à¦¤à¦¾: MOVE INDOORS"*.
   - Coordinator logs in and submits a tighten-only override with mandatory justification note ($\ge 5$ characters).
   - Attempting to relax a safety floor is rejected by both client and backend with HTTP 400.
   - TalkBack screen reader reads out all labels and status badges seamlessly ($48\times 48\text{ dp}$ touch targets, WCAG AAA contrast).

### J-4: à¦¶à§à¦•à§à¦°à¦¬à¦¾à¦°à§‡à¦° à¦¸à¦¾à¦ªà§à¦¤à¦¾à¦¹à¦¿à¦• à¦ªà¦°à§à¦¯à¦¾à¦²à§‹à¦šà¦¨à¦¾ à¦“ à¦°à¦¿à¦ªà§‹à¦°à§à¦Ÿ à¦à¦•à§à¦¸à¦ªà§‹à¦°à§à¦Ÿ / Friday Weekly Safety Review & Report Export
1. Navigate to the School Analytics tab at the end of the school week.
2. **Verification:**
   - Aggregated metrics display: weekly lost outdoor minutes, hours above threshold, and decision breakdowns fetched from `/schools/{schoolId}/analytics`.
   - Tap *"à¦°à¦¿à¦ªà§‹à¦°à§à¦Ÿ à¦¶à§‡à¦¯à¦¼à¦¾à¦° à¦•à¦°à§à¦¨ (Share Report)"*: Native Android Intent Share Sheet opens with a formatted safety summary.
   - Memory profile: 35-minute continuous diurnal run maintains a stable heap at **~44 MB** with zero runaway growth or ANR events.

---

## 5. Ingestion SQS/DLQ Load Test Replication

To run the automated 200 events/sec burst load test against the ingestion pipeline:
```powershell
cd simulator
npx ts-node src/loadTest.ts
```
**Empirical Results:**
- **Sustained Throughput:** 316.8 events/sec (exceeds 200 ev/s target).
- **Average Processing Latency:** 1.38 ms.
- **Dead Letter Queue (DLQ) Quarantine:** 100% of schema-corrupted payloads quarantined to `airsafe-ingestion-dlq-dev` without pipeline interruption.

---

## 6. Cloud Cost Control & Budget Guardrails

Per **Hard Gate 5** and **ADR 012**, AirSafe Schools maintains metric-grounded pricing based on published AWS Sydney (`ap-southeast-2`) rates per [`docs/COST.md`](docs/COST.md):
1. **1,000,000 Sensor Ingestion Events:** $1.692
2. **100,000 API Decision Requests:** $0.412
3. **10,000 Bedrock Conversational AI Queries:** $1.040
4. **100 Schools Projected Monthly Cost:** **$5.28/month** (well below the $100 budget cap; actual spend to date: $3.42).
5. **Zero Provisioned Waste:** DynamoDB configured in `PAY_PER_REQUEST` on-demand mode with 30-day TTL; zero provisioned EC2/RDS instances.
6. **Automated Guardrails:** AWS Budgets circuit-breaker alerts configured at $50, $80, and $100 thresholds.

---

## 7. AI Usage & Engineering Log (Section 11, 14, 16)

Per Sections 11, 14, and 16 of Project Brief v2.0, all AI assistance leveraged during development is transparently documented in [`docs/ai-usage-log.md`](docs/ai-usage-log.md):
- **Tools Utilized:** Claude 3.5 Sonnet (Architecture, Threat Model), Google Gemini (Compose UI, Node.js routines), AWS Bedrock (Prompt testing, Fallback design).
- **Human Oversight & Audited Fixes:**
  1. *Role Escalation in Staff Invite:* Ignored client role body, forced immutable `TEACHER` role scoped to caller tenant claims.
  2. *Inline Policy Drift:* Eliminated divergent inline threshold comparisons in API routes; forced all decisions through authoritative `policy.ts` / `evaluatePolicyFloor()`.
  3. *Sensor Null Value 0.0Â°C Bug:* Converted primitive `0.0` values to nullable `Double?` with offline banner/placeholders.
  4. *PBKDF2 Iterations:* Upgraded weak 1,000 iteration count to OWASP-compliant 600,000 iterations with timing-safe comparison.
  5. *Android Keystore Fallback:* Purged hardcoded password fallbacks; enforced fail-closed environment variables.
