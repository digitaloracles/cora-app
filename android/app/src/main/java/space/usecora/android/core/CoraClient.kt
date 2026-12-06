package space.usecora.android.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources
import java.io.IOException
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit

class CoraApiException(message: String, val status: Int = 0, val unauthorized: Boolean = false) : IOException(message)

data class PairedResult(
    val token: String,
    val deviceId: String,
    val userName: String,
    val email: String,
    val sessionCookie: SessionCookie?,
)

class CoraClient(
    val server: String,
    val token: String,
    private val http: OkHttpClient = defaultHttpClient,
) {
    companion object {
        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
        val defaultHttpClient: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .build()

        suspend fun exchangePairing(
            link: ConnectLink,
            deviceName: String,
            platform: String,
            panelVerifier: String? = null,
            http: OkHttpClient = defaultHttpClient,
        ): PairedResult = withContext(Dispatchers.IO) {
            val payload = buildJsonObject {
                put("code", link.code)
                put("name", deviceName.ifBlank { "Android" })
                put("platform", platform)
                if (!panelVerifier.isNullOrEmpty()) put("panelVerifier", panelVerifier)
            }
            val request = Request.Builder()
                .url("${link.server}/app/v1/session")
                .header("X-Cora", "1")
                .post(payload.toString().toRequestBody(JSON_MEDIA))
                .build()
            val noRedirectClient = http.newBuilder().followRedirects(false).followSslRedirects(false).build()
            noRedirectClient.newCall(request).execute().use { response ->
                val text = checkResponse(response)
                val obj = CoraJson.json.parseToJsonElement(text) as? JsonObject
                    ?: throw CoraApiException("Invalid pairing response", response.code)
                val tok = (obj["token"] as? JsonPrimitive)?.contentOrNull
                    ?: throw CoraApiException("Missing device token", response.code)
                val device = obj["device"] as? JsonObject
                val user = obj["user"] as? JsonObject
                val cookie = if (!panelVerifier.isNullOrEmpty()) {
                    SpaceOrigin.parseSessionCookie(response.headers("Set-Cookie"), link.server)
                } else null
                PairedResult(
                    token = tok,
                    deviceId = (device?.get("id") as? JsonPrimitive)?.contentOrNull ?: "",
                    userName = (user?.get("name") as? JsonPrimitive)?.contentOrNull ?: "",
                    email = (user?.get("email") as? JsonPrimitive)?.contentOrNull ?: "",
                    sessionCookie = cookie,
                )
            }
        }

        private fun checkResponse(response: Response): String {
            val body = response.body?.string().orEmpty()
            if (response.code == 401) {
                val msg = extractError(body) ?: "Accesso dell'app non valido o revocato."
                throw CoraApiException(msg, status = 401, unauthorized = true)
            }
            if (!response.isSuccessful) {
                val msg = extractError(body) ?: "HTTP ${response.code}"
                throw CoraApiException(msg, status = response.code)
            }
            return body
        }

        private fun extractError(body: String): String? = runCatching {
            val obj = CoraJson.json.parseToJsonElement(body) as? JsonObject
            (obj?.get("error") as? JsonPrimitive)?.contentOrNull
        }.getOrNull()
    }

    private fun baseRequest(path: String): Request.Builder = Request.Builder()
        .url("$server$path")
        .header("Authorization", "Bearer $token")
        .header("X-Cora", "1")

    suspend fun snapshot(): Snapshot = withContext(Dispatchers.IO) {
        http.newCall(baseRequest("/app/v1/snapshot").get().build()).execute().use { res ->
            CoraJson.decodeSnapshot(checkResponse(res))
        }
    }

    suspend fun plans(before: String = ""): PlanBoard = withContext(Dispatchers.IO) {
        val query = if (before.isNotEmpty()) "?before=${URLEncoder.encode(before, StandardCharsets.UTF_8.name())}" else ""
        http.newCall(baseRequest("/app/v1/plans$query").get().build()).execute().use { res ->
            CoraJson.decodePlanBoard(checkResponse(res))
        }
    }

    suspend fun closePlan(plan: Plan) = withContext(Dispatchers.IO) {
        val channel = URLEncoder.encode(plan.channelId, StandardCharsets.UTF_8.name())
        val id = URLEncoder.encode(plan.id, StandardCharsets.UTF_8.name())
        val body = buildJsonObject { put("revision", plan.revision) }
        val req = baseRequest("/app/v1/threads/$channel/plans/$id/close")
            .post(body.toString().toRequestBody(JSON_MEDIA))
            .build()
        http.newCall(req).execute().use { checkResponse(it) }
    }

    suspend fun answerChoice(choiceId: String, index: Int) = withContext(Dispatchers.IO) {
        val id = URLEncoder.encode(choiceId, StandardCharsets.UTF_8.name())
        val body = buildJsonObject { put("index", index) }
        val req = baseRequest("/app/v1/choices/$id")
            .post(body.toString().toRequestBody(JSON_MEDIA))
            .build()
        http.newCall(req).execute().use { checkResponse(it) }
    }

    suspend fun dismissChoice(choiceId: String): Boolean = withContext(Dispatchers.IO) {
        val id = URLEncoder.encode(choiceId, StandardCharsets.UTF_8.name())
        val req = baseRequest("/app/v1/choices/$id/dismiss")
            .post("{}".toRequestBody(JSON_MEDIA))
            .build()
        http.newCall(req).execute().use { res ->
            if (res.code in listOf(404, 405, 409)) return@withContext res.code == 409
            checkResponse(res)
            true
        }
    }

    /** Registers this Android phone's FCM registration token on /app/v1/push with provider="fcm". */
    suspend fun registerPush(fcmToken: String) = withContext(Dispatchers.IO) {
        val body = buildJsonObject {
            put("provider", "fcm")
            put("token", fcmToken)
        }
        val req = baseRequest("/app/v1/push")
            .post(body.toString().toRequestBody(JSON_MEDIA))
            .build()
        http.newCall(req).execute().use { checkResponse(it) }
    }

    suspend fun signOut() = withContext(Dispatchers.IO) {
        val req = baseRequest("/app/v1/session").delete().build()
        http.newCall(req).execute().use { checkResponse(it) }
    }

    fun connectEvents(
        onOpen: () -> Unit,
        onEvent: (ServerEvent) -> Unit,
        onFailure: (Throwable?) -> Unit,
    ): EventSource {
        val sseClient = http.newBuilder().readTimeout(0, TimeUnit.MILLISECONDS).build()
        val req = baseRequest("/app/v1/events").header("Accept", "text/event-stream").get().build()
        return EventSources.createFactory(sseClient).newEventSource(
            req,
            object : EventSourceListener() {
                override fun onOpen(eventSource: EventSource, response: Response) {
                    onOpen()
                }

                override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
                    val parsed = CoraJson.decodeServerEvent(data) ?: return
                    onEvent(parsed)
                }

                override fun onClosed(eventSource: EventSource) {
                    onFailure(null)
                }

                override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) {
                    if (response?.code == 401) {
                        onFailure(CoraApiException("Revoked", status = 401, unauthorized = true))
                    } else {
                        onFailure(t)
                    }
                }
            },
        )
    }
}
