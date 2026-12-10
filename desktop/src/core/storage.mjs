import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Connection metadata lives in connections.json (never tokens).
 * Tokens and panel cookies live in secrets.enc, encrypted via Electron safeStorage
 * (OS keyring / DPAPI) or a fallback local key in headless tests.
 */
export class SpaceStorage {
  constructor({ dir, secretBackend = null }) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.metaFile = join(dir, "connections.json");
    this.secretsFile = join(dir, "secrets.enc");
    this.secretBackend = secretBackend || this.#fallbackBackend(join(dir, ".local-key"));
  }

  #fallbackBackend(keyFile) {
    let key;
    if (existsSync(keyFile)) {
      key = Buffer.from(readFileSync(keyFile, "utf8").trim(), "hex");
    } else {
      key = randomBytes(32);
      writeFileSync(keyFile, key.toString("hex"), { mode: 0o600 });
      try { chmodSync(keyFile, 0o600); } catch {}
    }
    return {
      encrypt: (text) => {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        const enc = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
        return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString("base64");
      },
      decrypt: (blob) => {
        const raw = Buffer.from(blob, "base64");
        const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
      },
    };
  }

  #readMeta() {
    if (!existsSync(this.metaFile)) return { selected: null, spaces: [], dismissedQuestions: {}, pins: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.metaFile, "utf8"));
      return {
        selected: typeof parsed.selected === "string" ? parsed.selected : null,
        spaces: Array.isArray(parsed.spaces) ? parsed.spaces : [],
        dismissedQuestions: parsed.dismissedQuestions && typeof parsed.dismissedQuestions === "object" ? parsed.dismissedQuestions : {},
        pins: parsed.pins && typeof parsed.pins === "object" ? parsed.pins : {},
      };
    } catch {
      return { selected: null, spaces: [], dismissedQuestions: {}, pins: {} };
    }
  }

  #writeMeta(meta) {
    writeFileSync(this.metaFile, JSON.stringify(meta, null, 2), { mode: 0o600 });
  }

  #readSecrets() {
    if (!existsSync(this.secretsFile)) return {};
    try {
      const raw = readFileSync(this.secretsFile, "utf8").trim();
      if (!raw) return {};
      return JSON.parse(this.secretBackend.decrypt(raw));
    } catch {
      return {};
    }
  }

  #writeSecrets(map) {
    const encrypted = this.secretBackend.encrypt(JSON.stringify(map));
    writeFileSync(this.secretsFile, encrypted, { mode: 0o600 });
    try { chmodSync(this.secretsFile, 0o600); } catch {}
  }

  listSpaces() {
    return this.#readMeta().spaces;
  }

  selectedServer() {
    const meta = this.#readMeta();
    return meta.selected || meta.spaces[0]?.server || null;
  }

  setSelected(server) {
    const meta = this.#readMeta();
    meta.selected = server;
    this.#writeMeta(meta);
  }

  saveConnection(connection, token, sessionCookie = null) {
    const meta = this.#readMeta();
    const id = connection.id || createHash("sha256").update(connection.server).digest("hex").slice(0, 16);
    const clean = {
      id,
      server: connection.server,
      spaceName: connection.spaceName || new URL(connection.server).host,
      userName: connection.userName || "",
      email: connection.email || "",
      deviceId: connection.deviceId || "",
      local: Boolean(connection.local),
      addedAt: connection.addedAt || new Date().toISOString(),
    };
    meta.spaces = [...meta.spaces.filter((s) => s.server !== clean.server), clean];
    meta.selected = clean.server;
    this.#writeMeta(meta);
    const secrets = this.#readSecrets();
    secrets[clean.server] = {
      token,
      sessionCookie: sessionCookie || secrets[clean.server]?.sessionCookie || null,
    };
    this.#writeSecrets(secrets);
    return clean;
  }

  updateSpaceName(server, spaceName) {
    if (!spaceName) return;
    const meta = this.#readMeta();
    const entry = meta.spaces.find((s) => s.server === server);
    if (entry && entry.spaceName !== spaceName) {
      entry.spaceName = spaceName;
      this.#writeMeta(meta);
    }
  }

  getToken(server) {
    return this.#readSecrets()[server]?.token || null;
  }

  getSessionCookie(server) {
    return this.#readSecrets()[server]?.sessionCookie || null;
  }

  saveSessionCookie(server, cookie) {
    const secrets = this.#readSecrets();
    if (!secrets[server]) secrets[server] = {};
    secrets[server].sessionCookie = cookie;
    this.#writeSecrets(secrets);
  }

  removeConnection(server) {
    const meta = this.#readMeta();
    meta.spaces = meta.spaces.filter((s) => s.server !== server);
    delete meta.pins[server];
    if (meta.selected === server) meta.selected = meta.spaces[0]?.server || null;
    this.#writeMeta(meta);
    const secrets = this.#readSecrets();
    delete secrets[server];
    this.#writeSecrets(secrets);
  }

  dismissedFor(server) {
    return new Set(this.#readMeta().dismissedQuestions[server] || []);
  }

  markDismissed(server, choiceId) {
    const meta = this.#readMeta();
    const current = new Set(meta.dismissedQuestions[server] || []);
    current.add(choiceId);
    meta.dismissedQuestions[server] = [...current];
    this.#writeMeta(meta);
  }

  pinnedFor(server) {
    const raw = this.#readMeta().pins[server];
    return Array.isArray(raw) ? raw.filter((id) => typeof id === "string" && id.length > 0) : [];
  }

  allPins() {
    const pins = this.#readMeta().pins;
    const out = {};
    for (const [server, ids] of Object.entries(pins || {})) {
      if (Array.isArray(ids)) out[server] = ids.filter((id) => typeof id === "string" && id.length > 0);
    }
    return out;
  }

  setPinned(server, accountIds) {
    const meta = this.#readMeta();
    const clean = [...new Set((accountIds || []).filter((id) => typeof id === "string" && id.length > 0))];
    meta.pins[server] = clean;
    this.#writeMeta(meta);
    return clean;
  }

  togglePinned(server, accountId) {
    if (!server || !accountId) return this.pinnedFor(server);
    const current = this.pinnedFor(server);
    const next = current.includes(accountId)
      ? current.filter((id) => id !== accountId)
      : [...current, accountId];
    return this.setPinned(server, next);
  }
}
