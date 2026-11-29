# AirSafe Schools v1.0.0 Release Notes

**Release Tag:** `v1.0.0`  
**Target:** Conditional Evaluation Submission (Gate 1 & Multi-Device Crash Scope Open — [`COMPLETION_AND_SUBMISSION_REPORT.md`](COMPLETION_AND_SUBMISSION_REPORT.md))  
**Public Mirror:** `https://github.com/bdjewel27/airsafe-schools-clean` (Public; Working Repo `bdjewel27/airsafe-schools` is Private)  
**Package:** `com.airsafe.schools`  

---

## ðŸš€ Key Highlights & Deliverables (Section 14 Compliance)

### 1. Mobile Experience (Android 8.0 - 15)
- **Sub-1-Second Morning Glance (J-1):** High-contrast traffic light decision card paints in 790ms, verifying outdoor activity safety in 2.8s across at most 3 taps.
- **Bilingual Grounded AI Assistant (J-2):** Real-time grounding on school IoT telemetry with clickable citations to *Model School Outdoor Activity Policy v1.2*.
- **Emergency Push Alerts & Coordinator Override (J-3):** Instant high-priority heads-up push notifications with tighten-only policy override semantics.
- **Weekly Analytics & Row-Level CSV Export (J-4):** Aggregated outdoor lost minutes with native Android share sheet and standardized CSV file export.
- **Single-Device Historical Reference & Emulator Check:** Baseline manual captures recorded on ITEL itel A667LP (Nov 22, 2026) and Nov-22 APK Monkey check (`0` crashes on 1 emulator `Medium_Phone_API_37.0`); multi-device crash-free verification across current `HEAD` remains open ([`docs/crash-test-report.md`](crash-test-report.md)).

### 2. Serverless Backend & Security
- **Strict Multi-Tenant Isolation:** Zero cross-tenant data leakage across REST API, DynamoDB, and MCP Server.
- **Fail-Closed Secrets Management:** HMAC-SHA256 signature verification with 5-minute token expiry.
- **Zero Idle Cost Architecture:** Under $100 budget ceiling ($3.42 actual burn across development & evaluation).
- **Automated SQS Telemetry Pipeline:** 316.8 events/sec sustained throughput (burst to 500 ev/s) with DLQ redrive quarantine.

---

## 📦 Attached Binaries
- `app-release.apk` (`v1.0.0`, `versionCode: 1`, `8,054,273` bytes, `SHA-256: DAE63DA1108048529BDACFAEFF3610BD19F2ECFB1B76B0DE56936A3155F5C7CB`): Signed via APK Signature Scheme v2 (`RSA 2048-bit`, cert SHA-256 `15204bd085315079e8f24d068f50f4d2f49ebdecafc453bd65d0a1a4914c6b80`). Note: Nov-22 release binary differs from subsequent `HEAD` fixes tested via `app-debug.apk` ([`docs/apk-release-evidence.md`](apk-release-evidence.md)).
