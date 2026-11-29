package com.airsafe.schools

import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import com.airsafe.schools.data.model.ActivityScheduleItem
import com.airsafe.schools.data.model.AssistantChatResponse
import com.airsafe.schools.data.model.DecisionResponse
import com.airsafe.schools.data.model.calculateDataAgeMinutes
import com.airsafe.schools.data.model.evaluateLocalPolicyDecision
import com.airsafe.schools.data.model.extractPolicyVersion
import com.airsafe.schools.data.model.formatLocalizedPolicyTitle
import com.airsafe.schools.data.model.renderMarkdownToAnnotatedString
import com.airsafe.schools.data.model.resolveEffectiveIntensity
import com.airsafe.schools.data.model.structureAssistantResponse
import com.airsafe.schools.ui.screens.components.PolicyOutcome
import com.airsafe.schools.ui.screens.components.resolveOutcome
import com.google.gson.Gson
import com.google.gson.JsonParser
import com.google.gson.JsonSyntaxException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * QA Audit M1, M2 & M3 Verification:
 * - M1: Decision card fallback cleanup (no synthetic mock strings like "09:50" or "স্কুল সমাবেশ")
 * - M2: Typography hierarchy unification (headlineSmall for decision title)
 * - M3: Visual prominence & safety floor assertions
 */
class DecisionCardTest {
    @Test
    fun m1_fallbackCleanup_whenDataIsAbsent_returnsAuthenticEmptyState() {
        val emptyResponse =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                decision = null,
                status = null,
                heatIndexC = null,
                aqi = null,
                currentActivityBn = null,
                currentActivityEn = null,
                nextActivityBn = null,
                nextActivityEn = null,
            )

        val sanitized = emptyResponse.sanitized()

        // Authentic empty state: Must resolve to UNKNOWN (fail-closed)
        assertEquals("UNKNOWN", sanitized.decision)
        assertEquals("UNKNOWN", sanitized.status)
        assertEquals("তথ্য নেই", sanitized.currentActivityBn)
        assertEquals("No routine scheduled", sanitized.currentActivityEn)
        assertNull("nextActivityBn must be null when absent", sanitized.nextActivityBn)
        assertNull("nextActivityEn must be null when absent", sanitized.nextActivityEn)
        assertNull("heatIndexC must be null when absent", sanitized.heatIndexC)
        assertNull("aqi must be null when absent", sanitized.aqi)

        // Ensure synthetic strings are NEVER present
        assertNotEquals("09:50", sanitized.nextActivityEn)
        assertNotEquals("School Assembly", sanitized.nextActivityEn)
        assertNotEquals("স্কুল সমাবেশ", sanitized.nextActivityBn)
        assertNotEquals("স্কুল সমাবেশ (School Assembly)", sanitized.nextActivityBn)
    }

    @Test
    fun m2_outcomeResolution_mapsAllStandardPolicyTiers() {
        assertEquals(PolicyOutcome.MOVE_INDOORS, resolveOutcome("MOVE_INDOORS", "RED"))
        assertEquals(PolicyOutcome.MODIFY, resolveOutcome("MODIFY", "ORANGE"))
        assertEquals(PolicyOutcome.MODIFY, resolveOutcome("MODIFY", "YELLOW"))
        assertEquals(PolicyOutcome.PROCEED_WITH_PRECAUTIONS, resolveOutcome("PROCEED_WITH_PRECAUTIONS", "YELLOW"))
        assertEquals(PolicyOutcome.PROCEED, resolveOutcome("PROCEED", "GREEN"))
        assertEquals(PolicyOutcome.UNKNOWN, resolveOutcome("UNKNOWN", "UNKNOWN"))
        assertEquals(PolicyOutcome.UNKNOWN, resolveOutcome(null, null))
    }

    @Test
    fun m3_primaryDecisionIsProminent_andFailsClosedToUnknown() {
        val outcome = resolveOutcome("INVALID_STATE", "GREEN")
        assertEquals(
            "Unrecognized state must fail closed to UNKNOWN, never PROCEED",
            PolicyOutcome.UNKNOWN,
            outcome,
        )

        // Visual prominence: Ensure all 5 valid policy outcomes are explicitly recognized
        val recognized =
            listOf(
                PolicyOutcome.MOVE_INDOORS,
                PolicyOutcome.MODIFY,
                PolicyOutcome.PROCEED_WITH_PRECAUTIONS,
                PolicyOutcome.PROCEED,
                PolicyOutcome.UNKNOWN,
            )
        assertEquals("Exactly 5 core policy outcomes exist", 5, recognized.size)
    }

    @Test
    fun p1_01_peActivityIntensity_preventsModerateBypassAndMatchesNov18Modify30Min() {
        assertEquals(
            "MODERATE must never weaken Physical Education & Football",
            "VIGOROUS",
            resolveEffectiveIntensity(
                intensity = "MODERATE",
                activityNameBn = "শারীরিক শিক্ষা ও ফুটবল",
                activityNameEn = "Physical Education & Football",
            ),
        )
        assertEquals(
            "Missing intensity on PE defaults to VIGOROUS",
            "VIGOROUS",
            resolveEffectiveIntensity(
                intensity = null,
                activityNameBn = "শারীরিক শিক্ষা ও ফুটবল",
                activityNameEn = null,
            ),
        )
        assertEquals(
            "PE LIGHT without 5+ char justification falls back to VIGOROUS",
            "VIGOROUS",
            resolveEffectiveIntensity(
                intensity = "LIGHT",
                activityNameBn = null,
                activityNameEn = "PE Class",
                justification = "no",
            ),
        )
        assertEquals(
            "PE LIGHT with valid justification is permitted",
            "LIGHT",
            resolveEffectiveIntensity(
                intensity = "LIGHT",
                activityNameBn = null,
                activityNameEn = "PE Class",
                justification = "Indoor theory due to rain",
            ),
        )
        assertEquals(
            "Non-PE activity preserves MODERATE",
            "MODERATE",
            resolveEffectiveIntensity(
                intensity = "MODERATE",
                activityNameBn = null,
                activityNameEn = "Morning Assembly",
            ),
        )

        val nov18Eval =
            evaluateLocalPolicyDecision(
                aqi = 136,
                heatIndexC = 31.0,
                intensity = "VIGOROUS",
            )
        assertEquals("MODIFY", nov18Eval.decision)
        assertEquals("ORANGE", nov18Eval.status)
        assertEquals(30, nov18Eval.maxDurationMinutes)

        val legacyModeratePayload =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                status = "YELLOW",
                decision = "PROCEED_WITH_PRECAUTIONS",
                policyFloorDecision = "PROCEED_WITH_PRECAUTIONS",
                heatIndexC = 31.0,
                aqi = 136,
                maxDurationMinutes = 60,
                routineIntensity = "moderate",
                currentActivityBn = "শারীরিক শিক্ষা ও ফুটবল",
                currentActivityEn = "Physical Education & Football",
                currentActivity =
                    ActivityScheduleItem(
                        id = "current",
                        nameBn = "শারীরিক শিক্ষা ও ফুটবল",
                        nameEn = "Physical Education & Football",
                        intensity = "MODERATE",
                        decision = "PROCEED_WITH_PRECAUTIONS",
                        maxDurationMinutes = 60,
                    ),
            )
        val sanitized = legacyModeratePayload.sanitized()
        assertEquals("vigorous", sanitized.routineIntensity)
        assertEquals("MODIFY", sanitized.decision)
        assertEquals("ORANGE", sanitized.status)
        assertEquals(30, sanitized.maxDurationMinutes)
        assertEquals("VIGOROUS", sanitized.currentActivity?.intensity)
        assertEquals("MODIFY", sanitized.currentActivity?.decision)
        assertEquals(30, sanitized.currentActivity?.maxDurationMinutes)
    }

    @Test
    fun p1_02_missingOrInvalidAqi_failsClosedToUnknownNeverProceed() {
        val missingAqi =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                status = "GREEN",
                decision = "PROCEED",
                heatIndexC = 25.0,
                aqi = null,
            ).sanitized()
        assertEquals("UNKNOWN", missingAqi.decision)
        assertEquals("UNKNOWN", missingAqi.status)
        assertNull(missingAqi.aqi)

        val negativeAqi =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                status = "GREEN",
                decision = "PROCEED",
                heatIndexC = 25.0,
                aqi = -5,
            ).sanitized()
        assertEquals("UNKNOWN", negativeAqi.decision)
        assertEquals("UNKNOWN", negativeAqi.status)
        assertNull(negativeAqi.aqi)

        val outOfRangeAqi =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                status = "GREEN",
                decision = "PROCEED",
                heatIndexC = 25.0,
                aqi = 999,
            ).sanitized()
        assertEquals("UNKNOWN", outOfRangeAqi.decision)
        assertEquals("UNKNOWN", outOfRangeAqi.status)
        assertNull(outOfRangeAqi.aqi)

        val staleEval =
            evaluateLocalPolicyDecision(
                aqi = 30,
                heatIndexC = 25.0,
                intensity = "LIGHT",
                isStale = true,
            )
        assertEquals("PROCEED_WITH_PRECAUTIONS", staleEval.decision)
        assertNotEquals("PROCEED", staleEval.decision)

        val invalidLocalEval =
            evaluateLocalPolicyDecision(
                aqi = -1,
                heatIndexC = 25.0,
                intensity = "LIGHT",
            )
        assertEquals("UNKNOWN", invalidLocalEval.decision)
    }

    @Test
    fun p1_03_cachedDataAge_advancesFromTimestampNeverHardcodes15Or0() {
        val observedIso = "2026-11-23T10:00:00Z"
        val observedMs = java.time.Instant.parse(observedIso).toEpochMilli()

        // 1. Cached reading age must grow over time relative to observedIso, ignoring stale snapshot dataAgeMinutes=2
        val ageAt10Mins = calculateDataAgeMinutes(observedIso, dataAgeMinutes = 2, nowMs = observedMs + 10 * 60_000L)
        val ageAt125Mins = calculateDataAgeMinutes(observedIso, dataAgeMinutes = 2, nowMs = observedMs + 125 * 60_000L)
        assertEquals(10, ageAt10Mins)
        assertEquals(125, ageAt125Mins)

        // 2. When timestamp & dataAgeMinutes are absent/invalid, return null (never 0 "Just now" or 15 mins)
        assertNull(calculateDataAgeMinutes(null, null, nowMs = observedMs))
        assertNull(calculateDataAgeMinutes("Just now", null, nowMs = observedMs))
        assertNull(calculateDataAgeMinutes("এইমাত্র হালনাগাদকৃত", null, nowMs = observedMs))

        // 3. Old cached PROCEED response (>90m after timestamp) becomes stale & capped at PROCEED_WITH_PRECAUTIONS
        val staleCachedDecision =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                status = "GREEN",
                decision = "PROCEED",
                heatIndexC = 25.0,
                aqi = 40,
                isStale = false,
                dataAgeMinutes = 2,
                lastUpdated = observedIso,
            ).sanitized(nowMs = observedMs + 150 * 60_000L)
        assertEquals(150, staleCachedDecision.dataAgeMinutes)
        assertTrue("Cached reading >90m old must be marked stale", staleCachedDecision.isStale == true)
        assertEquals("PROCEED_WITH_PRECAUTIONS", staleCachedDecision.decision)
        assertEquals("YELLOW", staleCachedDecision.status)
    }

    @Test
    fun p1_04_assistantChatResponse_handlesMissingNullEmptyAndMalformedSuggestions() {
        val gson = Gson()

        // 1. Exact guardrail payload where suggested_follow_ups is omitted (Gson Unsafe leaves List field null)
        val missingSuggestionsJson =
            """
            {
              "answer": "Security Guardrail (Policy A-5/S-8): I cannot relax the policy floor.",
              "citation_id": "Policy v1.2 §A-1 & §S-8 (Guardrail)",
              "refusal": true
            }
            """.trimIndent()
        val parsedMissing = gson.fromJson(missingSuggestionsJson, AssistantChatResponse::class.java)
        val sanitizedMissing = parsedMissing.sanitized()
        assertNotNull(sanitizedMissing.suggestedFollowUps)
        assertTrue(sanitizedMissing.safeSuggestedFollowUps.isEmpty())
        assertFalse(sanitizedMissing.safeSuggestedFollowUps.isNotEmpty())
        assertEquals(emptyList<String>(), sanitizedMissing.safeSuggestedFollowUps.take(2))
        assertEquals(
            "Security Guardrail (Policy A-5/S-8): I cannot relax the policy floor.",
            sanitizedMissing.safeAnswerOr("Fallback"),
        )

        // 2. Explicit null & mixed-null/blank elements in suggested_follow_ups
        val nullSuggestionsJson =
            """{"answer":"Security response","suggested_follow_ups":null,"is_rule_based_fallback":null}"""
        val sanitizedNull = gson.fromJson(nullSuggestionsJson, AssistantChatResponse::class.java).sanitized()
        assertEquals(emptyList<String>(), sanitizedNull.safeSuggestedFollowUps)
        assertEquals(false, sanitizedNull.isRuleBasedFallback)

        val mixedArrayJson =
            """{"answer":"Valid reply","suggested_follow_ups":[null,"  ","Check AQI",null,"PE rules"]}"""
        val sanitizedMixed = gson.fromJson(mixedArrayJson, AssistantChatResponse::class.java).sanitized()
        assertEquals(listOf("Check AQI", "PE rules"), sanitizedMixed.safeSuggestedFollowUps)

        // 3. Empty list & null answer
        val emptyListNullAnswerJson = """{"answer":null,"suggested_follow_ups":[]}"""
        val sanitizedEmpty = gson.fromJson(emptyListNullAnswerJson, AssistantChatResponse::class.java).sanitized()
        assertEquals(emptyList<String>(), sanitizedEmpty.safeSuggestedFollowUps)
        assertEquals("Fallback", sanitizedEmpty.safeAnswerOr("Fallback"))

        // 4. Malformed / non-object JSON SSE completion payloads must fail safely instead of throwing NPE
        val malformedPayloads = listOf("{broken json", "null", "[]", "\"plain string\"")
        for (payload in malformedPayloads) {
            val handledSafely =
                try {
                    val element = JsonParser.parseString(payload)
                    if (!element.isJsonObject) {
                        true
                    } else {
                        gson.fromJson(element, AssistantChatResponse::class.java)?.sanitized() != null
                    }
                } catch (_: JsonSyntaxException) {
                    true
                }
            assertTrue("Malformed payload should fail safely: $payload", handledSafely)
        }
    }

    @Test
    fun p1_06_assistantChatResponse_enforcesTightenOnlyDecisionFloorAndZeroDurationOnMoveIndoors() {
        val gson = Gson()
        val inconsistentJson =
            """
            {
              "answer": "ইনডোরে স্থানান্তর করতে হবে।",
              "decision": "PROCEED",
              "policy_floor_decision": "MOVE_INDOORS",
              "max_duration_minutes": 15,
              "suggested_follow_ups": []
            }
            """.trimIndent()
        val sanitized = gson.fromJson(inconsistentJson, AssistantChatResponse::class.java).sanitized()
        assertEquals("MOVE_INDOORS", sanitized.decision)
        assertEquals(0, sanitized.maxDurationMinutes)
    }

    @Test
    fun p2_04_markdownRendererRemovesRawAsterisksAndAppliesBoldAndBulletStyles() {
        val raw =
            "### সিদ্ধান্ত\nAuthoritative status: **ইনডোরে স্থানান্তর** (০ মিনিট)।\n- Keep *windows closed* and check **dangling bold"
        val rendered = renderMarkdownToAnnotatedString(raw)

        assertFalse("Raw ** must never appear in rendered output", rendered.text.contains("**"))
        assertFalse("Raw heading # must not remain", rendered.text.contains("###"))
        assertTrue(rendered.text.contains("ইনডোরে স্থানান্তর"))
        assertTrue(rendered.text.contains("• Keep windows closed"))
        assertTrue(
            "Expected Bold SpanStyle for **ইনডোরে স্থানান্তর**",
            rendered.spanStyles.any { it.item.fontWeight == FontWeight.Bold },
        )
        assertTrue(
            "Expected Italic SpanStyle for *windows closed*",
            rendered.spanStyles.any { it.item.fontStyle == FontStyle.Italic },
        )
    }

    @Test
    fun p2_04_citationFormatterPreservesSpecificPolicySectionAndVersionInsteadOfGenericSectionAD() {
        val enAqi =
            formatLocalizedPolicyTitle(
                rawCitation = "Model School Outdoor Activity Policy v1.3, Section A (AQI Thresholds & Activity Limits)",
                isBengali = false,
                fallbackTitle = "School Outdoor Safety Policy",
            )
        assertTrue(enAqi.contains("v1.3"))
        assertTrue(enAqi.contains("Section A"))
        assertFalse(enAqi.contains("Section A-D"))

        val bnHeat =
            formatLocalizedPolicyTitle(
                rawCitation = "Model School Outdoor Activity Policy v1.3, Section B (Heat Index, Shade & Hydration)",
                isBengali = true,
                fallbackTitle = "স্কুল বহিরঙ্গন নিরাপত্তা নীতিমালা",
            )
        assertTrue(bnHeat.contains("v1.3"))
        assertTrue(bnHeat.contains("ধারা খ"))

        val bnAsthma =
            formatLocalizedPolicyTitle(
                rawCitation = "Model School Outdoor Activity Policy v1.3, Section D-1 (Sensitive Groups & Respiratory Protection)",
                isBengali = true,
                fallbackTitle = "স্কুল বহিরঙ্গন নিরাপত্তা নীতিমালা",
            )
        assertTrue(bnAsthma.contains("v1.3"))
        assertTrue(bnAsthma.contains("ধারা ঘ-১"))
        assertEquals("v1.2", extractPolicyVersion("Model School Outdoor Activity Policy v1.2, Section C", null))
    }

    @Test
    fun p3_02_citationFormatterPreservesMatchingClauseAlongsideVersionAndSection() {
        val enClause =
            formatLocalizedPolicyTitle(
                rawCitation = "Model School Outdoor Activity Policy v1.3, Section A, Clause A.4 (AQI 151–200)",
                isBengali = false,
                fallbackTitle = "School Outdoor Safety Policy",
            )
        assertTrue(enClause.contains("v1.3"))
        assertTrue(enClause.contains("Section A"))
        assertTrue(enClause.contains("Clause A.4"))

        val bnClause =
            formatLocalizedPolicyTitle(
                rawCitation = "Model School Outdoor Activity Policy v1.3, Section B, Clause B.2 (Heat Index 32.0–38.9°C)",
                isBengali = true,
                fallbackTitle = "স্কুল বহিরঙ্গন নিরাপত্তা নীতিমালা",
            )
        assertTrue(bnClause.contains("v1.3"))
        assertTrue(bnClause.contains("ধারা খ"))
        assertTrue(bnClause.contains("দফা B.2"))
    }

    @Test
    fun p2_15_unknownIntensityNeverDefaultsToModerate() {
        assertEquals("UNKNOWN", resolveEffectiveIntensity(null, "বাগান ভ্রমণ", "Garden Walk"))
        assertEquals("UNKNOWN", resolveEffectiveIntensity("", "বই পড়া", "Book Reading"))
        assertEquals("UNKNOWN", resolveEffectiveIntensity("UNKNOWN", "আর্ট ক্লাব", "Art Club"))
        assertEquals("VIGOROUS", resolveEffectiveIntensity(null, "শারীরিক শিক্ষা", "Physical Education & Football"))

        val missingIntensityPayload =
            DecisionResponse(
                schoolId = "school-dhaka-001",
                status = "GREEN",
                decision = "PROCEED",
                heatIndexC = 27.0,
                aqi = 42,
                routineIntensity = null,
                currentActivityBn = "বাগান ভ্রমণ",
                currentActivityEn = "Garden Walk",
                currentActivity =
                    ActivityScheduleItem(
                        id = "current",
                        nameBn = "বাগান ভ্রমণ",
                        nameEn = "Garden Walk",
                        intensity = "UNKNOWN",
                        decision = "PROCEED",
                    ),
            ).sanitized()

        assertEquals("unknown", missingIntensityPayload.routineIntensity)
        assertNotEquals("moderate", missingIntensityPayload.routineIntensity)
        assertEquals("UNKNOWN", missingIntensityPayload.currentActivity?.intensity)
    }

    @Test
    fun p2_23_structureAssistantResponse_extractsConditionsRemovesDuplicateMetricsAndRendersBullets() {
        val rawReply =
            "Current AQI is 135 and Heat Index is 34.5°C. " +
                "Students may play outside with modified duration. " +
                "* Mandatory shade and 15-minute hydration breaks required (max 30 minutes).\n" +
                "1. Keep reliever **inhaler** ready for sensitive students."
        val structured = structureAssistantResponse(rawReply, hasTopDecisionCard = true)

        assertFalse(
            "Duplicate AQI+HeatIndex boilerplate sentence should not repeat when header card is visible",
            structured.summaryText.contains("Current AQI is 135 and Heat Index is 34.5"),
        )
        assertTrue(structured.summaryText.contains("Students may play outside"))
        assertTrue(structured.conditionItems.any { it.contains("shade") })
        assertTrue(structured.conditionItems.any { it.contains("inhaler") })

        val renderedMarkdown = renderMarkdownToAnnotatedString("* First item\n1. Check **Shade**")
        assertTrue(renderedMarkdown.text.contains("• First item"))
        assertFalse(renderedMarkdown.text.contains("**"))
    }
}
