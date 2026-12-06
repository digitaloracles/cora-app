package space.usecora.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import space.usecora.android.core.Notice
import space.usecora.android.state.SpacesViewModel
import space.usecora.android.ui.CoraRootScreen
import space.usecora.android.ui.theme.CoraTheme
import java.util.Locale

class MainActivity : ComponentActivity() {
    private val viewModel: SpacesViewModel by viewModels()
    private var notificationPromptSent = false

    private val requestNotificationPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) {
                viewModel.syncAllPushTokens()
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        handleIntent(intent)

        val demoLocaleTag = DebugIntentHooks.demoLocaleTag(intent)

        setContent {
            val localizedContext = remember(demoLocaleTag) {
                if (demoLocaleTag == null) {
                    this@MainActivity
                } else {
                    val cfg = Configuration(resources.configuration).apply {
                        setLocale(Locale.forLanguageTag(demoLocaleTag))
                    }
                    createConfigurationContext(cfg)
                }
            }
            val localizedConfig = localizedContext.resources.configuration
            CompositionLocalProvider(
                LocalContext provides localizedContext,
                LocalConfiguration provides localizedConfig,
            ) {
                CoraTheme {
                    val ui by viewModel.ui.collectAsState()
                    val hasSpaces = ui.spaces.isNotEmpty()
                    LaunchedEffect(hasSpaces, ui.demoMode) {
                        if (!hasSpaces) {
                            notificationPromptSent = false
                        } else if (!ui.demoMode) {
                            askNotificationsIfNeeded()
                        }
                    }
                    CoraRootScreen(
                        ui = ui,
                        viewModel = viewModel,
                        onOpenBrowser = { url ->
                            runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
                        },
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    override fun onStart() {
        super.onStart()
        viewModel.onForeground()
    }

    override fun onStop() {
        super.onStop()
        viewModel.onBackground()
    }

    private fun handleIntent(intent: Intent?) {
        if (intent == null) return
        DebugIntentHooks.apply(intent, viewModel)
        val dataUri = intent.data?.toString()
        if (!dataUri.isNullOrBlank() && dataUri.startsWith("cora://", ignoreCase = true)) {
            viewModel.handleIncomingConnectUrl(dataUri)
        }
        val noticePayload = mutableMapOf<String, String>()
        val extras = intent.extras
        if (extras != null) {
            for (key in extras.keySet()) {
                if (key.startsWith("cora_notice_")) {
                    val value = extras.getString(key)
                    if (!value.isNullOrBlank()) noticePayload[key.removePrefix("cora_notice_")] = value
                } else if (key in setOf("url", "space", "planId", "channelId", "agentId", "kind", "tag")) {
                    val value = extras.getString(key)
                    if (!value.isNullOrBlank()) noticePayload[key] = value
                }
            }
        }
        if (noticePayload.isNotEmpty()) {
            Notice.fromPayload(noticePayload)?.let { viewModel.applyNotice(it) }
        }
    }

    private fun askNotificationsIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (DebugIntentHooks.isDemoIntent(intent) || viewModel.ui.value.demoMode) return
        if (viewModel.ui.value.spaces.isEmpty()) return
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (!granted && !notificationPromptSent) {
            notificationPromptSent = true
            requestNotificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
}
