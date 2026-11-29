package com.airsafe.schools.ui.screens.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.airsafe.schools.data.model.ActivityScheduleItem
import com.airsafe.schools.data.model.getLocalizedActivityName
import com.airsafe.schools.data.model.toBengaliDigits
import com.airsafe.schools.ui.theme.TextPrimary

/**
 * Step 4.1 & 4.2: Clean, single-line schedule items matching the proposed design.
 * Eliminates duplicate information, multiple badges, and raw enums.
 * Pairs semantic colors with distinct icons and localized text labels (P2-12).
 */
@Composable
fun RoutineScheduleSection(
    activities: List<ActivityScheduleItem>,
    isBengali: Boolean,
    modifier: Modifier = Modifier,
) {
    if (activities.isEmpty()) return
    val context = LocalContext.current

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        activities.forEach { act ->
            val actStyle =
                if (!act.status.isNullOrBlank()) {
                    resolveDecisionVisualStyle(resolveOutcome(act.decision, act.status))
                } else {
                    resolveDecisionVisualStyleForAction(act.decision)
                }
            val actName = getLocalizedActivityName(act.nameBn, act.nameEn, isBengali, context)
            val timeSlot = (act.timeSlot ?: "").toBengaliDigits(isBengali)
            val timeAndName = if (timeSlot.isNotBlank()) "$timeSlot • $actName" else actName
            val badgeLabel = stringResource(actStyle.actionLabelResId)

            val isLargeFont = LocalDensity.current.fontScale >= 1.4f
            val statusBadge: @Composable () -> Unit = {
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = actStyle.statusBgColor,
                    border = BorderStroke(1.dp, actStyle.statusColor.copy(alpha = 0.35f)),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        Icon(
                            imageVector = actStyle.icon,
                            contentDescription = null,
                            tint = actStyle.statusColor,
                            modifier = Modifier.size(14.dp),
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = badgeLabel,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                            color = actStyle.statusColor,
                            softWrap = true,
                        )
                    }
                }
            }

            Surface(
                shape = RoundedCornerShape(10.dp),
                color = Color(0xFFF9FAFB),
                border = BorderStroke(1.dp, Color(0xFFE5E7EB)),
                modifier = Modifier.fillMaxWidth(),
            ) {
                if (isLargeFont) {
                    Column(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = timeAndName,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = TextPrimary,
                            softWrap = true,
                        )
                        statusBadge()
                    }
                } else {
                    Row(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = timeAndName,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = TextPrimary,
                            modifier = Modifier.weight(1f),
                            maxLines = 2,
                            softWrap = true,
                        )

                        Spacer(modifier = Modifier.width(8.dp))

                        statusBadge()
                    }
                }
            }
        }
    }
}
