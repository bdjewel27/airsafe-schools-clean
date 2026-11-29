package com.airsafe.schools.ui.viewmodel

import android.app.Application
import com.airsafe.schools.R
import com.airsafe.schools.data.api.AppSyncEventsClient
import com.airsafe.schools.data.local.AirSafeLocalDataSource
import com.airsafe.schools.data.local.NetworkConnectivityMonitor
import com.airsafe.schools.data.local.security.SessionRestorationHelper
import com.airsafe.schools.data.local.security.SessionRestoreOutcome
import com.airsafe.schools.data.model.DecisionResponse
import com.airsafe.schools.data.model.DecisionUiState
import com.airsafe.schools.data.model.LoginRequest
import com.airsafe.schools.data.model.SensorSite
import com.airsafe.schools.data.model.UserRole
import com.airsafe.schools.data.model.UserSession
import com.airsafe.schools.data.model.calculateDataAgeMinutes
import com.airsafe.schools.data.model.formatLocalizedReason
import com.airsafe.schools.data.model.parseTimestampToEpochMs
import com.airsafe.schools.data.model.stripRawEnumTokens
import com.airsafe.schools.data.notification.AirSafeFcmManager
import com.airsafe.schools.data.notification.AirSafeNotificationHelper
import com.airsafe.schools.data.repository.AirSafeRepository
import com.airsafe.schools.util.AppLog
import dagger.hilt.android.scopes.ViewModelScoped
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import retrofit2.HttpException
import javax.inject.Inject

/**
 * Modular Feature ViewModel for Campus Dashboard & Environmental Telemetry.
 * Handles live decisions, sensor sites, offline mode, and WebSocket push sync.
 */
@ViewModelScoped
class DashboardViewModel
    internal constructor(
        private val application: Application,
        private val localDataSource: AirSafeLocalDataSource,
        private val networkMonitor: NetworkConnectivityMonitor,
        private val repository: AirSafeRepository,
        mainDispatcher: CoroutineDispatcher,
        private val localizedTextProvider: LocalizedTextProvider = AndroidLocalizedTextProvider(application),
    ) {
        @Inject
        constructor(
            application: Application,
            localDataSource: AirSafeLocalDataSource,
            networkMonitor: NetworkConnectivityMonitor,
            repository: AirSafeRepository,
        ) : this(application, localDataSource, networkMonitor, repository, Dispatchers.Main.immediate)

        companion object {
            private const val TAG = "DashboardVM"
        }

        private val viewModelScope = CoroutineScope(SupervisorJob() + mainDispatcher)

        private inline fun <reified T : Application> getApplication(): T = application as T

        private var lastAlertedStatus: String? = null
        private var lastRealtimeUpdateMs: Long = 0L
        private var autoRecalculationJob: Job? = null
        private var isForegrounded: Boolean = true
        private var cachedDecision: DecisionResponse? = null
        private var cachedDecisionSavedAtMs: Long = 0L
        var onDecisionSynced: ((DecisionResponse) -> Unit)? = null
        var onSessionRestored: ((UserSession) -> Unit)? = null
        var onSessionExpired: (() -> Unit)? = null

        private val _uiState = MutableStateFlow<DecisionUiState>(DecisionUiState.Loading)
        val uiState: StateFlow<DecisionUiState> = _uiState.asStateFlow()

        private val _currentTab = MutableStateFlow(AppTab.HOME)
        val currentTab: StateFlow<AppTab> = _currentTab.asStateFlow()

        private val _isBengali = MutableStateFlow(java.util.Locale.getDefault().language == "bn")
        val isBengali: StateFlow<Boolean> = _isBengali.asStateFlow()

        private val _userSession = MutableStateFlow<UserSession?>(null)
        val userSession: StateFlow<UserSession?> = _userSession.asStateFlow()

        private val _isRestoringSession = MutableStateFlow(true)
        val isRestoringSession: StateFlow<Boolean> = _isRestoringSession.asStateFlow()

        private val _loginError = MutableStateFlow<String?>(null)
        val loginError: StateFlow<String?> = _loginError.asStateFlow()

        private val _actionError = MutableStateFlow<String?>(null)
        val actionError: StateFlow<String?> = _actionError.asStateFlow()

        private val _showExplanationDialog = MutableStateFlow(false)
        val showExplanationDialog: StateFlow<Boolean> = _showExplanationDialog.asStateFlow()

        private val _sensorSites = MutableStateFlow<List<SensorSite>>(emptyList())
        val sensorSites: StateFlow<List<SensorSite>> = _sensorSites.asStateFlow()

        private val _selectedSchoolId = MutableStateFlow("school-dhaka-001")
        val selectedSchoolId: StateFlow<String> = _selectedSchoolId.asStateFlow()

        private val _isOffline = MutableStateFlow(false)
        val isOffline: StateFlow<Boolean> = _isOffline.asStateFlow()

        private val appSyncEventsClient =
            AppSyncEventsClient(
                onDecisionUpdated = { realtimeDecision ->
                    handleRealtimeDecision(realtimeDecision)
                },
                onConnectionStatusChanged = { connected ->
                    AppLog.d(TAG, "AppSync Events connection status: $connected")
                },
                tokenProvider = { repository.getAuthToken() },
            )

        init {
            repository.initialize(application)
            viewModelScope.launch {
                repository.unauthorizedEvents.collect {
                    handleSessionExpired()
                }
            }
            AppLog.d(TAG, "DashboardViewModel initialized.")
            loadInitialCachedData()
            setupNetworkMonitoring()
        }

        private fun loadInitialCachedData() {
            viewModelScope.launch {
                try {
                    when (val outcome = SessionRestorationHelper.restoreSession(localDataSource)) {
                        is SessionRestoreOutcome.Restored -> {
                            val restored = outcome.session
                            repository.setAuthToken(restored.token)
                            _selectedSchoolId.value = restored.schoolId
                            _userSession.value = restored
                            _loginError.value = null
                            AppLog.d(TAG, "Restored encrypted session for ${restored.email} (${restored.schoolId}).")
                            viewModelScope.launch {
                                AirSafeFcmManager.syncTokenWithBackend(restored.schoolId, getApplication(), repository)
                            }
                            onSessionRestored?.invoke(restored)
                        }
                        is SessionRestoreOutcome.Expired -> {
                            repository.setAuthToken(null)
                            _userSession.value = null
                            _loginError.value = getLocalizedTitle(R.string.err_auth_session_expired)
                            AppLog.w(TAG, "Stored session token expired; cleared session and prompted login.")
                        }
                        is SessionRestoreOutcome.Empty -> {
                            repository.setAuthToken(null)
                            _userSession.value = null
                        }
                    }
                } catch (e: Exception) {
                    AppLog.e(TAG, "Error restoring encrypted user session: ", e)
                    repository.setAuthToken(null)
                    _userSession.value = null
                } finally {
                    _isRestoringSession.value = false
                }
                val activeSchoolId = _selectedSchoolId.value
                try {
                    val cached = localDataSource.getDecision(activeSchoolId)?.sanitized()
                    if (cached != null) {
                        cachedDecision = cached
                        cachedDecisionSavedAtMs = System.currentTimeMillis()
                        _uiState.value = DecisionUiState.Success(cached)
                        onDecisionSynced?.invoke(cached)
                    }
                } catch (e: Exception) {
                    AppLog.e(TAG, "Error reading initial cached decision: ", e)
                    cachedDecision = null
                    cachedDecisionSavedAtMs = 0L
                }
                try {
                    val cachedSites = localDataSource.getSensorSites(activeSchoolId)
                    if (!cachedSites.isNullOrEmpty()) {
                        _sensorSites.value = cachedSites
                    }
                } catch (_: Exception) {
                }
            }
        }

        fun setTab(tab: AppTab) {
            _currentTab.value = tab
        }

        fun toggleLanguage() {
            _isBengali.value = !_isBengali.value
        }

        fun clearActionError() {
            _actionError.value = null
        }

        fun setActionError(error: String?) {
            _actionError.value = error
        }

        fun triggerExplanationFromNotification() {
            _currentTab.value = AppTab.HOME
            _showExplanationDialog.value = true
        }

        fun dismissExplanationDialog() {
            _showExplanationDialog.value = false
        }

        fun getCustomBaseUrl(): String = repository.getBaseUrl()

        fun setCustomBaseUrl(
            url: String,
            onSchoolDataReload: ((String) -> Unit)? = null,
        ) {
            repository.setBaseUrl(url)
            val schoolId = _userSession.value?.schoolId ?: _selectedSchoolId.value
            onSchoolDataReload?.invoke(schoolId) ?: loadCurrentDecision(schoolId)
        }

        fun authenticateStaff(
            emailInput: String,
            passwordInput: String,
            onSuccess: ((String) -> Unit)? = null,
        ) {
            val normalizedEmail = emailInput.trim().lowercase()
            _loginError.value = null
            AppLog.d(TAG, "Attempting authentication...")

            stopForegroundSync()
            repository.setAuthToken(null)
            _userSession.value = null

            viewModelScope.launch {
                localDataSource.clearUserSessions()
                try {
                    val loginResp = repository.login(LoginRequest(normalizedEmail, passwordInput))
                    AppLog.d(TAG, "Login successful: role=${loginResp.user.role}, school=${loginResp.user.schoolId}")
                    val resolvedRole =
                        when (loginResp.user.role.uppercase()) {
                            "COORDINATOR" -> UserRole.COORDINATOR
                            "PLATFORM_ADMIN" -> UserRole.PLATFORM_ADMIN
                            else -> UserRole.TEACHER
                        }
                    repository.setAuthToken(loginResp.token)
                    val isSchoolBEmail =
                        normalizedEmail == "nusrat.teacher@chs.edu.bd" ||
                            normalizedEmail.contains("chittagong")
                    val isCtgEmail =
                        normalizedEmail.contains("chattogram") ||
                            normalizedEmail.contains("chs") ||
                            normalizedEmail.contains("ctg")
                    val resolvedSchoolId =
                        loginResp.user.schoolId
                            ?: (
                                if (isSchoolBEmail) {
                                    "school-chittagong-002"
                                } else if (isCtgEmail) {
                                    "school-chattogram-001"
                                } else {
                                    "school-dhaka-001"
                                }
                            )
                    val userSessionObj =
                        UserSession(
                            email = loginResp.user.email,
                            nameBn = loginResp.user.nameBn ?: "স্কুল স্টাফ",
                            nameEn = loginResp.user.nameEn ?: "School Staff",
                            role = resolvedRole,
                            schoolId = resolvedSchoolId,
                            schoolNameBn = loginResp.user.schoolNameBn ?: "ঢাকা মডেল স্কুল",
                            schoolNameEn = loginResp.user.schoolNameEn ?: "Dhaka Model School",
                            token = loginResp.token,
                        )
                    localDataSource.saveUserSession(userSessionObj)
                    _userSession.value = userSessionObj
                    _selectedSchoolId.value = resolvedSchoolId
                    viewModelScope.launch {
                        AirSafeFcmManager.syncTokenWithBackend(resolvedSchoolId, getApplication(), repository)
                    }
                    onSuccess?.invoke(resolvedSchoolId) ?: run {
                        loadCurrentDecision(resolvedSchoolId)
                        loadSensorSites(resolvedSchoolId)
                    }
                } catch (apiEx: Exception) {
                    AppLog.e(TAG, "Backend authentication error: ${apiEx.message}", apiEx)
                    stopForegroundSync()
                    repository.setAuthToken(null)
                    _userSession.value = null
                    localDataSource.clearUserSessions()
                    _loginError.value = repository.mapLoginError(apiEx, _isBengali.value)
                }
            }
        }

        fun logout() {
            stopForegroundSync()
            repository.setAuthToken(null)
            _userSession.value = null
            _loginError.value = null
            _actionError.value = null
            _selectedSchoolId.value = "school-dhaka-001"
            cachedDecision = null
            viewModelScope.launch {
                localDataSource.clearUserSessions()
                localDataSource.clearAll()
            }
        }

        fun handleSessionExpired() {
            if (_userSession.value == null && repository.getAuthToken() == null) return
            AppLog.w(TAG, "Authentication token expired (401/exp); clearing session and returning to login.")
            stopForegroundSync()
            repository.setAuthToken(null)
            _userSession.value = null
            _actionError.value = null
            _loginError.value = getLocalizedTitle(R.string.err_auth_session_expired)
            cachedDecision = null
            onSessionExpired?.invoke()
            viewModelScope.launch {
                localDataSource.clearUserSessions()
            }
        }

        private fun getLocalizedTitle(
            resId: Int,
            vararg formatArgs: Any,
        ): String = localizedTextProvider.getString(_isBengali.value, resId, *formatArgs)

        private fun formatDangerAlertBody(decision: DecisionResponse): String {
            val isBn = _isBengali.value
            val raw =
                if (!isBn && !decision.primaryReasonEn.isNullOrBlank()) {
                    decision.primaryReasonEn
                } else {
                    decision.primaryReason
                }
            val localized =
                runCatching {
                    val locale = java.util.Locale(if (isBn) "bn" else "en")
                    val cfg = android.content.res.Configuration(application.resources.configuration).apply { setLocale(locale) }
                    val ctx = application.createConfigurationContext(cfg)
                    formatLocalizedReason(
                        rawReason = raw,
                        decision = decision.decision,
                        aqi = decision.aqi,
                        heatIndexC = decision.heatIndexC,
                        isBengali = isBn,
                        context = ctx,
                    )
                }.getOrNull()
            return stripRawEnumTokens(localized ?: raw ?: "").ifBlank {
                getLocalizedTitle(R.string.local_severe_hazard_fallback_body)
            }
        }

        fun handleRealtimeDecision(decision: DecisionResponse) {
            if (_isOffline.value) return
            val now = System.currentTimeMillis()
            if (now - lastRealtimeUpdateMs < 1000L) {
                AppLog.d(TAG, "U-4 Throttle: Live decision update rate-limited (< 1 sec)")
                return
            }
            lastRealtimeUpdateMs = now

            val sanitized = decision.sanitized()
            cachedDecision = sanitized
            cachedDecisionSavedAtMs = now
            viewModelScope.launch {
                localDataSource.saveDecision(sanitized)
            }
            _uiState.value = DecisionUiState.Success(sanitized)
            onDecisionSynced?.invoke(sanitized)

            if (sanitized.status == "RED" && lastAlertedStatus != "RED") {
                lastAlertedStatus = "RED"
                val title = getLocalizedTitle(R.string.notif_urgent_move_indoors_title)
                AirSafeNotificationHelper.sendDangerAlert(getApplication(), title, formatDangerAlertBody(sanitized))
            } else if (sanitized.status != "RED") {
                lastAlertedStatus = sanitized.status
            }
        }

        fun startForegroundSync(schoolId: String? = null) {
            if (_isOffline.value || _userSession.value == null || repository.getAuthToken().isNullOrBlank()) {
                stopForegroundSync()
                return
            }
            isForegrounded = true
            val targetSchoolId = schoolId ?: _userSession.value?.schoolId ?: _selectedSchoolId.value

            appSyncEventsClient.connect(repository.getBaseUrl(), targetSchoolId)

            autoRecalculationJob?.cancel()
            autoRecalculationJob =
                viewModelScope.launch {
                    while (isForegrounded && !_isOffline.value) {
                        delay(45000L)
                        val realtimeActive =
                            appSyncEventsClient.isConnected() || AirSafeFcmManager.isPushRealtimeHealthy(getApplication())
                        if (isForegrounded && !_isOffline.value && !realtimeActive) {
                            recalculateDecisionSilently(targetSchoolId)
                        }
                    }
                }
        }

        fun stopForegroundSync() {
            isForegrounded = false
            appSyncEventsClient.disconnect()
            autoRecalculationJob?.cancel()
            autoRecalculationJob = null
        }

        fun recalculateDecisionSilently(schoolId: String) {
            if (_isOffline.value) return
            viewModelScope.launch {
                try {
                    AppLog.d(TAG, "[AUTO-RECALC] Running silent recalculation for $schoolId...")
                    val resp = repository.getCurrentDecision(schoolId).sanitized()
                    cachedDecision = resp
                    cachedDecisionSavedAtMs = System.currentTimeMillis()
                    localDataSource.saveDecision(resp)
                    _uiState.value = DecisionUiState.Success(resp)
                    onDecisionSynced?.invoke(resp)
                } catch (e: Exception) {
                    AppLog.d(TAG, "[AUTO-RECALC] Silent recalculation skipped: ${e.message}")
                }
            }
        }

        fun loadCurrentDecision(schoolId: String = _selectedSchoolId.value) {
            val sessionSchoolId = _userSession.value?.schoolId ?: schoolId
            val targetSchoolId = if (_userSession.value?.role == UserRole.PLATFORM_ADMIN) schoolId else sessionSchoolId

            viewModelScope.launch {
                _uiState.value = DecisionUiState.Loading
                try {
                    val rawResponse = repository.getCurrentDecision(targetSchoolId)
                    val response = rawResponse.sanitized()
                    cachedDecision = response
                    cachedDecisionSavedAtMs = System.currentTimeMillis()
                    localDataSource.saveDecision(response)
                    _uiState.value = DecisionUiState.Success(response)
                    onDecisionSynced?.invoke(response)

                    if (response.status == "RED" && lastAlertedStatus != "RED") {
                        lastAlertedStatus = "RED"
                        val title = getLocalizedTitle(R.string.notif_urgent_move_indoors_title)
                        AirSafeNotificationHelper.sendDangerAlert(getApplication(), title, formatDangerAlertBody(response))
                    } else if (response.status != "RED") {
                        lastAlertedStatus = response.status
                    }
                } catch (e: Exception) {
                    AppLog.e(TAG, "Error in loadCurrentDecision: ${e.message}", e)
                    if (e is HttpException && e.code() == 401) {
                        handleSessionExpired()
                        return@launch
                    }
                    val errorDetails = repository.mapNetworkError(e, _isBengali.value)
                    _uiState.value =
                        DecisionUiState.Error(
                            message = errorDetails,
                        )
                }
            }
        }

        fun loadSensorSites(schoolId: String) {
            viewModelScope.launch {
                try {
                    val resp = repository.getSensorSites(schoolId)
                    val allSites = resp.sites.toMutableList()
                    resp.districtBaseline?.let { baseline ->
                        val missing = allSites.none { it.locationType == "DISTRICT" || it.id == baseline.id }
                        if (missing) {
                            allSites.add(baseline)
                        }
                    }
                    if (allSites.isNotEmpty()) {
                        val mappedSites =
                            allSites.map { siteDto ->
                                SensorSite(
                                    id = siteDto.id,
                                    nameBn = siteDto.nameBn,
                                    nameEn = siteDto.nameEn,
                                    locationType = siteDto.locationType,
                                    tempC = siteDto.tempC,
                                    rhPct = siteDto.rhPct,
                                    pm25Ugm3 = siteDto.pm25Ugm3,
                                    heatIndexC = siteDto.heatIndexC,
                                    isOnline = siteDto.isOnline,
                                    lastUpdatedBn = siteDto.lastUpdatedBn ?: "বয়স অজানা",
                                    lastUpdatedEn = siteDto.lastUpdatedEn ?: "Age unknown",
                                )
                            }
                        _sensorSites.value = mappedSites
                        localDataSource.saveSensorSites(schoolId, mappedSites)
                    } else {
                        _sensorSites.value = emptyList()
                    }
                } catch (e: Exception) {
                    AppLog.e(TAG, "Error in loadSensorSites: ${e.message}", e)
                    val cachedDbSites = localDataSource.getSensorSites(schoolId)
                    if (!cachedDbSites.isNullOrEmpty()) {
                        _sensorSites.value =
                            cachedDbSites.map { site ->
                                site.copy(
                                    isOnline = false,
                                    lastUpdatedBn = site.lastUpdatedBn.ifBlank { "বয়স অজানা" },
                                    lastUpdatedEn = site.lastUpdatedEn.ifBlank { "Age unknown" },
                                )
                            }
                    } else if (_sensorSites.value.isEmpty()) {
                        _sensorSites.value = emptyList()
                    }
                }
            }
        }

        fun toggleOfflineMode() {
            setOfflineMode(!_isOffline.value)
        }

        fun setOfflineMode(offline: Boolean) {
            if (_isOffline.value == offline) return
            _isOffline.value = offline
            AppLog.d(TAG, "Offline mode changed to: $offline")
            if (offline) {
                stopForegroundSync()
                viewModelScope.launch {
                    val cached =
                        cachedDecision
                            ?: localDataSource.getDecision(_selectedSchoolId.value)
                            ?: (_uiState.value as? DecisionUiState.Success)?.data
                    if (cached != null) {
                        val offlineCopy = buildOfflineStaleDecision(cached)
                        cachedDecision = offlineCopy
                        _uiState.value = DecisionUiState.Success(offlineCopy)
                    } else {
                        _uiState.value = DecisionUiState.Success(buildFailClosedUnknown(_userSession.value?.schoolId ?: "school-dhaka-001"))
                    }
                    val cachedDbSites = localDataSource.getSensorSites(_selectedSchoolId.value)
                    if (!cachedDbSites.isNullOrEmpty()) {
                        _sensorSites.value =
                            cachedDbSites.map { site ->
                                site.copy(
                                    isOnline = false,
                                    lastUpdatedBn = site.lastUpdatedBn.ifBlank { "বয়স অজানা" },
                                    lastUpdatedEn = site.lastUpdatedEn.ifBlank { "Age unknown" },
                                )
                            }
                    } else {
                        _sensorSites.value =
                            _sensorSites.value.map { site ->
                                site.copy(
                                    isOnline = false,
                                    lastUpdatedBn = site.lastUpdatedBn.ifBlank { "বয়স অজানা" },
                                    lastUpdatedEn = site.lastUpdatedEn.ifBlank { "Age unknown" },
                                )
                            }
                    }
                }
            } else {
                val schoolId = _userSession.value?.schoolId ?: _selectedSchoolId.value
                loadCurrentDecision(schoolId)
                loadSensorSites(schoolId)
                startForegroundSync(schoolId)
            }
        }

        fun useOfflineFallback(schoolId: String? = null) {
            val target = schoolId ?: _userSession.value?.schoolId ?: _selectedSchoolId.value
            viewModelScope.launch {
                val cachedFromDb = localDataSource.getDecision(target)
                val fallback =
                    if (cachedFromDb != null) {
                        buildOfflineStaleDecision(cachedFromDb)
                    } else {
                        buildFailClosedUnknown(target)
                    }
                cachedDecision = fallback
                localDataSource.saveDecision(fallback)
                _uiState.value = DecisionUiState.Success(fallback)
                _actionError.value = null
            }
        }

        private fun buildOfflineStaleDecision(cached: DecisionResponse): DecisionResponse {
            val nowMs = System.currentTimeMillis()
            val hasValidTimestamp = parseTimestampToEpochMs(cached.lastUpdated) != null
            val computedAge =
                if (hasValidTimestamp) {
                    calculateDataAgeMinutes(
                        lastUpdated = cached.lastUpdated,
                        dataAgeMinutes = null,
                        nowMs = nowMs,
                    )
                } else if (cached.dataAgeMinutes != null && cached.dataAgeMinutes >= 0 && cachedDecisionSavedAtMs > 0L) {
                    val elapsedMins = ((nowMs - cachedDecisionSavedAtMs).coerceAtLeast(0L) / 60_000L).toInt()
                    cached.dataAgeMinutes + elapsedMins
                } else {
                    calculateDataAgeMinutes(
                        lastUpdated = cached.lastUpdated,
                        dataAgeMinutes = cached.dataAgeMinutes,
                        nowMs = nowMs,
                    )
                }
            val sanitizedCached =
                cached.copy(
                    dataAgeMinutes = computedAge,
                    isStale = true,
                ).sanitized(nowMs)
            val cappedDecision =
                if (sanitizedCached.decision == "PROCEED") {
                    "PROCEED_WITH_PRECAUTIONS"
                } else {
                    sanitizedCached.decision
                }
            val cappedStatus =
                if (cappedDecision == "PROCEED_WITH_PRECAUTIONS") {
                    "YELLOW"
                } else {
                    sanitizedCached.status
                }
            return sanitizedCached.copy(
                decision = cappedDecision,
                status = cappedStatus,
                isStale = true,
                dataAgeMinutes = computedAge,
            )
        }

        fun triggerSimulationDeterioration() {
            val targetSchoolId = _userSession.value?.schoolId ?: _selectedSchoolId.value
            val severeDecision =
                DecisionResponse(
                    schoolId = targetSchoolId,
                    schoolName = _userSession.value?.schoolNameBn ?: "ঢাকা মডেল স্কুল",
                    status = "RED",
                    decision = "MOVE_INDOORS",
                    policyFloorDecision = "MOVE_INDOORS",
                    heatIndexC = 44.5,
                    aqi = 185,
                    pm25Ugm3 = 120.5,
                    primaryReason = getLocalizedTitle(R.string.local_severe_hazard_sim),
                    reasons =
                        listOf(
                            "US AQI 185 triggers MOVE_INDOORS",
                            "Heat Index 44.5°C triggers MOVE_INDOORS",
                        ),
                    maxDurationMinutes = 0,
                    requiresShade = true,
                    isStale = false,
                    isModeled = false,
                    lastUpdated = java.time.Instant.now().toString(),
                    currentActivityBn = "মাঠের খেলাধুলা",
                    currentActivityEn = "Outdoor Sports",
                    nextActivityBn = null,
                    nextActivityEn = null,
                    routineIntensity = "VIGOROUS",
                )
            cachedDecision = severeDecision
            viewModelScope.launch {
                localDataSource.saveDecision(severeDecision)
            }
            _uiState.value = DecisionUiState.Success(severeDecision)
            lastAlertedStatus = "RED"
            val title = getLocalizedTitle(R.string.notif_urgent_move_indoors_title)
            AirSafeNotificationHelper.sendDangerAlert(
                getApplication(),
                title,
                severeDecision.primaryReason ?: getLocalizedTitle(R.string.local_severe_hazard_fallback_body),
            )
        }

        fun updateSuccessDecision(decision: DecisionResponse) {
            cachedDecision = decision
            viewModelScope.launch {
                localDataSource.saveDecision(decision)
            }
            _uiState.value = DecisionUiState.Success(decision)
        }

        fun getCachedDecision(): DecisionResponse? = cachedDecision

        private fun buildFailClosedUnknown(schoolId: String): DecisionResponse {
            val schoolNameBn = _userSession.value?.schoolNameBn ?: "ঢাকা মডেল স্কুল"
            val schoolNameEn = _userSession.value?.schoolNameEn ?: "Dhaka Model School"
            val reason = getLocalizedTitle(R.string.local_fail_closed_reason)
            return DecisionResponse(
                schoolId = schoolId,
                schoolName = "$schoolNameBn ($schoolNameEn)",
                status = "UNKNOWN",
                decision = "UNKNOWN",
                policyFloorDecision = "UNKNOWN",
                heatIndexC = null,
                aqi = null,
                pm25Ugm3 = null,
                primaryReason = reason,
                reasons = listOf(reason),
                maxDurationMinutes = null,
                requiresShade = true,
                isStale = true,
                isModeled = true,
                lastUpdated = null,
                routineIntensity = "moderate",
            )
        }

        private fun setupNetworkMonitoring() {
            networkMonitor.startMonitoring { isOnline ->
                setOfflineMode(!isOnline)
            }
        }

        private fun unregisterNetworkMonitoring() {
            networkMonitor.stopMonitoring()
        }

        fun dispose() {
            stopForegroundSync()
            unregisterNetworkMonitoring()
            onDecisionSynced = null
            onSessionRestored = null
            onSessionExpired = null
            viewModelScope.cancel()
        }
    }
