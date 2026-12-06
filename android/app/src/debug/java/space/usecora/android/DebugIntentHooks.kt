package space.usecora.android

import android.content.Intent
import space.usecora.android.core.Account
import space.usecora.android.core.AccountUsage
import space.usecora.android.core.Agent
import space.usecora.android.core.AgentUsage
import space.usecora.android.core.ChoiceRequest
import space.usecora.android.core.DayUsage
import space.usecora.android.core.LiveTurn
import space.usecora.android.core.Plan
import space.usecora.android.core.PlanBoard
import space.usecora.android.core.PlanItem
import space.usecora.android.core.QuotaWindow
import space.usecora.android.core.Snapshot
import space.usecora.android.core.SpaceInfo
import space.usecora.android.core.Step
import space.usecora.android.core.StoredSpace
import space.usecora.android.core.ThreadSummary
import space.usecora.android.core.UsageSlice
import space.usecora.android.core.UserInfo
import space.usecora.android.state.CoraTab
import space.usecora.android.state.SpacesViewModel

internal object DebugIntentHooks {
    fun demoLocaleTag(intent: Intent?): String? =
        intent?.getStringExtra("cora_demo_locale")?.takeIf { it.isNotBlank() }

    fun isDemoIntent(intent: Intent?): Boolean =
        intent?.getBooleanExtra("cora_demo", false) == true

    fun apply(intent: Intent?, viewModel: SpacesViewModel) {
        if (intent == null) return
        intent.getStringExtra("cora_test_fcm_token")?.takeIf { it.isNotBlank() }?.let {
            viewModel.injectDebugFcmToken(it)
        }
        if (intent.getBooleanExtra("cora_demo", false)) {
            val tabName = intent.getStringExtra("cora_demo_tab")?.uppercase()
            val tab = runCatching { tabName?.let { CoraTab.valueOf(it) } }.getOrNull() ?: CoraTab.AGENTS
            val (stored, snapshot) = buildDemoFixtures()
            viewModel.loadDebugDemoSpace(stored, snapshot, tab)
        }
    }

    private fun buildDemoFixtures(): Pair<StoredSpace, Snapshot> {
        val demoServer = "https://notseb.usecora.space"
        val demoStored = StoredSpace(demoServer, "notseb", "Seb", "seb@example.com", "demo-android-1")
        val demoSnapshot = Snapshot(
            version = 1,
            generatedAt = "2026-12-06T09:00:00Z",
            timezone = "Europe/Rome",
            space = SpaceInfo("notseb", demoServer),
            user = UserInfo("u1", "Seb", "seb@example.com", "owner"),
            accounts = listOf(
                Account(
                    id = "sb_1",
                    provider = "claude",
                    label = "Claude Max",
                    email = "seb@example.com",
                    plan = "max",
                    status = "ready",
                    server = false,
                    resident = false,
                    agentIds = listOf("ag_buzz", "ag_ada"),
                    usage = AccountUsage(
                        state = "ready",
                        windows = listOf(
                            QuotaWindow("five_hour", "session", "", 36.0, "2026-12-06T12:00:00Z", null),
                            QuotaWindow("seven_day", "weekly", "", 84.0, "2026-12-08T08:00:00Z", null),
                            QuotaWindow("weekly:fable", "weekly", "Fable", 96.0, null, null),
                        ),
                        balances = emptyList(),
                        fetchedAt = "2026-12-06T08:59:00Z",
                        issue = null,
                        stale = false,
                    ),
                ),
            ),
            agents = listOf(
                Agent(
                    id = "ag_buzz",
                    name = "Buzz",
                    color = "#f2a93b",
                    enabled = true,
                    sealed = false,
                    model = "claude/claude-opus-5-5",
                    avatar = "",
                    state = "working",
                    accountIds = listOf("sb_1"),
                    usage = AgentUsage(
                        today = UsageSlice(42000, 6100, 4),
                        week = UsageSlice(180000, 24000, 19),
                        month = UsageSlice(510000, 72000, 61),
                        days = listOf(DayUsage("2026-12-06", 42000, 6100, 4)),
                    ),
                    live = listOf(
                        LiveTurn(
                            traceId = "tr_demo_1",
                            kind = "chat",
                            channelId = "1572562024360054865",
                            threadName = "App Cora",
                            link = "",
                            startedAt = "2026-12-06T08:55:00Z",
                            model = "claude/claude-opus-5-5",
                            goal = "Verify Android companion app",
                            tokensIn = 1200,
                            tokensOut = 280,
                            stepCount = 3,
                            lastStep = Step("thinking", "2026-12-06T08:59:30Z", "", "Checking Android layout and push routing"),
                        ),
                    ),
                    threads = listOf(
                        ThreadSummary("1572562024360054865", "App Cora", "discord", "", true, true, "active", "2026-12-06T08:59:30Z", "tr_demo_1", "Checking Android layout and push routing", 1200, 280),
                    ),
                ),
                Agent(
                    id = "ag_ada",
                    name = "Ada",
                    color = "#4f9cf7",
                    enabled = false,
                    sealed = false,
                    model = "codex/gpt-5",
                    avatar = "",
                    state = "sleeping",
                    accountIds = listOf("sb_1"),
                    usage = AgentUsage(UsageSlice(0, 0, 0), UsageSlice(18000, 2500, 2), UsageSlice(64000, 8100, 9), emptyList()),
                    live = emptyList(),
                    threads = emptyList(),
                ),
            ),
            plans = PlanBoard(
                open = listOf(
                    Plan(
                        id = "pl_demo_1",
                        agentId = "ag_buzz",
                        agentName = "Buzz",
                        color = "#f2a93b",
                        channelId = "1572562024360054865",
                        threadName = "App Cora",
                        threadKind = "discord",
                        link = "",
                        name = "Ship Android companion",
                        status = "active",
                        items = listOf(
                            PlanItem("i1", "Server FCM push"),
                            PlanItem("i2", "Kotlin Compose app"),
                            PlanItem("i3", "KVM emulator verification"),
                        ),
                        done = 1,
                        next = 2,
                        blockedReason = "",
                        revision = 3,
                        updatedAt = "2026-12-06T08:58:00Z",
                    ),
                    Plan(
                        id = "pl_demo_2",
                        agentId = "ag_ada",
                        agentName = "Ada",
                        color = "#4f9cf7",
                        channelId = "1572562024360054866",
                        threadName = "Gate Android",
                        threadKind = "discord",
                        link = "",
                        name = "Play Internal release",
                        status = "blocked",
                        items = listOf(PlanItem("j1", "Wait for Play Console account")),
                        done = 0,
                        next = 1,
                        blockedReason = "Waiting for Play Console publisher selection",
                        revision = 1,
                        updatedAt = "2026-12-06T08:50:00Z",
                    ),
                ),
                history = listOf(
                    Plan(
                        id = "pl_demo_3",
                        agentId = "ag_buzz",
                        agentName = "Buzz",
                        color = "#f2a93b",
                        channelId = "1572562024360054867",
                        threadName = "Server 0.16.0",
                        threadKind = "discord",
                        link = "",
                        name = "Release Cora 0.16.0",
                        status = "completed",
                        items = listOf(PlanItem("k1", "Deploy to production")),
                        done = 1,
                        next = null,
                        blockedReason = "",
                        revision = 2,
                        updatedAt = "2026-12-06T08:20:00Z",
                    ),
                ),
                next = null,
            ),
            requests = listOf(
                ChoiceRequest(
                    id = "ch_demo00000001",
                    agentId = "ag_buzz",
                    agentName = "Buzz",
                    color = "#f2a93b",
                    channelId = "web-ag_buzz",
                    threadName = "App Cora",
                    link = "",
                    question = "Promote Android build to Internal track?",
                    choices = listOf("Now", "Later"),
                    askedAt = "2026-12-06T08:59:00Z",
                ),
            ),
        )
        return demoStored to demoSnapshot
    }
}
