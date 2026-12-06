package space.usecora.android.core

import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets

sealed interface NoticeRoute {
    data class Plan(val id: String) : NoticeRoute
    data class Thread(val id: String) : NoticeRoute
    data class Agent(val id: String) : NoticeRoute
    data object Subscriptions : NoticeRoute
    data class Panel(val path: String) : NoticeRoute
}

data class Notice(val space: String?, val route: NoticeRoute) {
    fun belongsTo(serverOrigin: String): Boolean {
        val targetHost = space?.let { runCatching { URI(it).host?.lowercase() }.getOrNull() } ?: return true
        val serverHost = runCatching { URI(serverOrigin).host?.lowercase() }.getOrNull() ?: return false
        return targetHost == serverHost
    }

    companion object {
        fun fromPayload(data: Map<String, String>): Notice? {
            fun text(key: String): String? = data[key]?.takeIf { it.isNotBlank() }
            val url = text("url")
            val parts = hashParts(url)
            val space = text("space")?.let { SpaceOrigin.normalize(it) }

            val planId = text("planId")
            if (planId != null) return Notice(space, NoticeRoute.Plan(planId))

            val channelId = text("channelId") ?: threadId(parts)
            if (channelId != null) {
                val route = if (isPanelRoom(channelId)) roomRoute(channelId, url) else NoticeRoute.Thread(channelId)
                return Notice(space, route)
            }

            val agentId = text("agentId") ?: if (parts.firstOrNull() == "agent" && parts.size > 1 && parts[1].isNotEmpty()) parts[1] else null
            if (agentId != null) return Notice(space, NoticeRoute.Agent(agentId))

            if (text("kind") == "quota") return Notice(space, NoticeRoute.Subscriptions)
            if (url != null) return Notice(space, NoticeRoute.Panel(url))
            return null
        }

        internal fun hashParts(url: String?): List<String> {
            if (url.isNullOrEmpty()) return emptyList()
            val idx = url.indexOf('#')
            if (idx < 0 || idx + 1 >= url.length) return emptyList()
            val hash = url.substring(idx + 1).removePrefix("/")
            return hash.split('/').map { segment ->
                runCatching { URLDecoder.decode(segment, StandardCharsets.UTF_8.name()) }.getOrDefault(segment)
            }
        }

        internal fun threadId(parts: List<String>): String? {
            if (parts.firstOrNull() != "thread" || parts.size < 2 || parts[1].isEmpty()) return null
            return if (parts[1] == "t") parts.getOrNull(2)?.takeIf { it.isNotEmpty() } else parts[1]
        }

        private fun isPanelRoom(id: String): Boolean = id == "web" || id.startsWith("web-")

        private fun roomRoute(id: String, url: String?): NoticeRoute =
            if (id.startsWith("web-") && !id.startsWith("web-owner-")) NoticeRoute.Agent(id.removePrefix("web-"))
            else NoticeRoute.Panel(url ?: "/#/salotto")
    }
}
