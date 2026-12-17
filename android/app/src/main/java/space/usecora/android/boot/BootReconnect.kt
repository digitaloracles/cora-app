package space.usecora.android.boot

import android.Manifest
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import space.usecora.android.MainActivity
import space.usecora.android.R
import space.usecora.android.core.ChoiceRequest
import space.usecora.android.core.CoraClient
import space.usecora.android.core.SpaceStorage
import space.usecora.android.core.StoredSpace
import space.usecora.android.push.CoraMessagingService

data class BootReconnectReport(
    val skipped: Boolean = false,
    val spacesChecked: Int = 0,
    val pushRegistered: Int = 0,
    val snapshotsRefreshed: Int = 0,
    val pendingQuestions: Int = 0,
)

/**
 * Pure coroutine runner invoked after device reboot when the user enabled Start on restart.
 * Re-registers the device FCM token and fetches a fresh snapshot for each paired space.
 */
class BootReconnectRunner(
    private val storage: SpaceStorage,
    private val clientFactory: (String, String) -> CoraClient = { server, token -> CoraClient(server, token) },
    private val onQuestionPending: (StoredSpace, ChoiceRequest) -> Unit = { _, _ -> },
) {
    suspend fun run(): BootReconnectReport {
        if (!storage.isStartOnBootEnabled()) {
            return BootReconnectReport(skipped = true)
        }
        val spaces = storage.listSpaces()
        if (spaces.isEmpty()) {
            return BootReconnectReport(skipped = false)
        }
        val fcmToken = storage.getFcmToken()
        var checked = 0
        var pushCount = 0
        var snapshotCount = 0
        var questionsCount = 0

        for (space in spaces) {
            val deviceToken = storage.getToken(space.server) ?: continue
            checked += 1
            val client = clientFactory(space.server, deviceToken)
            if (!fcmToken.isNullOrBlank()) {
                val pushOk = runCatching { client.registerPush(fcmToken) }.isSuccess
                if (pushOk) pushCount += 1
            }
            val snap = runCatching { client.snapshot() }.getOrNull() ?: continue
            snapshotCount += 1
            val dismissed = storage.dismissedFor(space.server)
            for (choice in snap.requests) {
                if (choice.id in dismissed) continue
                questionsCount += 1
                onQuestionPending(space, choice)
            }
        }

        return BootReconnectReport(
            skipped = false,
            spacesChecked = checked,
            pushRegistered = pushCount,
            snapshotsRefreshed = snapshotCount,
            pendingQuestions = questionsCount,
        )
    }
}

object BootReceiverControl {
    fun sync(context: Context, storage: SpaceStorage): Boolean {
        val enabled = storage.isStartOnBootEnabled()
        applyComponentState(context, enabled)
        return enabled
    }

    fun setEnabled(context: Context, storage: SpaceStorage, enabled: Boolean) {
        storage.setStartOnBootEnabled(enabled)
        applyComponentState(context, enabled)
    }

    fun componentName(context: Context): ComponentName =
        ComponentName(context.applicationContext, BootReceiver::class.java)

    private fun applyComponentState(context: Context, enabled: Boolean) {
        val state = if (enabled) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED
        } else {
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED
        }
        runCatching {
            context.packageManager.setComponentEnabledSetting(
                componentName(context),
                state,
                PackageManager.DONT_KILL_APP,
            )
        }
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action !in SUPPORTED_ACTIONS) return
        val appContext = context.applicationContext
        val storage = SpaceStorage(appContext)
        if (!storage.isStartOnBootEnabled()) return

        val pendingResult = goAsync()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        scope.launch {
            try {
                CoraMessagingService.ensureChannel(appContext)
                withTimeoutOrNull(15_000L) {
                    BootReconnectRunner(
                        storage = storage,
                        onQuestionPending = { space, choice ->
                            notifyPendingQuestion(appContext, space, choice)
                        },
                    ).run()
                }
            } finally {
                pendingResult.finish()
            }
        }
    }

    private fun notifyPendingQuestion(context: Context, space: StoredSpace, choice: ChoiceRequest) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }
        val tag = "cora_boot_${choice.id}"
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra("cora_notice_space", space.server)
            putExtra("cora_notice_kind", "question")
            putExtra("cora_notice_agentId", choice.agentId)
        }
        val pending = PendingIntent.getActivity(
            context,
            tag.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val title = choice.agentName.ifBlank { space.spaceName.ifBlank { context.getString(R.string.app_name) } }
        val notification = NotificationCompat.Builder(context, CoraMessagingService.CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(choice.question)
            .setStyle(NotificationCompat.BigTextStyle().bigText(choice.question))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pending)
            .build()
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        manager.notify(tag, tag.hashCode(), notification)
    }

    companion object {
        private val SUPPORTED_ACTIONS = setOf(
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            "android.intent.action.QUICKBOOT_POWERON",
        )
    }
}
