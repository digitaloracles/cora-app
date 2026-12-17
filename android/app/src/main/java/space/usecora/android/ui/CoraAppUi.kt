package space.usecora.android.ui

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Checklist
import androidx.compose.material.icons.rounded.CreditCard
import androidx.compose.material.icons.rounded.Forum
import androidx.compose.material.icons.rounded.Public
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.SmartToy
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import space.usecora.android.R
import space.usecora.android.core.Account
import space.usecora.android.core.Agent
import space.usecora.android.core.ChoiceRequest
import space.usecora.android.core.CoraJson
import space.usecora.android.core.Plan
import space.usecora.android.core.QuotaLevel
import space.usecora.android.core.SpaceOrigin
import space.usecora.android.state.AppUiState
import space.usecora.android.state.CoraTab
import space.usecora.android.state.SpaceRuntime
import space.usecora.android.state.SpacesViewModel
import space.usecora.android.ui.theme.LevelCritical
import space.usecora.android.ui.theme.LevelNormal
import space.usecora.android.ui.theme.LevelWarning
import space.usecora.android.ui.theme.StateIdle
import space.usecora.android.ui.theme.StateListening
import space.usecora.android.ui.theme.StateOff
import space.usecora.android.ui.theme.StateWorking
import space.usecora.android.ui.theme.StepText
import space.usecora.android.ui.theme.StepThinking
import space.usecora.android.ui.theme.StepTool
import space.usecora.android.ui.theme.parseAgentColor
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CoraRootScreen(
    ui: AppUiState,
    viewModel: SpacesViewModel,
    onOpenBrowser: (String) -> Unit,
) {
    var showSpacesSheet by remember { mutableStateOf(false) }
    var showAddSpace by remember { mutableStateOf(false) }
    var planPendingClose by remember { mutableStateOf<Pair<String, Plan>?>(null) }

    val currentSpace = ui.currentSpace

    Scaffold(
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.background,
                    scrolledContainerColor = MaterialTheme.colorScheme.surface,
                ),
                title = {
                    val label = currentSpace?.stored?.spaceName ?: stringResource(R.string.app_name)
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .clickable(enabled = ui.spaces.isNotEmpty()) { showSpacesSheet = true }
                            .testTag("space_selector"),
                    ) {
                        Text(label, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                },
                navigationIcon = {
                    if (ui.selectedTab == CoraTab.AGENTS && ui.selectedAgentId != null) {
                        IconButton(onClick = { viewModel.selectAgent(null) }) {
                            Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back")
                        }
                    }
                },
                actions = {
                    if (currentSpace != null) {
                        IconButton(onClick = { viewModel.refreshCurrent() }) {
                            Icon(Icons.Rounded.Refresh, contentDescription = stringResource(R.string.refresh))
                        }
                        IconButton(onClick = { showAddSpace = true }) {
                            Icon(Icons.Rounded.Add, contentDescription = stringResource(R.string.add_space))
                        }
                    }
                },
            )
        },
        bottomBar = {
            if (currentSpace != null && !showAddSpace) {
                val navItemColors = NavigationBarItemDefaults.colors(
                    selectedIconColor = MaterialTheme.colorScheme.primary,
                    selectedTextColor = MaterialTheme.colorScheme.primary,
                    indicatorColor = MaterialTheme.colorScheme.secondaryContainer,
                    unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Column {
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    NavigationBar(
                        containerColor = MaterialTheme.colorScheme.surface,
                        tonalElevation = 0.dp,
                    ) {
                        NavigationBarItem(
                            selected = ui.selectedTab == CoraTab.SPACE,
                            onClick = { viewModel.selectTab(CoraTab.SPACE) },
                            colors = navItemColors,
                            icon = { Icon(Icons.Rounded.Public, contentDescription = null) },
                            label = { NavLabel(R.string.tab_space) },
                            modifier = Modifier.testTag("tab_space"),
                        )
                        NavigationBarItem(
                            selected = ui.selectedTab == CoraTab.AGENTS,
                            onClick = { viewModel.selectTab(CoraTab.AGENTS) },
                            colors = navItemColors,
                            icon = { Icon(Icons.Rounded.SmartToy, contentDescription = null) },
                            label = { NavLabel(R.string.tab_agents) },
                            modifier = Modifier.testTag("tab_agents"),
                        )
                        NavigationBarItem(
                            selected = ui.selectedTab == CoraTab.SUBSCRIPTIONS,
                            onClick = { viewModel.selectTab(CoraTab.SUBSCRIPTIONS) },
                            colors = navItemColors,
                            icon = { Icon(Icons.Rounded.CreditCard, contentDescription = null) },
                            label = { NavLabel(R.string.tab_subscriptions) },
                            modifier = Modifier.testTag("tab_subscriptions"),
                        )
                        NavigationBarItem(
                            selected = ui.selectedTab == CoraTab.THREADS,
                            onClick = { viewModel.selectTab(CoraTab.THREADS) },
                            colors = navItemColors,
                            icon = { Icon(Icons.Rounded.Forum, contentDescription = null) },
                            label = { NavLabel(R.string.tab_threads) },
                            modifier = Modifier.testTag("tab_threads"),
                        )
                        NavigationBarItem(
                            selected = ui.selectedTab == CoraTab.PLANS,
                            onClick = { viewModel.selectTab(CoraTab.PLANS) },
                            colors = navItemColors,
                            icon = { Icon(Icons.Rounded.Checklist, contentDescription = null) },
                            label = { NavLabel(R.string.tab_plans) },
                            modifier = Modifier.testTag("tab_plans"),
                        )
                    }
                }
            }
        },
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize().padding(padding)) {
            if (currentSpace == null || showAddSpace) {
                ConnectScreen(
                    ui = ui,
                    canCancel = currentSpace != null,
                    onCancel = { showAddSpace = false },
                    onStartPairing = { addr ->
                        viewModel.startPairing(addr)?.let { url -> onOpenBrowser(url) }
                    },
                    onDirectLink = { link ->
                        showAddSpace = false
                        viewModel.handleIncomingConnectUrl(link)
                    },
                )
            } else {
                when (ui.selectedTab) {
                    CoraTab.SPACE -> SpacePanelTab(
                        space = currentSpace,
                        targetPath = ui.panelTargetUrl,
                        clearCache = ui.needsCacheClear,
                        onCacheCleared = { viewModel.markCacheCleared() },
                        onReconnect = {
                            viewModel.startPairing(currentSpace.stored.server)?.let(onOpenBrowser)
                        },
                    )
                    CoraTab.AGENTS -> {
                        val selectedAgent = ui.selectedAgentId?.let { id ->
                            currentSpace.snapshot?.agents?.find { it.id == id }
                        }
                        if (selectedAgent != null) {
                            AgentDetailView(space = currentSpace, agent = selectedAgent)
                        } else {
                            AgentsTab(
                                space = currentSpace,
                                onSelectAgent = { viewModel.selectAgent(it.id) },
                                onAnswerChoice = { id, idx -> viewModel.answerChoice(currentSpace.stored.server, id, idx) },
                                onDismissChoice = { id -> viewModel.dismissChoice(currentSpace.stored.server, id) },
                            )
                        }
                    }
                    CoraTab.SUBSCRIPTIONS -> SubscriptionsTab(space = currentSpace)
                    CoraTab.THREADS -> ThreadsTab(space = currentSpace, highlightedThreadId = ui.selectedThreadId)
                    CoraTab.PLANS -> PlansTab(
                        space = currentSpace,
                        highlightedPlanId = ui.selectedPlanId,
                        onRequestClose = { plan -> planPendingClose = currentSpace.stored.server to plan },
                    )
                }
            }
        }
    }

    if (showSpacesSheet) {
        ModalBottomSheet(onDismissRequest = { showSpacesSheet = false }) {
            Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                Text(stringResource(R.string.spaces), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(10.dp))
                for (space in ui.spaces) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .clickable {
                                viewModel.selectSpace(space.stored.server)
                                showSpacesSheet = false
                            }
                            .padding(vertical = 10.dp, horizontal = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(space.stored.spaceName, fontWeight = FontWeight.SemiBold)
                            Text(space.stored.email.ifBlank { space.stored.server }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        TextButton(onClick = {
                            viewModel.disconnectSpace(space.stored.server)
                            if (ui.spaces.size <= 1) showSpacesSheet = false
                        }) {
                            Text(stringResource(R.string.disconnect), color = LevelCritical)
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
                FilledTonalButton(
                    onClick = { showSpacesSheet = false; showAddSpace = true },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(stringResource(R.string.add_space))
                }
                Spacer(Modifier.height(14.dp))
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .clickable { viewModel.setStartOnBoot(!ui.startOnBootEnabled) }
                        .padding(vertical = 8.dp, horizontal = 4.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
                        Text(
                            stringResource(R.string.start_on_boot),
                            fontWeight = FontWeight.SemiBold,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                        Text(
                            stringResource(R.string.start_on_boot_desc),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Switch(
                        checked = ui.startOnBootEnabled,
                        onCheckedChange = { viewModel.setStartOnBoot(it) },
                        modifier = Modifier.testTag("start_on_boot_switch"),
                    )
                }
                Spacer(Modifier.height(20.dp))
            }
        }
    }

    val unrequested = ui.unrequestedLink
    if (unrequested != null) {
        AlertDialog(
            onDismissRequest = { viewModel.confirmUnrequested(false) },
            title = { Text(stringResource(R.string.unrequested_title, SpaceOrigin.hostOf(unrequested.server))) },
            text = { Text(stringResource(R.string.unrequested_body)) },
            confirmButton = {
                Button(onClick = { viewModel.confirmUnrequested(true) }, modifier = Modifier.testTag("unrequested_accept")) {
                    Text(stringResource(R.string.connect))
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.confirmUnrequested(false) }, modifier = Modifier.testTag("unrequested_cancel")) {
                    Text(stringResource(R.string.cancel))
                }
            },
        )
    }

    val closing = planPendingClose
    if (closing != null) {
        AlertDialog(
            onDismissRequest = { planPendingClose = null },
            title = { Text(stringResource(R.string.close_plan_confirm_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(closing.second.name, fontWeight = FontWeight.SemiBold)
                    Text(stringResource(R.string.close_plan_confirm_body))
                }
            },
            confirmButton = {
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = LevelCritical),
                    onClick = {
                        viewModel.closePlan(closing.first, closing.second)
                        planPendingClose = null
                    },
                    modifier = Modifier.testTag("confirm_close_plan"),
                ) {
                    Text(stringResource(R.string.close_plan))
                }
            },
            dismissButton = {
                TextButton(onClick = { planPendingClose = null }, modifier = Modifier.testTag("cancel_close_plan")) {
                    Text(stringResource(R.string.cancel))
                }
            },
        )
    }
}

@Composable
private fun ConnectScreen(
    ui: AppUiState,
    canCancel: Boolean,
    onCancel: () -> Unit,
    onStartPairing: (String) -> Unit,
    onDirectLink: (String) -> Unit,
) {
    var address by remember { mutableStateOf("") }
    var directLink by remember { mutableStateOf("") }

    Column(
        modifier = Modifier.fillMaxSize().padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(stringResource(R.string.connect_space_title), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
        Text(stringResource(R.string.connect_space_subtitle), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedTextField(
            value = address,
            onValueChange = { address = it },
            label = { Text(stringResource(R.string.space_address)) },
            placeholder = { Text("yourspace.usecora.space") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().testTag("space_address_input"),
        )
        Button(
            onClick = { if (address.isNotBlank()) onStartPairing(address) },
            enabled = !ui.pairingBusy && address.isNotBlank(),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(if (ui.pairingBusy) stringResource(R.string.connecting) else stringResource(R.string.connect))
        }
        OutlinedTextField(
            value = directLink,
            onValueChange = { directLink = it },
            label = { Text("cora://connect") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().testTag("direct_link_input"),
        )
        OutlinedButton(
            onClick = { if (directLink.isNotBlank()) onDirectLink(directLink) },
            enabled = !ui.pairingBusy && directLink.isNotBlank(),
            modifier = Modifier.fillMaxWidth().testTag("direct_link_submit"),
        ) {
            Text("cora://connect")
        }
        if (ui.pairingError.isNotBlank()) {
            Text(ui.pairingError, color = LevelCritical, style = MaterialTheme.typography.bodySmall)
        }
        if (canCancel) {
            TextButton(onClick = onCancel) { Text(stringResource(R.string.cancel)) }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun SpacePanelTab(
    space: SpaceRuntime,
    targetPath: String?,
    clearCache: Boolean,
    onCacheCleared: () -> Unit,
    onReconnect: () -> Unit,
) {
    if (space.revoked) {
        Column(
            modifier = Modifier.fillMaxSize().padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(stringResource(R.string.revoked), style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(12.dp))
            Button(onClick = onReconnect) { Text(stringResource(R.string.connect)) }
        }
        return
    }
    val context = LocalContext.current
    val initialUrl = remember(space.stored.server, targetPath) {
        if (!targetPath.isNullOrBlank()) {
            if (targetPath.startsWith("http://") || targetPath.startsWith("https://")) targetPath
            else space.stored.server.trimEnd('/') + "/" + targetPath.trimStart('/')
        } else space.stored.server
    }
    AndroidView(
        modifier = Modifier.fillMaxSize().testTag("space_panel_webview"),
        factory = { ctx ->
            val cookieManager = CookieManager.getInstance()
            cookieManager.setAcceptCookie(true)
            space.sessionCookie?.let { cookie ->
                cookieManager.setCookie(space.stored.server, cookie.toSetCookieHeader())
                cookieManager.flush()
            }
            WebView(ctx).apply {
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                cookieManager.setAcceptThirdPartyCookies(this, false)
                if (clearCache) {
                    clearCache(true)
                    onCacheCleared()
                }
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                        val url = request?.url ?: return false
                        val sameOrigin = SpaceOrigin.hostOf(url.toString()).equals(SpaceOrigin.hostOf(space.stored.server), ignoreCase = true)
                        if (!sameOrigin && (url.scheme == "http" || url.scheme == "https")) {
                            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, url)) }
                            return true
                        }
                        return false
                    }
                }
                loadUrl(initialUrl)
            }
        },
        update = { webView ->
            if (webView.url != initialUrl && !targetPath.isNullOrBlank()) {
                webView.loadUrl(initialUrl)
            }
        },
    )
}

@Composable
private fun AgentsTab(
    space: SpaceRuntime,
    onSelectAgent: (Agent) -> Unit,
    onAnswerChoice: (String, Int) -> Unit,
    onDismissChoice: (String) -> Unit,
) {
    val snap = space.snapshot
    val agents = snap?.agents.orEmpty()
    val requests = snap?.requests.orEmpty()

    LazyColumn(
        modifier = Modifier.fillMaxSize().testTag("agents_list"),
        contentPadding = PaddingValues(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (requests.isNotEmpty()) {
            item(key = "questions_header") {
                Text(stringResource(R.string.questions), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            items(requests, key = { it.id }) { req ->
                QuestionCard(req, onAnswer = { idx -> onAnswerChoice(req.id, idx) }, onDismiss = { onDismissChoice(req.id) })
            }
        }
        if (agents.isEmpty()) {
            item(key = "no_agents") {
                Text(stringResource(R.string.no_agents), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(8.dp))
            }
        } else {
            items(agents, key = { it.id }) { agent ->
                AgentRowCard(agent = agent, onClick = { onSelectAgent(agent) })
            }
        }
    }
}

@Composable
private fun QuestionCard(req: ChoiceRequest, onAnswer: (Int) -> Unit, onDismiss: () -> Unit) {
    Card(
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth().testTag("question_${req.id}"),
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(req.agentName.ifBlank { req.agentId }, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.dismiss), fontSize = 11.sp) }
            }
            Text(req.question, style = MaterialTheme.typography.bodyMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                req.choices.forEachIndexed { idx, label ->
                    FilledTonalButton(
                        onClick = { onAnswer(idx) },
                        modifier = Modifier.testTag("choice_${req.id}_$idx"),
                    ) {
                        Text(label)
                    }
                }
            }
        }
    }
}

@Composable
private fun AgentRowCard(agent: Agent, onClick: () -> Unit) {
    val agentColor = parseAgentColor(agent.color)
    val working = agent.state == "working"
    val dotColor = when (agent.state) {
        "working" -> StateWorking
        "listening" -> StateListening
        "idle" -> StateIdle
        else -> StateOff
    }
    val step = agent.live.firstOrNull()?.lastStep
    val subtitle = step?.text?.takeIf { it.isNotBlank() }
        ?: "${agent.model.ifBlank { agent.state }} · ${CoraJson.formatTokens(agent.usage.week.total)}"

    Surface(
        shape = RoundedCornerShape(10.dp),
        color = if (working) MaterialTheme.colorScheme.surfaceVariant else MaterialTheme.colorScheme.surface,
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (agent.enabled) 1f else 0.45f)
            .clickable(onClick = onClick)
            .testTag("agent_row_${agent.id}"),
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(36.dp)
                    .then(if (working) Modifier.border(2.dp, agentColor, CircleShape).padding(3.dp) else Modifier)
                    .clip(CircleShape)
                    .background(agentColor),
            ) {
                Text(agent.name.take(1).uppercase(), fontWeight = FontWeight.Bold, color = Color(0xFF15130F), fontSize = 14.sp)
            }
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(dotColor))
                    Text(agent.name, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Text(
                    subtitle,
                    fontSize = 12.sp,
                    fontStyle = if (step?.type == "thinking") FontStyle.Italic else FontStyle.Normal,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun AgentDetailView(space: SpaceRuntime, agent: Agent) {
    val agentColor = parseAgentColor(agent.color)
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier.size(44.dp).clip(CircleShape).background(agentColor),
                ) {
                    Text(agent.name.take(1).uppercase(), fontWeight = FontWeight.Bold, color = Color(0xFF15130F), fontSize = 18.sp)
                }
                Column {
                    Text(agent.name, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                    Text(agent.model.ifBlank { agent.state }, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        items(agent.live, key = { it.traceId }) { turn ->
            val steps = space.liveSteps[turn.traceId].orEmpty().ifEmpty { listOfNotNull(turn.lastStep) }
            Card(
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, agentColor.copy(alpha = 0.5f)),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(turn.threadName.ifBlank { turn.goal.ifBlank { turn.traceId } }, fontWeight = FontWeight.SemiBold)
                    for (step in steps.takeLast(8)) {
                        val tint = when (step.type) {
                            "thinking" -> StepThinking
                            "tool" -> StepTool
                            "text" -> StepText
                            else -> MaterialTheme.colorScheme.onSurfaceVariant
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                step.name.ifBlank { step.type },
                                color = tint,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                fontFamily = if (step.type == "tool") FontFamily.Monospace else FontFamily.Default,
                            )
                            Text(
                                step.text,
                                fontSize = 12.sp,
                                fontStyle = if (step.type == "thinking") FontStyle.Italic else FontStyle.Normal,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
        item {
            Card(shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    UsageMetric("24h", CoraJson.formatTokens(agent.usage.today.total))
                    UsageMetric("7d", CoraJson.formatTokens(agent.usage.week.total))
                    UsageMetric("30d", CoraJson.formatTokens(agent.usage.month.total))
                }
            }
        }
    }
}

@Composable
private fun UsageMetric(label: String, value: String) {
    Column {
        Text(label, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun SubscriptionsTab(space: SpaceRuntime) {
    val accounts = space.snapshot?.accounts.orEmpty()
    LazyColumn(
        modifier = Modifier.fillMaxSize().testTag("subscriptions_list"),
        contentPadding = PaddingValues(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (accounts.isEmpty()) {
            item { Text(stringResource(R.string.no_subscriptions), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(8.dp)) }
        } else {
            items(accounts, key = { it.id }) { acc -> AccountCard(acc) }
        }
    }
}

@Composable
private fun AccountCard(acc: Account) {
    Card(
        shape = RoundedCornerShape(10.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(acc.label.ifBlank { acc.provider }, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                Text(acc.plan.ifBlank { acc.status }, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (acc.email.isNotBlank()) {
                Text(acc.email, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            for (win in acc.usage.windows) {
                val barColor = when (win.level) {
                    QuotaLevel.NORMAL -> LevelNormal
                    QuotaLevel.WARNING -> LevelWarning
                    QuotaLevel.CRITICAL -> LevelCritical
                }
                val fraction = (win.leftPercent / 100.0).toFloat().coerceIn(0f, 1f)
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(win.group.ifBlank { win.kind }, fontSize = 12.sp)
                        Text(stringResource(R.string.left, win.leftPercent.roundToInt()), fontSize = 12.sp, fontWeight = FontWeight.Medium)
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(5.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .background(MaterialTheme.colorScheme.surfaceVariant),
                    ) {
                        if (fraction > 0f) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth(fraction.coerceAtLeast(0.03f))
                                    .height(5.dp)
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(barColor),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ThreadsTab(space: SpaceRuntime, highlightedThreadId: String?) {
    val rows = remember(space.snapshot) {
        space.snapshot?.agents.orEmpty().flatMap { ag -> ag.threads.map { th -> ag to th } }
    }
    LazyColumn(
        modifier = Modifier.fillMaxSize().testTag("threads_list"),
        contentPadding = PaddingValues(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (rows.isEmpty()) {
            item { Text(stringResource(R.string.no_threads), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(8.dp)) }
        } else {
            items(rows, key = { (ag, th) -> "${ag.id}_${th.id}" }) { (ag, th) ->
                val highlighted = th.id == highlightedThreadId
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = MaterialTheme.colorScheme.surface,
                    border = if (highlighted) BorderStroke(1.5.dp, parseAgentColor(ag.color)) else null,
                    modifier = Modifier.fillMaxWidth().testTag("thread_${th.id}"),
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(th.name.ifBlank { th.id }, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            Spacer(Modifier.width(8.dp))
                            Text(ag.name, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (th.reasoning.isNotBlank()) {
                            Text(th.reasoning, fontSize = 12.sp, fontStyle = FontStyle.Italic, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PlansTab(
    space: SpaceRuntime,
    highlightedPlanId: String?,
    onRequestClose: (Plan) -> Unit,
) {
    val open = space.snapshot?.plans?.open.orEmpty()
    val history = space.snapshot?.plans?.history.orEmpty()
    LazyColumn(
        modifier = Modifier.fillMaxSize().testTag("plans_list"),
        contentPadding = PaddingValues(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item(key = "active_hdr") {
            Text("${stringResource(R.string.active_plans)} (${open.size})", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (open.isEmpty()) {
            item(key = "no_open") { Text(stringResource(R.string.no_plans), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(4.dp)) }
        } else {
            items(open, key = { it.id }) { plan ->
                PlanCard(plan = plan, canClose = true, highlighted = plan.id == highlightedPlanId, onClose = { onRequestClose(plan) })
            }
        }
        item(key = "hist_hdr") {
            Text("${stringResource(R.string.plan_history)} (${history.size})", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
        }
        items(history, key = { it.id }) { plan ->
            PlanCard(plan = plan, canClose = false, highlighted = plan.id == highlightedPlanId, onClose = {})
        }
    }
}

@Composable
private fun PlanCard(plan: Plan, canClose: Boolean, highlighted: Boolean, onClose: () -> Unit) {
    val pct = if (plan.items.isNotEmpty()) plan.done.toFloat() / plan.items.size.toFloat() else 0f
    Card(
        shape = RoundedCornerShape(10.dp),
        border = if (highlighted) BorderStroke(1.5.dp, parseAgentColor(plan.color)) else null,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth().testTag("plan_${plan.id}"),
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(plan.name, fontWeight = FontWeight.SemiBold)
                    Text("${plan.agentName.ifBlank { plan.agentId }} · ${plan.done}/${plan.items.size}", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (canClose) {
                    TextButton(onClick = onClose, modifier = Modifier.testTag("close_plan_${plan.id}")) {
                        Text(stringResource(R.string.close_plan), color = LevelCritical, fontSize = 12.sp)
                    }
                }
            }
            if (plan.blockedReason.isNotBlank()) {
                Text("${stringResource(R.string.blocked)}: ${plan.blockedReason}", color = LevelWarning, fontSize = 12.sp)
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(5.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant),
            ) {
                if (pct > 0f) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth(pct.coerceIn(0.03f, 1f))
                            .height(5.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .background(LevelNormal),
                    )
                }
            }
            plan.items.forEachIndexed { idx, item ->
                val done = idx < plan.done
                Text(
                    text = if (done) "✓ ${item.text}" else "${idx + 1}. ${item.text}",
                    fontSize = 12.sp,
                    color = if (done) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                    textDecoration = if (done) TextDecoration.LineThrough else TextDecoration.None,
                )
            }
        }
    }
}

@Composable
private fun NavLabel(resId: Int) {
    Text(
        text = stringResource(resId),
        fontSize = 10.sp,
        letterSpacing = (-0.2).sp,
        softWrap = false,
        maxLines = 1,
        overflow = TextOverflow.Clip,
    )
}
