import { decodePlan, decodeServerEvent, decodeSnapshot } from "./models.mjs";
import { normalizeOrigin, parseSessionCookie } from "./pairing.mjs";

export class ClientError extends Error {
  constructor(message, { status = 0, unauthorized = false } = {}) {
    super(message);
    this.status = status;
    this.unauthorized = unauthorized;
  }
}

async function checkResponse(response) {
  const text = await response.text();
  if (response.status === 401) {
    let msg = "Accesso dell'app non valido o revocato.";
    try { msg = JSON.parse(text).error || msg; } catch {}
    throw new ClientError(msg, { status: 401, unauthorized: true });
  }
  if (!response.ok) {
    let msg = `HTTP ${response.status}`;
    try { msg = JSON.parse(text).error || msg; } catch {}
    throw new ClientError(msg, { status: response.status });
  }
  return text;
}

export async function exchangePairing(link, { deviceName, platform, panelVerifier = "", fetchImpl = fetch } = {}) {
  const url = `${link.server}/app/v1/session`;
  const payload = { code: link.code, name: deviceName || "Desktop", platform: platform || process.platform };
  if (panelVerifier) payload.panelVerifier = panelVerifier;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Cora": "1" },
    body: JSON.stringify(payload),
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  const text = await checkResponse(response);
  const data = JSON.parse(text);
  const setCookie = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : (response.headers.get("set-cookie") ? [response.headers.get("set-cookie")] : []);
  const sessionCookie = panelVerifier ? parseSessionCookie(setCookie, link.server) : null;
  return { paired: data, sessionCookie };
}

export class CoraClient {
  constructor({ server, token, fetchImpl = fetch }) {
    this.server = normalizeOrigin(server);
    if (!this.server) throw new Error("Invalid server origin");
    this.token = token;
    this.fetch = fetchImpl;
  }

  headers(extra = {}) {
    return { Authorization: `Bearer ${this.token}`, "X-Cora": "1", ...extra };
  }

  async json(path, { method = "GET", body = null, timeoutMs = 20000 } = {}) {
    const init = {
      method,
      headers: this.headers(body !== null ? { "Content-Type": "application/json" } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (body !== null) init.body = typeof body === "string" ? body : JSON.stringify(body);
    const response = await this.fetch(`${this.server}${path}`, init);
    const text = await checkResponse(response);
    return text ? JSON.parse(text) : {};
  }

  async snapshot() {
    return decodeSnapshot(await this.json("/app/v1/snapshot"));
  }

  async usage(days = 365) {
    return this.json(`/app/v1/usage?days=${encodeURIComponent(days)}`);
  }

  async trace(traceId) {
    return this.json(`/app/v1/traces/${encodeURIComponent(traceId)}`);
  }

  async plans(before = "") {
    const query = before ? `?before=${encodeURIComponent(before)}` : "";
    const data = await this.json(`/app/v1/plans${query}`);
    return {
      open: (data.open || []).map(decodePlan).filter(Boolean),
      history: (data.history || []).map(decodePlan).filter(Boolean),
      next: data.next || null,
    };
  }

  async closePlan(plan) {
    const channel = encodeURIComponent(plan.channelId);
    const id = encodeURIComponent(plan.id);
    return this.json(`/app/v1/threads/${channel}/plans/${id}/close`, {
      method: "POST",
      body: { revision: plan.revision },
    });
  }

  async planTask(plan, itemId) {
    const channel = encodeURIComponent(plan.channelId);
    const id = encodeURIComponent(plan.id);
    return this.json(`/app/v1/threads/${channel}/plans/${id}/tasks/${encodeURIComponent(itemId)}`);
  }

  async answerChoice(choiceId, index) {
    return this.json(`/app/v1/choices/${encodeURIComponent(choiceId)}`, {
      method: "POST",
      body: { index },
    });
  }

  async dismissChoice(choiceId) {
    const response = await this.fetch(`${this.server}/app/v1/choices/${encodeURIComponent(choiceId)}/dismiss`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: "{}",
      signal: AbortSignal.timeout(15000),
    });
    if ([404, 405, 409].includes(response.status)) return response.status === 409;
    await checkResponse(response);
    return true;
  }

  async reportPages(state) {
    return this.json("/app/v1/pages/state", { method: "POST", body: state });
  }

  async answerPage(commandId, reply) {
    return this.json(`/app/v1/pages/${encodeURIComponent(commandId)}`, { method: "POST", body: reply });
  }

  async signOut() {
    return this.json("/app/v1/session", { method: "DELETE" });
  }

  /** Opens an SSE stream to /app/v1/events and invokes onEvent for each parsed event. Returns an abort function. */
  connectEvents({ pages = true, onEvent, onOpen, onError }) {
    const controller = new AbortController();
    const headers = this.headers({ Accept: "text/event-stream", ...(pages ? { "X-Cora-Pages": "1" } : {}) });
    (async () => {
      try {
        const response = await this.fetch(`${this.server}/app/v1/events`, { headers, signal: controller.signal });
        if (response.status === 401) {
          throw new ClientError("Accesso dell'app non valido o revocato.", { status: 401, unauthorized: true });
        }
        if (!response.ok || !response.body) {
          throw new ClientError(`Event stream returned HTTP ${response.status}`, { status: response.status });
        }
        onOpen?.();
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of response.body) {
          buffer += decoder.decode(chunk, { stream: true });
          let idx;
          while ((idx = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const data = block
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trimStart())
              .join("\n");
            if (!data) continue;
            const event = decodeServerEvent(data);
            if (event) onEvent?.(event);
          }
        }
        if (!controller.signal.aborted) onError?.(new Error("Event stream ended"));
      } catch (error) {
        if (!controller.signal.aborted) onError?.(error);
      }
    })();
    return () => controller.abort();
  }
}
