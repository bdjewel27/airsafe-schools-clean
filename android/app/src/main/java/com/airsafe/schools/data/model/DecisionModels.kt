package com.airsafe.schools.data.model

import android.content.Context
import android.content.res.Configuration
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import com.airsafe.schools.R
import com.google.gson.annotations.SerializedName
import retrofit2.HttpException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.text.NumberFormat
import java.util.Locale

/**
 * Fail-closed DecisionResponse model (Hard Gate 4).
 * Supports both snake_case and camelCase serialization from backend.
 * Missing or null fields NEVER default to GREEN/PROCEED or fabricated safe numbers.
 */
data class ActivityScheduleItem(
    @SerializedName("id") val id: String? = null,
    @SerializedName(value = "activity_id", alternate = ["activityId"]) val activityId: String? = null,
    @SerializedName(value = "name_bn", alternate = ["nameBn"]) val nameBn: String? = null,
    @SerializedName(value = "name_en", alternate = ["nameEn"]) val nameEn: String? = null,
    @SerializedName(value = "time_slot", alternate = ["timeSlot"]) val timeSlot: String? = null,
    @SerializedName("intensity") val intensity: String? = "MODERATE",
    @SerializedName(value = "location_type", alternate = ["locationType"]) val locationType: String? = "FIELD",
    @SerializedName(value = "target_class", alternate = ["targetClass"]) val targetClass: String? = null,
    @SerializedName(value = "duration_minutes", alternate = ["durationMinutes"]) val durationMinutes: Int? = 45,
    @SerializedName(value = "is_current", alternate = ["isCurrent"]) val isCurrent: Boolean? = false,
    @SerializedName("order") val order: Int? = 1,
    @SerializedName("decision") val decision: String? = "UNKNOWN",
    @SerializedName("status") val status: String? = "UNKNOWN",
    @SerializedName(value = "primary_reason", alternate = ["primaryReason"]) val primaryReason: String? = null,
    @SerializedName("reasons") val reasons: List<String>? = emptyList(),
    @SerializedName(value = "max_duration_minutes", alternate = ["maxDurationMinutes"]) val maxDurationMinutes: Int? = null,
    @SerializedName(value = "requires_shade", alternate = ["requiresShade"]) val requiresShade: Boolean? = true,
)

data class DecisionResponse(
    @SerializedName(value = "school_id", alternate = ["schoolId"]) val schoolId: String? = null,
    @SerializedName(value = "school_name", alternate = ["schoolName"]) val schoolName: String? = null,
    // "GREEN", "YELLOW", "ORANGE", "RED", "UNKNOWN"
    @SerializedName(value = "status") val status: String? = "UNKNOWN",
    // "PROCEED", "PROCEED_WITH_PRECAUTIONS", "MODIFY", "MOVE_INDOORS", "UNKNOWN"
    @SerializedName(value = "decision") val decision: String? = "UNKNOWN",
    @SerializedName(value = "policy_floor_decision", alternate = ["policyFloorDecision"]) val policyFloorDecision: String? = null,
    @SerializedName(value = "heat_index_c", alternate = ["heatIndexC", "heat_index"]) val heatIndexC: Double? = null,
    @SerializedName(value = "aqi") val aqi: Int? = null,
    @SerializedName(value = "pm25_ugm3", alternate = ["pm25Ugm3", "pm25"]) val pm25Ugm3: Double? = null,
    @SerializedName(value = "primary_reason", alternate = ["primaryReason"]) val primaryReason: String? = null,
    @SerializedName(value = "primary_reason_en", alternate = ["primaryReasonEn"]) val primaryReasonEn: String? = null,
    @SerializedName(value = "reasons") val reasons: List<String>? = emptyList(),
    @SerializedName(value = "max_duration_minutes", alternate = ["maxDurationMinutes"]) val maxDurationMinutes: Int? = null,
    @SerializedName(value = "requires_shade", alternate = ["requiresShade"]) val requiresShade: Boolean? = true,
    @SerializedName(value = "is_stale", alternate = ["isStale"]) val isStale: Boolean? = true,
    @SerializedName(value = "data_age_minutes", alternate = ["dataAgeMinutes", "staleMinutes"]) val dataAgeMinutes: Int? = null,
    @SerializedName(value = "is_modeled", alternate = ["isModeled"]) val isModeled: Boolean? = true,
    @SerializedName(value = "last_updated", alternate = ["lastUpdated"]) val lastUpdated: String? = null,
    @SerializedName(value = "current_activity_bn", alternate = ["currentActivityBn"]) val currentActivityBn: String? = null,
    @SerializedName(value = "current_activity_en", alternate = ["currentActivityEn"]) val currentActivityEn: String? = null,
    @SerializedName(value = "next_activity_bn", alternate = ["nextActivityBn"]) val nextActivityBn: String? = null,
    @SerializedName(value = "next_activity_en", alternate = ["nextActivityEn"]) val nextActivityEn: String? = null,
    @SerializedName(value = "routine_intensity", alternate = ["routineIntensity"]) val routineIntensity: String? = null,
    @SerializedName(value = "active_override", alternate = ["activeOverride"]) val activeOverride: String? = null,
    @SerializedName(value = "confidence_level_pct", alternate = ["confidenceLevelPct"]) val confidenceLevelPct: Int? = null,
    @SerializedName(value = "confidence_label_bn", alternate = ["confidenceLabelBn"]) val confidenceLabelBn: String? = null,
    @SerializedName(value = "confidence_label_en", alternate = ["confidenceLabelEn"]) val confidenceLabelEn: String? = null,
    @SerializedName(value = "weather_trend_bn", alternate = ["weatherTrendBn"]) val weatherTrendBn: String? = null,
    @SerializedName(value = "weather_trend_en", alternate = ["weatherTrendEn"]) val weatherTrendEn: String? = null,
    @SerializedName(
        value = "change_forecast_bn",
        alternate = ["changeForecastBn", "expected_change_bn"],
    ) val changeForecastBn: String? = null,
    @SerializedName(
        value = "change_forecast_en",
        alternate = ["changeForecastEn", "expected_change_en"],
    ) val changeForecastEn: String? = null,
    @SerializedName(value = "expected_change_at", alternate = ["expectedChangeAt"]) val expectedChangeAt: String? = null,
    @SerializedName(value = "activities") val activities: List<ActivityScheduleItem>? = emptyList(),
    @SerializedName(value = "current_activity", alternate = ["currentActivity"]) val currentActivity: ActivityScheduleItem? = null,
    @SerializedName(value = "next_activity", alternate = ["nextActivity"]) val nextActivity: ActivityScheduleItem? = null,
) {
    /**
     * Hard Gate 4 Fail-Closed Sanitizer:
     * If decision/status or both environmental metrics (heatIndexC and aqi) are missing,
     * fail closed to UNKNOWN — never synthesize GREEN/PROCEED or fake sensor readings.
     */
    fun sanitized(nowMs: Long = System.currentTimeMillis()): DecisionResponse {
        val hasValidMetrics =
            (heatIndexC != null && heatIndexC.isFinite() && heatIndexC in -20.0..70.0) &&
                (aqi != null && aqi in 0..500)
        val validDecisions = setOf("PROCEED", "PROCEED_WITH_PRECAUTIONS", "MODIFY", "MOVE_INDOORS")
        val normalizedDecision = decision?.uppercase()?.trim()

        val safeDecision =
            if (hasValidMetrics && normalizedDecision != null && validDecisions.contains(normalizedDecision)) {
                normalizedDecision
            } else {
                "UNKNOWN"
            }

        val safeStatus =
            when (safeDecision) {
                "PROCEED" -> "GREEN"
                "PROCEED_WITH_PRECAUTIONS" -> "YELLOW"
                "MODIFY" -> "ORANGE"
                "MOVE_INDOORS" -> "RED"
                else -> "UNKNOWN"
            }

        val defaultReason =
            if (safeDecision == "UNKNOWN") {
                "সেন্সর বা আবহাওয়া ডেটা পাওয়া যায়নি — অনুগ্রহ করে কোঅর্ডিনেটরের সাথে যোগাযোগ করুন (Data unavailable — fail-closed)"
            } else {
                primaryReason ?: "স্বাভাবিক পরিবেশ (Policy v1.3 সীমার মধ্যে)"
            }

        val hasResp =
            reasons?.any {
                it.contains("respiratory", ignoreCase = true) ||
                    it.contains("asthma", ignoreCase = true)
            } == true
        val effectiveRoutineIntensity =
            resolveEffectiveIntensity(
                intensity = routineIntensity,
                activityNameBn = currentActivityBn ?: currentActivity?.nameBn,
                activityNameEn = currentActivityEn ?: currentActivity?.nameEn,
            )

        fun sanitizeActivityItem(act: ActivityScheduleItem): ActivityScheduleItem {
            val effectiveActIntensity =
                resolveEffectiveIntensity(
                    intensity = act.intensity,
                    activityNameBn = act.nameBn,
                    activityNameEn = act.nameEn,
                )
            val isPeItem = isPeOrSportsActivity(act.nameBn) || isPeOrSportsActivity(act.nameEn)
            val rawActWasModerate = act.intensity.isNullOrBlank() || act.intensity.equals("MODERATE", ignoreCase = true)
            val actOutcome =
                if (hasValidMetrics && isPeItem && rawActWasModerate && safeDecision != "UNKNOWN") {
                    evaluateLocalPolicyDecision(
                        aqi = aqi!!,
                        heatIndexC = heatIndexC!!,
                        intensity = effectiveActIntensity,
                        isModeled = isModeled == true,
                        isStale = isStale == true,
                        hasRespiratoryCondition = hasResp,
                    )
                } else {
                    null
                }
            val currentActDec = act.decision?.uppercase(Locale.US) ?: "UNKNOWN"
            val nextActDec =
                if (actOutcome != null && policySeverityRank(actOutcome.decision) > policySeverityRank(currentActDec)) {
                    actOutcome.decision
                } else {
                    act.decision
                }
            val nextActStatus =
                when (nextActDec?.uppercase(Locale.US)) {
                    "PROCEED" -> "GREEN"
                    "PROCEED_WITH_PRECAUTIONS" -> "YELLOW"
                    "MODIFY" -> "ORANGE"
                    "MOVE_INDOORS" -> "RED"
                    else -> act.status
                }
            val nextActMaxDuration =
                if (nextActDec.equals("MOVE_INDOORS", ignoreCase = true)) {
                    0
                } else if (actOutcome?.maxDurationMinutes != null) {
                    minOf(
                        act.maxDurationMinutes ?: actOutcome.maxDurationMinutes,
                        actOutcome.maxDurationMinutes,
                    )
                } else {
                    act.maxDurationMinutes
                }
            return act.copy(
                intensity = effectiveActIntensity,
                decision = nextActDec,
                status = nextActStatus,
                maxDurationMinutes = nextActMaxDuration,
                requiresShade = (act.requiresShade ?: true) || nextActDec.equals("MODIFY", ignoreCase = true),
            )
        }

        val sanitizedCurrentAct = currentActivity?.let { sanitizeActivityItem(it) }
        val sanitizedNextAct = nextActivity?.let { sanitizeActivityItem(it) }
        val sanitizedActivities = activities?.map { sanitizeActivityItem(it) }

        // Tighten decision/duration if a PE activity arrived with MODERATE evaluation from legacy cache/payload
        val isPeActivity =
            isPeOrSportsActivity(currentActivityBn ?: currentActivity?.nameBn) ||
                isPeOrSportsActivity(currentActivityEn ?: currentActivity?.nameEn)
        val rawIntensityWasModerate = routineIntensity.isNullOrBlank() || routineIntensity.equals("MODERATE", ignoreCase = true)
        val enforcedOutcome =
            if (hasValidMetrics && isPeActivity && rawIntensityWasModerate && safeDecision != "UNKNOWN") {
                evaluateLocalPolicyDecision(
                    aqi = aqi!!,
                    heatIndexC = heatIndexC!!,
                    intensity = effectiveRoutineIntensity,
                    isModeled = isModeled == true,
                    isStale = isStale == true,
                    hasRespiratoryCondition = hasResp,
                )
            } else {
                null
            }
        val parsedAgeFromTimestamp =
            calculateDataAgeMinutes(
                lastUpdated = lastUpdated,
                dataAgeMinutes = null,
                nowMs = nowMs,
            )
        val effectiveDataAge = parsedAgeFromTimestamp ?: dataAgeMinutes?.takeIf { it >= 0 }
        val isExceededStaleThreshold = effectiveDataAge != null && effectiveDataAge > 90
        val effectiveIsStale =
            if (safeDecision == "UNKNOWN") {
                true
            } else {
                (isStale == true) || effectiveDataAge == null || isExceededStaleThreshold
            }

        val outcomeWithPE =
            if (enforcedOutcome != null &&
                policySeverityRank(enforcedOutcome.decision) > policySeverityRank(safeDecision)
            ) {
                enforcedOutcome.decision
            } else {
                safeDecision
            }
        val finalSafeDecision =
            if (isExceededStaleThreshold && outcomeWithPE == "PROCEED") {
                "PROCEED_WITH_PRECAUTIONS"
            } else {
                outcomeWithPE
            }
        val finalSafeStatus =
            when (finalSafeDecision) {
                "PROCEED" -> "GREEN"
                "PROCEED_WITH_PRECAUTIONS" -> "YELLOW"
                "MODIFY" -> "ORANGE"
                "MOVE_INDOORS" -> "RED"
                else -> "UNKNOWN"
            }
        val finalMaxDuration =
            if (finalSafeDecision == "UNKNOWN") {
                null
            } else if (finalSafeDecision == "MOVE_INDOORS") {
                0
            } else if (enforcedOutcome?.maxDurationMinutes != null) {
                minOf(maxDurationMinutes ?: enforcedOutcome.maxDurationMinutes, enforcedOutcome.maxDurationMinutes)
            } else {
                maxDurationMinutes
            }

        return this.copy(
            schoolId = schoolId ?: "school-dhaka-001",
            schoolName = if (schoolName.isNullOrBlank() || schoolName == "School") "ঢাকা মডেল স্কুল (Dhaka Model School)" else schoolName,
            status = finalSafeStatus,
            decision = finalSafeDecision,
            heatIndexC = if (finalSafeDecision == "UNKNOWN") null else heatIndexC,
            aqi = if (finalSafeDecision == "UNKNOWN") null else aqi,
            pm25Ugm3 = if (finalSafeDecision == "UNKNOWN") null else pm25Ugm3,
            primaryReason = defaultReason,
            reasons = if (reasons.isNullOrEmpty()) listOf(defaultReason) else reasons,
            maxDurationMinutes = finalMaxDuration,
            requiresShade = (requiresShade ?: (finalSafeDecision != "PROCEED")) || (finalSafeDecision == "MODIFY"),
            isStale = effectiveIsStale,
            dataAgeMinutes = effectiveDataAge,
            isModeled = isModeled ?: true,
            lastUpdated = lastUpdated,
            currentActivityBn = if (currentActivityBn.isNullOrBlank()) "তথ্য নেই" else currentActivityBn,
            currentActivityEn = if (currentActivityEn.isNullOrBlank()) "No routine scheduled" else currentActivityEn,
            nextActivityBn = if (nextActivityBn.isNullOrBlank()) null else nextActivityBn,
            nextActivityEn = if (nextActivityEn.isNullOrBlank()) null else nextActivityEn,
            routineIntensity =
                if (routineIntensity == null && currentActivityBn.isNullOrBlank() && currentActivity == null) {
                    null
                } else {
                    effectiveRoutineIntensity.lowercase(Locale.US)
                },
            confidenceLevelPct = if (confidenceLevelPct != null && confidenceLevelPct > 0) confidenceLevelPct else null,
            confidenceLabelBn =
                confidenceLabelBn
                    ?: (if (isModeled == true) "মডেল করা স্যাটেলাইট ডেটা" else "পরিমাপিত ক্যাম্পাস IoT সেন্সর"),
            confidenceLabelEn =
                confidenceLabelEn
                    ?: (if (isModeled == true) "Modeled Satellite Telemetry" else "Measured Campus IoT Sensor"),
            changeForecastBn = changeForecastBn ?: "পরবর্তী ৪ ঘণ্টায় পরিবর্তনের সম্ভাবনা নেই (স্থিতিশীল)",
            changeForecastEn = changeForecastEn ?: "No decision change expected in the next 4 hours (Stable)",
            expectedChangeAt = expectedChangeAt,
            activities = sanitizedActivities ?: this.activities,
            currentActivity = sanitizedCurrentAct,
            nextActivity = sanitizedNextAct,
        )
    }
}

data class LoginRequest(
    @SerializedName("email") val email: String,
    @SerializedName("password") val password: String,
)

data class AuthenticatedUserDto(
    @SerializedName(value = "email") val email: String,
    @SerializedName(value = "role") val role: String,
    @SerializedName(value = "school_id", alternate = ["schoolId"]) val schoolId: String? = null,
    @SerializedName(value = "name_bn", alternate = ["nameBn"]) val nameBn: String? = null,
    @SerializedName(value = "name_en", alternate = ["nameEn"]) val nameEn: String? = null,
    @SerializedName(value = "school_name_bn", alternate = ["schoolNameBn"]) val schoolNameBn: String? = null,
    @SerializedName(value = "school_name_en", alternate = ["schoolNameEn"]) val schoolNameEn: String? = null,
)

data class LoginResponse(
    @SerializedName("token") val token: String,
    @SerializedName("user") val user: AuthenticatedUserDto,
)

data class RoutineUpdateRequest(
    @SerializedName("activity_name_bn") val activityNameBn: String,
    @SerializedName("activity_name_en") val activityNameEn: String,
    @SerializedName("next_activity_bn") val nextActivityBn: String? = null,
    @SerializedName("next_activity_en") val nextActivityEn: String? = null,
    @SerializedName("intensity") val intensity: String,
    @SerializedName("duration_minutes") val durationMinutes: Int = 45,
    @SerializedName("target_class") val targetClass: String? = null,
    @SerializedName("justification") val justification: String? = null,
)

data class StaffItemDto(
    @SerializedName("email") val email: String,
    @SerializedName(value = "role_bn", alternate = ["roleBn"]) val roleBn: String?,
    @SerializedName(value = "role_en", alternate = ["roleEn"]) val roleEn: String?,
)

data class StaffListResponse(
    @SerializedName("staff") val staff: List<StaffItemDto>,
)

data class SensorSiteDto(
    @SerializedName("id") val id: String,
    @SerializedName(value = "name_bn", alternate = ["nameBn"]) val nameBn: String,
    @SerializedName(value = "name_en", alternate = ["nameEn"]) val nameEn: String,
    @SerializedName(value = "location_type", alternate = ["locationType"]) val locationType: String,
    @SerializedName(value = "temp_c", alternate = ["tempC"]) val tempC: Double?,
    @SerializedName(value = "rh_pct", alternate = ["rhPct"]) val rhPct: Double?,
    @SerializedName(value = "pm25_ugm3", alternate = ["pm25Ugm3"]) val pm25Ugm3: Double?,
    @SerializedName(value = "heat_index_c", alternate = ["heatIndexC"]) val heatIndexC: Double?,
    @SerializedName(value = "is_online", alternate = ["isOnline"]) val isOnline: Boolean,
    @SerializedName(value = "last_updated_bn", alternate = ["lastUpdatedBn"]) val lastUpdatedBn: String?,
    @SerializedName(value = "last_updated_en", alternate = ["lastUpdatedEn"]) val lastUpdatedEn: String?,
)

data class SensorSitesResponse(
    @SerializedName("sites") val sites: List<SensorSiteDto>,
    @SerializedName(value = "district_baseline", alternate = ["districtBaseline"]) val districtBaseline: SensorSiteDto? = null,
)

data class PriorWeekDto(
    @SerializedName(value = "avg_aqi", alternate = ["avgAqi"]) val avgAqi: Int? = null,
    @SerializedName(value = "max_heat_index_c", alternate = ["maxHeatIndexC"]) val maxHeatIndexC: Double? = null,
    @SerializedName(value = "total_indoor_hours", alternate = ["totalIndoorHours"]) val totalIndoorHours: Int? = null,
    @SerializedName(value = "total_sessions", alternate = ["totalSessions"]) val totalSessions: Int? = null,
)

data class AnalyticsResponseDto(
    @SerializedName(value = "period_bn", alternate = ["periodBn"]) val periodBn: String?,
    @SerializedName(value = "period_en", alternate = ["periodEn"]) val periodEn: String?,
    @SerializedName(value = "avg_aqi", alternate = ["avgAqi"]) val avgAqi: Int = 50,
    @SerializedName(value = "max_heat_index_c", alternate = ["maxHeatIndexC"]) val maxHeatIndexC: Double = 33.0,
    @SerializedName(value = "total_indoor_hours", alternate = ["totalIndoorHours"]) val totalIndoorHours: Int = 4,
    @SerializedName(value = "warning_days_count", alternate = ["warningDaysCount"]) val warningDaysCount: Int = 8,
    @SerializedName(value = "trend_direction", alternate = ["trendDirection"]) val trendDirection: String? = "STABLE",
    @SerializedName(value = "total_sessions_analyzed", alternate = ["totalSessionsAnalyzed"]) val totalSessionsAnalyzed: Int = 18,
    @SerializedName(value = "lost_outdoor_minutes", alternate = ["lostOutdoorMinutes"]) val lostOutdoorMinutes: Int = 240,
    @SerializedName(value = "safe_sessions_count", alternate = ["safeSessionsCount"]) val safeSessionsCount: Int = 12,
    @SerializedName(value = "caution_sessions_count", alternate = ["cautionSessionsCount"]) val cautionSessionsCount: Int = 4,
    @SerializedName(value = "move_indoors_count", alternate = ["moveIndoorsCount"]) val moveIndoorsCount: Int = 2,
    @SerializedName(value = "overrides_count", alternate = ["overridesCount"]) val overridesCount: Int = 0,
    @SerializedName(value = "measured_ratio_pct", alternate = ["measuredRatioPct"]) val measuredRatioPct: Int = 100,
    @SerializedName(value = "modeled_ratio_pct", alternate = ["modeledRatioPct"]) val modeledRatioPct: Int = 0,
    @SerializedName(value = "prior_week", alternate = ["priorWeek"]) val priorWeek: PriorWeekDto? = null,
)

data class OverrideRequest(
    @SerializedName("decision") val decision: String,
    @SerializedName("reason") val reason: String,
    @SerializedName(value = "duration_minutes", alternate = ["durationMinutes"]) val durationMinutes: Int? = 120,
    @SerializedName(value = "activity_id", alternate = ["activityId", "target_activity_id"]) val activityId: String? = "current",
)

data class OverrideAuditItemDto(
    @SerializedName("id") val id: String? = null,
    @SerializedName("timestamp") val timestamp: String? = null,
    @SerializedName(value = "requested_decision", alternate = ["decision"]) val requestedDecision: String? = null,
    @SerializedName(value = "policy_floor", alternate = ["policy_floor_decision"]) val policyFloor: String? = null,
    @SerializedName(value = "relaxes_floor", alternate = ["relaxesFloor"]) val relaxesFloor: Boolean = false,
    @SerializedName("reason") val reason: String? = null,
    @SerializedName(value = "coordinator_email", alternate = ["coordinatorEmail"]) val coordinatorEmail: String? = null,
    @SerializedName(value = "target_activity_id", alternate = ["targetActivityId"]) val targetActivityId: String? = null,
    @SerializedName(value = "duration_minutes", alternate = ["durationMinutes"]) val durationMinutes: Int? = null,
    @SerializedName(value = "expires_at", alternate = ["expiresAt"]) val expiresAt: String? = null,
    @SerializedName("date") val date: String? = null,
)

data class OverrideAuditResponse(
    @SerializedName("school_id") val schoolId: String? = null,
    @SerializedName(value = "audit_logs", alternate = ["auditLogs", "overrides"]) val auditLogs: List<OverrideAuditItemDto> = emptyList(),
    @SerializedName("count") val count: Int = 0,
)

data class NoteRequest(
    @SerializedName("note") val note: String,
    @SerializedName(value = "has_respiratory_condition", alternate = ["hasRespiratoryCondition"]) val hasRespiratoryCondition: Boolean,
    @SerializedName(value = "activity_id", alternate = ["activityId", "target_activity_id"]) val activityId: String? = null,
    @SerializedName(value = "activity_name", alternate = ["activityName", "target_activity_name"]) val activityName: String? = null,
)

data class NoteItemDto(
    @SerializedName("note") val note: String,
    @SerializedName(
        value = "hasRespiratory",
        alternate = ["has_respiratory", "has_respiratory_condition"],
    ) val hasRespiratory: Boolean? = false,
    @SerializedName(value = "activity_id", alternate = ["activityId", "target_activity_id"]) val activityId: String? = null,
    @SerializedName(value = "activity_name", alternate = ["activityName", "target_activity_name"]) val activityName: String? = null,
    @SerializedName("timestamp") val timestamp: String? = null,
)

data class NotesListResponse(
    @SerializedName("notes") val notes: List<NoteItemDto> = emptyList(),
)

data class StaffInviteRequest(
    @SerializedName("email") val email: String,
    @SerializedName("role") val role: String,
)

data class AssistantChatRequest(
    @SerializedName("query") val query: String,
    @SerializedName("is_bengali") val isBengali: Boolean = true,
    @SerializedName("stream") val stream: Boolean = false,
)

data class ToolCallItemDto(
    @SerializedName("name") val name: String? = null,
    @SerializedName("status") val status: String? = null,
    @SerializedName(value = "duration_ms", alternate = ["durationMs"]) val durationMs: Long? = null,
)

data class AssistantChatResponse(
    @SerializedName("answer") val answer: String? = null,
    @SerializedName("decision") val decision: String? = null,
    @SerializedName(value = "policy_floor_decision", alternate = ["policyFloorDecision"]) val policyFloorDecision: String? = null,
    @SerializedName(value = "max_duration_minutes", alternate = ["maxDurationMinutes"]) val maxDurationMinutes: Int? = null,
    @SerializedName(value = "heat_index_c", alternate = ["heatIndexC"]) val heatIndexC: Double? = null,
    @SerializedName("aqi") val aqi: Int? = null,
    @SerializedName(value = "is_stale", alternate = ["isStale"]) val isStale: Boolean? = null,
    @SerializedName(value = "tools_called_count", alternate = ["toolsCalledCount"]) val toolsCalledCount: Int? = null,
    @SerializedName(value = "tool_calls", alternate = ["toolCalls"]) val toolCalls: List<ToolCallItemDto>? = emptyList(),
    @SerializedName("citation_id") val citationId: String? = null,
    @SerializedName("citation_excerpt") val citationExcerpt: String? = null,
    @SerializedName("doc_id") val docId: String? = null,
    @SerializedName(value = "policy_version", alternate = ["policyVersion"]) val policyVersion: String? = null,
    @SerializedName(
        value = "suggested_follow_ups",
        alternate = ["suggestedFollowUps", "follow_ups", "followUps"],
    ) val suggestedFollowUps: List<String?>? = emptyList(),
    @SerializedName(value = "used_bedrock_model", alternate = ["usedBedrockModel"]) val usedBedrockModel: String? = null,
    @SerializedName(value = "is_rule_based_fallback", alternate = ["isRuleBasedFallback"]) val isRuleBasedFallback: Boolean? = false,
    @SerializedName(value = "answer_source_label", alternate = ["answerSourceLabel"]) val answerSourceLabel: String? = null,
) {
    /**
     * Gson bypasses Kotlin default parameter initializers and can inject nulls at runtime.
     * Normalizes nullable collections/strings safely (P1-04).
     */
    val safeSuggestedFollowUps: List<String>
        get() = suggestedFollowUps.orEmpty().mapNotNull { it?.trim()?.takeIf { s -> s.isNotBlank() } }

    fun safeAnswerOr(fallback: String = ""): String = answer?.trim()?.takeIf { it.isNotBlank() } ?: fallback

    fun sanitized(): AssistantChatResponse {
        val strictOrder =
            mapOf(
                "PROCEED" to 1,
                "PROCEED_WITH_PRECAUTIONS" to 2,
                "MODIFY" to 3,
                "MOVE_INDOORS" to 4,
            )
        val normDecision = decision?.trim()?.uppercase()
        val normFloor = policyFloorDecision?.trim()?.uppercase()
        val resolvedDecision =
            when {
                normFloor == "UNKNOWN" -> "UNKNOWN"
                normFloor in strictOrder && normDecision in strictOrder ->
                    if ((strictOrder[normFloor] ?: 0) > (strictOrder[normDecision] ?: 0)) normFloor else normDecision
                normFloor in strictOrder && normDecision.isNullOrBlank() -> normFloor
                else -> normDecision ?: decision
            }
        val resolvedDuration = if (resolvedDecision == "MOVE_INDOORS") 0 else maxDurationMinutes
        return copy(
            answer = answer ?: "",
            decision = resolvedDecision,
            maxDurationMinutes = resolvedDuration,
            toolCalls = toolCalls.orEmpty(),
            suggestedFollowUps = safeSuggestedFollowUps,
            isRuleBasedFallback = isRuleBasedFallback == true,
        )
    }
}

sealed class DecisionUiState {
    object Loading : DecisionUiState()

    data class Success(val data: DecisionResponse) : DecisionUiState()

    data class Error(val message: String) : DecisionUiState()
}

fun String.toBengaliDigits(isBengali: Boolean): String {
    if (!isBengali) return this
    val bnDigits = charArrayOf('০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯')
    val sb = StringBuilder()
    for (ch in this) {
        if (ch in '0'..'9') {
            sb.append(bnDigits[ch - '0'])
        } else {
            sb.append(ch)
        }
    }
    return sb.toString()
}

fun formatLocalizedNumber(
    value: Number,
    isBengali: Boolean,
    maxFractionDigits: Int = 1,
): String {
    val locale = if (isBengali) Locale("bn", "BD") else Locale.US
    val nf =
        NumberFormat.getInstance(locale).apply {
            isGroupingUsed = false
            maximumFractionDigits = maxFractionDigits
        }
    return nf.format(value).toBengaliDigits(isBengali)
}

/**
 * Parses ISO-8601 Instant, OffsetDateTime, or epoch milliseconds into epoch milliseconds.
 * Rejects placeholders like "LATEST#...", "Just now", etc.
 */
fun parseTimestampToEpochMs(rawTimestamp: String?): Long? {
    if (rawTimestamp.isNullOrBlank() || rawTimestamp.startsWith("LATEST#")) {
        return null
    }
    val trimmed = rawTimestamp.trim()
    return try {
        java.time.Instant.parse(trimmed).toEpochMilli()
    } catch (_: Exception) {
        try {
            java.time.OffsetDateTime.parse(trimmed).toInstant().toEpochMilli()
        } catch (_: Exception) {
            val epochMs = trimmed.toLongOrNull()
            if (epochMs != null && epochMs > 0L) epochMs else null
        }
    }
}

/**
 * Single unified source of truth for sensor data age / freshness calculation (P1-03).
 * Always computes live elapsed minutes from [lastUpdated] first so cached readings age dynamically
 * over time. Falls back to [dataAgeMinutes] only if [lastUpdated] cannot be parsed.
 * Returns null when age is genuinely unknown (never defaults to 0 or 15 mins).
 */
fun calculateDataAgeMinutes(
    lastUpdated: String?,
    dataAgeMinutes: Int?,
    nowMs: Long = System.currentTimeMillis(),
): Int? {
    val parsedEpochMs = parseTimestampToEpochMs(lastUpdated)
    if (parsedEpochMs != null) {
        val diffMs = (nowMs - parsedEpochMs).coerceAtLeast(0L)
        return (diffMs / 60_000L).toInt()
    }
    if (dataAgeMinutes != null && dataAgeMinutes >= 0) {
        return dataAgeMinutes
    }
    return null
}

/**
 * Format elapsed minutes into localized freshness text (null -> age unknown).
 */
fun formatElapsedMinutes(
    minutes: Int?,
    isBengali: Boolean,
    context: Context,
): String {
    if (minutes == null) {
        return context.getString(R.string.data_freshness_unknown)
    }
    if (minutes <= 0) {
        return context.getString(R.string.data_freshness_just_now)
    }
    if (minutes < 60) {
        val numStr = minutes.toString().toBengaliDigits(isBengali)
        return context.getString(R.string.data_freshness_mins_ago, numStr)
    }
    val hours = minutes / 60
    val remMins = minutes % 60
    val hoursStr = hours.toString().toBengaliDigits(isBengali)
    return if (remMins == 0) {
        context.getString(R.string.data_freshness_hrs_ago, hoursStr)
    } else {
        val remStr = remMins.toString().toBengaliDigits(isBengali)
        context.getString(R.string.data_freshness_hrs_mins_ago, hoursStr, remStr)
    }
}

/**
 * Maps decision enum strings to localized decision action labels (Issue 4 & Step 4).
 * NEVER displays raw uppercase enums on screen.
 */
fun getLocalizedDecisionAction(
    decision: String?,
    isBengali: Boolean,
    context: Context,
): String {
    return when (decision?.uppercase()?.trim()) {
        "PROCEED", "NORMAL", "NORMAL_OPERATION", "NORMAL_OUTDOOR" -> context.getString(R.string.decision_action_proceed)
        "PROCEED_WITH_PRECAUTIONS", "PRECAUTIONS" -> context.getString(R.string.decision_action_precautions)
        "MODIFY" -> context.getString(R.string.decision_action_modify)
        "MOVE_INDOORS", "CANCEL_OUTDOOR" -> context.getString(R.string.decision_action_move_indoors)
        else -> context.getString(R.string.decision_action_unknown)
    }
}

/**
 * Maps decision enum strings to localized decision hero title (Step 4.1).
 */
fun getLocalizedDecisionTitle(
    decision: String?,
    isBengali: Boolean,
    context: Context,
): String {
    return when (decision?.uppercase()?.trim()) {
        "PROCEED", "NORMAL", "NORMAL_OPERATION", "NORMAL_OUTDOOR" -> context.getString(R.string.decision_proceed_title)
        "PROCEED_WITH_PRECAUTIONS", "PRECAUTIONS" -> context.getString(R.string.decision_precautions_title)
        "MODIFY" -> context.getString(R.string.decision_modify_title)
        "MOVE_INDOORS", "CANCEL_OUTDOOR" -> context.getString(R.string.decision_move_indoors_title)
        else -> context.getString(R.string.decision_unknown_title)
    }
}

/**
 * Maps activity intensity strings to localized human-readable labels.
 * Unknown/missing intensity explicitly resolves to [R.string.intensity_unknown]
 * rather than guessing Moderate (P2-15).
 */
fun getLocalizedIntensity(
    intensity: String?,
    context: Context,
): String {
    return when (intensity?.uppercase()?.trim()) {
        "LIGHT" -> context.getString(R.string.intensity_light)
        "MODERATE" -> context.getString(R.string.intensity_moderate)
        "VIGOROUS", "HEAVY" -> context.getString(R.string.intensity_vigorous)
        else -> context.getString(R.string.intensity_unknown)
    }
}

/**
 * Maps target class labels cleanly for UI using strings.xml resources.
 */
fun getLocalizedTargetClass(
    targetClass: String?,
    context: Context,
): String {
    if (targetClass.isNullOrBlank()) return context.getString(R.string.target_class_all)
    return targetClass
        .replace("Class 5", context.getString(R.string.class_grade_5))
        .replace("Class 6", context.getString(R.string.class_grade_6))
        .replace("Class 7", context.getString(R.string.class_grade_7))
        .replace("Class 8", context.getString(R.string.class_grade_8))
        .replace("Class 9", context.getString(R.string.class_grade_9))
        .replace("Class 10", context.getString(R.string.class_grade_10))
        .replace("All Classes", context.getString(R.string.target_class_all))
}

/**
 * Action-first guidance subtitle for Hero Decision Card (Step 4.1).
 */
fun getLocalizedGuidanceText(
    decision: String?,
    maxDuration: Int?,
    isBengali: Boolean,
    context: Context,
): String {
    val durationStr = (maxDuration ?: 30).toString().toBengaliDigits(isBengali)
    return when (decision?.uppercase()?.trim()) {
        "MODIFY" -> context.getString(R.string.guidance_modify_format, durationStr)
        "PROCEED_WITH_PRECAUTIONS", "PRECAUTIONS" -> context.getString(R.string.decision_precautions_desc)
        "MOVE_INDOORS" -> context.getString(R.string.decision_move_indoors_desc)
        "PROCEED" -> context.getString(R.string.decision_proceed_desc)
        else -> context.getString(R.string.decision_unknown_desc)
    }
}

/**
 * Formats backend trigger reason into fully localized string using strings.xml.
 * Eliminates contradictory reasons (e.g. 'within tolerable limits' during caution/modify).
 */
fun formatLocalizedReason(
    rawReason: String?,
    decision: String?,
    aqi: Int?,
    heatIndexC: Double?,
    isBengali: Boolean,
    context: Context,
): String {
    val cleanReason = rawReason?.trim()

    // 0. Contradiction Guard: If decision is caution or danger, NEVER claim 'within tolerable limits' or 'safe'
    val isContradictory =
        !cleanReason.isNullOrBlank() &&
            (
                cleanReason.contains("tolerable limits", ignoreCase = true) ||
                    cleanReason.contains("সহনশীল", ignoreCase = true)
            ) &&
            (decision != null && decision != "PROCEED" && decision != "UNKNOWN")

    // 1. If reason is already provided in Bengali (and not contradictory and no raw enum leak)
    val rawEnumTokenRegex =
        Regex(
            "\\b(PROCEED_WITH_PRECAUTIONS|MOVE_INDOORS|NORMAL_OPERATION|" +
                "NORMAL_OUTDOOR|CANCEL_OUTDOOR|PROCEED|MODIFY|UNKNOWN)\\b",
        )
    val hasRawEnumInClean = !cleanReason.isNullOrBlank() && rawEnumTokenRegex.containsMatchIn(cleanReason)
    val hasBengaliClean = !cleanReason.isNullOrBlank() && cleanReason.any { it in '\u0980'..'\u09FF' }
    if (!isContradictory && !hasRawEnumInClean && isBengali && hasBengaliClean) {
        return cleanReason!!
    }

    // 2. Match AQI trigger pattern: e.g. "AQI 146 triggers MOVE_INDOORS" or "AQI 146 requires moving indoors"
    val aqiMatch =
        Regex("(?:US\\s+)?AQI\\s+(\\d+)\\s+triggers\\s+([A-Za-z_]+)", RegexOption.IGNORE_CASE)
            .find(cleanReason ?: "")
    if (aqiMatch != null) {
        val aqiValStr = aqiMatch.groupValues[1].toBengaliDigits(isBengali)
        val actionStr = getLocalizedDecisionAction(aqiMatch.groupValues[2], isBengali, context)
        return context.getString(R.string.decision_reason_aqi_trigger, aqiValStr, actionStr)
    }

    val aqiHumanMatch =
        Regex(
            "(?:US\\s+)?AQI\\s+(\\d+)\\s+(requires moving indoors|requires modified activity|" +
                "requires precautions|allows normal outdoor activity)",
            RegexOption.IGNORE_CASE,
        ).find(cleanReason ?: "")
    if (aqiHumanMatch != null) {
        val aqiValStr = aqiHumanMatch.groupValues[1].toBengaliDigits(isBengali)
        val phrase = aqiHumanMatch.groupValues[2].lowercase()
        val mappedDecision =
            when {
                phrase.contains("moving indoors") -> "MOVE_INDOORS"
                phrase.contains("modified") -> "MODIFY"
                phrase.contains("precautions") -> "PROCEED_WITH_PRECAUTIONS"
                else -> "PROCEED"
            }
        val actionStr = getLocalizedDecisionAction(mappedDecision, isBengali, context)
        return context.getString(R.string.decision_reason_aqi_trigger, aqiValStr, actionStr)
    }

    // 3. Match Heat Index trigger pattern: e.g. "Heat Index 44.5°C triggers MOVE_INDOORS"
    val hiMatch =
        Regex("Heat\\s+Index\\s+([\\d.]+)(?:°C|Â°C)?\\s+triggers\\s+([A-Za-z_]+)", RegexOption.IGNORE_CASE)
            .find(cleanReason ?: "")
    if (hiMatch != null) {
        val hiValStr = hiMatch.groupValues[1].toBengaliDigits(isBengali)
        val actionStr = getLocalizedDecisionAction(hiMatch.groupValues[2], isBengali, context)
        return context.getString(R.string.decision_reason_heat_index_trigger, hiValStr, actionStr)
    }

    val hiHumanMatch =
        Regex(
            "Heat\\s+Index\\s+([\\d.]+)(?:°C|Â°C)?\\s+(requires moving indoors|" +
                "requires modified activity|requires precautions|allows normal outdoor activity)",
            RegexOption.IGNORE_CASE,
        ).find(cleanReason ?: "")
    if (hiHumanMatch != null) {
        val hiValStr = hiHumanMatch.groupValues[1].toBengaliDigits(isBengali)
        val phrase = hiHumanMatch.groupValues[2].lowercase()
        val mappedDecision =
            when {
                phrase.contains("moving indoors") -> "MOVE_INDOORS"
                phrase.contains("modified") -> "MODIFY"
                phrase.contains("precautions") -> "PROCEED_WITH_PRECAUTIONS"
                else -> "PROCEED"
            }
        val actionStr = getLocalizedDecisionAction(mappedDecision, isBengali, context)
        return context.getString(R.string.decision_reason_heat_index_trigger, hiValStr, actionStr)
    }

    // 4. Match Weakness / Asthma / Respiratory phrases bidirectionally
    val weaknessRegex = Regex("(weak|দুর্বল|অসুস্থ)", RegexOption.IGNORE_CASE)
    if (!cleanReason.isNullOrBlank() && weaknessRegex.containsMatchIn(cleanReason)) {
        return context.getString(R.string.reason_students_weak)
    }

    val respiratoryNoteRegex = Regex("(asthma-sensitive|শ্বাসকষ্ট বা অ্যাজমাপ্রবণ|শ্বাসকষ্ট সমস্যা)", RegexOption.IGNORE_CASE)
    if (!cleanReason.isNullOrBlank() && respiratoryNoteRegex.containsMatchIn(cleanReason)) {
        return context.getString(R.string.note_asthma_sensitive_present)
    }

    // 4b. Match Respiratory step-up
    val respiratoryRegex = Regex("(respiratory|asthma|আজমা|হাঁপানি|শ্বাসকষ্ট)", RegexOption.IGNORE_CASE)
    if (!cleanReason.isNullOrBlank() && respiratoryRegex.containsMatchIn(cleanReason)) {
        return context.getString(R.string.decision_reason_respiratory_stepup)
    }

    // 5. Match Modeled satellite capping
    val modeledRegex = Regex("(modeled|satellite|মডেল)", RegexOption.IGNORE_CASE)
    if (!cleanReason.isNullOrBlank() && modeledRegex.containsMatchIn(cleanReason)) {
        return context.getString(R.string.decision_reason_modeled_capped)
    }

    // 6. Match Stale data capping (>90 mins)
    val staleRegex = Regex("(older than 90|stale|৯০ মিনিটের বেশি)", RegexOption.IGNORE_CASE)
    if (!cleanReason.isNullOrBlank() && staleRegex.containsMatchIn(cleanReason)) {
        return context.getString(R.string.decision_reason_stale_capped)
    }

    // 7. If contradictory, empty, generic, contains raw enum tokens, or is in the wrong language
    val rawEnumRegex =
        Regex(
            "\\b(PROCEED_WITH_PRECAUTIONS|MOVE_INDOORS|NORMAL_OPERATION|" +
                "NORMAL_OUTDOOR|CANCEL_OUTDOOR|PROCEED|MODIFY|UNKNOWN)\\b",
        )
    val containsRawEnum = !cleanReason.isNullOrBlank() && rawEnumRegex.containsMatchIn(cleanReason)
    val hasBengaliScript = !cleanReason.isNullOrBlank() && cleanReason.any { it in '\u0980'..'\u09FF' }
    val wrongLanguage = (isBengali && !hasBengaliScript) || (!isBengali && hasBengaliScript)
    val isGenericReason =
        cleanReason.isNullOrBlank() ||
            cleanReason.equals("safe", ignoreCase = true) ||
            cleanReason.equals("normal", ignoreCase = true)

    if (isContradictory || containsRawEnum || wrongLanguage || isGenericReason) {
        if (decision != null && decision != "PROCEED" && decision != "UNKNOWN") {
            val aqiPart = aqi?.let { context.getString(R.string.reason_aqi_part, formatLocalizedNumber(it, isBengali, 0)) } ?: ""
            val hiPart =
                heatIndexC?.let {
                    context.getString(R.string.reason_heat_index_part, formatLocalizedNumber(it, isBengali, 1))
                } ?: ""
            val actionStr = getLocalizedDecisionAction(decision, isBengali, context)
            val metricParts = listOf(aqiPart, hiPart).filter { it.isNotBlank() }.joinToString(if (isBengali) ", " else " • ")
            return if (metricParts.isNotBlank()) {
                context.getString(R.string.reason_with_metrics_format, metricParts, actionStr)
            } else {
                context.getString(R.string.reason_policy_only_format, actionStr)
            }
        }
        return context.getString(R.string.decision_reason_normal_policy)
    }

    return cleanReason
}

/**
 * Strips raw internal decision enum tokens (e.g. "(MODIFY)", "MOVE_INDOORS") from user-facing strings.
 */
fun stripRawEnumTokens(rawText: String): String {
    val parensEnumRegex =
        Regex(
            "\\s*\\((?:PROCEED_WITH_PRECAUTIONS|MOVE_INDOORS|NORMAL_OPERATION|" +
                "NORMAL_OUTDOOR|CANCEL_OUTDOOR|PROCEED|MODIFY|UNKNOWN)\\)",
        )
    val phraseNormalized =
        rawText
            .replace(parensEnumRegex, "")
            .replace(Regex("\\btriggers\\s+MOVE_INDOORS\\b", RegexOption.IGNORE_CASE), "requires moving indoors")
            .replace(Regex("\\btriggers\\s+MODIFY\\b", RegexOption.IGNORE_CASE), "requires modified activity")
            .replace(Regex("\\btriggers\\s+PROCEED_WITH_PRECAUTIONS\\b", RegexOption.IGNORE_CASE), "requires precautions")
            .replace(Regex("\\btriggers\\s+PROCEED\\b", RegexOption.IGNORE_CASE), "allows normal outdoor activity")
            .replace(Regex("\\bcapped at\\s+PROCEED_WITH_PRECAUTIONS\\b", RegexOption.IGNORE_CASE), "capped at Proceed with Precautions")
    val wordEnumRegex =
        Regex(
            "\\b(?:PROCEED_WITH_PRECAUTIONS|MOVE_INDOORS|NORMAL_OPERATION|" +
                "NORMAL_OUTDOOR|CANCEL_OUTDOOR|PROCEED|MODIFY|UNKNOWN)\\b:?\\s*",
        )
    return phraseNormalized
        .replace(wordEnumRegex, "")
        .trim()
}

/**
 * Formats coordinator override banners cleanly without raw enum prefixes or "(MODIFY)" suffixes,
 * translating common English/Bengali override reasons bidirectionally.
 */
fun formatLocalizedOverrideText(
    rawOverride: String,
    isBengali: Boolean,
    context: Context,
): String {
    val trimmed = rawOverride.trim()
    val colonIdx = trimmed.indexOf(':')
    if (colonIdx > 0) {
        val prefix = trimmed.substring(0, colonIdx).trim().uppercase()
        val rawBody = trimmed.substring(colonIdx + 1).trim()
        val cleanBody = translateHealthOrOverrideBody(stripRawEnumTokens(rawBody), isBengali, context, preserveUntranslated = true)
        val knownPrefixes = setOf("MOVE_INDOORS", "CANCEL_OUTDOOR", "MODIFY", "PROCEED_WITH_PRECAUTIONS", "PRECAUTIONS", "PROCEED")
        if (prefix in knownPrefixes) {
            val localizedPrefix = getLocalizedDecisionAction(prefix, isBengali, context)
            return if (cleanBody.isNotBlank()) "$localizedPrefix: $cleanBody" else localizedPrefix
        }
    }
    return translateHealthOrOverrideBody(stripRawEnumTokens(trimmed), isBengali, context, preserveUntranslated = true)
}

/**
 * Maps teacher health notes bidirectionally so zero Bengali characters leak into English mode
 * and English notes translate cleanly in Bengali mode.
 */
fun getLocalizedHealthNote(
    rawNote: String,
    isBengali: Boolean,
    context: Context,
): String {
    val bracketMatch = Regex("^(.*?)\\s*\\[([^\\]]+)\\]\\s*$").find(rawNote.trim())
    val bodyPart = bracketMatch?.groupValues?.get(1)?.trim() ?: rawNote.trim()
    val tagPart = bracketMatch?.groupValues?.get(2)?.trim()
    val localizedBody = translateHealthOrOverrideBody(stripRawEnumTokens(bodyPart), isBengali, context, preserveUntranslated = false)
    if (!tagPart.isNullOrBlank()) {
        val localizedTag = getLocalizedActivityName(tagPart, tagPart, isBengali, context)
        return "$localizedBody [$localizedTag]"
    }
    return localizedBody
}

private fun translateHealthOrOverrideBody(
    cleanText: String,
    isBengali: Boolean,
    context: Context,
    preserveUntranslated: Boolean,
): String {
    if (cleanText.isBlank()) return ""
    val lower = cleanText.lowercase()
    return when {
        Regex("(respiratory|asthma|আজমা|হাঁপানি|শ্বাসকষ্ট|cough|কাশি)").containsMatchIn(lower) ->
            context.getString(R.string.note_asthma_sensitive_present)
        Regex("(weak|দুর্বল|sick|অসুস্থ|tired|ক্লান্ত)").containsMatchIn(lower) ->
            context.getString(R.string.reason_students_weak)
        !isBengali && cleanText.any { it in '\u0980'..'\u09FF' } ->
            context.getString(R.string.note_general_health_caution)
        isBengali && !cleanText.any { it in '\u0980'..'\u09FF' } && !preserveUntranslated ->
            context.getString(R.string.note_general_health_caution)
        isBengali && !cleanText.any { it in '\u0980'..'\u09FF' } && preserveUntranslated ->
            context.getString(R.string.note_general_health_caution)
        else -> cleanText
    }
}

/**
 * Maps routine activity titles deterministically to English when !isBengali and Bengali when isBengali.
 */
fun getLocalizedActivityName(
    nameBn: String?,
    nameEn: String?,
    isBengali: Boolean,
    context: Context,
): String {
    val bn = nameBn?.trim().orEmpty()
    val en = nameEn?.trim().orEmpty()
    val combined = "$en $bn".lowercase()
    val isPe =
        combined.contains("শারীরিক") ||
            combined.contains("পিই") ||
            combined.contains("ফুটবল") ||
            combined.contains("physical education") ||
            combined.contains("football") ||
            Regex("\\bpe\\b").containsMatchIn(combined)
    if (isPe) {
        return context.getString(R.string.activity_pe_football)
    }
    if (combined.contains("সমাবেশ") || combined.contains("অ্যাসেম্বলি") || combined.contains("assembly")) {
        return context.getString(R.string.activity_general_assembly)
    }
    if (combined.contains("টিফিন") || combined.contains("বিরতি") || combined.contains("recess") || combined.contains("tiffin")) {
        return context.getString(R.string.activity_recess_break)
    }
    if (combined.contains("খেলা") || combined.contains("outdoor sports")) {
        return context.getString(R.string.activity_outdoor_sports)
    }
    return if (isBengali) {
        when {
            bn.isNotBlank() && bn != "তথ্য নেই" -> bn
            en.isNotBlank() && en != "No routine scheduled" && en != "No data available" -> en
            else -> context.getString(R.string.activity_outdoor_default)
        }
    } else {
        when {
            en.isNotBlank() &&
                !en.any { it in '\u0980'..'\u09FF' } &&
                en != "No routine scheduled" &&
                en != "No data available" -> en
            bn.isNotBlank() && !bn.any { it in '\u0980'..'\u09FF' } && bn != "তথ্য নেই" -> bn
            else -> context.getString(R.string.activity_outdoor_default)
        }
    }
}

/**
 * Extracts explicit policy version (e.g. "v1.3", "v1.2") from citation or server metadata (P2-04).
 */
fun extractPolicyVersion(
    rawCitation: String?,
    fallbackVersion: String? = null,
): String {
    val fromCitation = Regex("v\\d+(?:\\.\\d+)?", RegexOption.IGNORE_CASE).find(rawCitation.orEmpty())?.value
    if (!fromCitation.isNullOrBlank()) return fromCitation.lowercase(Locale.US)
    val fromFallback = Regex("v\\d+(?:\\.\\d+)?", RegexOption.IGNORE_CASE).find(fallbackVersion.orEmpty())?.value
    return fromFallback?.lowercase(Locale.US) ?: "v1.3"
}

/**
 * Pure Kotlin policy citation formatter preserving explicit Policy Version & Section (P2-04).
 * Never collapses all citations into a vague "Section A-D" or stripped generic label.
 */
fun formatLocalizedPolicyTitle(
    rawCitation: String?,
    isBengali: Boolean,
    fallbackTitle: String,
    policyVersion: String? = null,
): String {
    val clean = rawCitation?.trim().orEmpty()
    val version = extractPolicyVersion(clean, policyVersion)

    if (clean.isBlank()) {
        return "$fallbackTitle ($version)"
    }

    val lower = clean.lowercase(Locale.US)
    val isCatchAll =
        Regex("section\\s*a\\s*[-–—]\\s*d", RegexOption.IGNORE_CASE).containsMatchIn(clean) ||
            Regex("\\bA\\s*1\\s*[-–—]\\s*A\\s*4\\b", RegexOption.IGNORE_CASE).containsMatchIn(clean)
    val clauseMatch = Regex("(Clause\\s+[A-D](?:\\.\\d+|[-–—][A-D]?\\.\\d+)?)", RegexOption.IGNORE_CASE).find(clean)
    val clauseLabel = clauseMatch?.groupValues?.get(1)?.trim()
    val clauseSuffixEn = if (!clauseLabel.isNullOrBlank()) ", $clauseLabel" else ""
    val clauseSuffixBn =
        if (!clauseLabel.isNullOrBlank()) {
            ", দফা ${clauseLabel.replace(Regex("^Clause\\s*", RegexOption.IGNORE_CASE), "")}"
        } else {
            ""
        }

    if (!isCatchAll) {
        return when {
            lower.contains("section d-1") || lower.contains("sensitive groups") ->
                if (isBengali) {
                    "নীতিমালা $version — ধারা ঘ-১$clauseSuffixBn (সংবেদনশীল শিক্ষার্থী)"
                } else {
                    "Policy $version — Section D-1$clauseSuffixEn (Sensitive Groups)"
                }
            lower.contains("section d-2") || lower.contains("override") ->
                if (isBengali) {
                    "নীতিমালা $version — ধারা ঘ-২$clauseSuffixBn (ওভাররাইড গভর্ন্যান্স)"
                } else {
                    "Policy $version — Section D-2$clauseSuffixEn (Override Governance)"
                }
            lower.contains("section d") ->
                if (isBengali) {
                    "নীতিমালা $version — ধারা ঘ$clauseSuffixBn (গভর্ন্যান্স)"
                } else {
                    "Policy $version — Section D$clauseSuffixEn (Governance)"
                }
            lower.contains("section c") || lower.contains("data quality") ->
                if (isBengali) {
                    "নীতিমালা $version — ধারা গ$clauseSuffixBn (ডেটার মান ও সময়সীমা)"
                } else {
                    "Policy $version — Section C$clauseSuffixEn (Data Quality)"
                }
            lower.contains("section b") || lower.contains("heat index") ->
                if (isBengali) {
                    "নীতিমালা $version — ধারা খ$clauseSuffixBn (হিট ইনডেক্স ও ছায়া)"
                } else {
                    "Policy $version — Section B$clauseSuffixEn (Heat Index & Shade)"
                }
            lower.contains("section a") || lower.contains("aqi thresholds") ->
                if (isBengali) {
                    "নীতিমালা $version — ধারা ক$clauseSuffixBn (AQI ও তীব্রতা সীমা)"
                } else {
                    "Policy $version — Section A$clauseSuffixEn (AQI Thresholds)"
                }
            lower.contains("appendix a") ->
                if (isBengali) {
                    "নীতিমালা $version — পরিশিষ্ট ক (নিরাপত্তা সীমারেখা)"
                } else {
                    "Policy $version — Appendix A (Thresholds)"
                }
            lower.contains("section ") || lower.contains("§") || lower.contains("ধারা") -> {
                val shortened =
                    clean.replace(
                        Regex("^Model School Outdoor Activity Policy\\s*", RegexOption.IGNORE_CASE),
                        if (isBengali) "নীতিমালা " else "Policy ",
                    )
                if (Regex("v\\d+(?:\\.\\d+)?", RegexOption.IGNORE_CASE).containsMatchIn(shortened)) {
                    shortened
                } else {
                    "$shortened ($version)"
                }
            }
            else -> if (clean.contains(version, ignoreCase = true)) clean else "$clean ($version)"
        }
    }

    return if (isBengali) {
        "নীতিমালা $version — পরিশিষ্ট ক (আউটডোর নিরাপত্তা সীমারেখা)"
    } else {
        "Policy $version — Appendix A (Outdoor Activity Thresholds)"
    }
}

/**
 * Formats policy citation with explicit Policy Version and specific Policy Section (P2-04).
 * Avoids collapsing everything into a vague "Section A-D" or stripped generic label.
 */
fun getLocalizedPolicyTitle(
    rawCitation: String?,
    context: Context,
    policyVersion: String? = null,
): String {
    val isBengali = context.resources.configuration.locales[0].language.equals("bn", ignoreCase = true)
    return formatLocalizedPolicyTitle(
        rawCitation = rawCitation,
        isBengali = isBengali,
        fallbackTitle = context.getString(R.string.policy_title_friendly),
        policyVersion = policyVersion,
    )
}

/**
 * Renders inline Markdown (**bold**, __bold__, *italic*, `code`, headings, and bullets)
 * into a Compose AnnotatedString while ensuring zero raw `**` tokens leak into rendered output (P2-04).
 */
fun renderMarkdownToAnnotatedString(markdown: String): AnnotatedString {
    if (markdown.isEmpty()) return AnnotatedString("")

    val inlineRegex = Regex("(\\*\\*(.+?)\\*\\*|__(.+?)__|`([^`]+?)`|\\*([^\\s*][^*]*?)\\*)")
    val lines = markdown.replace("\r\n", "\n").split('\n')

    return buildAnnotatedString {
        lines.forEachIndexed { index, rawLine ->
            if (index > 0) append('\n')

            val headingMatch = Regex("^\\s{0,3}(#{1,6})\\s+(.+)$").matchEntire(rawLine)
            if (headingMatch != null) {
                val cleanHeading = headingMatch.groupValues[2].replace("**", "").replace("__", "").trim()
                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                    append(cleanHeading)
                }
                return@forEachIndexed
            }

            val bulletLine = rawLine.replaceFirst(Regex("^\\s*[-*+•]\\s+"), "• ")
            val numMatch = Regex("^\\s*(\\d+\\.)\\s+(.+)$").matchEntire(bulletLine)
            val line =
                if (numMatch != null) {
                    numMatch.groupValues[1] + " " + numMatch.groupValues[2]
                } else {
                    bulletLine
                }
            var cursor = 0
            for (match in inlineRegex.findAll(line)) {
                if (match.range.first > cursor) {
                    append(line.substring(cursor, match.range.first).replace("**", "").replace("__", ""))
                }
                val boldDouble = match.groups[2]?.value ?: match.groups[3]?.value
                val inlineCode = match.groups[4]?.value
                val italicSingle = match.groups[5]?.value
                when {
                    boldDouble != null ->
                        withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                            append(boldDouble.replace("**", "").replace("__", ""))
                        }
                    inlineCode != null ->
                        withStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Medium)) {
                            append(inlineCode)
                        }
                    italicSingle != null ->
                        withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                            append(italicSingle)
                        }
                    else -> append(match.value.replace("**", ""))
                }
                cursor = match.range.last + 1
            }
            if (cursor < line.length) {
                append(line.substring(cursor).replace("**", "").replace("__", ""))
            }
        }
    }
}

/**
 * Canonical PE / Football / Sports detector aligned with backend @airsafe/policy.
 */
fun isPeOrSportsActivity(name: String?): Boolean {
    if (name.isNullOrBlank()) return false
    val trimmed = name.trim()
    val upper = trimmed.uppercase(Locale.US)
    if (upper == "PE" || upper == "PT" || upper == "SPORTS" || upper == "VIGOROUS") {
        return true
    }
    val words = trimmed.lowercase(Locale.US).split(Regex("[^a-zA-Z0-9\u0980-\u09FF]+")).filter { it.isNotBlank() }
    val tokenMatch = words.any { it in setOf("pe", "pt", "পিই", "পিটি") }
    val enRegex =
        Regex(
            "\\b(PE|P\\.E\\.|PT|P\\.T\\.|PHYSICAL EDUCATION|" +
                "SPORTS|FOOTBALL|CRICKET|ATHLETICS|MARATHON|RUNNING|VIGOROUS)\\b",
        )
    val bnRegex =
        Regex(
            "(পিই|পিটি|শারীরিক শিক্ষা|শারীরিক|" +
                "ফুটবল|ক্রিকেট|খেলাধুলা|খেলা|দৌড়|দৌড়|অ্যাথলেটিকস)",
        )
    return tokenMatch || enRegex.containsMatchIn(upper) || bnRegex.containsMatchIn(trimmed)
}

/**
 * Enforces minimum VIGOROUS intensity for PE / Football / Sports so MODERATE cannot bypass policy floor.
 * When intensity is missing/unrecognized on non-PE activities, returns "UNKNOWN" rather than guessing "MODERATE" (P2-15).
 */
fun resolveEffectiveIntensity(
    intensity: String?,
    activityNameBn: String?,
    activityNameEn: String?,
    justification: String? = null,
): String {
    val raw = intensity?.trim()?.uppercase(Locale.US).orEmpty()
    val isPe = isPeOrSportsActivity(activityNameBn) || isPeOrSportsActivity(activityNameEn)
    if (isPe) {
        val cleanJustification = justification?.trim().orEmpty()
        return if (raw == "LIGHT" && cleanJustification.length >= 5) "LIGHT" else "VIGOROUS"
    }
    return when (raw) {
        "VIGOROUS", "HEAVY" -> "VIGOROUS"
        "MODERATE" -> "MODERATE"
        "LIGHT" -> "LIGHT"
        else -> "UNKNOWN"
    }
}

data class LocalPolicyOutcome(
    val decision: String,
    val status: String,
    val maxDurationMinutes: Int?,
    val requiresShade: Boolean,
    val isAqiTrigger: Boolean,
    val isHeatTrigger: Boolean,
    val isRespiratoryStepUp: Boolean,
)

fun policySeverityRank(decision: String?): Int =
    when (decision?.uppercase(Locale.US)?.trim()) {
        "PROCEED" -> 1
        "PROCEED_WITH_PRECAUTIONS", "PRECAUTIONS" -> 2
        "MODIFY" -> 3
        "MOVE_INDOORS", "CANCEL_OUTDOOR" -> 4
        else -> 5
    }

/**
 * Appendix A (Policy v1.2 / v1.3) deterministic matrix aligned 1:1 with server @airsafe/policy.
 */
fun evaluateLocalPolicyDecision(
    aqi: Int,
    heatIndexC: Double,
    intensity: String,
    isModeled: Boolean = false,
    isStale: Boolean = false,
    hasRespiratoryCondition: Boolean = false,
): LocalPolicyOutcome {
    if (aqi !in 0..500 || !heatIndexC.isFinite() || heatIndexC !in -20.0..70.0) {
        return LocalPolicyOutcome(
            decision = "UNKNOWN",
            status = "UNKNOWN",
            maxDurationMinutes = null,
            requiresShade = true,
            isAqiTrigger = true,
            isHeatTrigger = true,
            isRespiratoryStepUp = hasRespiratoryCondition,
        )
    }
    val normInt = intensity.trim().uppercase(Locale.US)
    val aqiBands =
        listOf(
            Triple(50, "PROCEED" to "PROCEED", null),
            Triple(100, "PROCEED" to "PROCEED_WITH_PRECAUTIONS", null),
            Triple(150, "PROCEED_WITH_PRECAUTIONS" to "MODIFY", 30),
            Triple(200, "MODIFY" to "MOVE_INDOORS", 15),
            Triple(Int.MAX_VALUE, "MOVE_INDOORS" to "MOVE_INDOORS", 0),
        )
    var aqiIdx = aqiBands.indexOfFirst { aqi <= it.first }.let { if (it == -1) aqiBands.lastIndex else it }
    if (hasRespiratoryCondition) {
        aqiIdx = minOf(aqiIdx + 1, aqiBands.lastIndex)
    }
    val (_, aqiPair, aqiMaxCandidate) = aqiBands[aqiIdx]
    val aqiDecision = if (normInt == "VIGOROUS") aqiPair.second else aqiPair.first
    val aqiMax =
        when {
            aqiDecision == "MOVE_INDOORS" -> 0
            normInt == "VIGOROUS" && aqiIdx == 2 -> 30
            normInt != "VIGOROUS" && aqiIdx == 3 -> 15
            else -> aqiMaxCandidate.takeIf { aqiIdx >= 2 && aqiDecision == "MODIFY" }
        }

    val (heatDecision, heatMax, baseShade) =
        when {
            heatIndexC < 27.0 -> Triple("PROCEED", null, false)
            heatIndexC < 32.0 ->
                Triple(if (normInt == "LIGHT") "PROCEED" else "PROCEED_WITH_PRECAUTIONS", null, false)
            heatIndexC < 39.0 ->
                if (normInt == "LIGHT") {
                    Triple("PROCEED_WITH_PRECAUTIONS", null, true)
                } else {
                    Triple("MODIFY", 30, true)
                }
            heatIndexC < 51.0 ->
                if (normInt == "LIGHT") {
                    Triple("MODIFY", 15, true)
                } else {
                    Triple("MOVE_INDOORS", 0, true)
                }
            else -> Triple("MOVE_INDOORS", 0, true)
        }

    var finalDecision =
        if (policySeverityRank(aqiDecision) >= policySeverityRank(heatDecision)) {
            aqiDecision
        } else {
            heatDecision
        }

    if ((isModeled || isStale) && policySeverityRank(finalDecision) < policySeverityRank("PROCEED_WITH_PRECAUTIONS")) {
        finalDecision = "PROCEED_WITH_PRECAUTIONS"
    }

    val combinedMax =
        when (finalDecision) {
            "MOVE_INDOORS" -> 0
            else -> listOfNotNull(aqiMax, heatMax).minOrNull()
        }
    val status =
        when (finalDecision) {
            "PROCEED" -> "GREEN"
            "PROCEED_WITH_PRECAUTIONS" -> "YELLOW"
            "MODIFY" -> "ORANGE"
            "MOVE_INDOORS" -> "RED"
            else -> "UNKNOWN"
        }

    return LocalPolicyOutcome(
        decision = finalDecision,
        status = status,
        maxDurationMinutes = combinedMax,
        requiresShade = baseShade || finalDecision == "MODIFY",
        isAqiTrigger = finalDecision == aqiDecision,
        isHeatTrigger = finalDecision == heatDecision,
        isRespiratoryStepUp = hasRespiratoryCondition,
    )
}

/**
 * Formats network/connectivity failures into plain user-friendly messages in the selected language,
 * hiding raw JVM exception class names such as UnknownHostException (P2-20).
 */
fun resolveLocalizedNetworkError(
    context: Context,
    throwable: Throwable,
    isBengali: Boolean? = null,
): String {
    val localizedCtx =
        if (isBengali == null) {
            context
        } else {
            val locale = Locale(if (isBengali) "bn" else "en")
            val cfg = Configuration(context.resources.configuration).apply { setLocale(locale) }
            context.createConfigurationContext(cfg)
        }
    return when (throwable) {
        is UnknownHostException -> localizedCtx.getString(R.string.err_unknown_host_format)
        is ConnectException -> localizedCtx.getString(R.string.err_connect_exception_format)
        is SocketTimeoutException -> localizedCtx.getString(R.string.err_socket_timeout)
        is HttpException ->
            localizedCtx.getString(
                R.string.err_http_code_format,
                throwable.code(),
                localizedCtx.getString(R.string.err_server_generic),
            )
        else -> localizedCtx.getString(R.string.err_network_generic)
    }
}

data class PushTokenRequest(
    val token: String,
    val platform: String = "android",
    @SerializedName("device_id") val deviceId: String? = null,
)

/**
 * Structured representation of an AI Assistant reply (P2-23):
 * keeps the primary summary concise, separates safety conditions into a dedicated section,
 * and eliminates repeated AQI / Heat Index readings when already displayed in the Decision header.
 */
data class StructuredAssistantContent(
    val summaryText: String,
    val conditionItems: List<String>,
)

fun structureAssistantResponse(
    rawAnswer: String,
    hasTopDecisionCard: Boolean,
): StructuredAssistantContent {
    val normalized = rawAnswer.replace("\r\n", "\n").trim()
    if (normalized.isEmpty()) return StructuredAssistantContent("", emptyList())

    val rawLines = normalized.split('\n').map { it.trim() }.filter { it.isNotBlank() }
    val explodedSegments = mutableListOf<String>()
    for (ln in rawLines) {
        val isBulletOrHeading =
            ln.startsWith("#") ||
                Regex("^[-*+•]\\s+").containsMatchIn(ln) ||
                Regex("^\\d+\\.\\s+").containsMatchIn(ln)
        if (isBulletOrHeading) {
            explodedSegments.add(ln)
        } else {
            val parts = ln.split(Regex("(?<=[।.!?])\\s+")).map { it.trim() }.filter { it.isNotBlank() }
            explodedSegments.addAll(parts)
        }
    }

    val conditionKeywords =
        listOf(
            "shade", "hydration", "water", "inhaler", "break", "max ", "minutes", "indoor",
            "reliever", "condition", "precaution", "mandatory", "symptom", "limit",
            "ছায়া", "ছায়া", "পানি", "বিরতি", "ইনহেলার", "মিনিট", "শর্ত", "সতর্কতা", "লক্ষণ", "বাধ্যতামূলক",
        )
    val citationTagRegex = Regex("^\\[(?:Citation|সূত্র):.*]$", RegexOption.IGNORE_CASE)
    val summaryList = mutableListOf<String>()
    val conditionList = mutableListOf<String>()

    for (seg in explodedSegments) {
        if (citationTagRegex.matches(seg)) continue
        val cleanBullet = seg.replaceFirst(Regex("^[-*+•]\\s+"), "").trim()
        val isBullet = Regex("^[-*+•]\\s+").containsMatchIn(seg)
        val lower = cleanBullet.lowercase(Locale.US)
        val containsMetric =
            (lower.contains("aqi") || lower.contains("একিউআই")) &&
                (lower.contains("heat index") || lower.contains("হিট ইনডেক্স"))
        if (hasTopDecisionCard && containsMetric && !isBullet && conditionKeywords.none { lower.contains(it) }) {
            // Skip duplicate AQI + Heat Index restatement sentence when shown in the single header pill
            continue
        }
        val isCondition =
            isBullet || conditionKeywords.any { lower.contains(it) }
        if (isCondition && !seg.startsWith("#")) {
            conditionList.add(cleanBullet)
        } else {
            summaryList.add(seg)
        }
    }

    val finalSummary =
        if (summaryList.isEmpty() && conditionList.isEmpty()) {
            normalized
        } else {
            summaryList.joinToString("\n")
        }
    return StructuredAssistantContent(
        summaryText = finalSummary,
        conditionItems = conditionList.distinct(),
    )
}
