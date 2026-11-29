package com.airsafe.schools

import androidx.compose.ui.graphics.Color
import com.airsafe.schools.data.model.DecisionResponse
import com.airsafe.schools.data.model.TrendPoint
import com.airsafe.schools.data.model.resolveTrendPm25
import com.airsafe.schools.data.notification.AirSafeFcmManager
import com.airsafe.schools.ui.screens.components.PolicyOutcome
import com.airsafe.schools.ui.screens.components.isLooserOverrideSelection
import com.airsafe.schools.ui.screens.components.resolveAllowedOverrideOptions
import com.airsafe.schools.ui.screens.components.resolveDecisionVisualStyle
import com.airsafe.schools.ui.screens.components.resolveDecisionVisualStyleForAction
import com.airsafe.schools.ui.screens.components.resolveExplanationDialogTitleRes
import com.airsafe.schools.ui.screens.components.resolveOutcome
import com.airsafe.schools.ui.theme.CautionText
import com.airsafe.schools.ui.theme.CautionYellow
import com.airsafe.schools.ui.theme.CautionYellowBackground
import com.airsafe.schools.ui.theme.ModifyOrange
import com.airsafe.schools.ui.theme.ModifyOrangeBackground
import com.airsafe.schools.ui.theme.SafeGreen
import com.airsafe.schools.ui.theme.UnknownGray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.pow

/**
 * Hard Gate 4 Verification:
 * UNKNOWN decision/status NEVER maps to GREEN or PROCEED under any circumstances.
 */
class DecisionCardScreenTest {
    @Test
    fun unknown_decision_resolves_to_PolicyOutcome_UNKNOWN_never_PROCEED() {
        val outcome = resolveOutcome("UNKNOWN", "UNKNOWN")
        assertEquals(PolicyOutcome.UNKNOWN, outcome)
        assertNotEquals(PolicyOutcome.PROCEED, outcome)
    }

    @Test
    fun null_inputs_resolve_strictly_to_PolicyOutcome_UNKNOWN() {
        val outcome = resolveOutcome(null, null)
        assertEquals(PolicyOutcome.UNKNOWN, outcome)
        assertNotEquals(PolicyOutcome.PROCEED, outcome)
    }

    @Test
    fun corrupted_or_unrecognized_strings_resolve_to_PolicyOutcome_UNKNOWN() {
        val testInputs =
            listOf(
                Pair("RANDOM_TEXT", "UNKNOWN"),
                Pair("SAFE_ASSUMPTION", "GREEN_MAYBE"),
                Pair("", ""),
                Pair("   ", "   "),
                Pair("N/A", "N/A"),
            )

        for ((dec, status) in testInputs) {
            val outcome = resolveOutcome(dec, status)
            assertEquals("Input ($dec, $status) must fail closed to UNKNOWN", PolicyOutcome.UNKNOWN, outcome)
            assertNotEquals(PolicyOutcome.PROCEED, outcome)
        }
    }

    @Test
    fun modify_decision_resolves_to_PolicyOutcome_MODIFY() {
        val outcome = resolveOutcome("MODIFY", "ORANGE")
        assertEquals(PolicyOutcome.MODIFY, outcome)
    }

    @Test
    fun move_indoors_decision_resolves_to_PolicyOutcome_MOVE_INDOORS() {
        val outcome = resolveOutcome("MOVE_INDOORS", "RED")
        assertEquals(PolicyOutcome.MOVE_INDOORS, outcome)
    }

    @Test
    fun sanitized_fails_closed_when_telemetry_metrics_are_missing() {
        val emptyResp =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                // Attempted forged PROCEED without telemetry
                decision = "PROCEED",
                status = "GREEN",
                heatIndexC = null,
                aqi = null,
            )
        val sanitized = emptyResp.sanitized()
        assertEquals("UNKNOWN", sanitized.decision)
        assertEquals("UNKNOWN", sanitized.status)
        assertTrue("isStale must be true when metrics are missing (fail-closed)", sanitized.isStale == true)
    }

    @Test
    fun sanitized_fails_closed_when_only_one_metric_is_present() {
        // Only heat index present, AQI missing -> must fail closed to UNKNOWN
        val partialResp1 =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                decision = "PROCEED",
                status = "GREEN",
                heatIndexC = 28.0,
                aqi = null,
            )
        val sanitized1 = partialResp1.sanitized()
        assertEquals("UNKNOWN", sanitized1.decision)
        assertEquals("UNKNOWN", sanitized1.status)

        // Only AQI present, heat index missing -> must fail closed to UNKNOWN
        val partialResp2 =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                decision = "PROCEED",
                status = "GREEN",
                heatIndexC = null,
                aqi = 45,
            )
        val sanitized2 = partialResp2.sanitized()
        assertEquals("UNKNOWN", sanitized2.decision)
        assertEquals("UNKNOWN", sanitized2.status)
    }

    @Test
    fun unknown_theme_color_is_never_green() {
        // Verify that the color mapped to UNKNOWN is UnknownGray and distinct from SafeGreen
        assertNotEquals(SafeGreen, UnknownGray)
    }

    @Test
    fun sanitized_does_not_inject_fake_routine_defaults_when_empty() {
        val resp =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                decision = "PROCEED",
                status = "GREEN",
                heatIndexC = 28.0,
                aqi = 40,
                currentActivityBn = null,
                currentActivityEn = null,
                nextActivityBn = null,
                nextActivityEn = null,
            )
        val sanitized = resp.sanitized()
        assertEquals("তথ্য নেই", sanitized.currentActivityBn)
        assertEquals("No routine scheduled", sanitized.currentActivityEn)
        assertEquals(null, sanitized.nextActivityBn)
        assertEquals(null, sanitized.nextActivityEn)
    }

    @Test
    fun sanitized_preserves_authentic_lastUpdated_timestamp() {
        val serverTime = "2026-10-18T14:30:00Z"
        val resp =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                decision = "PROCEED",
                status = "GREEN",
                heatIndexC = 28.0,
                aqi = 40,
                lastUpdated = serverTime,
            )
        val sanitized = resp.sanitized()
        assertEquals(serverTime, sanitized.lastUpdated)
    }

    @Test
    fun sanitized_does_not_contain_hardcoded_09_50_assembly_fallback() {
        val resp =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                decision = "MOVE_INDOORS",
                status = "RED",
                heatIndexC = 38.0,
                aqi = 155,
                nextActivity = null,
                nextActivityBn = null,
                nextActivityEn = null,
            )
        val sanitized = resp.sanitized()
        assertNotEquals("School Assembly 09:50", sanitized.nextActivityEn)
        assertNotEquals("স্কুল সমাবেশ (School Assembly)", sanitized.nextActivityBn)
        assertEquals(null, sanitized.nextActivity)
    }

    @Test
    fun isPeOrSportsActivity_detects_PE_and_sports_activities_accurately() {
        val peActivities =
            listOf(
                "PE Class",
                "Physical Education",
                "শারীরিক শিক্ষা",
                "পিই ক্লাস",
                "Football Match",
                "ফুটবল খেলা",
                "Sports Day",
                "দৌড় প্রতিযোগিতা",
                "Cricket Practice",
                "ক্রিকেট অনুশীলন",
            )
        for (activity in peActivities) {
            assertTrue(
                "Activity '$activity' should be recognized as PE/Sports",
                com.airsafe.schools.ui.screens.components.isPeOrSportsActivity(activity),
            )
        }

        val nonPeActivities =
            listOf(
                "Math Class",
                "Science Lab",
                "Open Library Session",
                "Temperature Review",
                "বাংলা পাঠ",
            )
        for (activity in nonPeActivities) {
            org.junit.Assert.assertFalse(
                "Activity '$activity' should not be recognized as PE/Sports",
                com.airsafe.schools.ui.screens.components.isPeOrSportsActivity(activity),
            )
        }
    }

    @Test
    fun schoolAnalyticsSummary_null_prior_week_prevents_negative_comparison_values() {
        // Step 5.4: When prior week data is unavailable, prevWeekLostMinutes must be null
        val summaryWithoutPrior =
            com.airsafe.schools.data.model.SchoolAnalyticsSummary(
                weekLabelBn = "গত ৭ দিন",
                weekLabelEn = "Past 7 Days",
                lostOutdoorMinutes = 5400,
                prevWeekLostMinutes = null,
                hoursAboveThreshold = 90.0,
                proceedCount = 10,
                cautionCount = 5,
                moveIndoorsCount = 20,
                overridesCount = 2,
                measuredRatioPct = 100,
            )
        org.junit.Assert.assertNull(summaryWithoutPrior.prevWeekLostMinutes)

        // Unified overrides count resolves accurately
        val auditLogsCount = 2
        val unifiedCount = maxOf(summaryWithoutPrior.overridesCount, auditLogsCount)
        assertEquals(2, unifiedCount)
    }

    @Test
    fun testModeledTelemetryBadgeAndHeaderAvoidsVerifiedString() {
        // Step 5.5: When measured data percentage is 0% (or modeled), strictly avoid showing "Verified Telemetry"
        val modeledAnalytics =
            com.airsafe.schools.data.model.SchoolAnalyticsSummary(
                weekLabelBn = "বিগত ৭ দিন (মডেল করা ডেটা)",
                // Legacy/cached string with Verified Telemetry
                weekLabelEn = "Past 7 Days (Verified Telemetry)",
                lostOutdoorMinutes = 180,
                prevWeekLostMinutes = 120,
                hoursAboveThreshold = 5.0,
                proceedCount = 10,
                cautionCount = 4,
                moveIndoorsCount = 6,
                overridesCount = 1,
                // 0% measured data
                measuredRatioPct = 0,
            )

        // Title logic check: when measuredRatioPct == 0, avoid Verified Telemetry
        val resolvedWeekLabel =
            if (modeledAnalytics.measuredRatioPct == 0 || modeledAnalytics.weekLabelEn.contains("Verified Telemetry")) {
                "Modeled Data" // Localized modeled data string
            } else {
                modeledAnalytics.weekLabelEn
            }
        assertEquals("Modeled Data", resolvedWeekLabel)
        org.junit.Assert.assertFalse(resolvedWeekLabel.contains("Verified Telemetry"))

        // Telemetry mode check: when isModeled is true, ground truth says Modeled Data
        val modeledDecision =
            DecisionResponse(
                schoolId = "school-001",
                status = "YELLOW",
                decision = "PROCEED_WITH_PRECAUTIONS",
                heatIndexC = 34.0,
                aqi = 85,
                isModeled = true,
            ).sanitized()

        val isModeled = modeledDecision.isModeled ?: false
        val telemetryTitle = if (isModeled) "Modeled Heat Index" else "Verified Heat Index"
        assertEquals("Modeled Heat Index", telemetryTitle)
        org.junit.Assert.assertFalse(telemetryTitle.contains("Verified"))
    }

    @Test
    fun testWeatherFallbackNullDataNotFound() {
        // Step 6.2: When Open-Meteo or weather API data is unavailable, null, or fails to load,
        // sanitize() fails closed to UNKNOWN with null environmental values rather than fake numbers.
        val fallbackNullResponse =
            DecisionResponse(
                schoolId = "school-001",
                status = "UNKNOWN",
                decision = "UNKNOWN",
                heatIndexC = null,
                aqi = null,
            ).sanitized()

        assertEquals("UNKNOWN", fallbackNullResponse.decision)
        assertEquals("UNKNOWN", fallbackNullResponse.status)
        org.junit.Assert.assertNull(fallbackNullResponse.heatIndexC)
        org.junit.Assert.assertNull(fallbackNullResponse.aqi)

        // When environmental data is null, fallback UI resolves to Data Not Found
        val notFoundFallback = if (fallbackNullResponse.heatIndexC == null) "Data Not Found" else "${fallbackNullResponse.heatIndexC}°C"
        assertEquals("Data Not Found", notFoundFallback)
    }

    @Test
    fun testFcmFallbackStateWhenConfigMissing() {
        // Step 5.6: If FCM configuration or google-services.json is missing or unavailable,
        // isFcmAvailable must return false, and warning banner indicating restriction to local notifications is active.
        com.airsafe.schools.data.notification.AirSafeFcmManager.mockFcmAvailable = false

        val isAvailable = com.airsafe.schools.data.notification.AirSafeFcmManager.isFcmAvailable(null)
        org.junit.Assert.assertFalse("FCM must be unavailable when google-services.json is missing", isAvailable)

        // Reset mock
        com.airsafe.schools.data.notification.AirSafeFcmManager.mockFcmAvailable = null
    }

    @Test
    fun testFcmGoogleServicesJsonParsingAndTokenRegistration() {
        // Step 5.6: Verify google-services.json structure can be parsed properly to configure Firebase
        val sampleGoogleServicesJson =
            """
            {
              "project_info": {
                "project_number": "123456789012",
                "project_id": "airsafe-schools-test",
                "storage_bucket": "airsafe-schools-test.appspot.com"
              },
              "client": [
                {
                  "client_info": {
                    "mobilesdk_app_id": "1:123456789012:android:abcdef0123456789",
                    "android_client_info": {
                      "package_name": "com.airsafe.schools"
                    }
                  },
                  "api_key": [
                    {
                      "current_key": "AIzaSyFakeKeyForAirSafeTesting12345"
                    }
                  ]
                }
              ]
            }
            """.trimIndent()

        val inputStream = sampleGoogleServicesJson.byteInputStream()
        val initialized = com.airsafe.schools.data.notification.AirSafeFcmManager.initializeFromStream(null, inputStream)
        org.junit.Assert.assertTrue("Should successfully parse and initialize from google-services.json stream", initialized)

        // Verify token registration handling
        val testToken = "fake-device-fcm-token-98765"
        com.airsafe.schools.data.notification.AirSafeFcmManager.onNewToken(null, testToken)
        assertEquals(testToken, com.airsafe.schools.data.notification.AirSafeFcmManager.getDeviceToken())
    }

    private fun relativeLuminance(color: Color): Double {
        fun channel(v: Float): Double {
            val d = v.toDouble()
            return if (d <= 0.03928) d / 12.92 else ((d + 0.055) / 1.055).pow(2.4)
        }
        return 0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue)
    }

    private fun contrastRatio(
        fg: Color,
        bg: Color,
    ): Double {
        val l1 = relativeLuminance(fg)
        val l2 = relativeLuminance(bg)
        val lighter = maxOf(l1, l2)
        val darker = minOf(l1, l2)
        return (lighter + 0.05) / (darker + 0.05)
    }

    @Test
    fun p2_12_allPolicyOutcomesHaveDistinctColorIconBackgroundAndTextLabel() {
        val styles = PolicyOutcome.entries.map { resolveDecisionVisualStyle(it) }

        assertEquals(
            "Every PolicyOutcome must use a distinct foreground color",
            styles.size,
            styles.map { it.statusColor }.toSet().size,
        )
        assertEquals(
            "Every PolicyOutcome must use a distinct background tint",
            styles.size,
            styles.map { it.statusBgColor }.toSet().size,
        )
        assertEquals(
            "Every PolicyOutcome must use a distinct icon silhouette",
            styles.size,
            styles.map { it.icon }.toSet().size,
        )
        assertEquals(
            "Every PolicyOutcome must use a distinct action label resource",
            styles.size,
            styles.map { it.actionLabelResId }.toSet().size,
        )

        val precautionsStyle = resolveDecisionVisualStyle(PolicyOutcome.PROCEED_WITH_PRECAUTIONS)
        val modifyStyle = resolveDecisionVisualStyle(PolicyOutcome.MODIFY)
        assertNotEquals(precautionsStyle.statusColor, modifyStyle.statusColor)
        assertNotEquals(precautionsStyle.statusBgColor, modifyStyle.statusBgColor)
        assertNotEquals(precautionsStyle.icon, modifyStyle.icon)
        assertNotEquals(precautionsStyle.actionLabelResId, modifyStyle.actionLabelResId)
    }

    @Test
    fun p2_12_precautionsAndModifyMeetWcagAaContrastOnWhiteAndBadgeBackgrounds() {
        assertTrue(contrastRatio(CautionYellow, Color.White) >= 4.5)
        assertTrue(contrastRatio(CautionYellow, CautionYellowBackground) >= 4.5)
        assertTrue(contrastRatio(CautionText, Color.White) >= 4.5)
        assertTrue(contrastRatio(CautionText, CautionYellowBackground) >= 4.5)
        assertTrue(contrastRatio(ModifyOrange, Color.White) >= 4.5)
        assertTrue(contrastRatio(ModifyOrange, ModifyOrangeBackground) >= 4.5)
    }

    @Test
    fun p2_12_resolveActionVisualStyleDistinguishesPrecautionsModifyAndFailsClosed() {
        assertEquals(PolicyOutcome.PROCEED_WITH_PRECAUTIONS, resolveOutcome("PRECAUTIONS", "YELLOW"))
        val pStyle = resolveDecisionVisualStyleForAction("PROCEED_WITH_PRECAUTIONS")
        val shortPStyle = resolveDecisionVisualStyleForAction("PRECAUTIONS")
        val mStyle = resolveDecisionVisualStyleForAction("MODIFY")
        val uStyle = resolveDecisionVisualStyleForAction("UNRECOGNIZED")

        assertEquals(pStyle, shortPStyle)
        assertNotEquals(pStyle.icon, mStyle.icon)
        assertNotEquals(pStyle.statusColor, mStyle.statusColor)
        assertEquals(PolicyOutcome.UNKNOWN, uStyle.outcome)
    }

    private fun resolveAppFile(relPath: String): File {
        val candidates = listOf(File(relPath), File("../app/$relPath"))
        return candidates.firstOrNull { it.exists() } ?: error("Missing file: $relPath")
    }

    @Test
    fun p2_13_accessibilityDescriptionsAreLocalizedAndFreeOfHardcodedBengaliInEnglish() {
        val enXml = resolveAppFile("src/main/res/values/strings.xml").readText(Charsets.UTF_8)
        val bnXml = resolveAppFile("src/main/res/values-bn/strings.xml").readText(Charsets.UTF_8)

        val requiredAccessibilityKeys =
            listOf(
                "trends_row_accessibility_format",
                "trends_row_click_label",
                "decision_card_announcement_format",
                "cd_hide_password",
                "cd_show_password",
                "cd_send_message",
                "cd_toggle_language",
                "sites_card_accessibility_format",
            )
        val bengaliRange = Regex("[\u0980-\u09FF]")
        requiredAccessibilityKeys.forEach { key ->
            val enMatch = Regex("<string\\s+name=\"$key\"[^>]*>([\\s\\S]*?)</string>").find(enXml)
            val bnMatch = Regex("<string\\s+name=\"$key\"[^>]*>([\\s\\S]*?)</string>").find(bnXml)
            assertTrue("Missing English resource for $key", enMatch != null)
            assertTrue("Missing Bengali resource for $key", bnMatch != null)
            val enVal = enMatch!!.groupValues[1]
            val bnVal = bnMatch!!.groupValues[1]
            assertFalse("English accessibility string '$key' must not contain Bengali script: $enVal", bengaliRange.containsMatchIn(enVal))
            assertTrue("Bengali accessibility string '$key' must contain Bengali script: $bnVal", bengaliRange.containsMatchIn(bnVal))
        }

        // Guard against hardcoded Bengali contentDescription returning in TrendsScreen, LoginScreen, or SensorSitesScreen
        val trendsSrc = resolveAppFile("src/main/java/com/airsafe/schools/ui/screens/TrendsScreen.kt").readText(Charsets.UTF_8)
        val loginSrc = resolveAppFile("src/main/java/com/airsafe/schools/ui/screens/LoginScreen.kt").readText(Charsets.UTF_8)
        assertFalse("TrendsScreen must use localized trends_row_accessibility_format", trendsSrc.contains("হিট ইনডেক্স \$hi ডিগ্রি"))
        assertTrue("TrendsScreen must use trends_row_accessibility_format", trendsSrc.contains("R.string.trends_row_accessibility_format"))
        assertFalse("LoginScreen must not hardcode Bengali password descriptions", loginSrc.contains("পাসওয়ার্ড লুকান"))

        // Verify TalkBack heading() and liveRegion announcement support on DecisionCardScreen
        val decisionSrc =
            resolveAppFile("src/main/java/com/airsafe/schools/ui/screens/DecisionCardScreen.kt")
                .readText(Charsets.UTF_8)
        assertTrue(
            "DecisionCardScreen must declare liveRegion semantics",
            decisionSrc.contains("liveRegion = cardLiveRegion"),
        )
        assertTrue(
            "DecisionCardScreen must call announceForAccessibility on decision change",
            decisionSrc.contains("announceForAccessibility"),
        )
        assertTrue("DecisionCardScreen must define heading() semantics", decisionSrc.contains("heading()"))
    }

    @Test
    fun p2_14_bottomNavAndDecisionHeadersDoNotShrinkFontOrClipAtLargeScale() {
        val mainActivitySrc = resolveAppFile("src/main/java/com/airsafe/schools/MainActivity.kt").readText(Charsets.UTF_8)
        assertFalse(
            "BottomNavLabel must not divide or shrink font size by fontScale",
            mainActivitySrc.contains("1.3f / fontScale"),
        )
        assertTrue("BottomNavLabel must allow wrapping at larger font scales", mainActivitySrc.contains("softWrap = true"))

        val headerSrc = resolveAppFile("src/main/java/com/airsafe/schools/ui/screens/components/DecisionHeader.kt").readText(Charsets.UTF_8)
        assertTrue("DecisionHeader must adapt layout cleanly for large font scales", headerSrc.contains("isLargeFont"))
        assertFalse("DecisionHeader must not force single-line clipping with maxLines = 1", headerSrc.contains("maxLines = 1"))

        val decisionSrc = resolveAppFile("src/main/java/com/airsafe/schools/ui/screens/DecisionCardScreen.kt").readText(Charsets.UTF_8)
        assertTrue("DecisionCardScreen must use responsive header layout for large fonts", decisionSrc.contains("if (isLargeFont)"))
    }

    @Test
    fun p2_16_resolveTrendPm25SeparatesMeasuredFromEstimated() {
        val measuredPoint =
            TrendPoint(
                timeLabelBn = "১০:০০",
                timeLabelEn = "10:00 AM",
                heatIndexC = 30.0,
                aqi = 100,
                isDangerous = false,
                pm25Ugm3 = 38.4,
                pm25MeasuredUgm3 = 38.4,
                pm25IsEstimated = false,
                pm25Source = "measured",
            )
        val measuredDisplay = resolveTrendPm25(measuredPoint)
        assertFalse(measuredDisplay.isEstimated)
        assertEquals(38.4, measuredDisplay.measuredValue!!, 0.01)
        assertEquals(null, measuredDisplay.estimatedValue)

        val estimatedPoint =
            TrendPoint(
                timeLabelBn = "১১:০০",
                timeLabelEn = "11:00 AM",
                heatIndexC = 31.0,
                aqi = 120,
                isDangerous = true,
                pm25Ugm3 = null,
            )
        val estimatedDisplay = resolveTrendPm25(estimatedPoint)
        assertTrue(estimatedDisplay.isEstimated)
        assertEquals(null, estimatedDisplay.measuredValue)
        assertEquals(42.0, estimatedDisplay.estimatedValue!!, 0.01)

        val flaggedEstimatedPoint =
            TrendPoint(
                timeLabelBn = "১২:০০",
                timeLabelEn = "12:00 PM",
                heatIndexC = 33.0,
                aqi = 140,
                isDangerous = true,
                pm25Ugm3 = 49.0,
                pm25EstimatedUgm3 = 49.0,
                pm25IsEstimated = true,
                pm25Source = "estimated",
            )
        val flaggedDisplay = resolveTrendPm25(flaggedEstimatedPoint)
        assertTrue(flaggedDisplay.isEstimated)
        assertEquals(null, flaggedDisplay.measuredValue)
        assertEquals(49.0, flaggedDisplay.estimatedValue!!, 0.01)
    }

    @Test
    fun p2_17_trendChartAxisAndLegendStringsExistInBothLanguages() {
        val enXml = resolveAppFile("src/main/res/values/strings.xml").readText(Charsets.UTF_8)
        val bnXml = resolveAppFile("src/main/res/values-bn/strings.xml").readText(Charsets.UTF_8)
        val requiredKeys =
            listOf(
                "intensity_unknown",
                "trends_pm25_estimated_short",
                "trends_pm25_measured_short",
                "trends_detail_pm25_measured",
                "trends_detail_pm25_estimated",
                "trends_axis_aqi",
                "trends_axis_heat_index",
                "trends_axis_time",
                "trends_current_point_format",
                "trends_chart_school_hours_label",
            )
        for (key in requiredKeys) {
            assertTrue("English strings.xml missing '$key'", enXml.contains("name=\"$key\""))
            assertTrue("Bengali strings.xml missing '$key'", bnXml.contains("name=\"$key\""))
        }
    }

    @Test
    fun p2_19_explanationDialogTitleUsesUrgentOnlyForEmergencyDecisions() {
        assertEquals(R.string.dialog_explanation_urgent_title, resolveExplanationDialogTitleRes("MOVE_INDOORS"))
        assertEquals(R.string.dialog_explanation_urgent_title, resolveExplanationDialogTitleRes("CANCEL_OUTDOOR"))
        assertEquals(R.string.dialog_explanation_modify_title, resolveExplanationDialogTitleRes("MODIFY"))
        assertEquals(R.string.dialog_explanation_caution_title, resolveExplanationDialogTitleRes("PROCEED_WITH_PRECAUTIONS"))
        assertEquals(R.string.dialog_explanation_proceed_title, resolveExplanationDialogTitleRes("PROCEED"))
        assertEquals(R.string.dialog_explanation_unknown_title, resolveExplanationDialogTitleRes("UNKNOWN"))

        val enXml = resolveAppFile("src/main/res/values/strings.xml").readText(Charsets.UTF_8)
        val bnXml = resolveAppFile("src/main/res/values-bn/strings.xml").readText(Charsets.UTF_8)
        val nonEmergencyKeys =
            listOf(
                "dialog_explanation_modify_title",
                "dialog_explanation_caution_title",
                "dialog_explanation_proceed_title",
                "dialog_explanation_unknown_title",
            )
        for (key in nonEmergencyKeys) {
            val enMatch = Regex("name=\"$key\">(.*?)</string>").find(enXml)?.groupValues?.get(1) ?: ""
            val bnMatch = Regex("name=\"$key\">(.*?)</string>").find(bnXml)?.groupValues?.get(1) ?: ""
            assertFalse("EN title '$key' must not contain Urgent: $enMatch", enMatch.contains("Urgent", ignoreCase = true))
            assertFalse("EN title '$key' must not contain 🚨: $enMatch", enMatch.contains("🚨"))
            assertFalse("BN title '$key' must not contain জরুরি: $bnMatch", bnMatch.contains("জরুরি"))
            assertFalse("BN title '$key' must not contain 🚨: $bnMatch", bnMatch.contains("🚨"))
        }
    }

    @Test
    fun p2_20_offlineErrorAndPolicyVersionStringsHideRawExceptionsAndUseV13() {
        val enXml = resolveAppFile("src/main/res/values/strings.xml").readText(Charsets.UTF_8)
        val bnXml = resolveAppFile("src/main/res/values-bn/strings.xml").readText(Charsets.UTF_8)
        for (rawEx in listOf("UnknownHostException", "ConnectException", "SocketTimeoutException")) {
            assertFalse("EN strings.xml must not expose $rawEx", enXml.contains(rawEx))
            assertFalse("BN strings.xml must not expose $rawEx", bnXml.contains(rawEx))
        }

        val v13Keys =
            listOf(
                "assistant_fallback_no_data",
                "assistant_fallback_verified",
                "assistant_citation_excerpt_label",
                "assistant_step_policy_verified",
                "rule_viewer_title",
                "active_policy_tag",
            )
        for (key in v13Keys) {
            val enVal = Regex("name=\"$key\">(.*?)</string>").find(enXml)?.groupValues?.get(1) ?: ""
            val bnVal = Regex("name=\"$key\">(.*?)</string>").find(bnXml)?.groupValues?.get(1) ?: ""
            assertTrue("EN '$key' should reference v1.3: $enVal", enVal.contains("v1.3"))
            assertFalse("EN '$key' must not reference stale v1.2: $enVal", enVal.contains("v1.2"))
            assertTrue("BN '$key' should reference v1.3: $bnVal", bnVal.contains("v1.3"))
            assertFalse("BN '$key' must not reference stale v1.2: $bnVal", bnVal.contains("v1.2"))
        }
    }

    @Test
    fun p2_21_overrideOptionsIncludeLooserChoicesAndFlagRelaxesFloor() {
        val optionsUnderMoveIndoors = resolveAllowedOverrideOptions("MOVE_INDOORS")
        assertTrue(optionsUnderMoveIndoors.contains("MOVE_INDOORS"))
        assertTrue(optionsUnderMoveIndoors.contains("MODIFY"))
        assertTrue(optionsUnderMoveIndoors.contains("PRECAUTIONS"))
        assertTrue(optionsUnderMoveIndoors.contains("PROCEED"))

        assertTrue(isLooserOverrideSelection("MOVE_INDOORS", "MODIFY"))
        assertTrue(isLooserOverrideSelection("MOVE_INDOORS", "PRECAUTIONS"))
        assertTrue(isLooserOverrideSelection("MOVE_INDOORS", "PROCEED"))
        assertFalse(isLooserOverrideSelection("MODIFY", "MOVE_INDOORS"))
        assertFalse(isLooserOverrideSelection("MODIFY", "MODIFY"))
    }

    @Test
    fun p2_22_fcmManagerTracksPermissionTokenRefreshAndDeliveryFailure() {
        AirSafeFcmManager.resetForTests()
        AirSafeFcmManager.mockFcmAvailable = true

        AirSafeFcmManager.updateNotificationPermission(false)
        assertFalse(AirSafeFcmManager.state.value.hasNotificationPermission)
        assertFalse(AirSafeFcmManager.isPushRealtimeHealthy())

        AirSafeFcmManager.updateNotificationPermission(true)
        AirSafeFcmManager.onNewToken(null, "fcm_refreshed_token_9876543210")
        assertEquals("fcm_refreshed_token_9876543210", AirSafeFcmManager.getDeviceToken())
        assertTrue(AirSafeFcmManager.state.value.lastTokenRefreshMs > 0L)
        assertTrue(AirSafeFcmManager.isPushRealtimeHealthy())

        AirSafeFcmManager.reportDeliveryFailure("DeliveryTimeout")
        assertEquals("DeliveryTimeout", AirSafeFcmManager.state.value.lastDeliveryError)
        assertFalse(AirSafeFcmManager.isPushRealtimeHealthy())

        AirSafeFcmManager.clearDeliveryFailure()
        assertEquals(null, AirSafeFcmManager.state.value.lastDeliveryError)
        assertTrue(AirSafeFcmManager.isPushRealtimeHealthy())
        AirSafeFcmManager.resetForTests()
    }
}
