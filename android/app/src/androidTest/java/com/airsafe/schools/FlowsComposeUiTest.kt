package com.airsafe.schools

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.airsafe.schools.data.local.AirSafeLocalDataSource
import com.airsafe.schools.data.local.ConnectivityBackend
import com.airsafe.schools.data.local.NetworkConnectivityMonitor
import com.airsafe.schools.data.model.AnalyticsResponseDto
import com.airsafe.schools.data.model.AssistantChatRequest
import com.airsafe.schools.data.model.AssistantChatResponse
import com.airsafe.schools.data.model.AuthenticatedUserDto
import com.airsafe.schools.data.model.DecisionResponse
import com.airsafe.schools.data.model.LoginRequest
import com.airsafe.schools.data.model.LoginResponse
import com.airsafe.schools.data.model.NoteItemDto
import com.airsafe.schools.data.model.NoteRequest
import com.airsafe.schools.data.model.NotesListResponse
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
import com.airsafe.schools.data.repository.CancellableStream
import com.airsafe.schools.ui.screens.AssistantScreen
import com.airsafe.schools.ui.screens.DecisionCardScreen
import com.airsafe.schools.ui.screens.LoginScreen
import com.airsafe.schools.ui.theme.AirSafeTheme
import com.airsafe.schools.ui.viewmodel.AnalyticsViewModel
import com.airsafe.schools.ui.viewmodel.AssistantViewModel
import com.airsafe.schools.ui.viewmodel.DashboardViewModel
import com.airsafe.schools.ui.viewmodel.DecisionViewModel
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
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import retrofit2.HttpException
import retrofit2.Response
import java.net.UnknownHostException

@RunWith(AndroidJUnit4::class)
class FlowsComposeUiTest {
    @get:Rule
    val composeTestRule = createComposeRule()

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

    private class FakeConnectivityBackend(
        var activeValidated: Boolean = true,
    ) : ConnectivityBackend {
        override fun registerDefaultCallback(callback: ConnectivityManager.NetworkCallback) {}

        override fun unregisterCallback(callback: ConnectivityManager.NetworkCallback) {}

        override fun isActiveNetworkValidated(): Boolean = activeValidated

        override fun isNetworkValidated(network: Network): Boolean = activeValidated
    }

    private class FakeAirSafeRepository : AirSafeRepository {
        private val _authTokenFlow = MutableStateFlow<String?>(null)
        override val authTokenFlow: StateFlow<String?> = _authTokenFlow.asStateFlow()

        private val _unauthorizedEvents = MutableSharedFlow<Unit>(extraBufferCapacity = 4)
        override val unauthorizedEvents: SharedFlow<Unit> = _unauthorizedEvents.asSharedFlow()

        private val _networkErrorState = MutableStateFlow<String?>(null)
        override val networkErrorState: StateFlow<String?> = _networkErrorState.asStateFlow()

        private var baseUrl = "https://api.example.test/"

        var loginResult: Result<LoginResponse> =
            Result.failure(IllegalStateException("Unconfigured"))
        var decisionResult: Result<DecisionResponse> =
            Result.success(
                DecisionResponse(
                    schoolId = "school-dhaka-001",
                    schoolName = "Dhaka Model School",
                    status = "GREEN",
                    decision = "PROCEED",
                    heatIndexC = 28.4,
                    aqi = 62,
                    primaryReason = "Safe outdoor telemetry",
                    isModeled = false,
                    lastUpdated = "2026-11-26T04:00:00Z",
                ),
            )
        var chatResult: Result<AssistantChatResponse> =
            Result.success(
                AssistantChatResponse(
                    answer = "Outdoor PE is permitted under mild heat.",
                    decision = "PROCEED",
                    heatIndexC = 28.4,
                    aqi = 62,
                    citationId = "section_a_outdoor",
                    policyVersion = "v1.3",
                ),
            )

        override fun initialize(context: Context) {}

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

        override fun mapNetworkError(
            throwable: Throwable,
            isBengali: Boolean,
        ): String = if (isBengali) "ইন্টারনেট সংযোগ নেই" else "No internet connection"

        override fun mapLoginError(
            throwable: Throwable,
            isBengali: Boolean,
        ): String = if (isBengali) "ইমেইল বা পাসওয়ার্ড ভুল" else "Invalid email or password"

        override suspend fun login(request: LoginRequest): LoginResponse = loginResult.getOrThrow()

        override suspend fun getCurrentDecision(schoolId: String): DecisionResponse = decisionResult.getOrThrow()

        override suspend fun getSensorSites(schoolId: String): SensorSitesResponse = SensorSitesResponse(emptyList())

        override suspend fun getAnalytics(schoolId: String): AnalyticsResponseDto = AnalyticsResponseDto(periodBn = null, periodEn = null)

        override suspend fun getTrends(
            schoolId: String,
            range: String,
            siteId: String?,
            compareSiteId: String?,
        ): TrendsResponseDto = TrendsResponseDto(schoolId = schoolId, points = emptyList())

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

        override suspend fun getOverrideAuditLogs(schoolId: String): OverrideAuditResponse = OverrideAuditResponse(auditLogs = emptyList())

        override suspend fun submitOverride(
            schoolId: String,
            request: OverrideRequest,
        ): Map<String, Any> = mapOf("ok" to true)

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
            chatResult
                .onSuccess { resp ->
                    onToolCall("get_current_decision")
                    onTokenDelta(resp.answer.orEmpty())
                    onComplete(resp)
                }
                .onFailure { err ->
                    onError(err)
                }
            return object : CancellableStream {
                override fun cancel() {}
            }
        }
    }

    private fun createViewModel(
        repo: FakeAirSafeRepository,
        activeOnline: Boolean = true,
    ): Pair<Context, DecisionViewModel> {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val local = InMemoryLocalDataSource()
        val backend = FakeConnectivityBackend(activeValidated = activeOnline)
        val monitor = NetworkConnectivityMonitor { backend }
        val dispatcher = Dispatchers.Unconfined
        val dashboard = DashboardViewModel(app, local, monitor, repo, dispatcher)
        val schedule = ScheduleViewModel(app, local, repo, dispatcher)
        val analytics = AnalyticsViewModel(app, repo, dispatcher)
        val overrideVm = OverrideViewModel(app, repo, dispatcher)
        val assistant = AssistantViewModel(app, repo, dispatcher)
        val vm = DecisionViewModel(app, dashboard, schedule, analytics, overrideVm, assistant)
        if (vm.isBengali.value) vm.toggleLanguage()
        return app to vm
    }

    @Test
    fun loginScreen_rendersFailureMessageThenAuthenticatesCoordinator() {
        val repo = FakeAirSafeRepository()
        repo.loginResult =
            Result.failure(
                HttpException(
                    Response.error<String>(401, "{}".toResponseBody("application/json".toMediaType())),
                ),
            )
        val (ctx, vm) = createViewModel(repo)

        composeTestRule.setContent {
            AirSafeTheme {
                LoginScreen(viewModel = vm)
            }
        }

        val emailLabel = ctx.getString(R.string.login_email_label)
        val passwordLabel = ctx.getString(R.string.login_password_label)
        val signInLabel = ctx.getString(R.string.login_btn_signin)

        composeTestRule.onNodeWithText(emailLabel).performTextInput("coordinator@dms.edu.bd")
        composeTestRule.onNodeWithText(passwordLabel).performTextInput("wrong-pass")
        composeTestRule.onNodeWithText(signInLabel).performClick()

        composeTestRule.onNodeWithText("Invalid email or password").assertIsDisplayed()

        // Valid login clears error and updates UserSession role
        val validSampleJwt =
            listOf("eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJjb29yZCIsImV4cCI6OTk5OTk5OTk5OX0", "sig").joinToString(".")
        repo.loginResult =
            Result.success(
                LoginResponse(
                    token = validSampleJwt,
                    user =
                        AuthenticatedUserDto(
                            email = "coordinator@dms.edu.bd",
                            role = "COORDINATOR",
                            schoolId = "school-dhaka-001",
                            nameBn = "রহিম",
                            nameEn = "Rahim",
                            schoolNameBn = "ঢাকা মডেল স্কুল",
                            schoolNameEn = "Dhaka Model School",
                        ),
                ),
            )
        composeTestRule.onNodeWithText(signInLabel).performClick()
        composeTestRule.waitForIdle()

        assertEquals(UserRole.COORDINATOR, vm.userSession.value?.role)
        assertNull(vm.loginError.value)
    }

    @Test
    fun decisionCardScreen_showsLiveDecisionAndCapsProceedWhenSwitchingOffline() {
        val repo = FakeAirSafeRepository()
        val (ctx, vm) = createViewModel(repo)
        vm.loadCurrentDecision("school-dhaka-001")

        composeTestRule.setContent {
            AirSafeTheme {
                DecisionCardScreen(viewModel = vm)
            }
        }

        composeTestRule.onAllNodesWithText(ctx.getString(R.string.decision_proceed_title), substring = true)
            .onFirst()
            .assertIsDisplayed()
        composeTestRule.onNodeWithText(ctx.getString(R.string.status_online), substring = true)
            .assertIsDisplayed()

        composeTestRule.runOnUiThread {
            vm.setOfflineMode(true)
        }
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithText(ctx.getString(R.string.status_offline), substring = true)
            .assertIsDisplayed()
        composeTestRule.onAllNodesWithText(ctx.getString(R.string.decision_precautions_title), substring = true)
            .onFirst()
            .assertIsDisplayed()
    }

    @Test
    fun assistantScreen_submitsQuestionStreamsAnswerAndHandlesOfflineFallback() {
        val repo = FakeAirSafeRepository()
        val (ctx, vm) = createViewModel(repo)
        vm.loadCurrentDecision("school-dhaka-001")

        composeTestRule.setContent {
            AirSafeTheme {
                AssistantScreen(viewModel = vm)
            }
        }

        val placeholder = ctx.getString(R.string.assistant_placeholder)
        val sendCd = ctx.getString(R.string.cd_send_message)

        composeTestRule.onNodeWithText(placeholder).performTextInput("Can we play football outside?")
        composeTestRule.onNodeWithContentDescription(sendCd).performClick()
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithText("Can we play football outside?").performScrollTo().assertIsDisplayed()
        composeTestRule.onNodeWithText("Outdoor PE is permitted under mild heat.", substring = true)
            .performScrollTo()
            .assertIsDisplayed()

        // Simulate offline chat error -> deterministic fallback + dismissible error card
        repo.chatResult = Result.failure(UnknownHostException("offline"))
        composeTestRule.onNodeWithText(placeholder).performTextInput("What if offline?")
        composeTestRule.onNodeWithContentDescription(sendCd).performClick()
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithText(ctx.getString(R.string.assistant_source_rule_based))
            .performScrollTo()
            .assertIsDisplayed()
        composeTestRule.onNodeWithContentDescription(ctx.getString(R.string.dialog_dismiss))
            .performScrollTo()
            .performClick()
        composeTestRule.waitForIdle()
        assertNull(vm.assistantUiState.value.assistantError)
    }
}
