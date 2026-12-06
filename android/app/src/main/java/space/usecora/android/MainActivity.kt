package space.usecora.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.core.content.ContextCompat
import space.usecora.android.core.Notice
import space.usecora.android.state.CoraTab
import space.usecora.android.state.SpacesViewModel
import space.usecora.android.ui.CoraRootScreen
import space.usecora.android.ui.theme.CoraTheme

class MainActivity : ComponentActivity() {
    private val viewModel: SpacesViewModel by viewModels()

    private val requestNotificationPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        handleIntent(intent)
        askNotificationsIfNeeded()

        setContent {
            CoraTheme {
                val ui by viewModel.ui.collectAsState()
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
        if (intent.getBooleanExtra("cora_demo", false)) {
            val tabName = intent.getStringExtra("cora_demo_tab")?.uppercase()
            val tab = runCatching { tabName?.let { CoraTab.valueOf(it) } }.getOrNull() ?: CoraTab.AGENTS
            viewModel.enableDemoMode(tab)
        }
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
        if (intent?.getBooleanExtra("cora_demo", false) == true) return
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (!granted && viewModel.ui.value.spaces.isNotEmpty()) {
            requestNotificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
}
