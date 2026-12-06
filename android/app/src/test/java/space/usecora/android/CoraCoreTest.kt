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
import space.usecora.android.core.SpaceOrigin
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
        assertTrue(SpaceOrigin.authorizeUrl("notseb.usecora.space", "st1234567890123456", challenge).contains("panelChallenge=$challenge"))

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
}
