package com.airsafe.schools.ui.viewmodel

import android.app.Application
import com.airsafe.schools.R
import com.airsafe.schools.data.model.AssistantChatRequest
import com.airsafe.schools.data.model.AssistantChatResponse
import com.airsafe.schools.data.model.DecisionResponse
import com.airsafe.schools.data.model.extractPolicyVersion
import com.airsafe.schools.data.model.stripRawEnumTokens
import com.airsafe.schools.data.model.toBengaliDigits
import com.airsafe.schools.data.repository.AirSafeRepository
import com.airsafe.schools.data.repository.CancellableStream
import com.airsafe.schools.ui.screens.PolicyCitation
import dagger.hilt.android.scopes.ViewModelScoped
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class AssistantUiState(
    val submittedQuestion: String? = null,
    val isThinking: Boolean = false,
    val responseAnswer: String? = null,
    val verifiedHi: Double? = null,
    val verifiedAqi: Int? = null,
    val verifiedDecision: String? = null,
    val activeCitation: PolicyCitation? = null,
    val followUpSuggestions: List<String>? = emptyList(),
    val assistantError: String? = null,
    val usedBedrockModel: String? = null,
    val isRuleBasedFallback: Boolean = false,
    val answerSourceLabel: String? = null,
) {
    val isRefusal: Boolean
        get() =
            responseAnswer?.contains("only answer questions related to school", ignoreCase = true) == true ||
                responseAnswer?.contains("বায়ুমান, তাপমাত্রা ও outdoor নিরাপত্তা", ignoreCase = true) == true ||
                responseAnswer?.contains("Security Guardrail", ignoreCase = true) == true ||
                responseAnswer?.contains("নিরাপত্তা গার্ডরেইল", ignoreCase = true) == true
}

/**
 * Modular Feature Delegate owning Assistant SSE streaming, response citation sanitization,
 * and deterministic offline fail-closed fallback (moved out of AssistantScreen Composable per P3-18).
 */
@ViewModelScoped
class AssistantViewModel
    internal constructor(
        private val application: Application,
        private val repository: AirSafeRepository,
        private val mainDispatcher: CoroutineDispatcher,
        private val localizedTextProvider: LocalizedTextProvider = AndroidLocalizedTextProvider(application),
    ) {
        @Inject
        constructor(
            application: Application,
            repository: AirSafeRepository,
        ) : this(application, repository, Dispatchers.Main.immediate)

        private val delegateScope = CoroutineScope(SupervisorJob() + mainDispatcher)
        private var activeStreamHandle: CancellableStream? = null

        private val _uiState = MutableStateFlow(AssistantUiState())
        val uiState: StateFlow<AssistantUiState> = _uiState.asStateFlow()

        fun dismissError() {
            _uiState.update { it.copy(assistantError = null) }
        }

        fun clearConversation() {
            activeStreamHandle?.cancel()
            activeStreamHandle = null
            _uiState.value = AssistantUiState()
        }

        fun submitQuestion(
            rawQuery: String,
            schoolId: String,
            isBengali: Boolean,
            decisionData: DecisionResponse?,
        ) {
            val userQ = rawQuery.trim()
            if (userQ.isBlank() || _uiState.value.isThinking) return

            activeStreamHandle?.cancel()
            activeStreamHandle = null

            _uiState.update {
                it.copy(
                    submittedQuestion = userQ,
                    isThinking = true,
                    assistantError = null,
                    responseAnswer = "",
                    followUpSuggestions = emptyList(),
                    isRuleBasedFallback = false,
                    answerSourceLabel = null,
                )
            }

            activeStreamHandle =
                repository.streamAssistantChat(
                    schoolId = schoolId,
                    request = AssistantChatRequest(query = userQ, isBengali = isBengali, stream = true),
                    onToolCall = { _ -> },
                    onTokenDelta = { delta ->
                        delegateScope.launch {
                            _uiState.update { cur ->
                                cur.copy(
                                    isThinking = false,
                                    responseAnswer = (cur.responseAnswer ?: "") + delta,
                                )
                            }
                        }
                    },
                    onComplete = { resp ->
                        delegateScope.launch {
                            applyCompletedResponse(resp, isBengali)
                        }
                    },
                    onError = { err ->
                        delegateScope.launch {
                            applyOfflineFallback(err, isBengali, decisionData)
                        }
                    },
                )
        }

        private fun applyCompletedResponse(
            apiResp: AssistantChatResponse,
            isBengali: Boolean,
        ) {
            activeStreamHandle = null
            val safeResp = apiResp.sanitized()
            val resolvedVersion = extractPolicyVersion(safeResp.citationId, safeResp.policyVersion)
            val friendlyTitle =
                localizedTextProvider.getPolicyTitle(
                    safeResp.citationId,
                    isBengali,
                    resolvedVersion,
                )
            val defaultExcerpt = localizedTextProvider.getString(isBengali, R.string.policy_excerpt_default_rules)
            val rawExcerpt = safeResp.citationExcerpt?.trim().orEmpty()
            val excerptHasBengali = rawExcerpt.any { it in '\u0980'..'\u09FF' }
            val excerptLanguageMatches =
                rawExcerpt.isNotBlank() && ((isBengali && excerptHasBengali) || (!isBengali && !excerptHasBengali))
            val cleanExcerpt =
                if (excerptLanguageMatches) {
                    stripRawEnumTokens(rawExcerpt).ifBlank { defaultExcerpt }
                } else {
                    defaultExcerpt
                }

            val citation =
                PolicyCitation(
                    policyTitleBn = friendlyTitle,
                    policyTitleEn = friendlyTitle,
                    sectionTextBn = cleanExcerpt,
                    sectionTextEn = cleanExcerpt,
                    version = resolvedVersion,
                )

            _uiState.update { cur ->
                cur.copy(
                    isThinking = false,
                    verifiedHi = safeResp.heatIndexC,
                    verifiedAqi = safeResp.aqi,
                    verifiedDecision = safeResp.decision,
                    usedBedrockModel = safeResp.usedBedrockModel,
                    isRuleBasedFallback = safeResp.isRuleBasedFallback == true,
                    answerSourceLabel = safeResp.answerSourceLabel,
                    activeCitation = citation,
                    followUpSuggestions = safeResp.safeSuggestedFollowUps,
                    responseAnswer = safeResp.safeAnswerOr(cur.responseAnswer.orEmpty()),
                )
            }
        }

        private fun applyOfflineFallback(
            error: Throwable,
            isBengali: Boolean,
            decisionData: DecisionResponse?,
        ) {
            activeStreamHandle = null
            val networkNotice = repository.mapNetworkError(error, isBengali)
            val errorText =
                "${localizedTextProvider.getString(isBengali, R.string.assistant_server_unavailable)} ($networkNotice)"

            val hi = decisionData?.heatIndexC
            val aqi = decisionData?.aqi
            val decision = decisionData?.decision ?: "UNKNOWN"
            val friendlyTitle = "${localizedTextProvider.getString(isBengali, R.string.policy_title_friendly)} (Policy v1.3)"

            if (decision == "UNKNOWN" || hi == null || aqi == null) {
                val noDataExcerpt = localizedTextProvider.getString(isBengali, R.string.policy_excerpt_offline_no_data)
                _uiState.update { cur ->
                    cur.copy(
                        usedBedrockModel = "offline-fallback",
                        isRuleBasedFallback = true,
                        answerSourceLabel = null,
                        isThinking = false,
                        assistantError = errorText,
                        followUpSuggestions = emptyList(),
                        responseAnswer = localizedTextProvider.getString(isBengali, R.string.assistant_fallback_no_data),
                        activeCitation =
                            PolicyCitation(
                                policyTitleBn = friendlyTitle,
                                policyTitleEn = friendlyTitle,
                                sectionTextBn = noDataExcerpt,
                                sectionTextEn = noDataExcerpt,
                                version = "v1.3",
                            ),
                    )
                }
            } else {
                val localizedDecision = localizedTextProvider.getDecisionAction(decision, isBengali)
                val offlineExcerpt = localizedTextProvider.getString(isBengali, R.string.policy_excerpt_offline_rules)
                _uiState.update { cur ->
                    cur.copy(
                        usedBedrockModel = "offline-fallback",
                        isRuleBasedFallback = true,
                        answerSourceLabel = null,
                        isThinking = false,
                        assistantError = errorText,
                        followUpSuggestions = emptyList(),
                        verifiedHi = hi,
                        verifiedAqi = aqi,
                        verifiedDecision = decision,
                        responseAnswer =
                            localizedTextProvider.getString(
                                isBengali,
                                R.string.assistant_fallback_verified,
                                hi.toString().toBengaliDigits(isBengali),
                                aqi.toString().toBengaliDigits(isBengali),
                                localizedDecision,
                            ),
                        activeCitation =
                            PolicyCitation(
                                policyTitleBn = friendlyTitle,
                                policyTitleEn = friendlyTitle,
                                sectionTextBn = offlineExcerpt,
                                sectionTextEn = offlineExcerpt,
                                version = "v1.3",
                            ),
                    )
                }
            }
        }

        fun dispose() {
            activeStreamHandle?.cancel()
            activeStreamHandle = null
            delegateScope.cancel()
        }
    }
