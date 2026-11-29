# AirSafe Schools — Signed APK, Release & Accessibility Verification Evidence (P3-29 / P3-30 / P3-31)

**Audit Date:** November 26, 2026  
**Repository:** `https://github.com/bdjewel27/airsafe-schools-clean`  
**Release URL:** `https://github.com/bdjewel27/airsafe-schools-clean/releases/tag/v1.0.0`

---

## 1. Signed Release APK Verification (`P3-31`)

| Field | Verified Value |
| :--- | :--- |
| **Local Signed APK Path** | [`android/app/build/outputs/apk/release/app-release.apk`](../android/app/build/outputs/apk/release/app-release.apk) |
| **Build Metadata** | [`android/app/build/outputs/apk/release/output-metadata.json`](../android/app/build/outputs/apk/release/output-metadata.json) |
| **Package ID** | `com.airsafe.schools` |
| **Version** | `versionName = "1.0.0"`, `versionCode = 1` |
| **SDK Targets** | `minSdkVersion = 26`, `targetSdkVersion = 35`, `compileSdkVersion = 35` |
| **File Size / Build Date** | `8,054,273` bytes (`7.68 MB`), built `2026-11-22 09:23:02 AM` (`+06:00`) |
| **APK SHA-256 Digest** | `DAE63DA1108048529BDACFAEFF3610BD19F2ECFB1B76B0DE56936A3155F5C7CB` |
| **Signature Schemes (`apksigner`)** | APK Signature Scheme v2: **`true`** (`v1`, `v3`, `v4`: `false`) |
| **Signing Certificate DN** | `CN=AirSafe Schools, OU=Mobile, O=AirSafe, L=Dhaka, ST=Dhaka, C=BD` (`RSA 2048`) |
| **Signing Certificate SHA-256** | `15204bd085315079e8f24d068f50f4d2f49ebdecafc453bd65d0a1a4914c6b80` |
| **GitHub Release Asset Match** | **Identical bit-for-bit** to `v1.0.0` asset uploaded `2026-11-22T13:12:29Z` (`sha256:dae63da1108048529bdacfaeff3610bd19f2ecfb1b76b0de56936a3155f5c7cb`) |

> [!IMPORTANT]
> **Release APK vs. Current Tested `HEAD` Build Scope:**  
> The GitHub Release `v1.0.0` `app-release.apk` (Nov 22, 2026) matches the local `app-release.apk` binary **bit-for-bit**, **however it is NOT identical to current `HEAD`** tested today. Post-Nov-22 code changes — including **P3-29** backend/Android enum sanitization and **P3-30** 200% font-scale scrollable bottom navigation & dynamic Trends chart Y-axis width — were verified using a freshly built **`app-debug.apk` (`HEAD`)** because `AIRSAFE_KEYSTORE_PASSWORD` and `AIRSAFE_KEY_PASSWORD` are not configured on this workstation ([`android/app/build.gradle.kts`](../android/app/build.gradle.kts) fails closed). A new release tag (`v1.0.1`+) must be signed and published whenever keystore credentials are supplied.

---

## 2. String Resource Count & Live Enum-Leak Verification (`P3-29`)

### XML Resource Parity
- Outdated documentation claims of **`241`** strings (and an interim count of **`390`**) are replaced with the actual current XML count:
  - [`android/app/src/main/res/values/strings.xml`](../android/app/src/main/res/values/strings.xml): **`435`** `<string>` entries
  - [`android/app/src/main/res/values-bn/strings.xml`](../android/app/src/main/res/values-bn/strings.xml): **`435`** `<string>` entries (`100%` EN/BN parity, guarded in [`NoRawEnumInUITest.kt`](../android/app/src/test/java/com/airsafe/schools/NoRawEnumInUITest.kt))

### Live Server API & UI Audit
- Live AWS API audit (`GET /health`, `GET /policies/current`, `GET /schools/school-dhaka-001/current-decision`, `/sensor-sites`, `/trends`, `/analytics`, `/routines`, `/overrides`, `/overrides/audit`, `/notes`, `/staff`, `POST /assistant/chat`) initially caught human-facing enum leaks in:
  1. `GET /policies/current` (`RULE-4.description`: `capped at PROCEED_WITH_PRECAUTIONS`) — fixed in [`publicHandlers.ts`](../services/api/src/handlers/publicHandlers.ts) -> `capped at Proceed with Precautions`.
  2. `primary_reason` fields across `GET /current-decision` and assistant context — fixed via [`sanitizeRawDecisionCodesInText`](../services/api/src/shared/decisionLabels.ts) in [`decisionHandlers.ts`](../services/api/src/handlers/decisionHandlers.ts), [`decisionService.ts`](../services/api/src/services/decisionService.ts), [`mcpClient.ts`](../services/api/src/mcpClient.ts), and [`assistantHandlers.ts`](../services/api/src/handlers/assistantHandlers.ts), redeployed to `airsafe-api-dev` & `airsafe-chat-stream-dev` and re-verified against live `dev` (`0` human-facing `primary_reason` or `RULE-4` enum leaks; structured protocol fields `status`, `decision`, `policy_floor_decision`, `reason_codes` intentionally keep canonical enums for contract compatibility).
  3. Android danger notifications & [`stripRawEnumTokens`](../android/app/src/main/java/com/airsafe/schools/data/model/DecisionModels.kt) in [`DashboardViewModel.kt`](../android/app/src/main/java/com/airsafe/schools/ui/viewmodel/DashboardViewModel.kt) — now localized and sanitized via `formatLocalizedReason(...)` + `stripRawEnumTokens(...)` before notification dispatch.

---

## 3. Accessibility 200% Font-Scaling Visual Audit (`P3-30`)

- **Physical Device Verification on `HEAD` (`itel A667LP`, `12653384C2008915`, Android 14, `720×1612` px):**
  - Replaced legacy Nov-22 captures (which previously showed role & `"পরিসং..."` bottom-nav clipping) with fresh physical-device captures of current `HEAD` (`app-debug.apk`).
  - Bottom navigation (`MainActivity.kt`): at `fontScale >= 1.4f`, renders a horizontally scrollable `Row` of `128.dp` tabs without shrinking `BottomNavLabel` font size.
  - Trends Chart (`TrendsScreen.kt`): dual left/right value axis columns use `widthIn(min = 34.dp)` with `softWrap = false` so multi-digit Bengali numbers (`২০০`, `১০০`) and temperature degree symbols (`৪৪°`, `২৮°`, `১২°`) do not clip at `200%` scale.
  - **Captured & Visually Inspected Physical Device Screenshots (`720×1612` px):**
    - Normal `100%` Font Scale — Decision Card (Bangla): [`docs/screen_decision_bangla.png`](screen_decision_bangla.png)
    - `200%` Font Scale — Login (Bangla): [`docs/screen_login_font200.png`](screen_login_font200.png)
    - `200%` Font Scale — Decision Card (Bangla — `ঢাকা মডেল স্কুল`, `প্রিন্সিপাল রফিকুল ইসলাম • কোঅর্ডিনেটর`, bottom tabs, zero enum leaks): [`docs/screen_decision_font200.png`](screen_decision_font200.png)
    - `200%` Font Scale — Decision Card (English — `Dhaka Model School`, `Rafiqul Islam • Coordinator`): [`docs/screen_decision_en_font200.png`](screen_decision_en_font200.png)
    - `200%` Font Scale — Decision Card Scrolled Details: [`docs/screen_decision_scrolled_font200.png`](screen_decision_scrolled_font200.png)
    - `200%` Font Scale — Trends Chart (`২০০`/`৪৪°` full dual axes): [`docs/screen_trends_font200.png`](screen_trends_font200.png)
    - `200%` Font Scale — AI Assistant: [`docs/screen_assistant_font200.png`](screen_assistant_font200.png)
    - `200%` Font Scale — Staff Management (`সহকারী`/`কর্মী`/`পরিসংখ্যান`): [`docs/screen_staff_font200.png`](screen_staff_font200.png)
    - `200%` Font Scale — Analytics (`পরিসংখ্যান`): [`docs/screen_analytics_font200.png`](screen_analytics_font200.png)
