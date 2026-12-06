package space.usecora.android.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlin.math.roundToInt

enum class QuotaLevel { NORMAL, WARNING, CRITICAL }

data class QuotaWindow(
    val id: String,
    val kind: String,
    val group: String,
    val usedPercent: Double,
    val resetsAt: String?,
    val minutes: Int?,
) {
    val leftPercent: Double get() = (100.0 - usedPercent).coerceIn(0.0, 100.0)
    val level: QuotaLevel
        get() = when {
            leftPercent <= 5.0 -> QuotaLevel.CRITICAL
            leftPercent <= 20.0 -> QuotaLevel.WARNING
            else -> QuotaLevel.NORMAL
        }
}

data class AccountBalance(val kind: String, val currency: String, val amount: String)

data class AccountUsage(
    val state: String,
    val windows: List<QuotaWindow>,
    val balances: List<AccountBalance>,
    val fetchedAt: String?,
    val issue: String?,
    val stale: Boolean,
)

data class Account(
    val id: String,
    val provider: String,
    val label: String,
    val email: String,
    val plan: String,
    val status: String,
    val server: Boolean,
    val resident: Boolean,
    val agentIds: List<String>,
    val usage: AccountUsage,
)

data class Step(
    val type: String,
    val at: String,
    val name: String,
    val text: String,
)

data class UsageSlice(val tokensIn: Long, val tokensOut: Long, val turns: Int) {
    val total: Long get() = tokensIn + tokensOut
}

data class DayUsage(val day: String, val tokensIn: Long, val tokensOut: Long, val turns: Int)

data class AgentUsage(
    val today: UsageSlice,
    val week: UsageSlice,
    val month: UsageSlice,
    val days: List<DayUsage>,
)

data class LiveTurn(
    val traceId: String,
    val kind: String,
    val channelId: String,
    val threadName: String,
    val link: String,
    val startedAt: String,
    val model: String,
    val goal: String,
    val tokensIn: Long,
    val tokensOut: Long,
    val stepCount: Int,
    val lastStep: Step?,
)

data class ThreadSummary(
    val id: String,
    val name: String,
    val kind: String,
    val link: String,
    val open: Boolean,
    val listening: Boolean,
    val status: String,
    val lastAt: String,
    val traceId: String,
    val reasoning: String,
    val tokensIn: Long,
    val tokensOut: Long,
)

data class Agent(
    val id: String,
    val name: String,
    val color: String,
    val enabled: Boolean,
    val sealed: Boolean,
    val model: String,
    val avatar: String,
    val state: String,
    val accountIds: List<String>,
    val usage: AgentUsage,
    val live: List<LiveTurn>,
    val threads: List<ThreadSummary>,
)

data class PlanItem(val id: String, val text: String)

data class Plan(
    val id: String,
    val agentId: String,
    val agentName: String,
    val color: String,
    val channelId: String,
    val threadName: String,
    val threadKind: String,
    val link: String,
    val name: String,
    val status: String,
    val items: List<PlanItem>,
    val done: Int,
    val next: Int?,
    val blockedReason: String,
    val revision: Int,
    val updatedAt: String,
)

data class PlanBoard(
    val open: List<Plan>,
    val history: List<Plan>,
    val next: String?,
)

data class ChoiceRequest(
    val id: String,
    val agentId: String,
    val agentName: String,
    val color: String,
    val channelId: String,
    val threadName: String,
    val link: String,
    val question: String,
    val choices: List<String>,
    val askedAt: String,
)

data class SpaceInfo(val name: String, val origin: String)
data class UserInfo(val id: String, val name: String, val email: String, val role: String)

data class Snapshot(
    val version: Int,
    val generatedAt: String,
    val timezone: String,
    val space: SpaceInfo,
    val user: UserInfo,
    val accounts: List<Account>,
    val agents: List<Agent>,
    val plans: PlanBoard,
    val requests: List<ChoiceRequest>,
)

data class ServerEvent(
    val type: String,
    val event: String,
    val traceId: String,
    val agentId: String,
    val channelId: String,
    val step: Step?,
    val planId: String,
    val status: String,
    val done: Int,
    val total: Int,
    val choiceId: String,
)

object CoraJson {
    val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private val hexColorRegex = Regex("^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$")

    private fun JsonObject.str(key: String, fallback: String = ""): String =
        (this[key] as? JsonPrimitive)?.contentOrNull ?: fallback

    private fun JsonObject.strOrNull(key: String): String? =
        (this[key] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotEmpty() }

    private fun JsonObject.bool(key: String, fallback: Boolean = false): Boolean =
        (this[key] as? JsonPrimitive)?.booleanOrNull ?: fallback

    private fun JsonObject.int(key: String, fallback: Int = 0): Int =
        (this[key] as? JsonPrimitive)?.intOrNull
            ?: (this[key] as? JsonPrimitive)?.doubleOrNull?.roundToInt()
            ?: fallback

    private fun JsonObject.long(key: String, fallback: Long = 0L): Long =
        (this[key] as? JsonPrimitive)?.contentOrNull?.toLongOrNull()
            ?: (this[key] as? JsonPrimitive)?.doubleOrNull?.toLong()
            ?: fallback

    private fun JsonObject.dbl(key: String, fallback: Double = 0.0): Double =
        (this[key] as? JsonPrimitive)?.doubleOrNull ?: fallback

    private fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject
    private fun JsonObject.arr(key: String): List<JsonElement> = (this[key] as? JsonArray)?.toList() ?: emptyList()

    private fun sanitizeColor(raw: String): String =
        if (hexColorRegex.matches(raw.trim())) raw.trim() else "#e8a33d"

    fun decodeSnapshot(raw: String): Snapshot {
        val root = json.parseToJsonElement(raw) as? JsonObject
            ?: throw IllegalArgumentException("Invalid snapshot JSON")
        val spaceObj = root.obj("space") ?: JsonObject(emptyMap())
        val userObj = root.obj("user") ?: JsonObject(emptyMap())
        val plansObj = root.obj("plans") ?: JsonObject(emptyMap())
        return Snapshot(
            version = root.int("version", 1),
            generatedAt = root.str("generatedAt"),
            timezone = root.str("timezone", "UTC"),
            space = SpaceInfo(spaceObj.str("name"), spaceObj.str("origin")),
            user = UserInfo(userObj.str("id"), userObj.str("name"), userObj.str("email"), userObj.str("role")),
            accounts = root.arr("accounts").mapNotNull { decodeAccount(it as? JsonObject) },
            agents = root.arr("agents").mapNotNull { decodeAgent(it as? JsonObject) },
            plans = PlanBoard(
                open = plansObj.arr("open").mapNotNull { decodePlan(it as? JsonObject) },
                history = plansObj.arr("history").mapNotNull { decodePlan(it as? JsonObject) },
                next = plansObj.strOrNull("next"),
            ),
            requests = (root.arr("requests").ifEmpty { root.arr("choices") })
                .mapNotNull { decodeChoice(it as? JsonObject) },
        )
    }

    fun decodePlanBoard(raw: String): PlanBoard {
        val obj = json.parseToJsonElement(raw) as? JsonObject ?: return PlanBoard(emptyList(), emptyList(), null)
        return PlanBoard(
            open = obj.arr("open").mapNotNull { decodePlan(it as? JsonObject) },
            history = obj.arr("history").mapNotNull { decodePlan(it as? JsonObject) },
            next = obj.strOrNull("next"),
        )
    }

    fun decodeServerEvent(raw: String): ServerEvent? {
        val obj = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return null
        return ServerEvent(
            type = obj.str("type"),
            event = obj.str("event"),
            traceId = obj.str("traceId"),
            agentId = obj.str("agentId"),
            channelId = obj.str("channelId"),
            step = decodeStep(obj.obj("step")),
            planId = obj.str("planId"),
            status = obj.str("status"),
            done = obj.int("done"),
            total = obj.int("total"),
            choiceId = obj.str("id"),
        )
    }

    private fun decodeAccount(obj: JsonObject?): Account? {
        if (obj == null) return null
        val id = obj.strOrNull("id") ?: return null
        val usageObj = obj.obj("usage") ?: JsonObject(emptyMap())
        val windows = usageObj.arr("windows").mapNotNull { elem ->
            val w = elem as? JsonObject ?: return@mapNotNull null
            val wid = w.strOrNull("id") ?: return@mapNotNull null
            QuotaWindow(
                id = wid,
                kind = w.str("kind", "other"),
                group = w.str("group"),
                usedPercent = w.dbl("usedPercent", 0.0),
                resetsAt = w.strOrNull("resetsAt"),
                minutes = (w["minutes"] as? JsonPrimitive)?.intOrNull,
            )
        }
        val balances = usageObj.arr("balances").mapNotNull { elem ->
            val b = elem as? JsonObject ?: return@mapNotNull null
            AccountBalance(b.str("kind"), b.str("currency"), b.str("amount"))
        }
        return Account(
            id = id,
            provider = obj.str("provider", "unknown"),
            label = obj.str("label"),
            email = obj.str("email"),
            plan = obj.str("plan"),
            status = obj.str("status", "unknown"),
            server = obj.bool("server"),
            resident = obj.bool("resident"),
            agentIds = obj.arr("agentIds").mapNotNull { (it as? JsonPrimitive)?.contentOrNull },
            usage = AccountUsage(
                state = usageObj.str("state", "unavailable"),
                windows = windows,
                balances = balances,
                fetchedAt = usageObj.strOrNull("fetchedAt"),
                issue = usageObj.strOrNull("issue"),
                stale = usageObj.bool("stale"),
            ),
        )
    }

    private fun decodeStep(obj: JsonObject?): Step? {
        if (obj == null) return null
        return Step(
            type = obj.str("type", "note"),
            at = obj.str("at"),
            name = obj.str("name"),
            text = obj.str("text"),
        )
    }

    private fun decodeUsageSlice(obj: JsonObject?): UsageSlice {
        if (obj == null) return UsageSlice(0, 0, 0)
        return UsageSlice(obj.long("tokensIn"), obj.long("tokensOut"), obj.int("turns"))
    }

    private fun decodeAgent(obj: JsonObject?): Agent? {
        if (obj == null) return null
        val id = obj.strOrNull("id") ?: return null
        val usageObj = obj.obj("usage") ?: JsonObject(emptyMap())
        val days = usageObj.arr("days").mapNotNull { elem ->
            val d = elem as? JsonObject ?: return@mapNotNull null
            val day = d.strOrNull("day") ?: return@mapNotNull null
            DayUsage(day, d.long("tokensIn"), d.long("tokensOut"), d.int("turns"))
        }
        val live = obj.arr("live").mapNotNull { elem ->
            val l = elem as? JsonObject ?: return@mapNotNull null
            val traceId = l.strOrNull("traceId") ?: return@mapNotNull null
            LiveTurn(
                traceId = traceId,
                kind = l.str("kind", "chat"),
                channelId = l.str("channelId"),
                threadName = l.str("threadName"),
                link = l.str("link"),
                startedAt = l.str("startedAt"),
                model = l.str("model"),
                goal = l.str("goal"),
                tokensIn = l.long("tokensIn"),
                tokensOut = l.long("tokensOut"),
                stepCount = l.int("stepCount"),
                lastStep = decodeStep(l.obj("lastStep")),
            )
        }
        val threads = obj.arr("threads").mapNotNull { elem ->
            val th = elem as? JsonObject ?: return@mapNotNull null
            val tid = th.strOrNull("id") ?: return@mapNotNull null
            ThreadSummary(
                id = tid,
                name = th.str("name"),
                kind = th.str("kind"),
                link = th.str("link"),
                open = th.bool("open"),
                listening = th.bool("listening"),
                status = th.str("status"),
                lastAt = th.str("lastAt"),
                traceId = th.str("traceId"),
                reasoning = th.str("reasoning"),
                tokensIn = th.long("tokensIn"),
                tokensOut = th.long("tokensOut"),
            )
        }
        return Agent(
            id = id,
            name = obj.str("name", id),
            color = sanitizeColor(obj.str("color")),
            enabled = obj.bool("enabled", true),
            sealed = obj.bool("sealed"),
            model = obj.str("model"),
            avatar = obj.str("avatar"),
            state = obj.str("state", "idle"),
            accountIds = obj.arr("accountIds").mapNotNull { (it as? JsonPrimitive)?.contentOrNull },
            usage = AgentUsage(
                today = decodeUsageSlice(usageObj.obj("today")),
                week = decodeUsageSlice(usageObj.obj("week")),
                month = decodeUsageSlice(usageObj.obj("month")),
                days = days,
            ),
            live = live,
            threads = threads,
        )
    }

    private fun decodePlan(obj: JsonObject?): Plan? {
        if (obj == null) return null
        val id = obj.strOrNull("id") ?: return null
        val items = obj.arr("items").mapIndexedNotNull { idx, elem ->
            val it = elem as? JsonObject ?: return@mapIndexedNotNull null
            PlanItem(it.str("id", "item-$idx"), it.str("text"))
        }
        return Plan(
            id = id,
            agentId = obj.str("agentId"),
            agentName = obj.str("agentName"),
            color = sanitizeColor(obj.str("color")),
            channelId = obj.str("channelId"),
            threadName = obj.str("threadName"),
            threadKind = obj.str("threadKind"),
            link = obj.str("link"),
            name = obj.str("name"),
            status = obj.str("status", "active"),
            items = items,
            done = obj.int("done"),
            next = (obj["next"] as? JsonPrimitive)?.intOrNull,
            blockedReason = obj.str("blockedReason"),
            revision = obj.int("revision", 1),
            updatedAt = obj.str("updatedAt"),
        )
    }

    private fun decodeChoice(obj: JsonObject?): ChoiceRequest? {
        if (obj == null) return null
        val id = obj.strOrNull("id") ?: return null
        val choices = obj.arr("choices").mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
        return ChoiceRequest(
            id = id,
            agentId = obj.str("agentId"),
            agentName = obj.str("agentName"),
            color = sanitizeColor(obj.str("color")),
            channelId = obj.str("channelId"),
            threadName = obj.str("threadName"),
            link = obj.str("link"),
            question = obj.str("question"),
            choices = choices,
            askedAt = obj.str("askedAt", obj.str("createdAt")),
        )
    }

    fun formatTokens(count: Long): String = when {
        count >= 1_000_000 -> String.format(java.util.Locale.US, "%.1fM", count / 1_000_000.0)
        count >= 1_000 -> String.format(java.util.Locale.US, "%.1fk", count / 1_000.0)
        else -> count.toString()
    }
}
