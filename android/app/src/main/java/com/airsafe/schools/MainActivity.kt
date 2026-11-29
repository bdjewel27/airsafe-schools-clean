package com.airsafe.schools

import android.Manifest
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ShowChart
import androidx.compose.material.icons.filled.DateRange
import androidx.compose.material.icons.filled.Group
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarDefaults
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.airsafe.schools.data.model.UserRole
import com.airsafe.schools.ui.screens.AssistantScreen
import com.airsafe.schools.ui.screens.DecisionCardScreen
import com.airsafe.schools.ui.screens.LoginScreen
import com.airsafe.schools.ui.screens.SchoolAnalyticsScreen
import com.airsafe.schools.ui.screens.StaffManagementScreen
import com.airsafe.schools.ui.screens.TrendsScreen
import com.airsafe.schools.ui.theme.AirSafeTheme
import com.airsafe.schools.ui.theme.SafeGreen
import com.airsafe.schools.ui.viewmodel.AppTab
import com.airsafe.schools.ui.viewmodel.DecisionViewModel
import dagger.hilt.android.AndroidEntryPoint
import java.util.Locale

@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    private val viewModel: DecisionViewModel by viewModels()
    private val requestNotificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            com.airsafe.schools.data.notification.AirSafeFcmManager.updateNotificationPermission(granted)
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Initialize Notification Channel for F-02 Danger Alerts
        com.airsafe.schools.data.notification.AirSafeNotificationHelper.createNotificationChannel(this)

        // Step 5.6 + P2-22: Initialize FCM Manager, track POST_NOTIFICATIONS permission & register token
        com.airsafe.schools.data.notification.AirSafeFcmManager.activeSchoolIdProvider = {
            viewModel.userSession.value?.schoolId
        }
        com.airsafe.schools.data.notification.AirSafeFcmManager.initialize(this)

        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
            val granted =
                ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
                    PackageManager.PERMISSION_GRANTED
            com.airsafe.schools.data.notification.AirSafeFcmManager.updateNotificationPermission(granted)
            if (!granted) {
                requestNotificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        } else {
            com.airsafe.schools.data.notification.AirSafeFcmManager.updateNotificationPermission(true)
        }

        handleNotificationIntent(intent)

        setContent {
            val isBengali by viewModel.isBengali.collectAsState()
            val targetLocale = Locale(if (isBengali) "bn" else "en")
            Locale.setDefault(targetLocale)
            val config =
                Configuration(resources.configuration).apply {
                    setLocale(targetLocale)
                }
            val localizedContext = createConfigurationContext(config)

            CompositionLocalProvider(
                LocalContext provides localizedContext,
                LocalConfiguration provides config,
            ) {
                AirSafeTheme {
                    val userSession by viewModel.userSession.collectAsState()
                    val isRestoringSession by viewModel.isRestoringSession.collectAsState()

                    // F-01 & P2-11: Wait for Keystore session restore before gating unauthenticated users to LoginScreen
                    if (isRestoringSession) {
                        Surface(modifier = Modifier.fillMaxSize()) {
                            Box(
                                modifier = Modifier.fillMaxSize(),
                                contentAlignment = Alignment.Center,
                            ) {
                                CircularProgressIndicator(color = SafeGreen)
                            }
                        }
                    } else if (userSession == null) {
                        LoginScreen(viewModel = viewModel)
                    } else {
                        MainContainer(viewModel = viewModel)
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        val activeSession = viewModel.userSession.value
        if (activeSession != null) {
            viewModel.startForegroundSync(activeSession.schoolId)
        }
    }

    override fun onPause() {
        super.onPause()
        viewModel.stopForegroundSync()
    }

    override fun onDestroy() {
        com.airsafe.schools.data.notification.AirSafeFcmManager.activeSchoolIdProvider = null
        super.onDestroy()
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleNotificationIntent(intent)
    }

    private fun handleNotificationIntent(intent: android.content.Intent?) {
        if (intent == null) return
        val showExplanation = intent.getBooleanExtra("SHOW_EXPLANATION", false)
        val targetScreen = intent.getStringExtra("target_screen")
        if (showExplanation || targetScreen == "EXPLANATION") {
            viewModel.triggerExplanationFromNotification()
        }
    }
}

@Composable
fun MainContainer(viewModel: DecisionViewModel) {
    val currentTab by viewModel.currentTab.collectAsState()
    val isBengali by viewModel.isBengali.collectAsState()
    val userSession by viewModel.userSession.collectAsState()
    val isCoordinator = userSession?.role == UserRole.COORDINATOR

    Scaffold(
        modifier = Modifier.fillMaxSize(),
        bottomBar = {
            val fontScale = LocalDensity.current.fontScale
            if (fontScale >= 1.4f) {
                Surface(
                    color = NavigationBarDefaults.containerColor,
                    tonalElevation = NavigationBarDefaults.Elevation,
                ) {
                    Row(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .navigationBarsPadding()
                                .horizontalScroll(rememberScrollState())
                                .selectableGroup()
                                .heightIn(min = 84.dp)
                                .padding(horizontal = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        BottomNavTabs(
                            currentTab = currentTab,
                            isCoordinator = isCoordinator,
                            scrollable = true,
                            onSelectTab = viewModel::setTab,
                        )
                    }
                }
            } else {
                NavigationBar(
                    modifier = Modifier.defaultMinSize(minHeight = 80.dp),
                ) {
                    BottomNavTabs(
                        currentTab = currentTab,
                        isCoordinator = isCoordinator,
                        scrollable = false,
                        onSelectTab = viewModel::setTab,
                    )
                }
            }
        },
    ) { innerPadding ->
        when (currentTab) {
            AppTab.HOME ->
                DecisionCardScreen(
                    viewModel = viewModel,
                    modifier = Modifier.padding(innerPadding),
                )
            AppTab.TRENDS ->
                TrendsScreen(
                    viewModel = viewModel,
                    modifier = Modifier.padding(innerPadding),
                )
            AppTab.ASSISTANT ->
                AssistantScreen(
                    viewModel = viewModel,
                    modifier = Modifier.padding(innerPadding),
                )
            AppTab.STAFF_MANAGEMENT ->
                StaffManagementScreen(
                    viewModel = viewModel,
                    modifier = Modifier.padding(innerPadding),
                )
            AppTab.ANALYTICS ->
                SchoolAnalyticsScreen(
                    viewModel = viewModel,
                    modifier = Modifier.padding(innerPadding),
                )
        }
    }
}

@Composable
private fun RowScope.BottomNavTabs(
    currentTab: AppTab,
    isCoordinator: Boolean,
    scrollable: Boolean,
    onSelectTab: (AppTab) -> Unit,
) {
    val tabItems =
        buildList {
            add(Triple(AppTab.HOME, Icons.Default.Home, R.string.tab_home))
            add(Triple(AppTab.TRENDS, Icons.AutoMirrored.Filled.ShowChart, R.string.tab_trends))
            add(Triple(AppTab.ASSISTANT, Icons.Default.SmartToy, R.string.tab_assistant))
            if (isCoordinator) {
                add(Triple(AppTab.STAFF_MANAGEMENT, Icons.Default.Group, R.string.tab_staff))
                add(Triple(AppTab.ANALYTICS, Icons.Default.DateRange, R.string.tab_analytics))
            }
        }
    tabItems.forEach { (tab, icon, labelRes) ->
        if (scrollable) {
            Row(modifier = Modifier.width(128.dp)) {
                NavigationBarItem(
                    selected = currentTab == tab,
                    onClick = { onSelectTab(tab) },
                    icon = { Icon(icon, contentDescription = null) },
                    label = { BottomNavLabel(stringResource(labelRes)) },
                    colors = NavigationBarItemDefaults.colors(selectedIconColor = SafeGreen),
                )
            }
        } else {
            NavigationBarItem(
                selected = currentTab == tab,
                onClick = { onSelectTab(tab) },
                icon = { Icon(icon, contentDescription = null) },
                label = { BottomNavLabel(stringResource(labelRes)) },
                colors = NavigationBarItemDefaults.colors(selectedIconColor = SafeGreen),
            )
        }
    }
}

@Composable
fun BottomNavLabel(text: String) {
    val fontScale = LocalDensity.current.fontScale
    Text(
        text = text,
        style = MaterialTheme.typography.labelSmall,
        textAlign = TextAlign.Center,
        maxLines = if (fontScale >= 1.3f) 2 else 1,
        softWrap = true,
        overflow = TextOverflow.Clip,
    )
}
