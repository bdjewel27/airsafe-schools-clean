package com.airsafe.schools

import android.net.ConnectivityManager
import android.net.Network
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.ViewModel
import com.airsafe.schools.data.local.ConnectivityBackend
import com.airsafe.schools.data.local.NetworkConnectivityMonitor
import com.airsafe.schools.ui.viewmodel.AnalyticsViewModel
import com.airsafe.schools.ui.viewmodel.AssistantViewModel
import com.airsafe.schools.ui.viewmodel.DashboardViewModel
import com.airsafe.schools.ui.viewmodel.DecisionViewModel
import com.airsafe.schools.ui.viewmodel.OverrideViewModel
import com.airsafe.schools.ui.viewmodel.ScheduleViewModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import javax.inject.Inject

class ViewModelLifecycleTest {
    private class FakeConnectivityBackend(
        var activeValidated: Boolean = true,
    ) : ConnectivityBackend {
        val registeredCallbacks = mutableListOf<ConnectivityManager.NetworkCallback>()
        val unregisteredCallbacks = mutableListOf<ConnectivityManager.NetworkCallback>()

        override fun registerDefaultCallback(callback: ConnectivityManager.NetworkCallback) {
            registeredCallbacks.add(callback)
        }

        override fun unregisterCallback(callback: ConnectivityManager.NetworkCallback) {
            unregisteredCallbacks.add(callback)
        }

        override fun isActiveNetworkValidated(): Boolean = activeValidated

        override fun isNetworkValidated(network: Network): Boolean = activeValidated
    }

    @Test
    fun `P3-13 NetworkConnectivityMonitor registers and unregisters callback cleanly across lifecycle`() {
        val fakeBackend = FakeConnectivityBackend(activeValidated = false)
        val monitor = NetworkConnectivityMonitor { fakeBackend }
        val events = mutableListOf<Boolean>()

        assertFalse(monitor.isMonitoring)

        monitor.startMonitoring { isOnline -> events.add(isOnline) }
        assertTrue(monitor.isMonitoring)
        assertEquals(1, fakeBackend.registeredCallbacks.size)
        assertEquals(0, fakeBackend.unregisteredCallbacks.size)
        assertEquals(listOf(false), events)

        val firstCallback = fakeBackend.registeredCallbacks.first()

        // Re-registering unregisters the previous callback first so callbacks never stack/leak
        fakeBackend.activeValidated = true
        monitor.startMonitoring { isOnline -> events.add(isOnline) }
        assertTrue(monitor.isMonitoring)
        assertEquals(2, fakeBackend.registeredCallbacks.size)
        assertEquals(1, fakeBackend.unregisteredCallbacks.size)
        assertSame(firstCallback, fakeBackend.unregisteredCallbacks.first())
        val secondCallback = fakeBackend.registeredCallbacks[1]
        assertNotSame(firstCallback, secondCallback)

        // stopMonitoring unregisters active callback and is idempotent
        monitor.stopMonitoring()
        monitor.stopMonitoring()
        assertFalse(monitor.isMonitoring)
        assertEquals(2, fakeBackend.unregisteredCallbacks.size)
        assertSame(secondCallback, fakeBackend.unregisteredCallbacks[1])
    }

    @Test
    fun `P3-13 DecisionViewModel injects ViewModelScoped delegates via Hilt instead of constructing ViewModels directly`() {
        assertTrue(AndroidViewModel::class.java.isAssignableFrom(DecisionViewModel::class.java))
        assertFalse(ViewModel::class.java.isAssignableFrom(DashboardViewModel::class.java))
        assertFalse(ViewModel::class.java.isAssignableFrom(ScheduleViewModel::class.java))
        assertFalse(ViewModel::class.java.isAssignableFrom(AnalyticsViewModel::class.java))
        assertFalse(ViewModel::class.java.isAssignableFrom(OverrideViewModel::class.java))

        val decisionCtor =
            DecisionViewModel::class.java.constructors.first { ctor ->
                ctor.isAnnotationPresent(Inject::class.java)
            }
        assertTrue(decisionCtor.isAnnotationPresent(Inject::class.java))

        val paramTypes = decisionCtor.parameterTypes.toList()
        assertTrue(paramTypes.contains(DashboardViewModel::class.java))
        assertTrue(paramTypes.contains(ScheduleViewModel::class.java))
        assertTrue(paramTypes.contains(AnalyticsViewModel::class.java))
        assertTrue(paramTypes.contains(OverrideViewModel::class.java))
        assertTrue(paramTypes.contains(AssistantViewModel::class.java))

        val dashboardCtor =
            DashboardViewModel::class.java.constructors.first { ctor ->
                ctor.isAnnotationPresent(Inject::class.java)
            }
        assertTrue(dashboardCtor.isAnnotationPresent(Inject::class.java))
        assertTrue(dashboardCtor.parameterTypes.contains(NetworkConnectivityMonitor::class.java))
    }

    @Test
    fun `P3-13 Delegates expose explicit dispose and DecisionViewModel overrides onCleared for cleanup`() {
        val delegates =
            listOf(
                DashboardViewModel::class.java,
                ScheduleViewModel::class.java,
                AnalyticsViewModel::class.java,
                OverrideViewModel::class.java,
                AssistantViewModel::class.java,
            )

        delegates.forEach { delegateClass ->
            val disposeMethod = delegateClass.getDeclaredMethod("dispose")
            assertEquals("void", disposeMethod.returnType.name)
        }

        val decisionOnCleared = DecisionViewModel::class.java.getDeclaredMethod("onCleared")
        assertEquals(DecisionViewModel::class.java, decisionOnCleared.declaringClass)
    }
}
