package com.airsafe.schools.data.notification

import android.content.Context
import androidx.annotation.VisibleForTesting
import com.airsafe.schools.data.api.AirSafeApiClient
import com.airsafe.schools.data.model.PushTokenRequest
import com.airsafe.schools.util.AppLog
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.io.File
import java.io.InputStream

data class FcmRuntimeState(
    val isFcmConfigured: Boolean = false,
    val hasNotificationPermission: Boolean = true,
    val deviceToken: String? = null,
    val isTokenSynced: Boolean = false,
    val lastTokenRefreshMs: Long = 0L,
    val lastDeliveryError: String? = null,
)

/**
 * Step 5.6 + P2-22: Push Notification (FCM), Token Refresh, Permission & Fallback Manager
 *
 * Handles:
 * 1. google-services.json detection and Firebase initialization.
 * 2. Notification runtime permission status tracking (POST_NOTIFICATIONS).
 * 3. Device FCM token registration, local persistence, backend sync, and onNewToken refresh.
 * 4. Delivery & registration failure reporting with graceful fallback to local alerts.
 */
object AirSafeFcmManager {
    private const val TAG = "AirSafeFcmManager"
    private const val PREFS_NAME = "airsafe_fcm_prefs"
    private const val KEY_DEVICE_TOKEN = "fcm_device_token"
    private const val KEY_TOKEN_SYNCED = "fcm_token_synced"
    private const val KEY_TOKEN_REFRESH_MS = "fcm_token_refresh_ms"

    private val syncScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    private var isConfigured: Boolean = false

    @Volatile
    private var deviceToken: String? = null

    private val _state = MutableStateFlow(FcmRuntimeState())
    val state: StateFlow<FcmRuntimeState> = _state.asStateFlow()

    @VisibleForTesting
    internal var mockFcmAvailable: Boolean? = null

    @VisibleForTesting
    internal var activeSchoolIdProvider: (() -> String?)? = null

    /**
     * Checks if FCM push notifications are actively available and configured.
     * Returns false if google-services.json or FirebaseApp configuration is missing.
     */
    fun isFcmAvailable(context: Context? = null): Boolean {
        mockFcmAvailable?.let { return it }
        return isConfigured || (context != null && FirebaseApp.getApps(context).isNotEmpty())
    }

    /**
     * Returns true only when FCM is configured, notification permission is granted,
     * a registration token exists, and no delivery failure is active.
     */
    fun isPushRealtimeHealthy(context: Context? = null): Boolean {
        val current = _state.value
        return isFcmAvailable(context) &&
            current.hasNotificationPermission &&
            !current.deviceToken.isNullOrBlank() &&
            current.lastDeliveryError == null
    }

    fun updateNotificationPermission(granted: Boolean) {
        _state.value = _state.value.copy(hasNotificationPermission = granted)
        if (!granted) {
            AppLog.w(TAG, "POST_NOTIFICATIONS permission denied; background OS notifications blocked.")
        }
    }

    /**
     * Initializes FCM handling and registers device token if google-services.json is present.
     */
    fun initialize(context: Context) {
        restorePersistedToken(context)
        try {
            // 1. Check if already initialized (e.g. by Google Services plugin)
            if (FirebaseApp.getApps(context).isNotEmpty()) {
                isConfigured = true
                _state.value = _state.value.copy(isFcmConfigured = true)
                registerDeviceToken(context)
                return
            }

            // 2. Check if google-services.json is available in assets or files
            val jsonStream = findGoogleServicesJsonStream(context)
            if (jsonStream != null) {
                val initialized = initializeFromStream(context, jsonStream)
                if (initialized) {
                    isConfigured = true
                    _state.value = _state.value.copy(isFcmConfigured = true)
                    registerDeviceToken(context)
                    return
                }
            }

            // 3. Fallback: Check if google_app_id string resource is available
            val appIdResId = context.resources.getIdentifier("google_app_id", "string", context.packageName)
            if (appIdResId != 0) {
                FirebaseApp.initializeApp(context)
                isConfigured = true
                _state.value = _state.value.copy(isFcmConfigured = true)
                registerDeviceToken(context)
                return
            }

            // If neither is present, gracefully mark as unavailable (local notifications fallback)
            isConfigured = false
            _state.value = _state.value.copy(isFcmConfigured = false)
            AppLog.i(
                TAG,
                "google-services.json is missing or unavailable. " +
                    "Push notifications disabled; relying strictly on in-app local notifications.",
            )
        } catch (e: Throwable) {
            isConfigured = false
            _state.value = _state.value.copy(isFcmConfigured = false)
            reportDeliveryFailure(e.javaClass.simpleName)
            AppLog.w(TAG, "FCM initialization fallback: ${e.message}")
        }
    }

    private fun restorePersistedToken(context: Context) {
        try {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val savedToken = prefs.getString(KEY_DEVICE_TOKEN, null)
            val synced = prefs.getBoolean(KEY_TOKEN_SYNCED, false)
            val refreshMs = prefs.getLong(KEY_TOKEN_REFRESH_MS, 0L)
            if (!savedToken.isNullOrBlank()) {
                deviceToken = savedToken
                _state.value =
                    _state.value.copy(
                        deviceToken = savedToken,
                        isTokenSynced = synced,
                        lastTokenRefreshMs = refreshMs,
                    )
            }
        } catch (_: Throwable) {
        }
    }

    private fun persistToken(
        context: Context?,
        token: String,
        synced: Boolean,
        refreshMs: Long,
    ) {
        if (context == null) return
        try {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_DEVICE_TOKEN, token)
                .putBoolean(KEY_TOKEN_SYNCED, synced)
                .putLong(KEY_TOKEN_REFRESH_MS, refreshMs)
                .apply()
        } catch (_: Throwable) {
        }
    }

    private fun findGoogleServicesJsonStream(context: Context): InputStream? {
        // Check assets
        try {
            return context.assets.open("google-services.json")
        } catch (_: Throwable) {
            // Not in assets
        }

        // Check internal filesDir
        val localFile = File(context.filesDir, "google-services.json")
        if (localFile.exists()) {
            try {
                return localFile.inputStream()
            } catch (_: Throwable) {
            }
        }

        return null
    }

    fun initializeFromStream(
        context: Context?,
        inputStream: InputStream,
    ): Boolean {
        return try {
            val content = inputStream.bufferedReader().use { it.readText() }
            val root = com.google.gson.JsonParser.parseString(content).asJsonObject
            val projectInfo = root.getAsJsonObject("project_info")
            val projectId = projectInfo?.get("project_id")?.asString ?: ""
            val projectNumber = projectInfo?.get("project_number")?.asString ?: ""

            val clientArr = root.getAsJsonArray("client")
            if (clientArr == null || clientArr.size() == 0) return false
            val clientObj = clientArr[0].asJsonObject
            val clientInfo = clientObj.getAsJsonObject("client_info")
            val appId = clientInfo?.get("mobilesdk_app_id")?.asString ?: ""

            val apiKeyArr = clientObj.getAsJsonArray("api_key")
            val apiKey = apiKeyArr?.get(0)?.asJsonObject?.get("current_key")?.asString ?: ""

            if (appId.isBlank() || apiKey.isBlank() || projectId.isBlank()) {
                return false
            }

            if (context != null) {
                val options =
                    FirebaseOptions.Builder()
                        .setApplicationId(appId)
                        .setApiKey(apiKey)
                        .setProjectId(projectId)
                        .apply {
                            if (projectNumber.isNotBlank()) {
                                setGcmSenderId(projectNumber)
                            }
                        }
                        .build()

                if (FirebaseApp.getApps(context).isEmpty()) {
                    FirebaseApp.initializeApp(context, options)
                }
            }
            isConfigured = true
            AppLog.i(TAG, "Firebase initialized successfully from google-services.json (project: $projectId)")
            true
        } catch (e: Throwable) {
            AppLog.e(TAG, "Failed to parse or initialize google-services.json: ${e.message}", e)
            false
        }
    }

    private fun registerDeviceToken(context: Context? = null) {
        try {
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                if (task.isSuccessful && !task.result.isNullOrBlank()) {
                    onNewToken(context, task.result)
                } else {
                    val errReason = task.exception?.javaClass?.simpleName ?: "TokenFetchFailed"
                    reportDeliveryFailure(errReason)
                    AppLog.w(TAG, "Fetching FCM registration token failed: ${task.exception?.message}")
                }
            }
        } catch (e: Throwable) {
            reportDeliveryFailure(e.javaClass.simpleName)
            AppLog.w(TAG, "Register device token error: ${e.message}")
        }
    }

    fun onNewToken(
        context: Context?,
        token: String,
    ) {
        val clean = token.trim()
        if (clean.length < 10) {
            reportDeliveryFailure("InvalidToken")
            return
        }
        val nowMs = System.currentTimeMillis()
        deviceToken = clean
        persistToken(context, clean, synced = false, refreshMs = nowMs)
        _state.value =
            _state.value.copy(
                deviceToken = clean,
                isTokenSynced = false,
                lastTokenRefreshMs = nowMs,
                lastDeliveryError = null,
            )
        AppLog.d(TAG, "Updated FCM device token (len=${clean.length})")

        val schoolId = activeSchoolIdProvider?.invoke()
        if (!schoolId.isNullOrBlank() && !AirSafeApiClient.authToken.isNullOrBlank()) {
            syncScope.launch {
                syncTokenWithBackend(schoolId, context)
            }
        }
    }

    suspend fun syncTokenWithBackend(
        schoolId: String,
        context: Context? = null,
        repository: com.airsafe.schools.data.repository.AirSafeRepository? = null,
    ): Boolean {
        val token = deviceToken ?: return false
        val currentAuth = repository?.getAuthToken() ?: AirSafeApiClient.authToken
        if (currentAuth.isNullOrBlank()) return false
        return try {
            if (repository != null) {
                repository.registerPushToken(
                    schoolId = schoolId,
                    request = PushTokenRequest(token = token, platform = "android"),
                )
            } else {
                AirSafeApiClient.service.registerPushToken(
                    schoolId = schoolId,
                    request = PushTokenRequest(token = token, platform = "android"),
                )
            }
            persistToken(context, token, synced = true, refreshMs = _state.value.lastTokenRefreshMs)
            _state.value = _state.value.copy(isTokenSynced = true, lastDeliveryError = null)
            true
        } catch (e: Throwable) {
            reportDeliveryFailure(e.javaClass.simpleName)
            AppLog.w(TAG, "Failed to sync FCM token for $schoolId: ${e.message}")
            false
        }
    }

    fun reportDeliveryFailure(errorReason: String) {
        _state.value = _state.value.copy(lastDeliveryError = errorReason)
    }

    fun clearDeliveryFailure() {
        _state.value = _state.value.copy(lastDeliveryError = null)
    }

    @VisibleForTesting
    fun resetForTests() {
        isConfigured = false
        deviceToken = null
        mockFcmAvailable = null
        activeSchoolIdProvider = null
        _state.value = FcmRuntimeState()
    }

    fun getDeviceToken(): String? = deviceToken
}
