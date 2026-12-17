package space.usecora.android.state

import android.app.Application
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.sse.EventSource
import space.usecora.android.BuildConfig
import space.usecora.android.boot.BootReceiverControl
import space.usecora.android.core.ConnectLink
import space.usecora.android.core.CoraApiException
import space.usecora.android.core.CoraClient
import space.usecora.android.core.LiveTurn
import space.usecora.android.core.Notice
import space.usecora.android.core.NoticeRoute
import space.usecora.android.core.Plan
import space.usecora.android.core.SessionCookie
import space.usecora.android.core.Snapshot
import space.usecora.android.core.SpaceOrigin
import space.usecora.android.core.SpaceStorage
import space.usecora.android.core.Step
import space.usecora.android.core.StoredSpace

enum class CoraTab { SPACE, AGENTS, SUBSCRIPTIONS, THREADS, PLANS }

data class SpaceRuntime(
    val stored: StoredSpace,
    val snapshot: Snapshot? = null,
    val liveSteps: Map<String, List<Step>> = emptyMap(),
    val connected: Boolean = false,
    val revoked: Boolean = false,
    val error: String = "",
    val sessionCookie: SessionCookie? = null,
)

data class AppUiState(
    val spaces: List<SpaceRuntime> = emptyList(),
    val selectedServer: String? = null,
    val selectedTab: CoraTab = CoraTab.SPACE,
    val selectedAgentId: String? = null,
    val selectedPlanId: String? = null,
    val selectedThreadId: String? = null,
    val panelTargetUrl: String? = null,
    val unrequestedLink: ConnectLink? = null,
    val pairingBusy: Boolean = false,
    val pairingError: String = "",
    val demoMode: Boolean = false,
    val needsCacheClear: Boolean = false,
    val startOnBootEnabled: Boolean = false,
) {
    val currentSpace: SpaceRuntime?
        get() = spaces.find { it.stored.server == selectedServer } ?: spaces.firstOrNull()
}

class SpacesViewModel(app: Application) : AndroidViewModel(app) {
    private val storage = SpaceStorage(app)
    private val clients = mutableMapOf<String, CoraClient>()
    private val streams = mutableMapOf<String, EventSource>()
    private val reconnectJobs = mutableMapOf<String, Job>()
    private val pendingPairings = mutableMapOf<String, Pair<String, String>>() // state -> (server, verifier)

    private val _ui = MutableStateFlow(
        AppUiState(
            needsCacheClear = storage.consumeVersionUpgrade("${BuildConfig.VERSION_NAME}+${BuildConfig.VERSION_CODE}"),
            startOnBootEnabled = storage.isStartOnBootEnabled(),
        ),
    )
    val ui: StateFlow<AppUiState> = _ui.asStateFlow()

    init {
        loadSavedSpaces()
    }

    fun markCacheCleared() {
        _ui.update { it.copy(needsCacheClear = false) }
    }

    fun setStartOnBoot(enabled: Boolean) {
        BootReceiverControl.setEnabled(getApplication(), storage, enabled)
        _ui.update { it.copy(startOnBootEnabled = enabled) }
    }

    internal fun loadDebugDemoSpace(stored: StoredSpace, snapshot: Snapshot, initialTab: CoraTab = CoraTab.AGENTS) {
        if (!BuildConfig.DEBUG) return
        stopAllStreams()
        _ui.value = AppUiState(
            spaces = listOf(SpaceRuntime(stored = stored, snapshot = snapshot, connected = true)),
            selectedServer = stored.server,
            selectedTab = initialTab,
            demoMode = true,
            startOnBootEnabled = storage.isStartOnBootEnabled(),
        )
    }

    private fun loadSavedSpaces() {
        val saved = storage.listSpaces()
        val valid = mutableListOf<StoredSpace>()
        for (stored in saved) {
            if (storage.getToken(stored.server) == null) {
                storage.removeSpace(stored.server)
            } else {
                valid += stored
            }
        }
        val selected = storage.selectedServer()?.takeIf { srv -> valid.any { it.server == srv } }
            ?: valid.firstOrNull()?.server
        val runtimes = valid.map { stored ->
            SpaceRuntime(stored = stored, sessionCookie = storage.getSessionCookie(stored.server))
        }
        _ui.update { it.copy(spaces = runtimes, selectedServer = selected) }
        for (space in valid) {
            attachSpace(space)
        }
    }

    fun selectTab(tab: CoraTab) {
        _ui.update { it.copy(selectedTab = tab, selectedAgentId = null) }
    }

    fun selectAgent(agentId: String?) {
        _ui.update { it.copy(selectedAgentId = agentId) }
    }

    fun selectSpace(server: String) {
        storage.setSelected(server)
        _ui.update { it.copy(selectedServer = server, selectedAgentId = null, selectedPlanId = null, selectedThreadId = null) }
    }

    fun startPairing(rawAddress: String): String? {
        val origin = SpaceOrigin.normalize(rawAddress)
        if (origin == null) {
            _ui.update { it.copy(pairingError = "Invalid space address") }
            return null
        }
        val state = SpaceOrigin.newState()
        val verifier = SpaceOrigin.newState()
        val challenge = SpaceOrigin.panelChallenge(verifier)
        pendingPairings[state] = origin to verifier
        _ui.update { it.copy(pairingError = "") }
        return SpaceOrigin.authorizeUrl(origin, state, challenge)
    }

    fun handleIncomingConnectUrl(rawUrl: String) {
        val link = runCatching { ConnectLink.parse(rawUrl) }.getOrElse { err ->
            _ui.update { it.copy(pairingError = err.message ?: "Invalid link") }
            return
        }
        val pending = link.state?.let { pendingPairings[it] }
        if (pending != null && pending.first == link.server) {
            pendingPairings.remove(link.state)
            completePairing(link, pending.second)
        } else {
            _ui.update { it.copy(unrequestedLink = link, pairingError = "") }
        }
    }

    fun confirmUnrequested(accept: Boolean) {
        val link = _ui.value.unrequestedLink
        _ui.update { it.copy(unrequestedLink = null) }
        if (accept && link != null) completePairing(link, null)
    }

    private fun completePairing(link: ConnectLink, verifier: String?) {
        viewModelScope.launch {
            _ui.update { it.copy(pairingBusy = true, pairingError = "") }
            try {
                val deviceName = "${Build.MANUFACTURER} ${Build.MODEL}".trim().ifBlank { "Android" }
                val platform = "Android ${Build.VERSION.RELEASE}"
                val paired = CoraClient.exchangePairing(link, deviceName, platform, verifier)
                val stored = StoredSpace(
                    server = link.server,
                    spaceName = SpaceOrigin.hostOf(link.server),
                    userName = paired.userName,
                    email = paired.email,
                    deviceId = paired.deviceId,
                )
                storage.saveSpace(stored, paired.token, paired.sessionCookie)
                _ui.update { current ->
                    val others = current.spaces.filterNot { it.stored.server == stored.server }
                    current.copy(
                        spaces = others + SpaceRuntime(stored = stored, sessionCookie = paired.sessionCookie),
                        selectedServer = stored.server,
                        selectedTab = CoraTab.AGENTS,
                        pairingBusy = false,
                        pairingError = "",
                        demoMode = false,
                    )
                }
                attachSpace(stored)
                syncFcmToken(stored.server)
            } catch (e: Exception) {
                _ui.update { it.copy(pairingBusy = false, pairingError = e.message ?: "Pairing failed") }
            }
        }
    }

    fun applyNotice(notice: Notice) {
        val matching = _ui.value.spaces.firstOrNull { notice.belongsTo(it.stored.server) }
        if (matching != null) {
            storage.setSelected(matching.stored.server)
        }
        _ui.update { state ->
            val nextServer = matching?.stored?.server ?: state.selectedServer
            when (val route = notice.route) {
                is NoticeRoute.Plan -> state.copy(selectedServer = nextServer, selectedTab = CoraTab.PLANS, selectedPlanId = route.id)
                is NoticeRoute.Thread -> state.copy(selectedServer = nextServer, selectedTab = CoraTab.THREADS, selectedThreadId = route.id)
                is NoticeRoute.Agent -> state.copy(selectedServer = nextServer, selectedTab = CoraTab.AGENTS, selectedAgentId = route.id)
                NoticeRoute.Subscriptions -> state.copy(selectedServer = nextServer, selectedTab = CoraTab.SUBSCRIPTIONS)
                is NoticeRoute.Panel -> state.copy(selectedServer = nextServer, selectedTab = CoraTab.SPACE, panelTargetUrl = route.path)
            }
        }
    }

    fun refreshCurrent() {
        val server = _ui.value.selectedServer ?: return
        if (_ui.value.demoMode) return
        viewModelScope.launch { refreshSpace(server) }
    }

    fun answerChoice(server: String, choiceId: String, index: Int) {
        if (_ui.value.demoMode) {
            _ui.update { state ->
                state.copy(
                    spaces = state.spaces.map { rt ->
                        if (rt.stored.server != server || rt.snapshot == null) rt
                        else rt.copy(snapshot = rt.snapshot.copy(requests = rt.snapshot.requests.filterNot { it.id == choiceId }))
                    },
                )
            }
            return
        }
        val client = clients[server] ?: return
        viewModelScope.launch {
            runCatching { client.answerChoice(choiceId, index) }
            refreshSpace(server)
        }
    }

    fun dismissChoice(server: String, choiceId: String) {
        if (_ui.value.demoMode) {
            answerChoice(server, choiceId, 0)
            return
        }
        val client = clients[server] ?: return
        viewModelScope.launch {
            val remote = runCatching { client.dismissChoice(choiceId) }.getOrDefault(false)
            if (!remote) storage.markDismissed(server, choiceId)
            refreshSpace(server)
        }
    }

    fun closePlan(server: String, plan: Plan) {
        if (_ui.value.demoMode) {
            _ui.update { state ->
                state.copy(
                    spaces = state.spaces.map { rt ->
                        if (rt.stored.server != server || rt.snapshot == null) rt
                        else {
                            val closed = plan.copy(status = "closed")
                            val nextOpen = rt.snapshot.plans.open.filterNot { it.id == plan.id }
                            val nextHist = listOf(closed) + rt.snapshot.plans.history
                            rt.copy(snapshot = rt.snapshot.copy(plans = rt.snapshot.plans.copy(open = nextOpen, history = nextHist)))
                        }
                    },
                )
            }
            return
        }
        val client = clients[server] ?: return
        viewModelScope.launch {
            runCatching { client.closePlan(plan) }
            refreshSpace(server)
        }
    }

    fun disconnectSpace(server: String) {
        if (_ui.value.demoMode) return
        val client = clients.remove(server)
        streams.remove(server)?.cancel()
        reconnectJobs.remove(server)?.cancel()
        viewModelScope.launch {
            runCatching { client?.signOut() }
        }
        storage.removeSpace(server)
        _ui.update { state ->
            val remaining = state.spaces.filterNot { it.stored.server == server }
            val nextSelected = if (state.selectedServer == server) remaining.firstOrNull()?.stored?.server else state.selectedServer
            state.copy(spaces = remaining, selectedServer = nextSelected)
        }
    }

    fun onForeground() {
        if (_ui.value.demoMode) return
        for (space in _ui.value.spaces) {
            val server = space.stored.server
            viewModelScope.launch { refreshSpace(server) }
            if (!streams.containsKey(server) && !space.revoked) startStream(server, 0)
            syncFcmToken(server)
        }
    }

    fun onBackground() {
        stopAllStreams()
    }

    private fun attachSpace(stored: StoredSpace) {
        val token = storage.getToken(stored.server) ?: return
        clients[stored.server] = CoraClient(stored.server, token)
        viewModelScope.launch { refreshSpace(stored.server) }
        startStream(stored.server, 0)
        syncFcmToken(stored.server)
    }

    private suspend fun refreshSpace(server: String) {
        val client = clients[server] ?: return
        try {
            val rawSnap = client.snapshot()
            val dismissed = storage.dismissedFor(server)
            val snap = rawSnap.copy(requests = rawSnap.requests.filterNot { it.id in dismissed })
            if (snap.space.name.isNotBlank()) storage.updateSpaceName(server, snap.space.name)
            _ui.update { state ->
                state.copy(
                    spaces = state.spaces.map { rt ->
                        if (rt.stored.server != server) rt
                        else rt.copy(
                            stored = if (snap.space.name.isNotBlank()) rt.stored.copy(spaceName = snap.space.name) else rt.stored,
                            snapshot = snap,
                            revoked = false,
                            error = "",
                        )
                    },
                )
            }
        } catch (e: CoraApiException) {
            _ui.update { state ->
                state.copy(
                    spaces = state.spaces.map { rt ->
                        if (rt.stored.server != server) rt
                        else rt.copy(revoked = e.unauthorized, connected = if (e.unauthorized) false else rt.connected, error = e.message ?: "Error")
                    },
                )
            }
            if (e.unauthorized) streams.remove(server)?.cancel()
        } catch (e: Exception) {
            _ui.update { state ->
                state.copy(
                    spaces = state.spaces.map { rt ->
                        if (rt.stored.server != server) rt else rt.copy(error = e.message ?: "Network error")
                    },
                )
            }
        }
    }

    private fun startStream(server: String, attempt: Int) {
        val client = clients[server] ?: return
        streams.remove(server)?.cancel()
        streams[server] = client.connectEvents(
            onOpen = {
                _ui.update { state ->
                    state.copy(spaces = state.spaces.map { if (it.stored.server == server) it.copy(connected = true) else it })
                }
            },
            onEvent = { ev ->
                if (ev.type == "trace" && ev.event == "step" && ev.traceId.isNotEmpty() && ev.step != null) {
                    _ui.update { state ->
                        state.copy(
                            spaces = state.spaces.map { rt ->
                                if (rt.stored.server != server) rt
                                else {
                                    val updatedSteps = (rt.liveSteps[ev.traceId].orEmpty() + ev.step).takeLast(120)
                                    val nextSnap = rt.snapshot?.let { snap ->
                                        snap.copy(
                                            agents = snap.agents.map { ag ->
                                                if (ag.id != ev.agentId) ag
                                                else {
                                                    val existing = ag.live.find { it.traceId == ev.traceId }
                                                    val nextLive = if (existing != null) {
                                                        ag.live.map { if (it.traceId == ev.traceId) it.copy(lastStep = ev.step, stepCount = it.stepCount + 1) else it }
                                                    } else {
                                                        listOf(LiveTurn(ev.traceId, "chat", ev.channelId, "", "", ev.step.at, ag.model, "", 0, 0, 1, ev.step)) + ag.live
                                                    }
                                                    ag.copy(state = "working", live = nextLive)
                                                }
                                            },
                                        )
                                    }
                                    rt.copy(snapshot = nextSnap, liveSteps = rt.liveSteps + (ev.traceId to updatedSteps))
                                }
                            },
                        )
                    }
                } else if (ev.type in setOf("trace", "plan", "choice", "agents", "subscription-usage")) {
                    viewModelScope.launch { refreshSpace(server) }
                }
            },
            onFailure = { err ->
                streams.remove(server)
                val unauth = (err as? CoraApiException)?.unauthorized == true
                _ui.update { state ->
                    state.copy(
                        spaces = state.spaces.map {
                            if (it.stored.server == server) it.copy(connected = false, revoked = it.revoked || unauth) else it
                        },
                    )
                }
                if (!unauth) {
                    reconnectJobs[server]?.cancel()
                    reconnectJobs[server] = viewModelScope.launch {
                        delay((1000L * (1L shl attempt.coerceAtMost(5))).coerceAtMost(30_000L))
                        startStream(server, attempt + 1)
                    }
                }
            },
        )
    }

    internal fun injectDebugFcmToken(fcmToken: String) {
        if (!BuildConfig.DEBUG || fcmToken.isBlank()) return
        storage.saveFcmToken(fcmToken)
        syncAllPushTokens()
    }

    fun syncAllPushTokens() {
        for (server in clients.keys.toList()) {
            syncFcmToken(server)
        }
    }

    private fun syncFcmToken(server: String) {
        val client = clients[server] ?: return
        val cached = storage.getFcmToken()
        if (!cached.isNullOrBlank()) {
            viewModelScope.launch { runCatching { client.registerPush(cached) } }
        }
        runCatching {
            FirebaseMessaging.getInstance().token.addOnSuccessListener { fcmToken ->
                if (!fcmToken.isNullOrBlank()) {
                    storage.saveFcmToken(fcmToken)
                    viewModelScope.launch { runCatching { client.registerPush(fcmToken) } }
                }
            }
        }
    }

    private fun stopAllStreams() {
        for (es in streams.values) es.cancel()
        streams.clear()
        for (job in reconnectJobs.values) job.cancel()
        reconnectJobs.clear()
    }

    override fun onCleared() {
        stopAllStreams()
        super.onCleared()
    }
}
