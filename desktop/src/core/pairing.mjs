import { createHash, randomBytes } from "node:crypto";

const PAIR_CODE_RE = /^cora_pair_[A-Za-z0-9_-]{43}$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function normalizeOrigin(input) {
  let text = String(input || "").trim();
  if (!text) return null;
  if (!text.includes("://")) text = `https://${text}`;
  let parsed;
  try { parsed = new URL(text); } catch { return null; }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (!parsed.hostname || parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port ? `:${parsed.port}` : "";
  return `${parsed.protocol}//${host}${port}`;
}

export function isLoopback(origin) {
  try {
    const parsed = new URL(origin);
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function parseConnectLink(rawUrl) {
  let parsed;
  try { parsed = new URL(String(rawUrl || "").trim()); } catch { throw Object.assign(new Error("notACoraLink"), { code: "notACoraLink" }); }
  if (parsed.protocol.toLowerCase() !== "cora:" || parsed.hostname.toLowerCase() !== "connect") {
    throw Object.assign(new Error("notACoraLink"), { code: "notACoraLink" });
  }
  const server = normalizeOrigin(parsed.searchParams.get("server"));
  if (!server) throw Object.assign(new Error("notACoraLink"), { code: "notACoraLink" });
  if (!server.startsWith("https://") && !isLoopback(server)) {
    throw Object.assign(new Error("insecureServer"), { code: "insecureServer" });
  }
  const code = parsed.searchParams.get("code") || "";
  if (!PAIR_CODE_RE.test(code)) {
    throw Object.assign(new Error("missingCode"), { code: "missingCode" });
  }
  const rawState = parsed.searchParams.get("state");
  const state = rawState && rawState.length > 0 ? rawState : null;
  return { server, code, state };
}

export function newState() {
  return randomBytes(32).toString("base64url");
}

export function panelChallenge(verifier) {
  return createHash("sha256").update(String(verifier)).digest("base64url");
}

export function authorizeURL(origin, state, challenge = "") {
  const base = normalizeOrigin(origin);
  if (!base) throw new Error("Invalid space address");
  const params = new URLSearchParams({ state });
  if (challenge) params.set("panel_challenge", challenge);
  return `${base}/#/app?${params.toString()}`;
}

export function parseSessionCookie(setCookieHeaders, serverOrigin) {
  const origin = new URL(serverOrigin);
  const secure = origin.protocol === "https:";
  const expectedName = secure ? "__Host-cora_session" : "cora_session";
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : (setCookieHeaders ? [setCookieHeaders] : []);
  for (const header of list) {
    const parts = String(header || "").split(";").map((part) => part.trim()).filter(Boolean);
    if (!parts.length) continue;
    const eq = parts[0].indexOf("=");
    if (eq <= 0) continue;
    const name = parts[0].slice(0, eq).trim();
    const value = parts[0].slice(eq + 1).trim();
    if (name !== expectedName || !value) continue;
    const attrs = new Map();
    for (const part of parts.slice(1)) {
      const idx = part.indexOf("=");
      if (idx > 0) attrs.set(part.slice(0, idx).trim().toLowerCase(), part.slice(idx + 1).trim());
      else attrs.set(part.toLowerCase(), true);
    }
    const path = attrs.get("path") || "";
    const httpOnly = attrs.has("httponly");
    const isSecure = attrs.has("secure");
    if (path !== "/" || !httpOnly || isSecure !== secure) continue;
    const domain = attrs.get("domain");
    if (domain && domain.replace(/^\./, "").toLowerCase() !== origin.hostname.toLowerCase()) continue;
    let expiresAt = Date.now() + 30 * 86400 * 1000;
    if (attrs.has("max-age")) {
      const maxAge = Number(attrs.get("max-age"));
      if (Number.isFinite(maxAge) && maxAge > 0) expiresAt = Date.now() + maxAge * 1000;
    } else if (attrs.has("expires")) {
      const parsed = Date.parse(attrs.get("expires"));
      if (Number.isFinite(parsed)) expiresAt = parsed;
    }
    return { name, value, url: origin.origin, path: "/", httpOnly: true, secure, sameSite: "strict", expiresAt };
  }
  return null;
}
