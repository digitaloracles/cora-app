package space.usecora.android.core

import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

enum class ConnectLinkProblem { NOT_A_CORA_LINK, INSECURE_SERVER, MISSING_CODE }

class ConnectLinkException(val problem: ConnectLinkProblem) : IllegalArgumentException(problem.name)

data class ConnectLink(
    val server: String,
    val code: String,
    val state: String?,
) {
    companion object {
        private val codeRegex = Regex("^cora_pair_[A-Za-z0-9_-]{43}$")

        fun parse(raw: String): ConnectLink {
            val uri = runCatching { URI(raw.trim()) }.getOrNull()
                ?: throw ConnectLinkException(ConnectLinkProblem.NOT_A_CORA_LINK)
            if (!uri.scheme.equals("cora", ignoreCase = true) || !uri.host.equals("connect", ignoreCase = true)) {
                throw ConnectLinkException(ConnectLinkProblem.NOT_A_CORA_LINK)
            }
            val params = parseQuery(uri.rawQuery)
            val rawServer = params["server"]
                ?: throw ConnectLinkException(ConnectLinkProblem.NOT_A_CORA_LINK)
            val server = SpaceOrigin.normalize(rawServer)
                ?: throw ConnectLinkException(ConnectLinkProblem.NOT_A_CORA_LINK)
            if (!server.startsWith("https://") && !SpaceOrigin.isLoopback(server)) {
                throw ConnectLinkException(ConnectLinkProblem.INSECURE_SERVER)
            }
            val code = params["code"] ?: ""
            if (!codeRegex.matches(code)) {
                throw ConnectLinkException(ConnectLinkProblem.MISSING_CODE)
            }
            val state = params["state"]?.takeIf { it.isNotEmpty() }
            return ConnectLink(server = server, code = code, state = state)
        }

        private fun parseQuery(rawQuery: String?): Map<String, String> {
            if (rawQuery.isNullOrEmpty()) return emptyMap()
            val out = LinkedHashMap<String, String>()
            for (part in rawQuery.split('&')) {
                val eq = part.indexOf('=')
                if (eq <= 0) continue
                val key = URLDecoder.decode(part.substring(0, eq), StandardCharsets.UTF_8.name())
                val value = URLDecoder.decode(part.substring(eq + 1), StandardCharsets.UTF_8.name())
                out[key] = value
            }
            return out
        }
    }
}

data class SessionCookie(
    val name: String,
    val value: String,
    val origin: String,
    val secure: Boolean,
    val expiresAtMs: Long,
) {
    fun toSetCookieHeader(): String {
        val maxAge = ((expiresAtMs - System.currentTimeMillis()) / 1000L).coerceAtLeast(60L)
        val securePart = if (secure) "; Secure" else ""
        return "$name=$value; Path=/; HttpOnly; SameSite=Strict; Max-Age=$maxAge$securePart"
    }
}

object SpaceOrigin {
    private val loopbackHosts = setOf("127.0.0.1", "localhost", "::1", "[::1]")
    private val rng = SecureRandom()

    fun normalize(input: String): String? {
        var text = input.trim()
        if (text.isEmpty()) return null
        if (!text.contains("://")) text = "https://$text"
        val uri = runCatching { URI(text) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "https" && scheme != "http") return null
        val host = uri.host?.lowercase() ?: return null
        if (host.isEmpty() || uri.rawUserInfo != null) return null
        val port = if (uri.port > 0) ":${uri.port}" else ""
        return "$scheme://$host$port"
    }

    fun isLoopback(origin: String): Boolean {
        val host = runCatching { URI(origin).host?.lowercase() }.getOrNull() ?: return false
        return host in loopbackHosts
    }

    fun hostOf(origin: String): String =
        runCatching { URI(origin).host ?: origin }.getOrDefault(origin)

    fun newState(): String {
        val bytes = ByteArray(32)
        rng.nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    fun panelChallenge(verifier: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(StandardCharsets.UTF_8))
        return Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }

    fun authorizeUrl(origin: String, state: String, challenge: String = ""): String {
        val base = normalize(origin) ?: throw IllegalArgumentException("Invalid space address")
        val encState = URLEncoder.encode(state, StandardCharsets.UTF_8.name())
        val chPart = if (challenge.isNotEmpty()) "&panel_challenge=${URLEncoder.encode(challenge, StandardCharsets.UTF_8.name())}" else ""
        return "$base/#/app?state=$encState$chPart"
    }

    fun parseSessionCookie(setCookieHeaders: List<String>, serverOrigin: String): SessionCookie? {
        val uri = runCatching { URI(serverOrigin) }.getOrNull() ?: return null
        val secure = uri.scheme.equals("https", ignoreCase = true)
        val expectedName = if (secure) "__Host-cora_session" else "cora_session"
        val host = uri.host?.lowercase() ?: return null

        for (header in setCookieHeaders) {
            val parts = header.split(';').map { it.trim() }.filter { it.isNotEmpty() }
            if (parts.isEmpty()) continue
            val eq = parts[0].indexOf('=')
            if (eq <= 0) continue
            val name = parts[0].substring(0, eq).trim()
            val value = parts[0].substring(eq + 1).trim()
            if (name != expectedName || value.isEmpty()) continue

            var path = ""
            var httpOnly = false
            var isSecure = false
            var domain: String? = null
            var expiresAt = System.currentTimeMillis() + 30L * 86_400_000L
            for (attr in parts.drop(1)) {
                val idx = attr.indexOf('=')
                if (idx > 0) {
                    val k = attr.substring(0, idx).trim().lowercase()
                    val v = attr.substring(idx + 1).trim()
                    when (k) {
                        "path" -> path = v
                        "domain" -> domain = v.trimStart('.').lowercase()
                        "max-age" -> v.toLongOrNull()?.takeIf { it > 0 }?.let {
                            expiresAt = System.currentTimeMillis() + it * 1000L
                        }
                    }
                } else {
                    when (attr.lowercase()) {
                        "httponly" -> httpOnly = true
                        "secure" -> isSecure = true
                    }
                }
            }
            if (path != "/" || !httpOnly || isSecure != secure) continue
            if (domain != null && domain != host) continue
            return SessionCookie(name = name, value = value, origin = serverOrigin, secure = secure, expiresAtMs = expiresAt)
        }
        return null
    }
}
