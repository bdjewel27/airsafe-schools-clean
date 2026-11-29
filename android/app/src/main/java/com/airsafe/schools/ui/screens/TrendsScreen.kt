package com.airsafe.schools.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.HealthAndSafety
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.airsafe.schools.R
import com.airsafe.schools.data.model.TrendPoint
import com.airsafe.schools.data.model.resolveTrendPm25
import com.airsafe.schools.data.model.toBengaliDigits
import com.airsafe.schools.ui.theme.CautionText
import com.airsafe.schools.ui.theme.CautionYellow
import com.airsafe.schools.ui.theme.CautionYellowBackground
import com.airsafe.schools.ui.theme.DangerRed
import com.airsafe.schools.ui.theme.DangerRedBackground
import com.airsafe.schools.ui.theme.ModifyOrange
import com.airsafe.schools.ui.theme.ModifyOrangeBackground
import com.airsafe.schools.ui.theme.SafeGreen
import com.airsafe.schools.ui.theme.SafeGreenBackground
import com.airsafe.schools.ui.theme.TextPrimary
import com.airsafe.schools.ui.theme.TextSecondary
import com.airsafe.schools.ui.viewmodel.DecisionViewModel
import kotlin.math.roundToInt

/**
 * Step 4.4: Redesigned Environmental Trends Screen
 * - Interactive Compose Chart + Accessible Table toggle
 * - Displays PM2.5 in addition to Heat Index & AQI
 * - Policy v1.2 Four-Tier Status:
 *   1. Safe / স্বাভাবিক (AQI <= 50, HI < 27)
 *   2. Moderate / মাঝারি (AQI 51–100, e.g. 95)
 *   3. Sensitive / সংবেদনশীলদের জন্য অস্বাস্থ্যকর (AQI 101–150, e.g. 126)
 *   4. Unhealthy / অস্বাস্থ্যকর (AQI > 150, e.g. 155, 171)
 * - Distinct multi-series for Field vs Courtyard
 * - Tap on row or chart point opens full metric detail dialog
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TrendsScreen(
    viewModel: DecisionViewModel,
    modifier: Modifier = Modifier,
) {
    val trends by viewModel.trendData.collectAsState()
    val isBengali by viewModel.isBengali.collectAsState()
    val isOffline by viewModel.isOffline.collectAsState()
    val isTrendsLoading by viewModel.isTrendsLoading.collectAsState()
    val trendsError by viewModel.trendsError.collectAsState()
    val selectedRange by viewModel.selectedTrendRange.collectAsState()
    val compareSiteId by viewModel.compareSiteId.collectAsState()
    val periodLabel by viewModel.trendPeriodLabel.collectAsState()
    val isLargeFont = LocalDensity.current.fontScale >= 1.4f

    var viewMode by remember { mutableStateOf("CHART") } // "CHART" or "TABLE"
    var selectedDetailPoint by remember { mutableStateOf<TrendPoint?>(null) }

    Column(
        modifier =
            modifier
                .fillMaxSize()
                .padding(16.dp),
    ) {
        // Header
        Text(
            text = stringResource(R.string.trends_title),
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.Bold,
            color = TextPrimary,
            modifier = Modifier.semantics { heading() },
        )

        Spacer(modifier = Modifier.height(2.dp))

        val displayPeriodLabel =
            if (!isBengali && periodLabel.any { it in '\u0980'..'\u09FF' }) {
                stringResource(R.string.trends_default_period)
            } else {
                periodLabel
            }
        Text(
            text = displayPeriodLabel,
            style = MaterialTheme.typography.bodySmall,
            color = TextSecondary,
        )

        Spacer(modifier = Modifier.height(8.dp))

        // Offline Banner (if offline)
        if (isOffline) {
            Card(
                shape = RoundedCornerShape(10.dp),
                colors = CardDefaults.cardColors(containerColor = CautionYellowBackground),
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(bottom = 8.dp),
            ) {
                Row(
                    modifier = Modifier.padding(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Default.CloudOff, contentDescription = null, tint = CautionText)
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.trends_offline_banner),
                        color = CautionText,
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
        }

        // Time Range Chips: 24h / 7d / 30d
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            val ranges =
                listOf(
                    "24h" to R.string.trends_range_24h,
                    "7d" to R.string.trends_range_7d,
                    "30d" to R.string.trends_range_30d,
                )
            ranges.forEach { (key, labelRes) ->
                val isSelected = selectedRange == key
                FilterChip(
                    selected = isSelected,
                    onClick = { viewModel.setTrendRange(key) },
                    label = {
                        Text(
                            text = stringResource(labelRes),
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                        )
                    },
                    colors =
                        FilterChipDefaults.filterChipColors(
                            selectedContainerColor = MaterialTheme.colorScheme.primaryContainer,
                            selectedLabelColor = MaterialTheme.colorScheme.onPrimaryContainer,
                        ),
                )
            }
        }

        Spacer(modifier = Modifier.height(6.dp))

        // Site Comparison Selector & Chart/Table Toggle Row
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            // Site comparison selector
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                val isSingle = compareSiteId == null
                FilterChip(
                    selected = isSingle,
                    onClick = { viewModel.setComparisonSite(null) },
                    label = { Text(stringResource(R.string.trends_site_field), style = MaterialTheme.typography.labelSmall) },
                )

                val isComparing = compareSiteId != null
                FilterChip(
                    selected = isComparing,
                    onClick = {
                        val target = if (isComparing) null else "courtyard"
                        viewModel.setComparisonSite(target)
                    },
                    label = { Text(stringResource(R.string.trends_site_field_vs_courtyard), style = MaterialTheme.typography.labelSmall) },
                )
            }

            // View Mode Toggle: Chart / Table
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Surface(
                    onClick = { viewMode = "CHART" },
                    shape = RoundedCornerShape(8.dp),
                    color = if (viewMode == "CHART") SafeGreen else Color(0xFFE5E7EB),
                    modifier = Modifier.padding(2.dp),
                ) {
                    Text(
                        text = stringResource(R.string.trends_view_chart),
                        color = if (viewMode == "CHART") Color.White else TextPrimary,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }
                Surface(
                    onClick = { viewMode = "TABLE" },
                    shape = RoundedCornerShape(8.dp),
                    color = if (viewMode == "TABLE") SafeGreen else Color(0xFFE5E7EB),
                    modifier = Modifier.padding(2.dp),
                ) {
                    Text(
                        text = stringResource(R.string.trends_view_table),
                        color = if (viewMode == "TABLE") Color.White else TextPrimary,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(8.dp))

        // School Hours Shading Banner
        Card(
            shape = RoundedCornerShape(6.dp),
            colors = CardDefaults.cardColors(containerColor = Color(0xFFE3F2FD)),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 10.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier =
                        Modifier
                            .size(10.dp)
                            .background(Color(0xFF1976D2), RoundedCornerShape(2.dp)),
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = stringResource(R.string.trends_school_hours_shading),
                    style = MaterialTheme.typography.labelSmall,
                    color = Color(0xFF0D47A1),
                    fontWeight = FontWeight.Medium,
                )
            }
        }

        Spacer(modifier = Modifier.height(8.dp))

        // Content Area: Loading, Error, or Chart/Table
        when {
            isTrendsLoading -> {
                TrendsSkeleton()
            }
            trendsError != null && trends.isEmpty() -> {
                Card(
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = CautionYellowBackground),
                    modifier = Modifier.fillMaxWidth().padding(top = 16.dp),
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Icon(Icons.Default.Warning, contentDescription = null, tint = CautionText, modifier = Modifier.size(36.dp))
                        Spacer(modifier = Modifier.height(8.dp))
                        Text(
                            text = if (trendsError.isNullOrBlank()) stringResource(R.string.data_not_found) else trendsError!!,
                            fontSize = 13.sp,
                            color = CautionText,
                            textAlign = TextAlign.Center,
                        )
                        Spacer(modifier = Modifier.height(12.dp))
                        Button(
                            onClick = { viewModel.loadTrends() },
                            colors = ButtonDefaults.buttonColors(containerColor = SafeGreen),
                        ) {
                            Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(stringResource(R.string.btn_retry))
                        }
                    }
                }
            }
            viewMode == "CHART" -> {
                TrendChartView(
                    trends = trends,
                    isBengali = isBengali,
                    compareActive = compareSiteId != null,
                    onPointClick = { pt -> selectedDetailPoint = pt },
                )
            }
            else -> {
                // Accessible Table View with PM2.5, 4 Policy Tiers, and Field vs Courtyard series
                if (compareSiteId != null) {
                    Row(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 4.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(modifier = Modifier.size(8.dp).background(ModifyOrange, CircleShape))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(
                                text = stringResource(R.string.trends_field_short),
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = ModifyOrange,
                            )
                        }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(modifier = Modifier.size(8.dp).background(SafeGreen, CircleShape))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(
                                text = stringResource(R.string.trends_courtyard_short),
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = SafeGreen,
                            )
                        }
                    }
                }
                if (!isLargeFont) {
                    Row(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .background(Color(0xFFE8ECEF), RoundedCornerShape(8.dp))
                                .padding(vertical = 8.dp, horizontal = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = stringResource(R.string.trends_col_time),
                            fontWeight = FontWeight.Bold,
                            style = MaterialTheme.typography.labelMedium,
                            modifier = Modifier.weight(1.1f),
                        )
                        Text(
                            text = stringResource(R.string.trends_col_heat_index),
                            fontWeight = FontWeight.Bold,
                            style = MaterialTheme.typography.labelMedium,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.weight(1.1f),
                        )
                        Text(
                            text = "AQI",
                            fontWeight = FontWeight.Bold,
                            style = MaterialTheme.typography.labelMedium,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.weight(0.8f),
                        )
                        Text(
                            text = "PM2.5",
                            fontWeight = FontWeight.Bold,
                            style = MaterialTheme.typography.labelMedium,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.weight(0.9f),
                        )
                        Text(
                            text = stringResource(R.string.trends_col_status),
                            fontWeight = FontWeight.Bold,
                            style = MaterialTheme.typography.labelMedium,
                            textAlign = TextAlign.End,
                            modifier = Modifier.weight(1.1f),
                        )
                    }

                    Spacer(modifier = Modifier.height(6.dp))
                }

                LazyColumn(
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(trends) { item ->
                        TrendTableRow(
                            item = item,
                            isBengali = isBengali,
                            isComparisonActive = compareSiteId != null,
                            onClick = { selectedDetailPoint = item },
                        )
                    }
                }
            }
        }
    }

    // Detail Dialog on tap
    if (selectedDetailPoint != null) {
        val pt = selectedDetailPoint!!
        val (tierLabel, tierColor, _) = getFourTierStatus(pt.aqi, pt.heatIndexC, isBengali)
        val timeLabel = if (isBengali) pt.timeLabelBn else pt.timeLabelEn
        val pmDisplay = resolveTrendPm25(pt)
        val pmValText =
            if (pmDisplay.isEstimated) {
                "~${pmDisplay.value.roundToInt().toString().toBengaliDigits(isBengali)}"
            } else {
                pmDisplay.value.toString().toBengaliDigits(isBengali)
            }

        AlertDialog(
            onDismissRequest = { selectedDetailPoint = null },
            title = {
                Text(
                    text = stringResource(R.string.trends_telemetry_title_format, timeLabel),
                    fontWeight = FontWeight.Bold,
                    style = MaterialTheme.typography.titleMedium,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(stringResource(R.string.trends_detail_aqi), fontWeight = FontWeight.SemiBold)
                        Text(pt.aqi.toString().toBengaliDigits(isBengali), fontWeight = FontWeight.Bold, color = tierColor)
                    }
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(
                            text =
                                stringResource(
                                    if (pmDisplay.isEstimated) {
                                        R.string.trends_detail_pm25_estimated
                                    } else {
                                        R.string.trends_detail_pm25_measured
                                    },
                                ),
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = "$pmValText µg/m³",
                            fontWeight = FontWeight.Bold,
                            color = if (pmDisplay.isEstimated) ModifyOrange else TextPrimary,
                        )
                    }
                    Surface(
                        color = if (pmDisplay.isEstimated) ModifyOrangeBackground else SafeGreenBackground,
                        shape = RoundedCornerShape(6.dp),
                    ) {
                        Text(
                            text =
                                stringResource(
                                    if (pmDisplay.isEstimated) {
                                        R.string.trends_pm25_badge_estimated
                                    } else {
                                        R.string.trends_pm25_badge_measured
                                    },
                                ),
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = if (pmDisplay.isEstimated) ModifyOrange else SafeGreen,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(stringResource(R.string.trends_detail_heat_index), fontWeight = FontWeight.SemiBold)
                        Text("${pt.heatIndexC.toString().toBengaliDigits(isBengali)}°C", fontWeight = FontWeight.Bold)
                    }
                    if (pt.temperatureC != null) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(stringResource(R.string.trends_detail_ambient_temp), fontWeight = FontWeight.SemiBold)
                            Text("${pt.temperatureC.toString().toBengaliDigits(isBengali)}°C", fontWeight = FontWeight.Bold)
                        }
                    }
                    if (compareSiteId != null && pt.comparisonAqi != null) {
                        HorizontalDivider()
                        Text(
                            text = stringResource(R.string.trends_field_vs_courtyard),
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                            color = ModifyOrange,
                        )
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(stringResource(R.string.trends_detail_courtyard_aqi))
                            Text("${pt.comparisonAqi.toString().toBengaliDigits(isBengali)}", fontWeight = FontWeight.Bold)
                        }
                        if (pt.comparisonHeatIndexC != null) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(stringResource(R.string.trends_detail_courtyard_hi))
                                Text("${pt.comparisonHeatIndexC.toString().toBengaliDigits(isBengali)}°C", fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                    HorizontalDivider()
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(stringResource(R.string.trends_detail_policy_tier), fontWeight = FontWeight.SemiBold)
                        Text(tierLabel, fontWeight = FontWeight.Bold, color = tierColor)
                    }
                    Text(
                        text = stringResource(R.string.trends_detail_policy_note),
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary,
                    )
                }
            },
            confirmButton = {
                TextButton(onClick = { selectedDetailPoint = null }) {
                    Text(stringResource(R.string.btn_close_ok))
                }
            },
        )
    }
}

/**
 * Policy v1.2 Four-Tier Classification:
 * 1. Safe / স্বাভাবিক: AQI <= 50 & Heat Index < 27°C
 * 2. Moderate / মাঝারি: AQI 51–100 (e.g. 95) or Heat Index 27–32°C
 * 3. Sensitive / সংবেদনশীল: AQI 101–150 (e.g. 126) or Heat Index 32–38°C
 * 4. Unhealthy / অস্বাস্থ্যকর: AQI > 150 (e.g. 155, 171) or Heat Index >= 38°C
 */
@Composable
fun getFourTierStatus(
    aqi: Int,
    heatIndexC: Double,
    isBengali: Boolean,
): Triple<String, Color, Color> {
    return when {
        aqi > 150 || heatIndexC >= 38.0 ->
            Triple(
                stringResource(R.string.trends_tier_unhealthy),
                DangerRed,
                DangerRedBackground,
            )
        aqi > 100 || heatIndexC >= 32.0 ->
            Triple(
                stringResource(R.string.trends_tier_sensitive),
                ModifyOrange,
                ModifyOrangeBackground,
            )
        aqi > 50 || heatIndexC >= 27.0 ->
            Triple(
                stringResource(R.string.trends_tier_moderate),
                CautionYellow,
                CautionYellowBackground,
            )
        else ->
            Triple(
                stringResource(R.string.trends_tier_safe),
                SafeGreen,
                SafeGreenBackground,
            )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TrendTableRow(
    item: TrendPoint,
    isBengali: Boolean,
    isComparisonActive: Boolean,
    onClick: () -> Unit,
) {
    val (statusLabel, statusColor, baseBgColor) = getFourTierStatus(item.aqi, item.heatIndexC, isBengali)
    val pmDisplay = resolveTrendPm25(item)
    val timeLabel = if (isBengali) item.timeLabelBn else item.timeLabelEn
    val hiLocalized = item.heatIndexC.toString().toBengaliDigits(isBengali)
    val aqiLocalized = item.aqi.toString().toBengaliDigits(isBengali)
    val pmLocalized = pmDisplay.value.roundToInt().toString().toBengaliDigits(isBengali)
    val pmDisplayText = if (pmDisplay.isEstimated) "~$pmLocalized" else pmLocalized
    val pmRowCd =
        stringResource(
            if (pmDisplay.isEstimated) {
                R.string.trends_row_pm25_estimated_cd
            } else {
                R.string.trends_row_pm25_measured_cd
            },
            pmLocalized,
        )
    val courtyardLabel = stringResource(R.string.trends_courtyard_short)
    val fieldLabel = stringResource(R.string.trends_field_short)
    val courtyardNoDataLabel = stringResource(R.string.trends_courtyard_no_data)
    val compAqiVal = item.comparisonAqi
    val compHiVal = item.comparisonHeatIndexC
    val hasComparisonPoint = isComparisonActive && (compAqiVal != null || compHiVal != null)
    val compCdSuffix =
        when {
            !isComparisonActive -> ""
            hasComparisonPoint -> {
                val cAqiStr = (compAqiVal ?: 0).toString().toBengaliDigits(isBengali)
                val cHiStr = (compHiVal ?: item.heatIndexC).toString().toBengaliDigits(isBengali)
                ", $courtyardLabel AQI $cAqiStr, $cHiStr°C"
            }
            else -> ", $courtyardNoDataLabel"
        }
    val rowAccessibilityDesc =
        stringResource(
            R.string.trends_row_accessibility_format,
            timeLabel,
            hiLocalized,
            aqiLocalized,
            statusLabel,
        ) + ", $pmRowCd$compCdSuffix"
    val rowClickLabel = stringResource(R.string.trends_row_click_label)
    val isLargeFont = LocalDensity.current.fontScale >= 1.4f

    val rowBgColor =
        if (item.isSchoolHours || item.isShaded) {
            if (item.aqi > 150 || item.heatIndexC >= 38.0) Color(0xFFFFEBEE) else Color(0xFFF0F7FF)
        } else {
            baseBgColor
        }

    val cardBorder =
        if (item.isSchoolHours || item.isShaded) {
            Modifier.border(1.dp, Color(0xFF90CAF9), RoundedCornerShape(8.dp))
        } else {
            Modifier
        }

    val statusIcon =
        when {
            item.aqi > 150 || item.heatIndexC >= 38.0 -> Icons.Filled.Cancel
            item.aqi > 100 || item.heatIndexC >= 32.0 -> Icons.Filled.Warning
            item.aqi > 50 || item.heatIndexC >= 27.0 -> Icons.Filled.HealthAndSafety
            else -> Icons.Filled.CheckCircle
        }

    Card(
        shape = RoundedCornerShape(8.dp),
        colors = CardDefaults.cardColors(containerColor = rowBgColor),
        modifier =
            Modifier
                .fillMaxWidth()
                .then(cardBorder)
                .clickable(onClickLabel = rowClickLabel, onClick = onClick)
                .semantics(mergeDescendants = true) {
                    contentDescription = rowAccessibilityDesc
                },
    ) {
        if (isLargeFont) {
            Column(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(vertical = 10.dp, horizontal = 12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = timeLabel,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Bold,
                        color = TextPrimary,
                    )
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            imageVector = statusIcon,
                            contentDescription = null,
                            tint = statusColor,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = statusLabel,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                            color = statusColor,
                        )
                    }
                }
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = "${stringResource(R.string.trends_col_heat_index)}: $hiLocalized°C",
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.SemiBold,
                        color = TextPrimary,
                    )
                    Text(
                        text = "AQI: $aqiLocalized",
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Bold,
                        color = statusColor,
                    )
                    val pmLabelPrefix =
                        stringResource(
                            if (pmDisplay.isEstimated) {
                                R.string.trends_detail_pm25_estimated
                            } else {
                                R.string.trends_detail_pm25_measured
                            },
                        )
                    Text(
                        text = "$pmLabelPrefix $pmDisplayText",
                        style = MaterialTheme.typography.bodySmall,
                        color = if (pmDisplay.isEstimated) ModifyOrange else TextSecondary,
                    )
                }
                if (isComparisonActive) {
                    HorizontalDivider(color = Color(0xFFE0E0E0))
                    if (hasComparisonPoint) {
                        val compHi = compHiVal ?: item.heatIndexC
                        val compAqi = compAqiVal ?: item.aqi
                        val (compTierLabel, compTierColor, _) = getFourTierStatus(compAqi, compHi, isBengali)
                        FlowRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(
                                text = courtyardLabel,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.Bold,
                                color = SafeGreen,
                            )
                            Text(
                                text = "${compHi.toString().toBengaliDigits(isBengali)}°C",
                                style = MaterialTheme.typography.bodySmall,
                                color = TextPrimary,
                            )
                            Text(
                                text = "AQI: ${compAqi.toString().toBengaliDigits(isBengali)}",
                                style = MaterialTheme.typography.bodySmall,
                                fontWeight = FontWeight.Bold,
                                color = compTierColor,
                            )
                            Text(
                                text = compTierLabel,
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = compTierColor,
                            )
                        }
                    } else {
                        Text(
                            text = courtyardNoDataLabel,
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary,
                        )
                    }
                }
            }
        } else {
            Column(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .padding(vertical = 10.dp, horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // Time Column (+ Field series badge when comparison is active)
                    Column(modifier = Modifier.weight(1.1f)) {
                        Text(
                            text = timeLabel,
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.Medium,
                            color = TextPrimary,
                        )
                        if (isComparisonActive) {
                            Text(
                                text = fieldLabel,
                                style = MaterialTheme.typography.labelSmall,
                                fontSize = 9.sp,
                                fontWeight = FontWeight.Bold,
                                color = ModifyOrange,
                            )
                        }
                    }

                    // Heat Index Column
                    Text(
                        text = "$hiLocalized°C",
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Bold,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.weight(1.1f),
                    )

                    // AQI Column
                    Text(
                        text = aqiLocalized,
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Bold,
                        color = statusColor,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.weight(0.8f),
                    )

                    // PM2.5 Column (Measured vs Estimated transparently labeled)
                    Column(
                        modifier = Modifier.weight(0.9f),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            text = pmDisplayText,
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = if (pmDisplay.isEstimated) FontWeight.Normal else FontWeight.SemiBold,
                            color = if (pmDisplay.isEstimated) ModifyOrange else TextSecondary,
                            textAlign = TextAlign.Center,
                        )
                        Text(
                            text =
                                stringResource(
                                    if (pmDisplay.isEstimated) {
                                        R.string.trends_pm25_estimated_short
                                    } else {
                                        R.string.trends_pm25_measured_short
                                    },
                                ),
                            style = MaterialTheme.typography.labelSmall,
                            fontSize = 9.sp,
                            color = if (pmDisplay.isEstimated) ModifyOrange else SafeGreen,
                            textAlign = TextAlign.Center,
                            maxLines = 1,
                        )
                    }

                    // Status Column (4 Tiers: Text + distinct Icon + WCAG color)
                    Row(
                        modifier = Modifier.weight(1.1f),
                        horizontalArrangement = Arrangement.End,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = statusIcon,
                            contentDescription = null,
                            tint = statusColor,
                            modifier = Modifier.size(13.dp),
                        )
                        Spacer(modifier = Modifier.width(3.dp))
                        Text(
                            text = statusLabel,
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Bold,
                            color = statusColor,
                            textAlign = TextAlign.End,
                            maxLines = 1,
                        )
                    }
                }
                if (isComparisonActive) {
                    HorizontalDivider(color = Color(0xFFE5E7EB))
                    if (hasComparisonPoint) {
                        val compHi = compHiVal ?: item.heatIndexC
                        val compAqi = compAqiVal ?: item.aqi
                        val (compTierLabel, compTierColor, _) = getFourTierStatus(compAqi, compHi, isBengali)
                        val compPmVal = item.comparisonPm25Ugm3 ?: (compAqi * 0.35).roundToInt().toDouble()
                        val compPmEst = item.comparisonPm25Ugm3 == null
                        val compPmLoc = compPmVal.roundToInt().toString().toBengaliDigits(isBengali)
                        val compStatusIcon =
                            when {
                                compAqi > 150 || compHi >= 38.0 -> Icons.Filled.Cancel
                                compAqi > 100 || compHi >= 32.0 -> Icons.Filled.Warning
                                compAqi > 50 || compHi >= 27.0 -> Icons.Filled.HealthAndSafety
                                else -> Icons.Filled.CheckCircle
                            }
                        Row(
                            modifier =
                                Modifier
                                    .fillMaxWidth()
                                    .background(Color(0xFFF6FBF7))
                                    .padding(vertical = 7.dp, horizontal = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = courtyardLabel,
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = SafeGreen,
                                modifier = Modifier.weight(1.1f),
                            )
                            Text(
                                text = "${compHi.toString().toBengaliDigits(isBengali)}°C",
                                style = MaterialTheme.typography.bodySmall,
                                fontWeight = FontWeight.SemiBold,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.weight(1.1f),
                            )
                            Text(
                                text = compAqi.toString().toBengaliDigits(isBengali),
                                style = MaterialTheme.typography.bodySmall,
                                fontWeight = FontWeight.Bold,
                                color = compTierColor,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.weight(0.8f),
                            )
                            Text(
                                text = if (compPmEst) "~$compPmLoc" else compPmLoc,
                                style = MaterialTheme.typography.bodySmall,
                                color = if (compPmEst) ModifyOrange else TextSecondary,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.weight(0.9f),
                            )
                            Row(
                                modifier = Modifier.weight(1.1f),
                                horizontalArrangement = Arrangement.End,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(
                                    imageVector = compStatusIcon,
                                    contentDescription = null,
                                    tint = compTierColor,
                                    modifier = Modifier.size(13.dp),
                                )
                                Spacer(modifier = Modifier.width(3.dp))
                                Text(
                                    text = compTierLabel,
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.Bold,
                                    color = compTierColor,
                                    textAlign = TextAlign.End,
                                    maxLines = 1,
                                )
                            }
                        }
                    } else {
                        Text(
                            text = courtyardNoDataLabel,
                            style = MaterialTheme.typography.labelSmall,
                            color = TextSecondary,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                        )
                    }
                }
            }
        }
    }
}

/**
 * Visual Compose Chart for Trends (Step 4.4 + P2-17 Dual Axis, Time Axis, Current Marker & In-Chart School Hours Legend)
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TrendChartView(
    trends: List<TrendPoint>,
    isBengali: Boolean,
    compareActive: Boolean,
    onPointClick: (TrendPoint) -> Unit,
) {
    if (trends.isEmpty()) {
        Box(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .height(240.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = stringResource(R.string.trends_empty_data),
                style = MaterialTheme.typography.bodyMedium,
                color = TextSecondary,
            )
        }
        return
    }

    val latestPoint = trends.last()
    val latestTimeLabel = if (isBengali) latestPoint.timeLabelBn else latestPoint.timeLabelEn
    val latestAqiStr = latestPoint.aqi.toString().toBengaliDigits(isBengali)
    val latestHiStr = latestPoint.heatIndexC.toString().toBengaliDigits(isBengali)

    val rawMaxAqi = trends.maxOf { maxOf(it.aqi, it.comparisonAqi ?: 0) }
    val maxAqi = maxOf(200, ((rawMaxAqi + 49) / 50) * 50)
    val midAqi = maxAqi / 2

    val rawMinHi = trends.minOf { it.heatIndexC }
    val rawMaxHi = trends.maxOf { it.heatIndexC }
    val minHi = if (rawMinHi < 20.0) 12.0 else 20.0
    val maxHi = if (rawMaxHi > 44.0) 52.0 else 44.0
    val midHi = (minHi + maxHi) / 2.0
    val hiSpan = (maxHi - minHi).coerceAtLeast(1.0)

    val firstTimeLabel = if (isBengali) trends.first().timeLabelBn else trends.first().timeLabelEn
    val midPoint = trends[trends.size / 2]
    val midTimeLabel = if (isBengali) midPoint.timeLabelBn else midPoint.timeLabelEn

    val maxAqiLabel = maxAqi.toString().toBengaliDigits(isBengali)
    val midAqiLabel = midAqi.toString().toBengaliDigits(isBengali)
    val minAqiLabel = "0".toBengaliDigits(isBengali)

    val maxHiLabel = "${maxHi.roundToInt().toString().toBengaliDigits(isBengali)}°"
    val midHiLabel = "${midHi.roundToInt().toString().toBengaliDigits(isBengali)}°"
    val minHiLabel = "${minHi.roundToInt().toString().toBengaliDigits(isBengali)}°"

    Card(
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = Color.White),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
        modifier =
            Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 320.dp)
                .padding(vertical = 4.dp),
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(12.dp),
        ) {
            // Current Time & Current Value Header Pill
            Surface(
                color = Color(0xFFF3F6FA),
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text =
                        stringResource(
                            R.string.trends_current_point_format,
                            latestTimeLabel,
                            latestAqiStr,
                            latestHiStr,
                        ),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Bold,
                    color = TextPrimary,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                )
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Chart Legend + In-Chart School Hours Shading Explanation
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(modifier = Modifier.size(8.dp).background(ModifyOrange, CircleShape))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(stringResource(R.string.trends_legend_field_aqi), style = MaterialTheme.typography.labelSmall)
                }

                if (compareActive) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(modifier = Modifier.size(8.dp).background(SafeGreen, CircleShape))
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(stringResource(R.string.trends_legend_courtyard_aqi), style = MaterialTheme.typography.labelSmall)
                    }
                }

                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(modifier = Modifier.size(8.dp).background(Color(0xFF1976D2), CircleShape))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(stringResource(R.string.trends_legend_heat_index), style = MaterialTheme.typography.labelSmall)
                }

                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier =
                            Modifier
                                .size(10.dp)
                                .background(Color(0x331976D2), RoundedCornerShape(2.dp))
                                .border(1.dp, Color(0xFF90CAF9), RoundedCornerShape(2.dp)),
                    )
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(
                        text = stringResource(R.string.trends_chart_school_hours_label),
                        style = MaterialTheme.typography.labelSmall,
                        color = Color(0xFF1565C0),
                    )
                }
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Axis Headers (Left: AQI, Right: Heat °C)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.trends_axis_aqi),
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Bold,
                    color = ModifyOrange,
                )
                Text(
                    text = stringResource(R.string.trends_axis_heat_index),
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Bold,
                    color = Color(0xFF1976D2),
                )
            }

            Spacer(modifier = Modifier.height(4.dp))

            // Dual Value Axes + Plot Canvas
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Top,
            ) {
                // Left Value Axis (AQI Scale)
                Column(
                    modifier =
                        Modifier
                            .widthIn(min = 34.dp)
                            .height(170.dp),
                    verticalArrangement = Arrangement.SpaceBetween,
                    horizontalAlignment = Alignment.End,
                ) {
                    Text(
                        text = maxAqiLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = ModifyOrange,
                        maxLines = 1,
                        softWrap = false,
                    )
                    Text(
                        text = midAqiLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = ModifyOrange,
                        maxLines = 1,
                        softWrap = false,
                    )
                    Text(
                        text = minAqiLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = ModifyOrange,
                        maxLines = 1,
                        softWrap = false,
                    )
                }

                Spacer(modifier = Modifier.width(6.dp))

                // Center Plot Area
                Column(modifier = Modifier.weight(1f)) {
                    Canvas(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .height(170.dp)
                                .pointerInput(trends) {
                                    detectTapGestures { offset ->
                                        val count = trends.size
                                        if (count > 0 && size.width > 0) {
                                            val index =
                                                if (count == 1) {
                                                    0
                                                } else {
                                                    val step = size.width.toFloat() / (count - 1)
                                                    (offset.x / step).roundToInt().coerceIn(0, count - 1)
                                                }
                                            onPointClick(trends[index])
                                        }
                                    }
                                },
                    ) {
                        val w = size.width
                        val h = size.height
                        val n = trends.size
                        val maxAqiF = maxAqi.toFloat()
                        val minHiF = minHi.toFloat()
                        val hiSpanF = hiSpan.toFloat()
                        val stepX = if (n > 1) w / (n - 1) else 0f

                        // Horizontal dashed gridlines (top, middle, bottom)
                        val gridDash = PathEffect.dashPathEffect(floatArrayOf(6f, 6f), 0f)
                        listOf(0f, h * 0.5f, h).forEach { yPos ->
                            drawLine(
                                color = Color(0xFFE0E0E0),
                                start = Offset(0f, yPos),
                                end = Offset(w, yPos),
                                strokeWidth = 1.dp.toPx(),
                                pathEffect = gridDash,
                            )
                        }

                        if (n < 2) {
                            val pt = trends.first()
                            val x = w * 0.5f
                            val aqiY = h - (pt.aqi / maxAqiF).coerceIn(0f, 1f) * h
                            val hiY = h - ((pt.heatIndexC.toFloat() - minHiF) / hiSpanF).coerceIn(0f, 1f) * h
                            if (pt.isSchoolHours || pt.isShaded) {
                                drawRect(color = Color(0x221976D2), topLeft = Offset(0f, 0f), size = Size(w, h))
                            }
                            drawCircle(color = ModifyOrange, radius = 6.dp.toPx(), center = Offset(x, aqiY))
                            drawCircle(color = Color.White, radius = 3.dp.toPx(), center = Offset(x, aqiY))
                            drawCircle(color = Color(0xFF1976D2), radius = 5.dp.toPx(), center = Offset(x, hiY))
                            return@Canvas
                        }

                        // Draw School Hours shaded regions (08:00 - 16:00)
                        trends.forEachIndexed { i, pt ->
                            if (pt.isSchoolHours || pt.isShaded) {
                                val xStart = (i * stepX - stepX / 2).coerceAtLeast(0f)
                                val barW = stepX.coerceAtMost(w - xStart)
                                drawRect(
                                    color = Color(0x221976D2),
                                    topLeft = Offset(xStart, 0f),
                                    size = Size(barW, h),
                                )
                            }
                        }

                        // Vertical Current Time Marker at latest point
                        val currentX = (n - 1) * stepX
                        drawLine(
                            color = TextSecondary.copy(alpha = 0.5f),
                            start = Offset(currentX, 0f),
                            end = Offset(currentX, h),
                            strokeWidth = 1.2.dp.toPx(),
                            pathEffect = gridDash,
                        )

                        // Paths for AQI (left scale) and Heat Index (right scale)
                        val aqiPath = Path()
                        val hiPath = Path()
                        val compAqiPath = Path()

                        trends.forEachIndexed { i, pt ->
                            val x = i * stepX
                            val aqiY = h - (pt.aqi / maxAqiF).coerceIn(0f, 1f) * h
                            val hiY = h - ((pt.heatIndexC.toFloat() - minHiF) / hiSpanF).coerceIn(0f, 1f) * h

                            if (i == 0) {
                                aqiPath.moveTo(x, aqiY)
                                hiPath.moveTo(x, hiY)
                            } else {
                                aqiPath.lineTo(x, aqiY)
                                hiPath.lineTo(x, hiY)
                            }

                            if (compareActive && pt.comparisonAqi != null) {
                                val compY = h - (pt.comparisonAqi / maxAqiF).coerceIn(0f, 1f) * h
                                if (i == 0) compAqiPath.moveTo(x, compY) else compAqiPath.lineTo(x, compY)
                            }
                        }

                        // Draw curves
                        drawPath(aqiPath, color = ModifyOrange, style = Stroke(width = 3.dp.toPx()))
                        drawPath(hiPath, color = Color(0xFF1976D2), style = Stroke(width = 2.2.dp.toPx()))
                        if (compareActive) {
                            drawPath(
                                compAqiPath,
                                color = SafeGreen,
                                style =
                                    Stroke(
                                        width = 2.5.dp.toPx(),
                                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 10f), 0f),
                                    ),
                            )
                        }

                        // Draw points on both curves
                        trends.forEachIndexed { i, pt ->
                            val x = i * stepX
                            val aqiY = h - (pt.aqi / maxAqiF).coerceIn(0f, 1f) * h
                            val hiY = h - ((pt.heatIndexC.toFloat() - minHiF) / hiSpanF).coerceIn(0f, 1f) * h
                            drawCircle(color = ModifyOrange, radius = 3.dp.toPx(), center = Offset(x, aqiY))
                            drawCircle(color = Color(0xFF1976D2), radius = 2.2.dp.toPx(), center = Offset(x, hiY))
                        }

                        // Highlight latest (Current Time & Current Value) markers
                        val latestAqiY = h - (latestPoint.aqi / maxAqiF).coerceIn(0f, 1f) * h
                        val latestHiY = h - ((latestPoint.heatIndexC.toFloat() - minHiF) / hiSpanF).coerceIn(0f, 1f) * h
                        drawCircle(color = ModifyOrange, radius = 6.dp.toPx(), center = Offset(currentX, latestAqiY))
                        drawCircle(color = Color.White, radius = 2.5.dp.toPx(), center = Offset(currentX, latestAqiY))
                        drawCircle(color = Color(0xFF1976D2), radius = 5.5.dp.toPx(), center = Offset(currentX, latestHiY))
                        drawCircle(color = Color.White, radius = 2.2.dp.toPx(), center = Offset(currentX, latestHiY))
                    }

                    Spacer(modifier = Modifier.height(6.dp))

                    // Time Axis (X-Axis Ticks)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = firstTimeLabel,
                            style = MaterialTheme.typography.labelSmall,
                            color = TextSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (trends.size >= 3) {
                            Text(
                                text = midTimeLabel,
                                style = MaterialTheme.typography.labelSmall,
                                color = TextSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Text(
                            text = latestTimeLabel,
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Bold,
                            color = TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                Spacer(modifier = Modifier.width(6.dp))

                // Right Value Axis (Heat Index Scale °C)
                Column(
                    modifier =
                        Modifier
                            .widthIn(min = 34.dp)
                            .height(170.dp),
                    verticalArrangement = Arrangement.SpaceBetween,
                    horizontalAlignment = Alignment.Start,
                ) {
                    Text(
                        text = maxHiLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = Color(0xFF1976D2),
                        maxLines = 1,
                        softWrap = false,
                    )
                    Text(
                        text = midHiLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = Color(0xFF1976D2),
                        maxLines = 1,
                        softWrap = false,
                    )
                    Text(
                        text = minHiLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = Color(0xFF1976D2),
                        maxLines = 1,
                        softWrap = false,
                    )
                }
            }

            Spacer(modifier = Modifier.height(4.dp))

            // Time Axis Title + Tap Hint
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.Center,
            ) {
                Text(
                    text =
                        "${stringResource(R.string.trends_axis_time)} • ${
                            stringResource(R.string.trends_chart_tap_hint)
                        }",
                    style = MaterialTheme.typography.labelSmall,
                    color = TextSecondary,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

@Composable
fun TrendsSkeleton() {
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
    ) {
        repeat(5) {
            Card(
                shape = RoundedCornerShape(8.dp),
                colors = CardDefaults.cardColors(containerColor = Color(0xFFEEEEEE)),
                modifier = Modifier.fillMaxWidth().height(44.dp),
            ) {}
        }
    }
}
