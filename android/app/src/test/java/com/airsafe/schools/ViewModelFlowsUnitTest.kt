package com.airsafe.schools

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import com.airsafe.schools.data.api.AuthSessionManager
import com.airsafe.schools.data.local.AirSafeLocalDataSource
import com.airsafe.schools.data.local.ConnectivityBackend
import com.airsafe.schools.data.local.NetworkConnectivityMonitor
import com.airsafe.schools.data.model.AnalyticsResponseDto
import com.airsafe.schools.data.model.AssistantChatRequest
import com.airsafe.schools.data.model.AssistantChatResponse
import com.airsafe.schools.data.model.AuthenticatedUserDto
import com.airsafe.schools.data.model.DecisionResponse
import com.airsafe.schools.data.model.DecisionUiState
import com.airsafe.schools.data.model.LoginRequest
import com.airsafe.schools.data.model.LoginResponse
import com.airsafe.schools.data.model.NoteItemDto
import com.airsafe.schools.data.model.NoteRequest
import com.airsafe.schools.data.model.NotesListResponse
import com.airsafe.schools.data.model.OverrideAuditItemDto
import com.airsafe.schools.data.model.OverrideAuditResponse
import com.airsafe.schools.data.model.OverrideRequest
import com.airsafe.schools.data.model.PushTokenRequest
import com.airsafe.schools.data.model.RoutineUpdateRequest
import com.airsafe.schools.data.model.SensorSite
import com.airsafe.schools.data.model.SensorSitesResponse
import com.airsafe.schools.data.model.StaffInviteRequest
import com.airsafe.schools.data.model.StaffListResponse
import com.airsafe.schools.data.model.TrendsResponseDto
import com.airsafe.schools.data.model.UserRole
import com.airsafe.schools.data.model.UserSession
import com.airsafe.schools.data.repository.AirSafeRepository
import com.airsafe.schools.data.repository.AirSafeRepositoryImpl
import com.airsafe.schools.data.repository.CancellableStream
import com.airsafe.schools.ui.viewmodel.AnalyticsViewModel
import com.airsafe.schools.ui.viewmodel.AssistantViewModel
import com.airsafe.schools.ui.viewmodel.DashboardViewModel
import com.airsafe.schools.ui.viewmodel.DecisionViewModel
import com.airsafe.schools.ui.viewmodel.LocalizedTextProvider
import com.airsafe.schools.ui.viewmodel.OverrideViewModel
import com.airsafe.schools.ui.viewmodel.ScheduleViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response
import java.net.UnknownHostException
import java.nio.charset.StandardCharsets
import java.util.Base64

class ViewModelFlowsUnitTest {
    private class StubLocalizedTextProvider : LocalizedTextProvider {
        override fun getString(
            isBengali: Boolean,
            resId: Int,
            vararg formatArgs: Any,
        ): String {
            return when (resId) {
                R.string.err_auth_session_expired ->
                    if (isBengali) "সেশনের মেয়াদ শেষ হয়েছে" else "Session expired"
                R.string.local_fail_closed_reason ->
                    if (isBengali) "কোনো সংরক্ষিত তথ্য নেই (অফলাইন)" else "No cached data available (offline)"
                R.string.assistant_server_unavailable ->
                    if (isBengali) "সহায়ক সার্ভার অনুপলব্ধ" else "Assistant server unavailable"
                R.string.assistant_fallback_no_data ->
                    if (isBengali) "অফলাইন: যাচাইকৃত তথ্য নেই" else "Offline: No verified sensor data"
                R.string.assistant_fallback_verified ->
                    if (isBengali) {
                        "অফলাইন নীতি v1.3: HI ${formatArgs.getOrNull(0)}, AQI ${formatArgs.getOrNull(1)} -> ${formatArgs.getOrNull(2)}"
                    } else {
                        "Offline Policy v1.3: HI ${formatArgs.getOrNull(0)}, AQI ${formatArgs.getOrNull(1)} -> ${formatArgs.getOrNull(2)}"
                    }
                R.string.policy_title_friendly ->
                    if (isBengali) "নিরাপত্তা নীতি" else "Safety Policy"
                R.string.policy_excerpt_default_rules ->
                    if (isBengali) "অফলাইন/অনলাইন নিরাপত্তা নির্দেশিকা" else "Safety policy guidance"
                R.string.policy_excerpt_offline_no_data ->
                    if (isBengali) "তথ্য না থাকলে বাইরের খেলা বন্ধ রাখুন" else "Suspend outdoor play without verified data"
                R.string.policy_excerpt_offline_rules ->
                    if (isBengali) "স্থানীয় নীতি v1.3 অনুযায়ী সিদ্ধান্ত" else "Local decision per Policy v1.3"
                R.string.notif_urgent_move_indoors_title ->
                    if (isBengali) "জরুরি সতর্কতা: শ্রেণিকক্ষে যান" else "Urgent Alert: Move Indoors"
                else -> "res-$resId"
            }
        }

        override fun getDecisionAction(
            decision: String?,
            isBengali: Boolean,
        ): String =
            when (decision) {
                "MOVE_INDOORS" -> if (isBengali) "ভেতরে যান" else "Move indoors"
                "MODIFY" -> if (isBengali) "পরিবর্তন করুন" else "Modify"
                "PROCEED_WITH_PRECAUTIONS" -> if (isBengali) "সতর্কতাসহ চালু রাখুন" else "Proceed with precautions"
                "PROCEED" -> if (isBengali) "স্বাভাবিক চলবে" else "Proceed"
                else -> if (isBengali) "অজানা" else "Unknown"
            }

        override fun getPolicyTitle(
            rawCitation: String?,
            isBengali: Boolean,
            policyVersion: String?,
        ): String {
            val ver = policyVersion ?: "v1.3"
            return if (isBengali) "নীতি ($ver): ${rawCitation ?: "সাধারণ"}" else "Policy ($ver): ${rawCitation ?: "General"}"
        }
    }

    private class FakeConnectivityBackend(
        var activeValidated: Boolean = true,
    ) : ConnectivityBackend {
        private var callback: ConnectivityManager.NetworkCallback? = null

        override fun registerDefaultCallback(callback: ConnectivityManager.NetworkCallback) {
            this.callback = callback
        }

        override fun unregisterCallback(callback: ConnectivityManager.NetworkCallback) {
            if (this.callback == callback) this.callback = null
        }

        override fun isActiveNetworkValidated(): Boolean = activeValidated

        override fun isNetworkValidated(network: Network): Boolean = activeValidated
    }

    private class InMemoryLocalDataSource : AirSafeLocalDataSource {
        val decisions = mutableMapOf<String, DecisionResponse>()
        val sessions = mutableMapOf<String, UserSession>()
        val sites = mutableMapOf<String, List<SensorSite>>()
        val notes = mutableMapOf<String, List<NoteItemDto>>()

        override suspend fun saveDecision(decision: DecisionResponse) {
            decisions[decision.schoolId ?: "school-dhaka-001"] = decision
        }

        override suspend fun getDecision(schoolId: String): DecisionResponse? = decisions[schoolId]

        override suspend fun saveUserSession(session: UserSession) {
            sessions[session.email] = session
        }

        override suspend fun getUserSession(email: String): UserSession? = sessions[email]

        override suspend fun getActiveUserSession(): UserSession? = sessions.values.firstOrNull()

        override suspend fun saveSensorSites(
            schoolId: String,
            sites: List<SensorSite>,
        ) {
            this.sites[schoolId] = sites
        }

        override suspend fun getSensorSites(schoolId: String): List<SensorSite>? = sites[schoolId]

        override suspend fun saveNotes(
            schoolId: String,
            notes: List<NoteItemDto>,
        ) {
            this.notes[schoolId] = notes
        }

        override suspend fun getNotes(schoolId: String): List<NoteItemDto>? = notes[schoolId]

        override suspend fun clearUserSessions() {
            sessions.clear()
        }

        override suspend fun clearAll() {
            decisions.clear()
            sessions.clear()
            sites.clear()
            notes.clear()
        }
    }

    private class FakeAirSafeRepository : AirSafeRepository {
        private val _authTokenFlow = MutableStateFlow<String?>(null)
        override val authTokenFlow: StateFlow<String?> = _authTokenFlow.asStateFlow()

        private val _unauthorizedEvents = MutableSharedFlow<Unit>(extraBufferCapacity = 4)
        override val unauthorizedEvents: SharedFlow<Unit> = _unauthorizedEvents.asSharedFlow()

        private val _networkErrorState = MutableStateFlow<String?>(null)
        override val networkErrorState: StateFlow<String?> = _networkErrorState.asStateFlow()

        private var baseUrl = "https://api.example.test/"

        var loginResult: Result<LoginResponse>? = null
        var decisionResult: Result<DecisionResponse>? = null
        var sensorSitesResult: Result<SensorSitesResponse> = Result.success(SensorSitesResponse(emptyList()))
        var overrideAuditResult: Result<OverrideAuditResponse> =
            Result.success(OverrideAuditResponse(auditLogs = emptyList()))
        var submitOverrideResult: Result<Map<String, Any>> = Result.success(mapOf("ok" to true))
        var streamHandler: (
            (
                schoolId: String,
                request: AssistantChatRequest,
                onToolCall: (String) -> Unit,
                onTokenDelta: (String) -> Unit,
                onComplete: (AssistantChatResponse) -> Unit,
                onError: (Throwable) -> Unit,
            ) -> CancellableStream
        )? = null

        override fun initialize(context: android.content.Context) {}

        override fun getBaseUrl(): String = baseUrl

        override fun setBaseUrl(url: String) {
            baseUrl = url
        }

        override fun setAuthToken(token: String?) {
            _authTokenFlow.value = token
        }

        override fun getAuthToken(): String? = _authTokenFlow.value

        override fun clearNetworkError() {
            _networkErrorState.value = null
        }

        fun emitUnauthorized() {
            _unauthorizedEvents.tryEmit(Unit)
        }

        override fun mapNetworkError(
            throwable: Throwable,
            isBengali: Boolean,
        ): String {
            return when (throwable) {
                is UnknownHostException ->
                    if (isBengali) "ইন্টারনেট সংযোগ নেই" else "No internet connection"
                is HttpException ->
                    if (isBengali) "HTTP ত্রুটি (${throwable.code()})" else "HTTP error (${throwable.code()})"
                else -> throwable.message ?: if (isBengali) "অজানা ত্রুটি" else "Unknown error"
            }
        }

        override fun mapLoginError(
            throwable: Throwable,
            isBengali: Boolean,
        ): String {
            return if (throwable is HttpException && throwable.code() == 401) {
                if (isBengali) "ইমেইল বা পাসওয়ার্ড ভুল" else "Invalid email or password"
            } else {
                mapNetworkError(throwable, isBengali)
            }
        }

        override suspend fun login(request: LoginRequest): LoginResponse {
            return (loginResult ?: error("loginResult not configured")).getOrThrow()
        }

        override suspend fun getCurrentDecision(schoolId: String): DecisionResponse {
            return (decisionResult ?: error("decisionResult not configured")).getOrThrow()
        }

        override suspend fun getSensorSites(schoolId: String): SensorSitesResponse = sensorSitesResult.getOrThrow()

        override suspend fun getAnalytics(schoolId: String): AnalyticsResponseDto {
            throw UnsupportedOperationException("Not needed in flow test")
        }

        override suspend fun getTrends(
            schoolId: String,
            range: String,
            siteId: String?,
            compareSiteId: String?,
        ): TrendsResponseDto {
            throw UnsupportedOperationException("Not needed in flow test")
        }

        override suspend fun getNotes(schoolId: String): NotesListResponse = NotesListResponse(emptyList())

        override suspend fun submitNote(
            schoolId: String,
            request: NoteRequest,
        ): Map<String, Any> = mapOf("ok" to true)

        override suspend fun updateRoutine(
            schoolId: String,
            request: RoutineUpdateRequest,
        ): Map<String, Any> = mapOf("ok" to true)

        override suspend fun getStaff(schoolId: String): StaffListResponse = StaffListResponse(emptyList())

        override suspend fun inviteStaff(
            schoolId: String,
            request: StaffInviteRequest,
        ): Map<String, Any> = mapOf("ok" to true)

        override suspend fun getOverrideAuditLogs(schoolId: String): OverrideAuditResponse = overrideAuditResult.getOrThrow()

        override suspend fun submitOverride(
            schoolId: String,
            request: OverrideRequest,
        ): Map<String, Any> = submitOverrideResult.getOrThrow()

        override suspend fun registerPushToken(
            schoolId: String,
            request: PushTokenRequest,
        ): Map<String, Any> = mapOf("ok" to true)

        override fun streamAssistantChat(
            schoolId: String,
            request: AssistantChatRequest,
            onToolCall: (String) -> Unit,
            onTokenDelta: (String) -> Unit,
            onComplete: (AssistantChatResponse) -> Unit,
            onError: (Throwable) -> Unit,
        ): CancellableStream {
            val handler = streamHandler ?: error("streamHandler not configured")
            return handler(schoolId, request, onToolCall, onTokenDelta, onComplete, onError)
        }
    }

    private fun createValidJwt(): String {
        val futureExp = (System.currentTimeMillis() / 1000L) + 3600L
        val encoder = Base64.getUrlEncoder().withoutPadding()
        val header = encoder.encodeToString("""{"alg":"HS256"}""".toByteArray(StandardCharsets.UTF_8))
        val payloadJson = """{"sub":"teacher","exp":$futureExp}"""
        val payload = encoder.encodeToString(payloadJson.toByteArray(StandardCharsets.UTF_8))
        return "$header.$payload.sig"
    }

    private fun createHarness(activeOnline: Boolean = true): Harness {
        val app = Application()
        val local = InMemoryLocalDataSource()
        val backend = FakeConnectivityBackend(activeValidated = activeOnline)
        val networkMonitor = NetworkConnectivityMonitor { backend }
        val repo = FakeAirSafeRepository()
        val textProvider = StubLocalizedTextProvider()
        val dispatcher = Dispatchers.Unconfined

        val dashboard = DashboardViewModel(app, local, networkMonitor, repo, dispatcher, textProvider)
        val schedule = ScheduleViewModel(app, local, repo, dispatcher)
        val analytics = AnalyticsViewModel(app, repo, dispatcher)
        val overrideVm = OverrideViewModel(app, repo, dispatcher)
        val assistant = AssistantViewModel(app, repo, dispatcher, textProvider)
        val decisionVm = DecisionViewModel(app, dashboard, schedule, analytics, overrideVm, assistant)

        return Harness(repo, local, backend, decisionVm, dashboard, assistant, overrideVm)
    }

    private data class Harness(
        val repo: FakeAirSafeRepository,
        val local: InMemoryLocalDataSource,
        val backend: FakeConnectivityBackend,
        val decisionVm: DecisionViewModel,
        val dashboardVm: DashboardViewModel,
        val assistantVm: AssistantViewModel,
        val overrideVm: OverrideViewModel,
    ) {
        fun dispose() {
            decisionVm.dashboardViewModel.dispose()
            decisionVm.scheduleViewModel.dispose()
            decisionVm.analyticsViewModel.dispose()
            decisionVm.overrideViewModel.dispose()
            decisionVm.assistantViewModel.dispose()
        }
    }

    @Test
    fun `P3-16 Login flow authenticates user saves encrypted session and handles 401 expiry`() {
        val h = createHarness()
        try {
            val token = createValidJwt()
            h.repo.loginResult =
                Result.success(
                    LoginResponse(
                        token = token,
                        user =
                            AuthenticatedUserDto(
                                email = "coordinator@dms.edu.bd",
                                role = "COORDINATOR",
                                schoolId = "school-dhaka-001",
                                nameBn = "রহিম সমন্বয়ক",
                                nameEn = "Rahim Coordinator",
                                schoolNameBn = "ঢাকা মডেল স্কুল",
                                schoolNameEn = "Dhaka Model School",
                            ),
                    ),
                )
            h.repo.decisionResult =
                Result.success(
                    DecisionResponse(
                        schoolId = "school-dhaka-001",
                        status = "ORANGE",
                        decision = "MODIFY",
                        heatIndexC = 36.2,
                        aqi = 128,
                    ),
                )

            var syncedSchool: String? = null
            h.dashboardVm.authenticateStaff("coordinator@dms.edu.bd", "secret123") { schoolId ->
                syncedSchool = schoolId
            }

            assertEquals("school-dhaka-001", syncedSchool)
            assertEquals(token, h.repo.getAuthToken())
            assertEquals(UserRole.COORDINATOR, h.decisionVm.userSession.value?.role)
            assertEquals("coordinator@dms.edu.bd", h.decisionVm.userSession.value?.email)
            assertNull(h.decisionVm.loginError.value)
            assertNotNull(h.local.sessions["coordinator@dms.edu.bd"])

            // 401 Unauthorized emission clears session, token, overrides, and assistant state
            h.assistantVm.apply {
                // seed assistant question via stream
                h.repo.streamHandler = { _, _, _, _, onComplete, _ ->
                    onComplete(AssistantChatResponse(answer = "Keep kids indoors"))
                    object : CancellableStream {
                        override fun cancel() {}
                    }
                }
            }
            h.decisionVm.submitAssistantQuestion("Can students run outside?", null)
            assertEquals("Can students run outside?", h.decisionVm.assistantUiState.value.submittedQuestion)

            h.repo.emitUnauthorized()

            assertNull(h.repo.getAuthToken())
            assertNull(h.decisionVm.userSession.value)
            assertNotNull(h.decisionVm.loginError.value)
            assertNull(h.decisionVm.assistantUiState.value.submittedQuestion)
        } finally {
            h.dispose()
        }
    }

    @Test
    fun `P3-16 Login flow surfaces mapped error on 401 failure without saving session`() {
        val h = createHarness()
        try {
            val http401 =
                HttpException(
                    Response.error<String>(
                        401,
                        """{"error":"Unauthorized"}""".toResponseBody("application/json".toMediaType()),
                    ),
                )
            h.repo.loginResult = Result.failure(http401)
            if (!h.decisionVm.isBengali.value) h.decisionVm.toggleLanguage()

            h.dashboardVm.authenticateStaff("wrong@dms.edu.bd", "badpass")

            assertNull(h.decisionVm.userSession.value)
            assertNull(h.repo.getAuthToken())
            assertEquals("ইমেইল বা পাসওয়ার্ড ভুল", h.decisionVm.loginError.value)
        } finally {
            h.dispose()
        }
    }

    @Test
    fun `P3-16 Decision flow loads live decision caches it and handles errors cleanly`() {
        val h = createHarness()
        try {
            h.repo.decisionResult =
                Result.success(
                    DecisionResponse(
                        schoolId = "school-dhaka-001",
                        status = "RED",
                        decision = "MOVE_INDOORS",
                        heatIndexC = 42.1,
                        aqi = 178,
                        primaryReason = "Extreme heat and AQI",
                    ),
                )

            h.decisionVm.loadCurrentDecision("school-dhaka-001")

            val success = h.decisionVm.uiState.value as? DecisionUiState.Success
            assertNotNull(success)
            assertEquals("MOVE_INDOORS", success?.data?.decision)
            assertEquals("RED", success?.data?.status)
            assertEquals(178, h.local.decisions["school-dhaka-001"]?.aqi)

            // Network error surfaces localized DecisionUiState.Error
            if (h.decisionVm.isBengali.value) h.decisionVm.toggleLanguage()
            h.repo.decisionResult = Result.failure(UnknownHostException("offline"))
            h.decisionVm.loadCurrentDecision("school-dhaka-001")

            val err = h.decisionVm.uiState.value as? DecisionUiState.Error
            assertNotNull(err)
            assertEquals("No internet connection", err?.message)
        } finally {
            h.dispose()
        }
    }

    @Test
    fun `P3-16 Chat flow streams deltas then completes and falls back offline to policy v1_3`() {
        val h = createHarness()
        try {
            var cancelCount = 0
            h.repo.streamHandler = { _, _, onToolCall, onTokenDelta, onComplete, _ ->
                onToolCall("get_current_decision")
                onTokenDelta("Keep ")
                onTokenDelta("students shaded.")
                onComplete(
                    AssistantChatResponse(
                        answer = "Keep students shaded.",
                        decision = "MODIFY",
                        heatIndexC = 35.4,
                        aqi = 115,
                        citationId = "section_b_heat",
                        policyVersion = "v1.3",
                        suggestedFollowUps = listOf("How long outside?"),
                    ),
                )
                object : CancellableStream {
                    override fun cancel() {
                        cancelCount += 1
                    }
                }
            }

            if (h.decisionVm.isBengali.value) h.decisionVm.toggleLanguage()
            val currentDecision =
                DecisionResponse(
                    schoolId = "school-dhaka-001",
                    status = "ORANGE",
                    decision = "MODIFY",
                    heatIndexC = 35.4,
                    aqi = 115,
                )

            h.decisionVm.submitAssistantQuestion("Should we hold PE outdoors?", currentDecision)

            val chat = h.decisionVm.assistantUiState.value
            assertFalse(chat.isThinking)
            assertFalse(chat.isRuleBasedFallback)
            assertEquals("Should we hold PE outdoors?", chat.submittedQuestion)
            assertEquals("Keep students shaded.", chat.responseAnswer)
            assertEquals("MODIFY", chat.verifiedDecision)
            assertEquals("v1.3", chat.activeCitation?.version)
            assertEquals(listOf("How long outside?"), chat.followUpSuggestions)

            // Stream error triggers deterministic offline fallback with Policy v1.3
            h.repo.streamHandler = { _, _, _, _, _, onError ->
                onError(UnknownHostException("offline"))
                object : CancellableStream {
                    override fun cancel() {
                        cancelCount += 1
                    }
                }
            }

            h.decisionVm.submitAssistantQuestion("What now?", currentDecision)
            val offlineChat = h.decisionVm.assistantUiState.value
            assertTrue(offlineChat.isRuleBasedFallback)
            assertEquals("offline-fallback", offlineChat.usedBedrockModel)
            assertEquals("v1.3", offlineChat.activeCitation?.version)
            assertTrue(offlineChat.responseAnswer?.contains("Offline Policy v1.3") == true)
            assertNotNull(offlineChat.assistantError)

            h.decisionVm.dismissAssistantError()
            assertNull(h.decisionVm.assistantUiState.value.assistantError)
            assertEquals(1, cancelCount)
        } finally {
            h.dispose()
        }
    }

    @Test
    fun `P3-16 Offline flow enforces monotonic cap on PROCEED and fails closed when no cache`() {
        val h = createHarness(activeOnline = true)
        try {
            h.repo.decisionResult =
                Result.success(
                    DecisionResponse(
                        schoolId = "school-dhaka-001",
                        status = "GREEN",
                        decision = "PROCEED",
                        heatIndexC = 28.0,
                        aqi = 55,
                    ),
                )
            h.decisionVm.loadCurrentDecision("school-dhaka-001")
            assertEquals("PROCEED", (h.decisionVm.uiState.value as DecisionUiState.Success).data.decision)

            // Going offline caps PROCEED -> PROCEED_WITH_PRECAUTIONS (YELLOW) with isStale = true
            h.decisionVm.setOfflineMode(true)
            val capped = (h.decisionVm.uiState.value as DecisionUiState.Success).data
            assertEquals("PROCEED_WITH_PRECAUTIONS", capped.decision)
            assertEquals("YELLOW", capped.status)
            assertEquals(true, capped.isStale)
        } finally {
            h.dispose()
        }

        // Fresh offline harness with empty cache must fail closed to UNKNOWN
        val cold = createHarness(activeOnline = false)
        try {
            assertTrue(cold.decisionVm.isOffline.value)
            cold.decisionVm.useOfflineFallback("school-dhaka-001")
            val unknown = (cold.decisionVm.uiState.value as DecisionUiState.Success).data
            assertEquals("UNKNOWN", unknown.decision)
            assertEquals("UNKNOWN", unknown.status)
            assertEquals(true, unknown.isStale)
            assertEquals(true, unknown.isModeled)
            assertFalse(unknown.primaryReason.isNullOrBlank())
        } finally {
            cold.dispose()
        }
    }

    @Test
    fun `P3-18 AuthSessionManager and AirSafeRepositoryImpl centralize token baseUrl and unauthorized reset`() {
        val sessionManager = AuthSessionManager()
        sessionManager.updateToken("  jwt-abc  ")
        assertEquals("jwt-abc", sessionManager.currentToken())

        sessionManager.notifyUnauthorized()
        assertNull(sessionManager.currentToken())

        val repo = AirSafeRepositoryImpl(Application(), sessionManager)
        repo.setAuthToken("jwt-xyz")
        assertEquals("jwt-xyz", repo.getAuthToken())
        assertEquals("jwt-xyz", sessionManager.currentToken())

        sessionManager.updateBaseUrl("https://staging.airsafe.edu.bd/")
        assertEquals("https://staging.airsafe.edu.bd/", sessionManager.currentBaseUrl())
        assertEquals("https://staging.airsafe.edu.bd/", repo.getBaseUrl())

        sessionManager.reportError("offline error")
        assertEquals("offline error", repo.networkErrorState.value)
        repo.clearNetworkError()
        assertNull(repo.networkErrorState.value)
    }

    @Test
    fun `P3-16 Override flow updates override audit logs when coordinator authenticated`() {
        val h = createHarness()
        try {
            h.repo.overrideAuditResult =
                Result.success(
                    OverrideAuditResponse(
                        auditLogs =
                            listOf(
                                OverrideAuditItemDto(
                                    id = "aud-1",
                                    coordinatorEmail = "coord@dms.edu.bd",
                                    policyFloor = "MODIFY",
                                    requestedDecision = "MOVE_INDOORS",
                                    reason = "Visible smoke plume near gate",
                                    timestamp = "2026-11-26T04:00:00Z",
                                ),
                            ),
                    ),
                )

            var localApplied: String? = null
            h.overrideVm.applyCoordinatorOverride(
                schoolId = "school-dhaka-001",
                decision = "MOVE_INDOORS",
                reason = "Visible smoke plume near gate",
                userRole = UserRole.COORDINATOR,
                onLocalOverrideApplied = { localApplied = it },
            )

            assertEquals("MOVE_INDOORS: Visible smoke plume near gate", localApplied)
            assertEquals("MOVE_INDOORS: Visible smoke plume near gate", h.decisionVm.activeOverride.value)
            assertEquals(1, h.decisionVm.overrideAuditLogs.value.size)
        } finally {
            h.dispose()
        }
    }
}
