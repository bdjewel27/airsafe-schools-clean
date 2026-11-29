package com.airsafe.schools.data.local

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import com.airsafe.schools.util.AppLog
import javax.inject.Inject

internal interface ConnectivityBackend {
    fun registerDefaultCallback(callback: ConnectivityManager.NetworkCallback)

    fun unregisterCallback(callback: ConnectivityManager.NetworkCallback)

    fun isActiveNetworkValidated(): Boolean

    fun isNetworkValidated(network: Network): Boolean
}

internal class AndroidConnectivityBackend(
    private val connectivityManager: ConnectivityManager?,
) : ConnectivityBackend {
    override fun registerDefaultCallback(callback: ConnectivityManager.NetworkCallback) {
        connectivityManager?.registerDefaultNetworkCallback(callback)
    }

    override fun unregisterCallback(callback: ConnectivityManager.NetworkCallback) {
        connectivityManager?.unregisterNetworkCallback(callback)
    }

    override fun isActiveNetworkValidated(): Boolean {
        val cm = connectivityManager ?: return false
        val caps = cm.getNetworkCapabilities(cm.activeNetwork)
        return caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
    }

    override fun isNetworkValidated(network: Network): Boolean {
        val cm = connectivityManager ?: return false
        val caps = cm.getNetworkCapabilities(network)
        return caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
    }
}

/**
 * Lifecycle-aware wrapper around [ConnectivityManager.NetworkCallback].
 * Stores the active callback reference and unregisters it cleanly on disposal
 * so ViewModels never leak system connectivity observers.
 */
open class NetworkConnectivityMonitor
    internal constructor(
        private val backendProvider: () -> ConnectivityBackend,
    ) {
        @Inject
        constructor(
            application: Application,
        ) : this(
            backendProvider = {
                val cm =
                    application.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                AndroidConnectivityBackend(cm)
            },
        )

        companion object {
            private const val TAG = "NetConnMonitor"
        }

        private var activeBackend: ConnectivityBackend? = null
        private var networkCallback: ConnectivityManager.NetworkCallback? = null
        private var availabilityListener: ((Boolean) -> Unit)? = null

        val isMonitoring: Boolean
            get() = networkCallback != null

        open fun startMonitoring(onAvailabilityChanged: (Boolean) -> Unit) {
            stopMonitoring()
            availabilityListener = onAvailabilityChanged
            try {
                val backend = backendProvider()
                val callback =
                    object : ConnectivityManager.NetworkCallback() {
                        override fun onAvailable(network: Network) {
                            val isValidated = backend.isNetworkValidated(network)
                            AppLog.d(TAG, "Default network available (validated=$isValidated).")
                            if (isValidated) {
                                availabilityListener?.invoke(true)
                            }
                        }

                        override fun onCapabilitiesChanged(
                            network: Network,
                            networkCapabilities: NetworkCapabilities,
                        ) {
                            val isValidated =
                                networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                            availabilityListener?.invoke(isValidated)
                        }

                        override fun onLost(network: Network) {
                            val stillOnline = backend.isActiveNetworkValidated()
                            AppLog.d(TAG, "Network lost; stillOnline=$stillOnline")
                            availabilityListener?.invoke(stillOnline)
                        }
                    }

                activeBackend = backend
                networkCallback = callback
                backend.registerDefaultCallback(callback)

                if (!backend.isActiveNetworkValidated()) {
                    onAvailabilityChanged(false)
                }
            } catch (e: Exception) {
                AppLog.e(TAG, "Network monitoring setup exception: ", e)
                networkCallback = null
                activeBackend = null
            }
        }

        open fun stopMonitoring() {
            val backend = activeBackend
            val callback = networkCallback
            activeBackend = null
            networkCallback = null
            availabilityListener = null
            if (backend != null && callback != null) {
                try {
                    backend.unregisterCallback(callback)
                } catch (e: IllegalArgumentException) {
                    AppLog.d(TAG, "NetworkCallback already unregistered: ${e.message}")
                } catch (e: Exception) {
                    AppLog.e(TAG, "NetworkCallback unregister failed: ${e.message}", e)
                }
            }
        }
    }
