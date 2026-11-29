package com.airsafe.schools.data.api

import android.content.Context
import com.airsafe.schools.data.model.resolveLocalizedNetworkError
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Thread-safe centralized holder for mutable authentication token, active base URL,
 * unauthorized session signals (HTTP 401), and unified localized network error mapping.
 */
@Singleton
class AuthSessionManager
    @Inject
    constructor() {
        private val _authToken = MutableStateFlow<String?>(null)
        val authToken: StateFlow<String?> = _authToken.asStateFlow()

        private val _baseUrl = MutableStateFlow(AirSafeApiClient.AWS_LIVE_BASE_URL)
        val baseUrl: StateFlow<String> = _baseUrl.asStateFlow()

        private val _unauthorizedEvents = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val unauthorizedEvents: SharedFlow<Unit> = _unauthorizedEvents.asSharedFlow()

        private val _lastNetworkError = MutableStateFlow<String?>(null)
        val lastNetworkError: StateFlow<String?> = _lastNetworkError.asStateFlow()

        fun currentToken(): String? = _authToken.value

        fun currentBaseUrl(): String = _baseUrl.value

        fun updateToken(token: String?) {
            val clean = token?.trim()?.takeIf { it.isNotEmpty() }
            _authToken.value = clean
        }

        fun updateBaseUrl(url: String) {
            _baseUrl.value = url
        }

        fun notifyUnauthorized() {
            _authToken.value = null
            _unauthorizedEvents.tryEmit(Unit)
        }

        fun reportError(message: String?) {
            _lastNetworkError.value = message
        }

        fun clearError() {
            _lastNetworkError.value = null
        }

        fun resolveErrorMessage(
            context: Context,
            throwable: Throwable,
            isBengali: Boolean,
        ): String {
            val resolved = resolveLocalizedNetworkError(context, throwable, isBengali)
            _lastNetworkError.value = resolved
            return resolved
        }
    }
