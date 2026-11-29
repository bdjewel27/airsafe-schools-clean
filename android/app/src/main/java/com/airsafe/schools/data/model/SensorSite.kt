package com.airsafe.schools.data.model

import com.google.gson.annotations.SerializedName
import kotlin.math.roundToInt

data class SensorSite(
    val id: String,
    val nameBn: String,
    val nameEn: String,
    // "FIELD", "COURTYARD", "CLASSROOM"
    val locationType: String,
    val tempC: Double?,
    val rhPct: Double?,
    val pm25Ugm3: Double?,
    val heatIndexC: Double?,
    val isOnline: Boolean,
    val lastUpdatedBn: String,
    val lastUpdatedEn: String,
)

data class TrendPoint(
    val timeLabelBn: String,
    val timeLabelEn: String,
    val heatIndexC: Double,
    val aqi: Int,
    val isDangerous: Boolean,
    val isSchoolHours: Boolean = false,
    val isShaded: Boolean = false,
    val comparisonHeatIndexC: Double? = null,
    val comparisonAqi: Int? = null,
    val deltaHeatIndexC: Double? = null,
    val deltaAqi: Int? = null,
    val pm25Ugm3: Double? = null,
    val temperatureC: Double? = null,
    val rhPct: Double? = null,
    val comparisonPm25Ugm3: Double? = null,
    val pm25MeasuredUgm3: Double? = null,
    val pm25EstimatedUgm3: Double? = null,
    val pm25IsEstimated: Boolean = pm25MeasuredUgm3 == null && pm25Ugm3 == null,
    val pm25Source: String? = null,
    val source: String? = null,
)

/**
 * Separates measured PM2.5 readings from AQI-derived estimates (`AQI * 0.35`) or modeled values
 * so estimated values are always labeled transparently (P2-16).
 */
data class TrendPm25Display(
    val value: Double,
    val isEstimated: Boolean,
    val measuredValue: Double?,
    val estimatedValue: Double?,
)

fun resolveTrendPm25(point: TrendPoint): TrendPm25Display {
    val explicitMeasured = point.pm25MeasuredUgm3
    val explicitEstimated = point.pm25EstimatedUgm3
    val sourceLooksEstimated =
        point.pm25IsEstimated ||
            point.pm25Source.equals("estimated", ignoreCase = true) ||
            point.pm25Source.equals("modeled", ignoreCase = true) ||
            point.source?.contains("modeled", ignoreCase = true) == true

    if (explicitMeasured != null && !sourceLooksEstimated) {
        return TrendPm25Display(
            value = explicitMeasured,
            isEstimated = false,
            measuredValue = explicitMeasured,
            estimatedValue = null,
        )
    }

    val rawPm = point.pm25Ugm3
    return if (rawPm != null && !sourceLooksEstimated) {
        TrendPm25Display(
            value = rawPm,
            isEstimated = false,
            measuredValue = rawPm,
            estimatedValue = null,
        )
    } else {
        val estimated = explicitEstimated ?: rawPm ?: ((point.aqi * 0.35).roundToInt().toDouble())
        TrendPm25Display(
            value = estimated,
            isEstimated = true,
            measuredValue = null,
            estimatedValue = estimated,
        )
    }
}

data class TrendsResponseDto(
    @SerializedName("school_id") val schoolId: String? = null,
    @SerializedName("range") val range: String? = null,
    @SerializedName("period_bn") val periodBn: String? = null,
    @SerializedName("period_en") val periodEn: String? = null,
    @SerializedName("points") val points: List<TrendPointDto> = emptyList(),
    @SerializedName("comparison_points") val comparisonPoints: List<TrendPointDto> = emptyList(),
    @SerializedName("sites_compared") val sitesCompared: List<String> = emptyList(),
)

data class TrendPointDto(
    @SerializedName("time_label_bn", alternate = ["timeLabelBn"]) val timeLabelBn: String? = null,
    @SerializedName("time_label_en", alternate = ["timeLabelEn"]) val timeLabelEn: String? = null,
    @SerializedName("heat_index_c", alternate = ["heatIndexC"]) val heatIndexC: Double? = null,
    @SerializedName("temperature_c", alternate = ["temperatureC"]) val temperatureC: Double? = null,
    @SerializedName("aqi") val aqi: Int? = null,
    @SerializedName("pm25_ugm3", alternate = ["pm25Ugm3", "pm25"]) val pm25Ugm3: Double? = null,
    @SerializedName("pm25_measured_ugm3", alternate = ["pm25MeasuredUgm3"]) val pm25MeasuredUgm3: Double? = null,
    @SerializedName("pm25_estimated_ugm3", alternate = ["pm25EstimatedUgm3"]) val pm25EstimatedUgm3: Double? = null,
    @SerializedName("pm25_is_estimated", alternate = ["pm25IsEstimated"]) val pm25IsEstimated: Boolean? = null,
    @SerializedName("pm25_source", alternate = ["pm25Source"]) val pm25Source: String? = null,
    @SerializedName("source") val source: String? = null,
    @SerializedName("rh_pct", alternate = ["rhPct", "humidity"]) val rhPct: Double? = null,
    @SerializedName("is_dangerous", alternate = ["isDangerous"]) val isDangerous: Boolean? = null,
    @SerializedName("is_school_hours", alternate = ["isSchoolHours"]) val isSchoolHours: Boolean? = null,
    @SerializedName("is_shaded", alternate = ["isShaded"]) val isShaded: Boolean? = null,
    @SerializedName("comparison_heat_index_c") val comparisonHeatIndexC: Double? = null,
    @SerializedName("comparison_aqi") val comparisonAqi: Int? = null,
    @SerializedName("comparison_pm25_ugm3") val comparisonPm25Ugm3: Double? = null,
    @SerializedName("delta_heat_index_c") val deltaHeatIndexC: Double? = null,
    @SerializedName("delta_aqi") val deltaAqi: Int? = null,
)

data class SchoolAnalyticsSummary(
    val weekLabelBn: String,
    val weekLabelEn: String,
    val lostOutdoorMinutes: Int,
    val prevWeekLostMinutes: Int? = null,
    val hoursAboveThreshold: Double,
    val proceedCount: Int,
    val cautionCount: Int,
    val moveIndoorsCount: Int,
    val overridesCount: Int,
    val measuredRatioPct: Int,
)
