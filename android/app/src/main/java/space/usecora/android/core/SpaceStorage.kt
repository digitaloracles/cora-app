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

class SecureStorageUnavailableException(message: String, cause: Throwable? = null) :
    IllegalStateException(message, cause)

internal interface KeyValueStore {
    fun getString(key: String): String?
    fun getStringSet(key: String): Set<String>
    fun putString(key: String, value: String?): Boolean
    fun putStringSet(key: String, value: Set<String>): Boolean
    fun remove(key: String): Boolean
    fun clear(): Boolean
}

private class SharedPreferencesStore(private val prefs: SharedPreferences) : KeyValueStore {
    override fun getString(key: String): String? = prefs.getString(key, null)
    override fun getStringSet(key: String): Set<String> = prefs.getStringSet(key, emptySet()) ?: emptySet()
    override fun putString(key: String, value: String?): Boolean = prefs.edit().putString(key, value).commit()
    override fun putStringSet(key: String, value: Set<String>): Boolean = prefs.edit().putStringSet(key, value).commit()
    override fun remove(key: String): Boolean = prefs.edit().remove(key).commit()
    override fun clear(): Boolean = prefs.edit().clear().commit()
}

class SpaceStorage internal constructor(
    private val meta: KeyValueStore,
    openEncryptedSecrets: () -> KeyValueStore,
    resetEncryptedSecrets: () -> Unit,
) {
    private val secretStore: KeyValueStore?

    val isSecureStorageAvailable: Boolean
        get() = secretStore != null

    constructor(context: Context) : this(
        meta = SharedPreferencesStore(context.getSharedPreferences(META_PREFS_NAME, Context.MODE_PRIVATE)),
        openEncryptedSecrets = { createEncryptedStore(context) },
        resetEncryptedSecrets = { context.deleteSharedPreferences(SECRET_PREFS_NAME) },
    )

    init {
        val opened = runCatching { openEncryptedSecrets() }.getOrElse {
            clearSavedSpacesMetadata()
            runCatching { resetEncryptedSecrets() }
            runCatching { openEncryptedSecrets() }.getOrNull()
        }
        secretStore = opened
        if (opened == null) {
            clearSavedSpacesMetadata()
        }
    }

    fun listSpaces(): List<StoredSpace> {
        if (secretStore == null) return emptyList()
        val raw = meta.getString("spaces") ?: return emptyList()
        return runCatching { CoraJson.json.decodeFromString<List<StoredSpace>>(raw) }.getOrDefault(emptyList())
    }

    fun selectedServer(): String? {
        if (secretStore == null) return null
        return meta.getString("selected") ?: listSpaces().firstOrNull()?.server
    }

    fun setSelected(server: String?) {
        meta.putString("selected", server)
    }

    fun saveSpace(space: StoredSpace, token: String, cookie: SessionCookie?) {
        val secrets = secretStore
            ?: throw SecureStorageUnavailableException("Android Keystore is unavailable; sign in again after enabling secure device storage.")
        val prevCookie = getSessionCookie(space.server)
        val effectiveCookie = cookie ?: prevCookie
        val secret = StoredSecrets(
            token = token,
            cookieName = effectiveCookie?.name,
            cookieValue = effectiveCookie?.value,
            cookieSecure = effectiveCookie?.secure ?: space.server.startsWith("https://"),
            cookieExpiresAtMs = effectiveCookie?.expiresAtMs ?: 0L,
        )
        val written = runCatching {
            secrets.putString(keyFor(space.server), CoraJson.json.encodeToString(secret))
        }.getOrElse { err ->
            throw SecureStorageUnavailableException("Failed to write credentials to Android Keystore.", err)
        }
        if (!written) {
            throw SecureStorageUnavailableException("Failed to persist credentials to Android Keystore.")
        }
        val existing = listSpaces().filterNot { it.server == space.server } + space
        meta.putString("spaces", CoraJson.json.encodeToString(existing))
        meta.putString("selected", space.server)
    }

    fun updateSpaceName(server: String, name: String) {
        if (name.isBlank() || secretStore == null) return
        val updated = listSpaces().map { if (it.server == server) it.copy(spaceName = name) else it }
        meta.putString("spaces", CoraJson.json.encodeToString(updated))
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
        meta.putString("spaces", CoraJson.json.encodeToString(remaining))
        meta.putString("selected", nextSelected)
        runCatching { secretStore?.remove(keyFor(server)) }
    }

    fun dismissedFor(server: String): Set<String> =
        meta.getStringSet("dismissed_${keyFor(server)}")

    fun markDismissed(server: String, choiceId: String) {
        val next = dismissedFor(server) + choiceId
        meta.putStringSet("dismissed_${keyFor(server)}", next)
    }

    fun saveFcmToken(token: String) {
        if (token.isBlank()) return
        val secrets = secretStore ?: return
        runCatching { secrets.putString("fcm_token", token.trim()) }
    }

    fun getFcmToken(): String? = runCatching {
        secretStore?.getString("fcm_token")?.takeIf { it.isNotBlank() }
    }.getOrNull()

    fun isStartOnBootEnabled(): Boolean =
        meta.getString("start_on_boot") == "true"

    fun setStartOnBootEnabled(enabled: Boolean) {
        meta.putString("start_on_boot", if (enabled) "true" else "false")
    }

    fun consumeVersionUpgrade(currentVersion: String): Boolean {
        val prev = meta.getString("last_version")
        if (prev == currentVersion) return false
        meta.putString("last_version", currentVersion)
        return prev != null
    }

    private fun clearSavedSpacesMetadata() {
        meta.remove("spaces")
        meta.remove("selected")
    }

    private fun readSecret(server: String): StoredSecrets? {
        val raw = runCatching { secretStore?.getString(keyFor(server)) }.getOrNull() ?: return null
        return runCatching { CoraJson.json.decodeFromString<StoredSecrets>(raw) }.getOrNull()
    }

    private fun keyFor(server: String): String = "space_${server.hashCode()}"

    companion object {
        private const val META_PREFS_NAME = "cora_spaces_meta"
        private const val SECRET_PREFS_NAME = "cora_spaces_secrets"

        private fun createEncryptedStore(context: Context): KeyValueStore {
            val masterKey = MasterKey.Builder(context)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            val prefs = EncryptedSharedPreferences.create(
                context,
                SECRET_PREFS_NAME,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
            )
            return SharedPreferencesStore(prefs)
        }
    }
}
