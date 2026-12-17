package space.usecora.android

import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.usecora.android.core.ConnectLink
import space.usecora.android.core.ConnectLinkException
import space.usecora.android.core.ConnectLinkProblem
import space.usecora.android.core.CoraClient
import space.usecora.android.core.CoraJson
import space.usecora.android.core.Notice
import space.usecora.android.core.NoticeRoute
import space.usecora.android.core.Plan
import space.usecora.android.core.QuotaLevel
import space.usecora.android.boot.BootReconnectRunner
import space.usecora.android.core.SpaceOrigin
import space.usecora.android.core.KeyValueStore
import space.usecora.android.core.SecureStorageUnavailableException
import space.usecora.android.core.SessionCookie
import space.usecora.android.core.SpaceStorage
import space.usecora.android.core.StoredSpace
import java.io.File

class CoraCoreTest {

    private fun sharedSnapshotJson(): String {
        val candidates = listOf(
            File("../../Tests/CoraKitTests/Fixtures/snapshot.json"),
            File("../Tests/CoraKitTests/Fixtures/snapshot.json"),
            File("Tests/CoraKitTests/Fixtures/snapshot.json"),
        )
        val file = candidates.firstOrNull { it.exists() }
            ?: error("Could not locate shared Tests/CoraKitTests/Fixtures/snapshot.json from ${File(".").absolutePath}")
        return file.readText()
    }

    @Test
    fun `lenient snapshot decoding reuses shared CoraKit snapshot json and skips broken entries`() {
        val snap = CoraJson.decodeSnapshot(sharedSnapshotJson())
        assertEquals("notseb", snap.space.name)
        assertEquals("u1", snap.user.id)
        assertEquals(2, snap.accounts.size)
        assertEquals(4, snap.accounts[0].usage.windows.size)
        assertEquals(QuotaLevel.NORMAL, snap.accounts[0].usage.windows[0].level)
        assertEquals(QuotaLevel.WARNING, snap.accounts[0].usage.windows[1].level)
        assertEquals(QuotaLevel.CRITICAL, snap.accounts[0].usage.windows[2].level)
        assertEquals(2, snap.agents.size)
        assertEquals("Buzz", snap.agents[0].name)
        assertEquals("working", snap.agents[0].state)
        assertEquals("Checking the quotas", snap.agents[0].live.first().lastStep?.text)
        assertEquals("#e8a33d", snap.agents[1].color)
        assertEquals(3, snap.plans.open.size)
        assertEquals(2, snap.plans.history.size)
        assertEquals("2026-11-18T19:00:00.000Z|pl-4", snap.plans.next)
        assertEquals("1.5k", CoraJson.formatTokens(1500))
    }

    @Test
    fun `pairing link parser accepts https or loopback http and rejects insecure remote http`() {
        val code = "cora_pair_" + "a".repeat(43)
        val valid = ConnectLink.parse("cora://connect?server=https://notseb.usecora.space&code=$code&state=abc1234567890123")
        assertEquals("https://notseb.usecora.space", valid.server)
        assertEquals(code, valid.code)
        assertEquals("abc1234567890123", valid.state)

        val local = ConnectLink.parse("cora://connect?server=http://127.0.0.1:4370&code=$code")
        assertEquals("http://127.0.0.1:4370", local.server)
        assertNull(local.state)

        val insecure = runCatching { ConnectLink.parse("cora://connect?server=http://evil.example.com&code=$code") }.exceptionOrNull()
        assertTrue(insecure is ConnectLinkException && insecure.problem == ConnectLinkProblem.INSECURE_SERVER)

        val badCode = runCatching { ConnectLink.parse("cora://connect?server=https://notseb.usecora.space&code=short") }.exceptionOrNull()
        assertTrue(badCode is ConnectLinkException && badCode.problem == ConnectLinkProblem.MISSING_CODE)

        val verifier = SpaceOrigin.newState()
        val challenge = SpaceOrigin.panelChallenge(verifier)
        assertEquals(43, challenge.length)
        assertTrue(SpaceOrigin.authorizeUrl("notseb.usecora.space", "st1234567890123456", challenge).contains("panel_challenge=$challenge"))

        val cookie = SpaceOrigin.parseSessionCookie(
            listOf("__Host-cora_session=abc.def; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=3600"),
            "https://notseb.usecora.space",
        )
        assertNotNull(cookie)
        assertEquals("__Host-cora_session", cookie?.name)
        assertNull(SpaceOrigin.parseSessionCookie(listOf("cora_session=bad; Path=/; HttpOnly"), "https://notseb.usecora.space"))
    }

    @Test
    fun `notice route parses plan thread agent quota and panel payloads`() {
        val planNotice = Notice.fromPayload(mapOf("space" to "https://notseb.usecora.space", "planId" to "pl_1"))
        assertEquals(NoticeRoute.Plan("pl_1"), planNotice?.route)
        assertTrue(planNotice!!.belongsTo("https://notseb.usecora.space"))
        assertFalse(planNotice.belongsTo("https://other.usecora.space"))

        val threadNotice = Notice.fromPayload(mapOf("url" to "/#/thread/t/157256"))
        assertEquals(NoticeRoute.Thread("157256"), threadNotice?.route)

        val roomNotice = Notice.fromPayload(mapOf("channelId" to "web-ag_buzz"))
        assertEquals(NoticeRoute.Agent("ag_buzz"), roomNotice?.route)

        val quotaNotice = Notice.fromPayload(mapOf("kind" to "quota"))
        assertEquals(NoticeRoute.Subscriptions, quotaNotice?.route)

        val panelNotice = Notice.fromPayload(mapOf("url" to "/#/settings"))
        assertEquals(NoticeRoute.Panel("/#/settings"), panelNotice?.route)
    }

    @Test
    fun `CoraClient registers FCM push with provider fcm, exchanges pairing cookie, and closes plan at revision`() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val base = server.url("").toString().trimEnd('/')
            val code = "cora_pair_" + "b".repeat(43)
            server.enqueue(
                MockResponse()
                    .setResponseCode(201)
                    .addHeader("Set-Cookie", "cora_session=sess123; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600")
                    .setBody("""{"token":"cora_app_0123456789abcdef.${"z".repeat(43)}","device":{"id":"0123456789abcdef"},"user":{"id":"u1","name":"Seb","email":"seb@example.com"}}"""),
            )
            server.enqueue(MockResponse().setResponseCode(200).setBody("""{"notifications":true,"provider":"fcm","enabled":true}"""))
            server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))

            val link = ConnectLink(base, code, "state123456789012")
            val paired = CoraClient.exchangePairing(link, "Pixel 9", "Android 15", panelVerifier = SpaceOrigin.newState())
            assertEquals("0123456789abcdef", paired.deviceId)
            assertEquals("sess123", paired.sessionCookie?.value)

            val client = CoraClient(base, paired.token)
            client.registerPush("fcm_token_example_1234567890:APA91bF")
            client.closePlan(Plan("pl-1", "ag_a", "Buzz", "#f2a93b", "157", "App", "discord", "", "Ship", "active", emptyList(), 1, 2, "", 3, ""))

            val req1 = server.takeRequest()
            assertEquals("/app/v1/session", req1.path)
            assertEquals("1", req1.getHeader("X-Cora"))

            val req2 = server.takeRequest()
            assertEquals("/app/v1/push", req2.path)
            assertEquals("Bearer ${paired.token}", req2.getHeader("Authorization"))
            val pushBody = req2.body.readUtf8()
            assertTrue(pushBody.contains(""""provider":"fcm""""))
            assertTrue(pushBody.contains(""""token":"fcm_token_example_1234567890:APA91bF""""))

            val req3 = server.takeRequest()
            assertEquals("/app/v1/threads/157/plans/pl-1/close", req3.path)
            assertTrue(req3.body.readUtf8().contains(""""revision":3"""))
        } finally {
            server.shutdown()
        }
    }

    private class MemoryKeyValueStore : KeyValueStore {
        val strings = mutableMapOf<String, String>()
        val sets = mutableMapOf<String, Set<String>>()
        override fun getString(key: String): String? = strings[key]
        override fun getStringSet(key: String): Set<String> = sets[key] ?: emptySet()
        override fun putString(key: String, value: String?): Boolean {
            if (value == null) strings.remove(key) else strings[key] = value
            return true
        }
        override fun putStringSet(key: String, value: Set<String>): Boolean {
            sets[key] = value
            return true
        }
        override fun remove(key: String): Boolean {
            strings.remove(key)
            sets.remove(key)
            return true
        }
        override fun clear(): Boolean {
            strings.clear()
            sets.clear()
            return true
        }
    }

    @Test
    fun `SpaceStorage fails closed without plaintext fallback when Keystore is unavailable`() {
        val meta = MemoryKeyValueStore()
        val sampleSpace = StoredSpace("https://notseb.usecora.space", "notseb", "Seb", "seb@example.com", "dev1")
        // Pre-populate stale metadata as if a previous pairing existed before Keystore failure
        meta.putString("spaces", "[{\"server\":\"https://notseb.usecora.space\",\"spaceName\":\"notseb\",\"userName\":\"Seb\",\"email\":\"seb@example.com\",\"deviceId\":\"dev1\"}]")
        meta.putString("selected", sampleSpace.server)

        var resets = 0
        val storage = SpaceStorage(
            meta = meta,
            openEncryptedSecrets = { throw IllegalStateException("Keystore broken") },
            resetEncryptedSecrets = { resets += 1 },
        )

        assertFalse(storage.isSecureStorageAvailable)
        assertEquals(1, resets)
        assertTrue(storage.listSpaces().isEmpty())
        assertNull(storage.selectedServer())
        assertNull(meta.getString("spaces"))
        assertNull(meta.getString("selected"))

        storage.saveFcmToken("fcm_must_not_be_stored_in_plaintext")
        assertNull(storage.getFcmToken())
        assertTrue(meta.strings.values.none { it.contains("fcm_must_not_be_stored") })

        val err = runCatching {
            storage.saveSpace(sampleSpace, "cora_app_secret_token", SessionCookie("__Host-cora_session", "cookie123", sampleSpace.server, true, 0L))
        }.exceptionOrNull()
        assertTrue(err is SecureStorageUnavailableException)
        assertTrue(storage.listSpaces().isEmpty())
        assertTrue(meta.strings.values.none { it.contains("cora_app_secret_token") || it.contains("cookie123") })
    }

    @Test
    fun `SpaceStorage resets corrupted Keystore metadata once and recovers for fresh pairing`() {
        val meta = MemoryKeyValueStore()
        val encrypted = MemoryKeyValueStore()
        val oldSpace = StoredSpace("https://old.usecora.space", "old", "Seb", "seb@example.com", "old1")
        meta.putString("spaces", "[{\"server\":\"https://old.usecora.space\",\"spaceName\":\"old\",\"userName\":\"Seb\",\"email\":\"seb@example.com\",\"deviceId\":\"old1\"}]")
        meta.putString("selected", oldSpace.server)

        var attempts = 0
        var resets = 0
        val storage = SpaceStorage(
            meta = meta,
            openEncryptedSecrets = {
                attempts += 1
                if (attempts == 1) throw IllegalStateException("Corrupted keyset")
                encrypted
            },
            resetEncryptedSecrets = {
                resets += 1
                encrypted.clear()
            },
        )

        assertTrue(storage.isSecureStorageAvailable)
        assertEquals(2, attempts)
        assertEquals(1, resets)
        assertTrue("Corrupted spaces must be dropped so the user re-pairs", storage.listSpaces().isEmpty())

        val newSpace = StoredSpace("https://notseb.usecora.space", "notseb", "Seb", "seb@example.com", "dev2")
        storage.saveSpace(newSpace, "cora_app_new_token", SessionCookie("__Host-cora_session", "sess456", newSpace.server, true, 0L))
        storage.saveFcmToken("fcm_real_token_xyz")

        assertEquals(1, storage.listSpaces().size)
        assertEquals("cora_app_new_token", storage.getToken(newSpace.server))
        assertEquals("sess456", storage.getSessionCookie(newSpace.server)?.value)
        assertEquals("fcm_real_token_xyz", storage.getFcmToken())
        // Secrets must live only in the encrypted store, never in meta
        assertTrue(meta.strings.values.none { it.contains("cora_app_new_token") || it.contains("sess456") || it.contains("fcm_real_token_xyz") })
    }

    @Test
    fun `SpaceStorage persists start-on-boot preference defaulting to false`() {
        val meta = MemoryKeyValueStore()
        val encrypted = MemoryKeyValueStore()
        val storage = SpaceStorage(
            meta = meta,
            openEncryptedSecrets = { encrypted },
            resetEncryptedSecrets = { encrypted.clear() },
        )
        assertFalse(storage.isStartOnBootEnabled())
        storage.setStartOnBootEnabled(true)
        assertTrue(storage.isStartOnBootEnabled())
        storage.setStartOnBootEnabled(false)
        assertFalse(storage.isStartOnBootEnabled())
    }

    @Test
    fun `BootReconnectRunner skips when disabled and re-registers push plus surfaces unanswered questions when enabled`() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val origin = server.url("").toString().trimEnd('/')
            val meta = MemoryKeyValueStore()
            val encrypted = MemoryKeyValueStore()
            val storage = SpaceStorage(
                meta = meta,
                openEncryptedSecrets = { encrypted },
                resetEncryptedSecrets = { encrypted.clear() },
            )
            storage.saveSpace(
                StoredSpace(origin, "notseb", "Seb", "seb@example.com", "dev_boot"),
                "cora_app_boot_token",
                null,
            )
            storage.saveFcmToken("fcm_boot_token_123")
            storage.markDismissed(origin, "ch_dismissed")

            // Disabled by default: performs zero network requests
            val skipped = BootReconnectRunner(storage).run()
            assertTrue(skipped.skipped)
            assertEquals(0, server.requestCount)

            // Enable start-on-boot and enqueue push + snapshot responses
            storage.setStartOnBootEnabled(true)
            server.enqueue(MockResponse().setResponseCode(200).setBody("{\"ok\":true}"))
            server.enqueue(
                MockResponse().setResponseCode(200).setBody(
                    "{\"version\":1,\"space\":{\"name\":\"notseb\",\"origin\":\"$origin\"}," +
                        "\"user\":{\"id\":\"u1\",\"name\":\"Seb\",\"email\":\"\",\"role\":\"owner\"}," +
                        "\"requests\":[" +
                        "{\"id\":\"ch_dismissed\",\"agentId\":\"ag_1\",\"agentName\":\"Buzz\",\"question\":\"Old?\",\"choices\":[\"Yes\"]}," +
                        "{\"id\":\"ch_active\",\"agentId\":\"ag_1\",\"agentName\":\"Buzz\",\"question\":\"Deploy after reboot?\",\"choices\":[\"Yes\",\"No\"]}" +
                        "]}"
                )
            )

            val notified = mutableListOf<String>()
            val report = BootReconnectRunner(
                storage = storage,
                onQuestionPending = { _, choice -> notified += choice.id },
            ).run()

            assertFalse(report.skipped)
            assertEquals(1, report.spacesChecked)
            assertEquals(1, report.pushRegistered)
            assertEquals(1, report.snapshotsRefreshed)
            assertEquals(1, report.pendingQuestions)
            assertEquals(listOf("ch_active"), notified)

            val pushReq = server.takeRequest()
            assertEquals("/app/v1/push", pushReq.path)
            assertTrue(pushReq.body.readUtf8().contains("fcm_boot_token_123"))
            val snapReq = server.takeRequest()
            assertEquals("/app/v1/snapshot", snapReq.path)
        } finally {
            server.shutdown()
        }
    }
}
