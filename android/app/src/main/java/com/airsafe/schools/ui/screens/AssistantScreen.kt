package com.airsafe.schools.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.airsafe.schools.R
import com.airsafe.schools.data.model.DecisionUiState
import com.airsafe.schools.data.model.getLocalizedDecisionAction
import com.airsafe.schools.data.model.renderMarkdownToAnnotatedString
import com.airsafe.schools.data.model.structureAssistantResponse
import com.airsafe.schools.data.model.toBengaliDigits
import com.airsafe.schools.ui.screens.components.resolveDecisionVisualStyleForAction
import com.airsafe.schools.ui.theme.CautionText
import com.airsafe.schools.ui.theme.CautionYellowBackground
import com.airsafe.schools.ui.theme.DangerRed
import com.airsafe.schools.ui.theme.DangerRedBackground
import com.airsafe.schools.ui.theme.SafeGreen
import com.airsafe.schools.ui.theme.SafeGreenBackground
import com.airsafe.schools.ui.theme.SurfaceCard
import com.airsafe.schools.ui.theme.TextPrimary
import com.airsafe.schools.ui.theme.TextSecondary
import com.airsafe.schools.ui.viewmodel.DecisionViewModel

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AssistantScreen(
    viewModel: DecisionViewModel,
    modifier: Modifier = Modifier,
) {
    val isBengali by viewModel.isBengali.collectAsState()
    val isOffline by viewModel.isOffline.collectAsState()
    val currentDecisionState by viewModel.uiState.collectAsState()
    val chatState by viewModel.assistantUiState.collectAsState()

    var queryText by remember { mutableStateOf("") }
    var showCitationDialog by remember { mutableStateOf(false) }

    val context = LocalContext.current
    val decisionData = (currentDecisionState as? DecisionUiState.Success)?.data
    val defaultGreeting = stringResource(R.string.assistant_greeting)

    Column(
        modifier =
            modifier
                .fillMaxSize()
                .padding(16.dp),
        verticalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(
            modifier =
                Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState())
                    .padding(bottom = 8.dp),
        ) {
            Text(
                text = stringResource(R.string.assistant_title),
                fontSize = 20.sp,
                fontWeight = FontWeight.Bold,
                color = TextPrimary,
                modifier = Modifier.semantics { heading() },
            )
            Text(
                text = stringResource(R.string.app_subtitle),
                fontSize = 13.sp,
                color = TextSecondary,
            )

            Spacer(modifier = Modifier.height(10.dp))

            // U-3: Stale / Offline Banner on Assistant Screen
            if (isOffline || decisionData?.isStale == true) {
                Card(
                    shape = RoundedCornerShape(10.dp),
                    colors = CardDefaults.cardColors(containerColor = CautionYellowBackground),
                    modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp),
                ) {
                    Row(
                        modifier = Modifier.padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Default.Schedule, contentDescription = null, tint = CautionText)
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = stringResource(R.string.assistant_offline_banner),
                            color = CautionText,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }

            // Error Card if Assistant Query Failed (U-3)
            if (chatState.assistantError != null) {
                Card(
                    shape = RoundedCornerShape(10.dp),
                    colors = CardDefaults.cardColors(containerColor = DangerRedBackground),
                    modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp),
                ) {
                    Row(
                        modifier = Modifier.padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Default.ErrorOutline, contentDescription = null, tint = DangerRed)
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = chatState.assistantError ?: "",
                            color = DangerRed,
                            fontSize = 12.sp,
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(onClick = { viewModel.dismissAssistantError() }) {
                            Icon(
                                Icons.Default.Close,
                                contentDescription = stringResource(R.string.dialog_dismiss),
                                tint = DangerRed,
                            )
                        }
                    }
                }
            }

            // Visible User Question + Structured AI Response (P2-23)
            AssistantConversationContent(
                submittedQuestion = chatState.submittedQuestion,
                responseAnswer = chatState.responseAnswer,
                defaultGreeting = defaultGreeting,
                isThinking = chatState.isThinking,
                isRefusal = chatState.isRefusal,
                isRuleBasedFallback = chatState.isRuleBasedFallback,
                isOffline = isOffline,
                answerSourceLabel = chatState.answerSourceLabel,
                verifiedHi = chatState.verifiedHi ?: decisionData?.heatIndexC,
                verifiedAqi = chatState.verifiedAqi ?: decisionData?.aqi,
                verifiedDecision = chatState.verifiedDecision ?: decisionData?.decision,
                isModeled = decisionData?.isModeled ?: false,
                isBengali = isBengali,
                activeCitation = chatState.activeCitation,
                onCitationClick = { showCitationDialog = true },
            )
        }

        // Question Input Field with Quick Suggestions
        Column {
            val safeSuggestions = chatState.followUpSuggestions.orEmpty().filter { it.isNotBlank() }
            if (!chatState.isRefusal && safeSuggestions.isNotEmpty() && !chatState.isThinking) {
                Text(
                    text = stringResource(R.string.assistant_suggested_followups),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = TextSecondary,
                    modifier = Modifier.padding(bottom = 4.dp),
                )
                AssistantSuggestionChips(
                    suggestions = safeSuggestions.take(2),
                    onSuggestionClick = { queryText = it },
                )
            } else {
                val quickPe = stringResource(R.string.assistant_quick_pe_question)
                val quickHeat = stringResource(R.string.assistant_quick_heat_question)
                AssistantSuggestionChips(
                    suggestions =
                        listOf(
                            stringResource(R.string.chip_outdoor_pe),
                            stringResource(R.string.chip_heat_rules),
                        ),
                    onSuggestionClick = { label ->
                        queryText =
                            if (label == context.getString(R.string.chip_outdoor_pe)) quickPe else quickHeat
                    },
                )
            }

            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    value = queryText,
                    onValueChange = { queryText = it },
                    placeholder = {
                        Text(stringResource(R.string.assistant_placeholder))
                    },
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(24.dp),
                )

                Spacer(modifier = Modifier.width(8.dp))

                IconButton(
                    onClick = {
                        if (queryText.isNotBlank() && !chatState.isThinking) {
                            val submitted = queryText.trim()
                            queryText = ""
                            viewModel.submitAssistantQuestion(submitted, decisionData)
                        }
                    },
                    modifier =
                        Modifier
                            .size(50.dp)
                            .background(SafeGreen, RoundedCornerShape(25.dp)),
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.Send,
                        contentDescription = stringResource(R.string.cd_send_message),
                        tint = Color.White,
                    )
                }
            }
        }
    }

    // Modal Dialog: Policy Citation Details (shows exact Policy Section & Version)
    val citationForDialog = chatState.activeCitation
    if (showCitationDialog && citationForDialog != null) {
        val citationTitleText = if (isBengali) citationForDialog.policyTitleBn else citationForDialog.policyTitleEn
        val citationVersionHeader =
            if (isBengali) {
                "মূল অনুচ্ছেদ (Policy ${citationForDialog.version}):"
            } else {
                "Exact Policy Excerpt (Policy ${citationForDialog.version}):"
            }
        val citationBodyText = if (isBengali) citationForDialog.sectionTextBn else citationForDialog.sectionTextEn
        AlertDialog(
            onDismissRequest = { showCitationDialog = false },
            title = {
                Text(
                    text = citationTitleText,
                    fontWeight = FontWeight.Bold,
                    fontSize = 17.sp,
                    color = SafeGreen,
                )
            },
            text = {
                Column {
                    Text(
                        text = citationVersionHeader,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 13.sp,
                        color = TextSecondary,
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = renderMarkdownToAnnotatedString(citationBodyText),
                        fontSize = 14.sp,
                        lineHeight = 20.sp,
                        color = TextPrimary,
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = { showCitationDialog = false },
                    colors = ButtonDefaults.buttonColors(containerColor = SafeGreen),
                ) {
                    Text(stringResource(R.string.btn_close_ok))
                }
            },
        )
    }
}

data class PolicyCitation(
    val policyTitleBn: String,
    val policyTitleEn: String,
    val sectionTextBn: String,
    val sectionTextEn: String,
    val version: String,
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AssistantConversationContent(
    submittedQuestion: String?,
    responseAnswer: String?,
    defaultGreeting: String,
    isThinking: Boolean,
    isRefusal: Boolean,
    isRuleBasedFallback: Boolean,
    isOffline: Boolean,
    answerSourceLabel: String?,
    verifiedHi: Double?,
    verifiedAqi: Int?,
    verifiedDecision: String?,
    isModeled: Boolean,
    isBengali: Boolean,
    activeCitation: PolicyCitation?,
    onCitationClick: () -> Unit,
) {
    val context = LocalContext.current
    if (!submittedQuestion.isNullOrBlank()) {
        Box(
            modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp),
            contentAlignment = Alignment.CenterEnd,
        ) {
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = SafeGreenBackground,
                modifier = Modifier.fillMaxWidth(0.88f),
            ) {
                Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                    Text(
                        text = stringResource(R.string.assistant_user_question_label),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        color = SafeGreen,
                    )
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = submittedQuestion,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                        color = TextPrimary,
                    )
                }
            }
        }
    }

    Card(
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceCard),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    imageVector = Icons.Default.SmartToy,
                    contentDescription = null,
                    tint = SafeGreen,
                    modifier = Modifier.size(28.dp),
                )
                Spacer(modifier = Modifier.width(10.dp))
                Text(
                    text =
                        when {
                            isRuleBasedFallback || isOffline -> stringResource(R.string.assistant_source_rule_based)
                            !answerSourceLabel.isNullOrBlank() -> answerSourceLabel
                            else -> "AirSafe AI"
                        },
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.sp,
                    color = SafeGreen,
                )
            }

            Spacer(modifier = Modifier.height(10.dp))

            if (isThinking) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(16.dp),
                        strokeWidth = 2.dp,
                        color = SafeGreen,
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.assistant_thinking_status),
                        fontSize = 13.sp,
                        color = TextSecondary,
                        fontWeight = FontWeight.Medium,
                    )
                }
                Spacer(modifier = Modifier.height(8.dp))
            }

            val isLargeFont = LocalDensity.current.fontScale > 1.3f
            val metricAccentColor = if (isModeled) Color(0xFFE65100) else SafeGreen
            val hasValidAnswer =
                !isRefusal &&
                    responseAnswer != null &&
                    verifiedHi != null &&
                    verifiedAqi != null &&
                    verifiedDecision != null &&
                    verifiedDecision != "UNKNOWN"

            // 1. Decision First Banner + Single Verified AQI & Heat Index Summary (shown once, never repeated)
            if (hasValidAnswer) {
                val decisionStyle = resolveDecisionVisualStyleForAction(verifiedDecision)
                val localizedDecisionLabel = getLocalizedDecisionAction(verifiedDecision, isBengali, context)
                val hiText =
                    if (isModeled) {
                        stringResource(
                            R.string.grounding_modeled_hi_format,
                            verifiedHi.toString().toBengaliDigits(isBengali),
                        )
                    } else {
                        stringResource(
                            R.string.grounding_verified_hi_format,
                            verifiedHi.toString().toBengaliDigits(isBengali),
                        )
                    }
                val aqiText = "AQI: ${verifiedAqi.toString().toBengaliDigits(isBengali)}"
                Card(
                    shape = RoundedCornerShape(10.dp),
                    colors = CardDefaults.cardColors(containerColor = decisionStyle.statusBgColor),
                    modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp),
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Icon(
                                imageVector = decisionStyle.icon,
                                contentDescription = null,
                                tint = decisionStyle.statusColor,
                                modifier = Modifier.size(18.dp),
                            )
                            Text(
                                text = "${stringResource(R.string.assistant_decision_label)}: $localizedDecisionLabel",
                                fontSize = if (isLargeFont) 15.sp else 14.sp,
                                fontWeight = FontWeight.ExtraBold,
                                color = decisionStyle.statusColor,
                            )
                        }
                        FlowRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(
                                text = hiText,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = metricAccentColor,
                            )
                            Text(
                                text = aqiText,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = metricAccentColor,
                            )
                        }
                    }
                }
            } else if (
                !isRefusal &&
                responseAnswer != null &&
                (verifiedDecision == "UNKNOWN" || verifiedHi == null || verifiedAqi == null)
            ) {
                Card(
                    shape = RoundedCornerShape(10.dp),
                    colors = CardDefaults.cardColors(containerColor = CautionYellowBackground),
                    modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp),
                ) {
                    FlowRow(
                        modifier = Modifier.fillMaxWidth().padding(10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = stringResource(R.string.data_not_found),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = CautionText,
                        )
                        Text(
                            text = stringResource(R.string.decision_unknown_title),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = DangerRed,
                        )
                    }
                }
            }

            // 2. Concise Summary Text (Markdown rendered cleanly)
            val structured =
                if (responseAnswer != null && !isThinking && !isRefusal) {
                    structureAssistantResponse(responseAnswer, hasTopDecisionCard = hasValidAnswer)
                } else {
                    null
                }
            val mainBodyText = structured?.summaryText?.takeIf { it.isNotBlank() } ?: (responseAnswer ?: defaultGreeting)
            Text(
                text = renderMarkdownToAnnotatedString(mainBodyText),
                fontSize = 15.sp,
                color = TextPrimary,
                lineHeight = 22.sp,
                textAlign = TextAlign.Start,
                modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
            )

            // 3. Dedicated Conditions & Actions Section
            val conditionItems = structured?.conditionItems.orEmpty()
            if (conditionItems.isNotEmpty()) {
                Spacer(modifier = Modifier.height(10.dp))
                HorizontalDivider(color = Color(0xFFE0E0E0))
                Spacer(modifier = Modifier.height(8.dp))
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = Color(0xFFF6FBF7),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = stringResource(R.string.assistant_conditions_heading),
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                            color = SafeGreen,
                            modifier = Modifier.semantics { heading() },
                        )
                        conditionItems.forEach { cond ->
                            Text(
                                text = renderMarkdownToAnnotatedString("• $cond"),
                                fontSize = 13.sp,
                                lineHeight = 19.sp,
                                color = TextPrimary,
                            )
                        }
                    }
                }
            }

            if (!isRefusal && activeCitation != null && !isThinking) {
                Spacer(modifier = Modifier.height(12.dp))
                AssistChip(
                    onClick = onCitationClick,
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Default.Info,
                            contentDescription = null,
                            tint = SafeGreen,
                            modifier = Modifier.size(16.dp),
                        )
                    },
                    label = {
                        val citationTitle =
                            if (isBengali) activeCitation.policyTitleBn else activeCitation.policyTitleEn
                        Text(
                            text = stringResource(R.string.assistant_citation_prefix, citationTitle),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    },
                    colors =
                        AssistChipDefaults.assistChipColors(
                            containerColor = Color.White,
                            labelColor = SafeGreen,
                        ),
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AssistantSuggestionChips(
    suggestions: List<String>,
    onSuggestionClick: (String) -> Unit,
) {
    FlowRow(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(bottom = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        suggestions.forEach { suggestion ->
            AssistChip(
                onClick = { onSuggestionClick(suggestion) },
                modifier = Modifier.defaultMinSize(minHeight = 44.dp),
                label = {
                    Text(
                        text = suggestion,
                        fontSize = 12.sp,
                        softWrap = true,
                        modifier = Modifier.padding(vertical = 4.dp),
                    )
                },
            )
        }
    }
}
