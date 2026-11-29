# AirSafe Schools — Android Crash Test Scenarios & Honest Verification Report (P3-27)

> **Gate 2 Crash-Free Status:** **NOT PASSED FOR MULTI-DEVICE HARDWARE CLAIM**  
> **Scope Disclosure:** Physical device `12653384C2008915` (ITEL itel A667LP) was not attached to this workstation (`adb devices` = empty), and release signing credentials (`AIRSAFE_KEYSTORE_PASSWORD` / `AIRSAFE_KEY_PASSWORD`) are absent on this host so a fresh release-signed APK could not be compiled from current `HEAD`. Therefore, crash testing was performed only on **1 Android Virtual Device (`Medium_Phone_API_37.0`, API 37)** using the Nov 22 signed `app-release.apk` binary and debug UI test instrumentation. Claiming multi-device physical hardware "Zero Crashes" is **withheld** until multiple distinct Android devices run crash scenarios against a freshly signed `HEAD` release APK.

---

## 1. Signed Release APK Verification (`app-release.apk`)
- **Artifact:** [`android/app/build/outputs/apk/release/app-release.apk`](../android/app/build/outputs/apk/release/app-release.apk)
- **SHA-256 Digest:** `DAE63DA1108048529BDACFAEFF3610BD19F2ECFB1B76B0DE56936A3155F5C7CB` *(matches `v1.0.0` GitHub Release asset on `bdjewel27/airsafe-schools-clean`)*
- **`apksigner verify --print-certs`:**
  - Signer DN: `CN=AirSafe Schools, OU=Mobile, O=AirSafe, L=Dhaka, ST=Dhaka, C=BD`
  - Certificate SHA-256: `15204bd085315079e8f24d068f50f4d2f49ebdecafc453bd65d0a1a4914c6b80`

---

## 2. Executed Emulator Crash Test Scenarios (`2026-11-26`)

| Scenario ID | Target Binary / Source | Device / API | Execution Details | Observed Outcome | Crash / Error Report |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **CT-01** | Signed `app-release.apk` (Nov 22, SHA-256 `DAE63DA1...`) | `emulator-5554` (`Medium_Phone_API_37.0`, API 37 x86_64) | Streamed install -> Cold `am start -W com.airsafe.schools/.MainActivity` (`TotalTime: 8361ms`) -> 300 Monkey UI events (`--pct-syskeys 0 --throttle 25 300`) + `logcat` scan (`FATAL EXCEPTION`, `AndroidRuntime`, `Fatal signal`, `ANR`) | **0 Fatal Crashes** (PID `2247` alive; Monkey exit code `0`) | Single emulator only; not multi-device |
| **CT-02** | Freshly compiled `HEAD` debug build (`:app:connectedDebugAndroidTest`) | `emulator-5554` (`Medium_Phone_API_37.0`, API 37 x86_64) | Executed 25 Compose instrumented UI tests covering Login, Decision Card (EN/BN), Offline Floor Cap, Trends Dual Axes, Override Dialog, 200% Font Scale, TalkBack Semantics, Notification Notice Banner | **24/25 PASSED, 1 FAILED** (`time="99.084s"`) | `FlowsComposeUiTest.assistantScreen_submitsQuestionStreamsAnswerAndHandlesOfflineFallback` (`L395`) failed `AssertionError: The component is not displayed` |
| **CT-03** | Physical devices (multiple tiers/OS versions + freshly signed `HEAD` release APK) | ITEL itel A667LP (`12653384C2008915`) & additional devices | Multi-device cold start, login, offline transition, chart toggle, and override crash suite | **NOT EXECUTED ON CURRENT HOST** | Blocked: no physical devices connected; release keystore secrets unavailable |

---

## 3. Raw Test Output References
- Connected UI Test XML: [`android/app/build/outputs/androidTest-results/connected/debug/TEST-Medium_Phone_API_37.0(AVD) - 17-_app-.xml`](../android/app/build/outputs/androidTest-results/connected/debug/TEST-Medium_Phone_API_37.0(AVD)%20-%2017-_app-.xml)
- Historical single-device manual notes (Oct/Nov 2026): [`docs/device-test.md`](device-test.md)

## 4. Closure Criteria Required Before Claiming `Gate 2 Crash-Free: PASSED`
1. Compile and sign a fresh `app-release.apk` from current `HEAD` with `AIRSAFE_KEYSTORE_PASSWORD` & `AIRSAFE_KEY_PASSWORD`.
2. Execute `CT-01`..`CT-03` crash + logcat capture scenarios on **at least 2 distinct Android devices** (physical hardware + emulator/additional API level) with **0 crashes** and **100% instrumented UI pass rate**.
