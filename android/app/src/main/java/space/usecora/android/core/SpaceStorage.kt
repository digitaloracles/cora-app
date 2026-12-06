package space.usecora.android.core

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

@Serializable
data class StoredSpace(
    val server: String,
    val spaceName: String,
    val userName: String,
    val email: String,
    val deviceId: String,
)

@Serializable
private data class StoredSecrets(
    val token: String,
    val cookieName: String? = null,
    val cookieValue: String? = null,
    val cookieSecure: Boolean = true,
    val cookieExpiresAtMs: Long = 0L,
)

class SpaceStorage(context: Context) {
    private val metaPrefs: SharedPreferences = context.getSharedPreferences("cora_spaces_meta", Context.MODE_PRIVATE)
    private val secretPrefs: SharedPreferences = runCatching {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context,
            "cora_spaces_secrets",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }.getOrElse {
        // Fallback only if Keystore is unavailable on a broken emulator image.
        context.getSharedPreferences("cora_spaces_secrets_fallback", Context.MODE_PRIVATE)
    }

    fun listSpaces(): List<StoredSpace> {
        val raw = metaPrefs.getString("spaces", null) ?: return emptyList()
        return runCatching { CoraJson.json.decodeFromString<List<StoredSpace>>(raw) }.getOrDefault(emptyList())
    }

    fun selectedServer(): String? = metaPrefs.getString("selected", null) ?: listSpaces().firstOrNull()?.server

    fun setSelected(server: String?) {
        metaPrefs.edit().putString("selected", server).apply()
    }

    fun saveSpace(space: StoredSpace, token: String, cookie: SessionCookie?) {
        val existing = listSpaces().filterNot { it.server == space.server } + space
        metaPrefs.edit()
            .putString("spaces", CoraJson.json.encodeToString(existing))
            .putString("selected", space.server)
            .apply()
        val prevCookie = getSessionCookie(space.server)
        val effectiveCookie = cookie ?: prevCookie
        val secret = StoredSecrets(
            token = token,
            cookieName = effectiveCookie?.name,
            cookieValue = effectiveCookie?.value,
            cookieSecure = effectiveCookie?.secure ?: space.server.startsWith("https://"),
            cookieExpiresAtMs = effectiveCookie?.expiresAtMs ?: 0L,
        )
        secretPrefs.edit().putString(keyFor(space.server), CoraJson.json.encodeToString(secret)).apply()
    }

    fun updateSpaceName(server: String, name: String) {
        if (name.isBlank()) return
        val updated = listSpaces().map { if (it.server == server) it.copy(spaceName = name) else it }
        metaPrefs.edit().putString("spaces", CoraJson.json.encodeToString(updated)).apply()
    }

    fun getToken(server: String): String? = readSecret(server)?.token

    fun getSessionCookie(server: String): SessionCookie? {
        val sec = readSecret(server) ?: return null
        val name = sec.cookieName ?: return null
        val value = sec.cookieValue ?: return null
        if (sec.cookieExpiresAtMs in 1..System.currentTimeMillis()) return null
        return SessionCookie(
            name = name,
            value = value,
            origin = server,
            secure = sec.cookieSecure,
            expiresAtMs = if (sec.cookieExpiresAtMs > 0) sec.cookieExpiresAtMs else System.currentTimeMillis() + 86_400_000L,
        )
    }

    fun removeSpace(server: String) {
        val remaining = listSpaces().filterNot { it.server == server }
        val nextSelected = if (selectedServer() == server) remaining.firstOrNull()?.server else selectedServer()
        metaPrefs.edit()
            .putString("spaces", CoraJson.json.encodeToString(remaining))
            .putString("selected", nextSelected)
            .apply()
        secretPrefs.edit().remove(keyFor(server)).apply()
    }

    fun dismissedFor(server: String): Set<String> =
        metaPrefs.getStringSet("dismissed_${keyFor(server)}", emptySet()) ?: emptySet()

    fun markDismissed(server: String, choiceId: String) {
        val next = dismissedFor(server) + choiceId
        metaPrefs.edit().putStringSet("dismissed_${keyFor(server)}", next).apply()
    }

    fun saveFcmToken(token: String) {
        if (token.isBlank()) return
        secretPrefs.edit().putString("fcm_token", token.trim()).apply()
    }

    fun getFcmToken(): String? = secretPrefs.getString("fcm_token", null)?.takeIf { it.isNotBlank() }

    fun consumeVersionUpgrade(currentVersion: String): Boolean {
        val prev = metaPrefs.getString("last_version", null)
        if (prev == currentVersion) return false
        metaPrefs.edit().putString("last_version", currentVersion).apply()
        return prev != null
    }

    private fun readSecret(server: String): StoredSecrets? {
        val raw = secretPrefs.getString(keyFor(server), null) ?: return null
        return runCatching { CoraJson.json.decodeFromString<StoredSecrets>(raw) }.getOrNull()
    }

    private fun keyFor(server: String): String = "space_${server.hashCode()}"
}
