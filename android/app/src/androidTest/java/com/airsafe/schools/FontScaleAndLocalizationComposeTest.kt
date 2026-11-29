package com.airsafe.schools

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.airsafe.schools.data.model.DecisionResponse
import com.airsafe.schools.data.model.TrendPoint
import com.airsafe.schools.data.model.UserRole
import com.airsafe.schools.data.model.UserSession
import com.airsafe.schools.ui.screens.AssistantConversationContent
import com.airsafe.schools.ui.screens.AssistantSuggestionChips
import com.airsafe.schools.ui.screens.DecisionCardContent
import com.airsafe.schools.ui.screens.TrendChartView
import com.airsafe.schools.ui.screens.TrendTableRow
import com.airsafe.schools.ui.screens.components.DecisionHeader
import com.airsafe.schools.ui.screens.components.ExplanationDialog
import com.airsafe.schools.ui.screens.components.NotificationNoticeBanner
import com.airsafe.schools.ui.screens.components.OverrideDialog
import com.airsafe.schools.ui.theme.AirSafeTheme
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Locale

@RunWith(AndroidJUnit4::class)
class FontScaleAndLocalizationComposeTest {
    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun bottomNavLabels_at200PercentFontScale_scaleWithoutShrinkingAndStayDisplayed() {
        composeTestRule.setContent {
            AirSafeTheme {
                CompositionLocalProvider(LocalDensity provides Density(density = 1f, fontScale = 2.0f)) {
                    Box(modifier = Modifier.width(72.dp)) {
                        BottomNavLabel(text = "Assistant")
                    }
                    Box(modifier = Modifier.width(72.dp)) {
                        BottomNavLabel(text = "Analytics")
                    }
                    Box(modifier = Modifier.width(72.dp)) {
                        BottomNavLabel(text = "পরিসংখ্যান")
                    }
                }
            }
        }

        listOf("Assistant", "Analytics", "পরিসংখ্যান").forEach { label ->
            val node = composeTestRule.onNodeWithText(label)
            node.assertIsDisplayed()
            val bounds = node.fetchSemanticsNode().boundsInRoot
            assertTrue("Label '$label' should remain legible and non-zero height at 200% font scale", bounds.height >= 20f)
        }
    }

    @Test
    fun explanationDialog_whenBengaliActive_rendersAllLabelsInBengaliWithoutEnglishLeaks() {
        val sampleData =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                status = "ORANGE",
                decision = "MODIFY",
                heatIndexC = 38.4,
                aqi = 128,
                primaryReason = "some students are weak",
                reasons = listOf("Asthma-sensitive students present"),
            )

        composeTestRule.setContent {
            AirSafeTheme {
                ExplanationDialog(
                    safeData = sampleData,
                    isBengali = true,
                    onDismiss = {},
                )
            }
        }

        composeTestRule.onNodeWithText("কার্যক্রম পরিবর্তন ব্যাখ্যা").assertIsDisplayed()
        composeTestRule.onNodeWithText("বর্তমান অবস্থা ও সিদ্ধান্ত:").assertIsDisplayed()
        composeTestRule.onNodeWithText("প্রধান কারণ:").assertIsDisplayed()
        composeTestRule.onNodeWithText("নীতিমালার নিয়ম ও কারণসমূহ:").assertIsDisplayed()
        composeTestRule.onNodeWithText("তাপ সূচক: ৩৮.৪°C").assertIsDisplayed()
        composeTestRule.onNodeWithText("ইউএস একিউআই: ১২৮").assertIsDisplayed()
        composeTestRule.onNodeWithText("বন্ধ করুন").assertIsDisplayed()
        composeTestRule.onNodeWithText("কয়েকজন শিক্ষার্থী দুর্বল থাকার কারণে সতর্কতা").assertIsDisplayed()
        composeTestRule.onNodeWithText("• শ্বাসকষ্ট বা অ্যাজমাপ্রবণ শিক্ষার্থী উপস্থিত রয়েছে").assertIsDisplayed()
    }

    @Test
    fun decisionHeader_at200PercentFontScale_keepsSchoolNameAndRoleVisible() {
        val session =
            UserSession(
                email = "fatema.teacher@dms.edu.bd",
                role = UserRole.TEACHER,
                nameBn = "ফাতেমা",
                nameEn = "Fatema",
                schoolId = "school-dhaka-001",
                schoolNameBn = "ঢাকা মডেল স্কুল",
                schoolNameEn = "Dhaka Model School",
                token = "test-token",
            )
        composeTestRule.setContent {
            AirSafeTheme {
                CompositionLocalProvider(LocalDensity provides Density(density = 2.0f, fontScale = 2.0f)) {
                    Box(modifier = Modifier.width(360.dp)) {
                        DecisionHeader(
                            userSession = session,
                            isBengali = false,
                            onToggleLanguage = {},
                            onLogout = {},
                        )
                    }
                }
            }
        }

        composeTestRule.onNodeWithText("Dhaka Model School").assertIsDisplayed()
        composeTestRule.onNodeWithText("Fatema • Teacher").assertIsDisplayed()
    }

    @Test
    fun decisionCard_exposesHeadingAndLiveRegionSemantics_andDistinguishesPrecautionsVsModify() {
        val precautionsData =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                status = "YELLOW",
                decision = "PROCEED_WITH_PRECAUTIONS",
                heatIndexC = 30.0,
                aqi = 85,
                primaryReasonEn = "AQI 85: Proceed with Caution",
            )
        composeTestRule.setContent {
            AirSafeTheme {
                DecisionCardContent(
                    data = precautionsData,
                    isBengali = false,
                )
            }
        }

        composeTestRule.onNodeWithText("Proceed with Caution").assertIsDisplayed()
        composeTestRule.onNodeWithText("Caution").assertIsDisplayed()

        val headings =
            composeTestRule.onAllNodes(
                SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading),
                useUnmergedTree = true,
            ).fetchSemanticsNodes()
        assertTrue("Expected at least one accessibility Heading", headings.isNotEmpty())

        val liveRegions =
            composeTestRule.onAllNodes(
                SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion),
                useUnmergedTree = true,
            ).fetchSemanticsNodes()
        assertTrue("Expected liveRegion semantics on DecisionCardContent", liveRegions.isNotEmpty())
    }

    @Test
    fun trendTableRow_inEnglishMode_hasEnglishAccessibilityDescriptionWithoutBengali() {
        val item =
            TrendPoint(
                timeLabelBn = "১০:০০",
                timeLabelEn = "10:00 AM",
                heatIndexC = 34.5,
                aqi = 118,
                isDangerous = false,
                isSchoolHours = true,
            )
        composeTestRule.setContent {
            val baseCtx = LocalContext.current
            val enCfg =
                android.content.res.Configuration(baseCtx.resources.configuration).apply {
                    setLocale(Locale.ENGLISH)
                }
            val enCtx = baseCtx.createConfigurationContext(enCfg)
            AirSafeTheme {
                CompositionLocalProvider(LocalContext provides enCtx) {
                    TrendTableRow(
                        item = item,
                        isBengali = false,
                        isComparisonActive = false,
                        onClick = {},
                    )
                }
            }
        }

        val matchingNodes = composeTestRule.onAllNodesWithText("10:00 AM", useUnmergedTree = false).fetchSemanticsNodes()
        assertTrue(matchingNodes.isNotEmpty())
        val contentDescs =
            composeTestRule.onAllNodes(
                SemanticsMatcher.keyIsDefined(SemanticsProperties.ContentDescription),
                useUnmergedTree = true,
            ).fetchSemanticsNodes()
                .flatMap { it.config[SemanticsProperties.ContentDescription] }
        assertTrue(
            "Expected English TrendTableRow accessibility description containing Heat Index",
            contentDescs.any { it.contains("Heat Index") && it.contains("AQI") },
        )
        assertFalse(
            "English mode TrendTableRow must not contain Bengali script in contentDescription",
            contentDescs.any { desc -> desc.any { it in '\u0980'..'\u09FF' } },
        )
    }

    @Test
    fun trendChart_displaysDualAxesTimeAxisCurrentValueAndSchoolHoursLegend() {
        val points =
            listOf(
                TrendPoint(
                    timeLabelBn = "০৮:০০",
                    timeLabelEn = "08:00",
                    heatIndexC = 28.0,
                    aqi = 65,
                    isDangerous = false,
                    pm25Ugm3 = 22.0,
                    isSchoolHours = true,
                    isShaded = true,
                ),
                TrendPoint(
                    timeLabelBn = "১২:০০",
                    timeLabelEn = "12:00",
                    heatIndexC = 34.5,
                    aqi = 115,
                    isDangerous = true,
                    pm25Ugm3 = null,
                    isSchoolHours = true,
                    isShaded = true,
                ),
                TrendPoint(
                    timeLabelBn = "১৬:০০",
                    timeLabelEn = "16:00",
                    heatIndexC = 36.2,
                    aqi = 142,
                    isDangerous = true,
                    pm25Ugm3 = 48.0,
                    isSchoolHours = false,
                    isShaded = false,
                ),
            )

        composeTestRule.setContent {
            val baseCtx = LocalContext.current
            val enCfg =
                android.content.res.Configuration(baseCtx.resources.configuration).apply {
                    setLocale(Locale.ENGLISH)
                }
            val enCtx = baseCtx.createConfigurationContext(enCfg)
            AirSafeTheme {
                CompositionLocalProvider(LocalContext provides enCtx) {
                    TrendChartView(
                        trends = points,
                        isBengali = false,
                        compareActive = false,
                        onPointClick = {},
                    )
                }
            }
        }

        composeTestRule.onNodeWithText("AQI").assertIsDisplayed()
        composeTestRule.onNodeWithText("Heat (°C)").assertIsDisplayed()
        composeTestRule.onNodeWithText("Now (16:00): AQI 142 • 36.2°C").assertIsDisplayed()
        composeTestRule.onNodeWithText("08:00").assertIsDisplayed()
        composeTestRule.onNodeWithText("16:00").assertIsDisplayed()
        composeTestRule.onNodeWithText("Shaded: School Hours (8 AM–4 PM)").assertIsDisplayed()
    }

    @Test
    fun trendTableRow_separatesEstimatedVsMeasuredPm25() {
        val measuredRow =
            TrendPoint(
                timeLabelBn = "০৯:০০",
                timeLabelEn = "09:00 AM",
                heatIndexC = 29.0,
                aqi = 80,
                isDangerous = false,
                pm25Ugm3 = 38.0,
                pm25MeasuredUgm3 = 38.0,
                pm25IsEstimated = false,
                pm25Source = "measured",
            )
        val estimatedRow =
            TrendPoint(
                timeLabelBn = "১০:০০",
                timeLabelEn = "10:00 AM",
                heatIndexC = 31.0,
                aqi = 120,
                isDangerous = true,
                pm25Ugm3 = null,
            )

        composeTestRule.setContent {
            val baseCtx = LocalContext.current
            val enCfg =
                android.content.res.Configuration(baseCtx.resources.configuration).apply {
                    setLocale(Locale.ENGLISH)
                }
            val enCtx = baseCtx.createConfigurationContext(enCfg)
            AirSafeTheme {
                CompositionLocalProvider(LocalContext provides enCtx) {
                    androidx.compose.foundation.layout.Column {
                        TrendTableRow(
                            item = measuredRow,
                            isBengali = false,
                            isComparisonActive = false,
                            onClick = {},
                        )
                        TrendTableRow(
                            item = estimatedRow,
                            isBengali = false,
                            isComparisonActive = false,
                            onClick = {},
                        )
                    }
                }
            }
        }

        composeTestRule.onNodeWithText("Meas.").assertIsDisplayed()
        composeTestRule.onNodeWithText("Est.").assertIsDisplayed()
        composeTestRule.onNodeWithText("~42").assertIsDisplayed()
    }

    @Test
    fun decisionCard_withUnknownIntensity_displaysUnknownIntensityNeverModerate() {
        val resp =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                decision = "PROCEED",
                status = "GREEN",
                heatIndexC = 27.5,
                aqi = 42,
                routineIntensity = "unknown",
                currentActivityBn = "বাগান ভ্রমণ",
                currentActivityEn = "Garden Walk",
                primaryReasonEn = "Air quality and Heat Index are safe.",
            )

        composeTestRule.setContent {
            val baseCtx = LocalContext.current
            val enCfg =
                android.content.res.Configuration(baseCtx.resources.configuration).apply {
                    setLocale(Locale.ENGLISH)
                }
            val enCtx = baseCtx.createConfigurationContext(enCfg)
            AirSafeTheme {
                CompositionLocalProvider(LocalContext provides enCtx) {
                    DecisionCardContent(
                        data = resp,
                        isBengali = false,
                    )
                }
            }
        }

        composeTestRule.onNodeWithText("Unknown Intensity", substring = true).assertIsDisplayed()
        assertTrue(composeTestRule.onAllNodesWithText("Moderate", substring = true).fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun trendTableRow_withComparisonActive_displaysFieldAndCourtyardSeries() {
        val comparedRow =
            TrendPoint(
                timeLabelBn = "১১:০০",
                timeLabelEn = "11:00 AM",
                heatIndexC = 36.8,
                aqi = 115,
                isDangerous = true,
                pm25Ugm3 = 40.0,
                comparisonHeatIndexC = 32.5,
                comparisonAqi = 85,
                comparisonPm25Ugm3 = 29.8,
            )

        composeTestRule.setContent {
            val baseCtx = LocalContext.current
            val enCfg =
                android.content.res.Configuration(baseCtx.resources.configuration).apply {
                    setLocale(Locale.ENGLISH)
                }
            val enCtx = baseCtx.createConfigurationContext(enCfg)
            AirSafeTheme {
                CompositionLocalProvider(LocalContext provides enCtx) {
                    TrendTableRow(
                        item = comparedRow,
                        isBengali = false,
                        isComparisonActive = true,
                        onClick = {},
                    )
                }
            }
        }

        composeTestRule.onNodeWithText("Field").assertIsDisplayed()
        composeTestRule.onNodeWithText("Courtyard").assertIsDisplayed()
        composeTestRule.onNodeWithText("115").assertIsDisplayed()
        composeTestRule.onNodeWithText("85").assertIsDisplayed()
        composeTestRule.onNodeWithText("32.5°C").assertIsDisplayed()
    }

    @Test
    fun explanationDialog_usesDecisionSpecificTitleAndReservesUrgentForMoveIndoors() {
        val cautionResp =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                decision = "PROCEED_WITH_PRECAUTIONS",
                status = "YELLOW",
                heatIndexC = 30.0,
                aqi = 92,
                primaryReasonEn = "AQI 92: Proceed with Caution",
            )
        composeTestRule.setContent {
            val baseCtx = LocalContext.current
            val enCfg =
                android.content.res.Configuration(baseCtx.resources.configuration).apply {
                    setLocale(Locale.ENGLISH)
                }
            val enCtx = baseCtx.createConfigurationContext(enCfg)
            AirSafeTheme {
                CompositionLocalProvider(LocalContext provides enCtx) {
                    ExplanationDialog(
                        safeData = cautionResp,
                        isBengali = false,
                        onDismiss = {},
                    )
                }
            }
        }

        composeTestRule.onNodeWithText("Caution Safety Explanation").assertIsDisplayed()
        assertTrue(composeTestRule.onAllNodesWithText("Urgent", substring = true).fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun overrideDialog_whenMoveIndoors_offersLooserOverrideChoicesAndShowsAuditWarning() {
        var appliedDecision: String? = null
        var appliedReason: String? = null

        composeTestRule.setContent {
            val baseCtx = LocalContext.current
            val enCfg =
                android.content.res.Configuration(baseCtx.resources.configuration).apply {
                    setLocale(Locale.ENGLISH)
                }
            val enCtx = baseCtx.createConfigurationContext(enCfg)
            AirSafeTheme {
                CompositionLocalProvider(LocalContext provides enCtx) {
                    OverrideDialog(
                        currentDec = "MOVE_INDOORS",
                        isBengali = false,
                        onApplyOverride = { dec, reason ->
                            appliedDecision = dec
                            appliedReason = reason
                        },
                        onDismiss = {},
                    )
                }
            }
        }

        composeTestRule.onNodeWithText("Modify").assertIsDisplayed().performClick()
        composeTestRule.onNodeWithText("Looser override selected", substring = true).assertIsDisplayed()
        composeTestRule.onNodeWithText("Override Reason").performTextInput("Shaded auditorium ventilation ready")
        composeTestRule.onNodeWithText("Apply Override").performClick()

        assertTrue(appliedDecision == "MODIFY")
        assertTrue(appliedReason == "Shaded auditorium ventilation ready")
    }

    @Test
    fun notificationNoticeBanner_displaysPermissionDeniedAndDeliveryFailure() {
        composeTestRule.setContent {
            val baseCtx = LocalContext.current
            val enCfg =
                android.content.res.Configuration(baseCtx.resources.configuration).apply {
                    setLocale(Locale.ENGLISH)
                }
            val enCtx = baseCtx.createConfigurationContext(enCfg)
            AirSafeTheme {
                CompositionLocalProvider(LocalContext provides enCtx) {
                    androidx.compose.foundation.layout.Column {
                        NotificationNoticeBanner(
                            isFcmAvailable = true,
                            hasNotificationPermission = false,
                        )
                        NotificationNoticeBanner(
                            isFcmAvailable = true,
                            hasNotificationPermission = true,
                            deliveryError = "TokenSyncFailed",
                        )
                    }
                }
            }
        }

        composeTestRule.onNodeWithText("Notification permission is disabled", substring = true).assertIsDisplayed()
        composeTestRule.onNodeWithText("TokenSyncFailed", substring = true).assertIsDisplayed()
    }

    @Test
    fun assistantConversationContent_showsUserQuestionDecisionFirstConditionsSectionAndWrappingChips() {
        composeTestRule.setContent {
            val baseCtx = LocalContext.current
            val enCfg =
                android.content.res.Configuration(baseCtx.resources.configuration).apply {
                    setLocale(Locale.ENGLISH)
                }
            val enCtx = baseCtx.createConfigurationContext(enCfg)
            AirSafeTheme {
                CompositionLocalProvider(LocalContext provides enCtx) {
                    androidx.compose.foundation.layout.Column {
                        AssistantConversationContent(
                            submittedQuestion = "Can we hold PE class outside right now?",
                            responseAnswer =
                                "AQI is 135 and Heat Index is 34.5°C. " +
                                    "Hold modified outdoor drills only. " +
                                    "* Mandatory shade and hydration breaks every 15 minutes.",
                            defaultGreeting = "Hello",
                            isThinking = false,
                            isRefusal = false,
                            isRuleBasedFallback = false,
                            isOffline = false,
                            answerSourceLabel = null,
                            verifiedHi = 34.5,
                            verifiedAqi = 135,
                            verifiedDecision = "MODIFY",
                            isModeled = false,
                            isBengali = false,
                            activeCitation = null,
                            onCitationClick = {},
                        )
                        AssistantSuggestionChips(
                            suggestions =
                                listOf(
                                    "What are the hydration requirements for outdoor sports?",
                                    "Can sensitive students join afternoon assembly?",
                                ),
                            onSuggestionClick = {},
                        )
                    }
                }
            }
        }

        composeTestRule.onNodeWithText("You asked").assertIsDisplayed()
        composeTestRule.onNodeWithText("Can we hold PE class outside right now?").assertIsDisplayed()
        composeTestRule.onNodeWithText("Decision: Modify").assertIsDisplayed()
        composeTestRule.onNodeWithText("Conditions & Actions").assertIsDisplayed()
        composeTestRule.onNodeWithText("Mandatory shade and hydration breaks every 15 minutes.", substring = true).assertIsDisplayed()
        composeTestRule.onNodeWithText("What are the hydration requirements for outdoor sports?").assertIsDisplayed()
        composeTestRule.onNodeWithText("Can sensitive students join afternoon assembly?").assertIsDisplayed()
    }
}
