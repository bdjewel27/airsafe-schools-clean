package com.airsafe.schools.data.repository

import android.app.Application
import android.content.Context
import com.airsafe.schools.R
import com.airsafe.schools.data.api.AirSafeApiClient
import com.airsafe.schools.data.api.AirSafeApiService
import com.airsafe.schools.data.api.AuthSessionManager
import com.airsafe.schools.data.model.AnalyticsResponseDto
import com.airsafe.schools.data.model.AssistantChatRequest
import com.airsafe.schools.data.model.AssistantChatResponse
import com.airsafe.schools.data.model.DecisionResponse
import com.airsafe.schools.data.model.LoginRequest
import com.airsafe.schools.data.model.LoginResponse
import com.airsafe.schools.data.model.NoteRequest
import com.airsafe.schools.data.model.NotesListResponse
import com.airsafe.schools.data.model.OverrideAuditResponse
import com.airsafe.schools.data.model.OverrideRequest
import com.airsafe.schools.data.model.PushTokenRequest
import com.airsafe.schools.data.model.RoutineUpdateRequest
import com.airsafe.schools.data.model.SensorSitesResponse
import com.airsafe.schools.data.model.StaffInviteRequest
import com.airsafe.schools.data.model.StaffListResponse
import com.airsafe.schools.data.model.TrendsResponseDto
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import retrofit2.HttpException
import javax.inject.Inject
import javax.inject.Singleton

fun interface CancellableStream {
    fun cancel()
}

/**
 * Single Repository abstraction isolating ViewModels and UI from global HTTP client state,
 * mutable token storage, SSE transport details, and localized network error mapping.
 */
interface AirSafeRepository {
    val authTokenFlow: StateFlow<String?>
    val unauthorizedEvents: SharedFlow<Unit>
    val networkErrorState: StateFlow<String?>

    fun initialize(context: Context)

    fun getBaseUrl(): String

    fun setBaseUrl(url: String)

    fun setAuthToken(token: String?)

    fun getAuthToken(): String?

    fun clearNetworkError()

    fun mapNetworkError(
        throwable: Throwable,
        isBengali: Boolean,
    ): String

    fun mapLoginError(
        throwable: Throwable,
        isBengali: Boolean,
    ): String

    suspend fun login(request: LoginRequest): LoginResponse

    suspend fun getCurrentDecision(schoolId: String): DecisionResponse

    suspend fun getSensorSites(schoolId: String): SensorSitesResponse

    suspend fun getAnalytics(schoolId: String): AnalyticsResponseDto

    suspend fun getTrends(
        schoolId: String,
        range: String,
        siteId: String?,
        compareSiteId: String?,
    ): TrendsResponseDto

    suspend fun getNotes(schoolId: String): NotesListResponse

    suspend fun submitNote(
        schoolId: String,
        request: NoteRequest,
    ): Map<String, Any>

    suspend fun updateRoutine(
        schoolId: String,
        request: RoutineUpdateRequest,
    ): Map<String, Any>

    suspend fun getStaff(schoolId: String): StaffListResponse

    suspend fun inviteStaff(
        schoolId: String,
        request: StaffInviteRequest,
    ): Map<String, Any>

    suspend fun getOverrideAuditLogs(schoolId: String): OverrideAuditResponse

    suspend fun submitOverride(
        schoolId: String,
        request: OverrideRequest,
    ): Map<String, Any>

    suspend fun registerPushToken(
        schoolId: String,
        request: PushTokenRequest,
    ): Map<String, Any>

    fun streamAssistantChat(
        schoolId: String,
        request: AssistantChatRequest,
        onToolCall: (String) -> Unit,
        onTokenDelta: (String) -> Unit,
        onComplete: (AssistantChatResponse) -> Unit,
        onError: (Throwable) -> Unit,
    ): CancellableStream
}

@Singleton
class AirSafeRepositoryImpl
    @Inject
    constructor(
        private val application: Application,
        private val authSessionManager: AuthSessionManager,
    ) : AirSafeRepository {
        init {
            AirSafeApiClient.attachSessionManager(authSessionManager)
        }

        private val api: AirSafeApiService
            get() = AirSafeApiClient.service

        override val authTokenFlow: StateFlow<String?>
            get() = authSessionManager.authToken

        override val unauthorizedEvents: SharedFlow<Unit>
            get() = authSessionManager.unauthorizedEvents

        override val networkErrorState: StateFlow<String?>
            get() = authSessionManager.lastNetworkError

        override fun initialize(context: Context) {
            AirSafeApiClient.init(context)
        }

        override fun getBaseUrl(): String = authSessionManager.currentBaseUrl()

        override fun setBaseUrl(url: String) {
            AirSafeApiClient.setBaseUrl(url, application)
        }

        override fun setAuthToken(token: String?) {
            authSessionManager.updateToken(token)
        }

        override fun getAuthToken(): String? = authSessionManager.currentToken()

        override fun clearNetworkError() {
            authSessionManager.clearError()
        }

        override fun mapNetworkError(
            throwable: Throwable,
            isBengali: Boolean,
        ): String = authSessionManager.resolveErrorMessage(application, throwable, isBengali)

        override fun mapLoginError(
            throwable: Throwable,
            isBengali: Boolean,
        ): String {
            val httpCode = (throwable as? HttpException)?.code()
            val msg =
                when {
                    httpCode == 401 || httpCode == 403 ->
                        application.getString(R.string.err_auth_invalid_credentials_format, httpCode)
                    httpCode == 429 ->
                        application.getString(R.string.err_auth_rate_limited)
                    else ->
                        authSessionManager.resolveErrorMessage(application, throwable, isBengali)
                }
            authSessionManager.reportError(msg)
            return msg
        }

        override suspend fun login(request: LoginRequest): LoginResponse = api.login(request)

        override suspend fun getCurrentDecision(schoolId: String): DecisionResponse = api.getCurrentDecision(schoolId)

        override suspend fun getSensorSites(schoolId: String): SensorSitesResponse = api.getSensorSites(schoolId)

        override suspend fun getAnalytics(schoolId: String): AnalyticsResponseDto = api.getAnalytics(schoolId)

        override suspend fun getTrends(
            schoolId: String,
            range: String,
            siteId: String?,
            compareSiteId: String?,
        ): TrendsResponseDto = api.getTrends(schoolId, range, siteId, compareSiteId)

        override suspend fun getNotes(schoolId: String): NotesListResponse = api.getNotes(schoolId)

        override suspend fun submitNote(
            schoolId: String,
            request: NoteRequest,
        ): Map<String, Any> = api.submitNote(schoolId, request)

        override suspend fun updateRoutine(
            schoolId: String,
            request: RoutineUpdateRequest,
        ): Map<String, Any> = api.updateRoutine(schoolId, request)

        override suspend fun getStaff(schoolId: String): StaffListResponse = api.getStaff(schoolId)

        override suspend fun inviteStaff(
            schoolId: String,
            request: StaffInviteRequest,
        ): Map<String, Any> = api.inviteStaff(schoolId, request)

        override suspend fun getOverrideAuditLogs(schoolId: String): OverrideAuditResponse = api.getOverrideAuditLogs(schoolId)

        override suspend fun submitOverride(
            schoolId: String,
            request: OverrideRequest,
        ): Map<String, Any> = api.submitOverride(schoolId, request)

        override suspend fun registerPushToken(
            schoolId: String,
            request: PushTokenRequest,
        ): Map<String, Any> = api.registerPushToken(schoolId, request)

        override fun streamAssistantChat(
            schoolId: String,
            request: AssistantChatRequest,
            onToolCall: (String) -> Unit,
            onTokenDelta: (String) -> Unit,
            onComplete: (AssistantChatResponse) -> Unit,
            onError: (Throwable) -> Unit,
        ): CancellableStream {
            val eventSource =
                AirSafeApiClient.streamAssistantChat(
                    schoolId = schoolId,
                    request = request,
                    onToolCall = onToolCall,
                    onTokenDelta = onTokenDelta,
                    onComplete = onComplete,
                    onError = onError,
                )
            return CancellableStream { eventSource.cancel() }
        }
    }
