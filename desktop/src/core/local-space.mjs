import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const LOCAL_PORT = 4370;
export const LOCAL_SERVER = `http://127.0.0.1:${LOCAL_PORT}`;
export const BRAIN_CONTAINER = "cora-brain-db";
export const BRAIN_IMAGE = "pgvector/pgvector:0.8.6-pg17";
export const BRAIN_PORT = 5442;
export const BRAIN_USER = "cora";
export const BRAIN_DATABASE = "cora_brain";
export const BOX_IMAGE = "cora-box:latest";
export const WSL_DISTRO = "cora-local";
export const SYSTEMD_SERVICE = "cora-local.service";

export const ENGINES = ["claude", "codex", "grok", "dsh", "hermes"];

export function randomHex(bytes) {
  return randomBytes(bytes).toString("hex");
}

export function defaultLocalRoot(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === "win32") {
    return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Cora", "Local");
  }
  const xdg = env.XDG_DATA_HOME || join(home, ".local", "share");
  return join(xdg, "cora", "local");
}

export function brainURL(password, port = BRAIN_PORT) {
  return `postgres://${BRAIN_USER}:${password}@127.0.0.1:${port}/${BRAIN_DATABASE}`;
}

export function parseBrainAccess(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== "postgres:" || parsed.hostname !== "127.0.0.1") return null;
  const port = Number(parsed.port);
  if (!port || parsed.username !== BRAIN_USER || parsed.pathname !== `/${BRAIN_DATABASE}` || !parsed.password) return null;
  return { password: decodeURIComponent(parsed.password), port };
}

export function brainRunArgs(port = BRAIN_PORT) {
  return [
    "run", "-d",
    "--name", BRAIN_CONTAINER,
    "--restart", "unless-stopped",
    "-e", `POSTGRES_USER=${BRAIN_USER}`,
    "-e", `POSTGRES_DB=${BRAIN_DATABASE}`,
    "-e", "POSTGRES_PASSWORD",
    "-p", `127.0.0.1:${port}:5432`,
    "-v", `${BRAIN_CONTAINER}:/var/lib/postgresql/data`,
    BRAIN_IMAGE,
  ];
}

export function parseEnvFile(text) {
  const out = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

export function formatEnvFile(entries) {
  return Object.entries(entries)
    .filter(([, value]) => value !== undefined && value !== null && String(value).length > 0)
    .map(([key, value]) => `${key}=${String(value).replace(/[\r\n]/g, "")}`)
    .join("\n") + "\n";
}

/**
 * Generates initial settings or upgrades an older local space missing VAPID_KEY / BRAIN_DATABASE_URL
 * without clobbering any existing setting.
 */
export function ensureSpaceEnv(existing = {}, { homeDir, brainPort = BRAIN_PORT, port = LOCAL_PORT, extra = {} } = {}) {
  const next = { ...existing };
  const added = [];
  if (!next.PORT) { next.PORT = String(port); added.push("PORT"); }
  if (!next.CORA_LISTEN_HOST) { next.CORA_LISTEN_HOST = "127.0.0.1"; added.push("CORA_LISTEN_HOST"); }
  if (!next.CORA_HOME && homeDir) { next.CORA_HOME = homeDir; added.push("CORA_HOME"); }
  if (!next.CORA_INSECURE_COOKIES) { next.CORA_INSECURE_COOKIES = "1"; added.push("CORA_INSECURE_COOKIES"); }
  if (!next.CORA_ADMIN_PASSWORD) { next.CORA_ADMIN_PASSWORD = randomHex(16); added.push("CORA_ADMIN_PASSWORD"); }
  if (!next.CORA_SESSION_KEY) { next.CORA_SESSION_KEY = randomHex(32); added.push("CORA_SESSION_KEY"); }
  if (!next.VAPID_KEY) { next.VAPID_KEY = randomHex(32); added.push("VAPID_KEY"); }
  if (!next.BRAIN_DATABASE_URL) {
    next.BRAIN_DATABASE_URL = brainURL(randomHex(24), brainPort);
    added.push("BRAIN_DATABASE_URL");
  }
  for (const [k, v] of Object.entries(extra)) {
    if (!next[k] && v) { next[k] = v; added.push(k); }
  }
  return { env: next, added };
}

export function systemdUnit({ nodeBin, serverEntry, envFile, workDir, pathPrefix = "" }) {
  const pathLine = pathPrefix ? `Environment=PATH=${pathPrefix}:/usr/local/bin:/usr/bin:/bin\n` : "";
  return [
    "[Unit]",
    "Description=Cora Local Space",
    "After=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${workDir}`,
    `EnvironmentFile=${envFile}`,
    pathLine ? pathLine.trimEnd() : null,
    `ExecStart=${nodeBin} ${serverEntry}`,
    "Restart=always",
    "RestartSec=2",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].filter((line) => line !== null).join("\n");
}

export function wslBootstrapScript({ serverDir, port = LOCAL_PORT, brainPort = BRAIN_PORT }) {
  return `#!/usr/bin/env bash
set -euo pipefail
export CORA_HOME="$HOME/.cora-local/home"
mkdir -p "$CORA_HOME"
ENV_FILE="$HOME/.cora-local/env"
if [ ! -f "$ENV_FILE" ]; then
  umask 077
  cat > "$ENV_FILE" <<ENV
PORT=${port}
CORA_LISTEN_HOST=127.0.0.1
CORA_HOME=$CORA_HOME
CORA_INSECURE_COOKIES=1
CORA_ADMIN_PASSWORD=$(openssl rand -hex 16)
CORA_SESSION_KEY=$(openssl rand -hex 32)
VAPID_KEY=$(openssl rand -hex 32)
BRAIN_DATABASE_URL=postgres://${BRAIN_USER}:$(openssl rand -hex 24)@127.0.0.1:${brainPort}/${BRAIN_DATABASE}
ENV
fi
set -a
source "$ENV_FILE"
set +a
if command -v docker >/dev/null 2>&1; then
  BRAIN_PW=$(node -e 'console.log(new URL(process.env.BRAIN_DATABASE_URL).password)')
  if ! docker inspect ${BRAIN_CONTAINER} >/dev/null 2>&1; then
    POSTGRES_PASSWORD="$BRAIN_PW" docker run -d --name ${BRAIN_CONTAINER} --restart unless-stopped \
      -e POSTGRES_USER=${BRAIN_USER} -e POSTGRES_DB=${BRAIN_DATABASE} -e POSTGRES_PASSWORD \
      -p "127.0.0.1:${brainPort}:5432" -v "${BRAIN_CONTAINER}:/var/lib/postgresql/data" ${BRAIN_IMAGE} >/dev/null
  else
    docker start ${BRAIN_CONTAINER} >/dev/null 2>&1 || true
  fi
fi
exec node "${serverDir}/src/main.js"
`;
}

export function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen(port, "127.0.0.1");
  });
}

export async function firstFreePort(start = BRAIN_PORT, count = 20, probe = isPortFree) {
  for (let p = start; p < start + count; p += 1) {
    if (await probe(p)) return p;
  }
  return null;
}

export async function detectInstalledEngines(exec = execFileAsync) {
  const found = {};
  const cmd = process.platform === "win32" ? "where" : "which";
  for (const bin of ENGINES) {
    try {
      const { stdout } = await exec(cmd, [bin], { timeout: 3000 });
      found[bin] = stdout.trim().split(/\r?\n/)[0] || null;
    } catch {
      found[bin] = null;
    }
  }
  return found;
}

export async function checkDockerReady(exec = execFileAsync) {
  try {
    const { stdout } = await exec("docker", ["info", "--format", "{{.ServerVersion}}"], { timeout: 8000 });
    return { ready: true, version: stdout.trim() };
  } catch (error) {
    return { ready: false, error: error.message };
  }
}

export async function checkWslStatus(exec = execFileAsync) {
  if (process.platform !== "win32") return { supported: false, ready: false, distros: [] };
  try {
    await exec("wsl.exe", ["--status"], { timeout: 8000 });
    const { stdout } = await exec("wsl.exe", ["-l", "-q"], { timeout: 8000 });
    const distros = stdout.replace(/\u0000/g, "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    return { supported: true, ready: true, distros, hasCoraDistro: distros.includes(WSL_DISTRO) };
  } catch (error) {
    return { supported: true, ready: false, distros: [], hasCoraDistro: false, error: error.message };
  }
}

export class LocalSpaceManager {
  constructor({ root = defaultLocalRoot(), platform = process.platform, serverSrc = "", nodeBin = process.execPath, exec = execFileAsync } = {}) {
    this.root = root;
    this.platform = platform;
    this.serverSrc = serverSrc;
    this.nodeBin = nodeBin;
    this.exec = exec;
    this.homeDir = join(root, "home");
    this.envFile = join(root, "env");
    this.logFile = join(root, "cora.log");
  }

  exists() {
    return existsSync(this.envFile);
  }

  readEnv() {
    if (!existsSync(this.envFile)) return {};
    return parseEnvFile(readFileSync(this.envFile, "utf8"));
  }

  writeEnv(envObj) {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    mkdirSync(this.homeDir, { recursive: true, mode: 0o700 });
    writeFileSync(this.envFile, formatEnvFile(envObj), { mode: 0o600 });
    try { chmodSync(this.envFile, 0o600); } catch {}
  }

  async ensureBrainContainer(envObj) {
    const access = parseBrainAccess(envObj.BRAIN_DATABASE_URL || "");
    if (!access) return { skipped: true, reason: "custom database URL" };
    const docker = await checkDockerReady(this.exec);
    if (!docker.ready) return { skipped: true, reason: `Docker not ready: ${docker.error}` };
    let exists = false;
    try {
      await this.exec("docker", ["inspect", BRAIN_CONTAINER], { timeout: 8000 });
      exists = true;
    } catch {}
    if (!exists) {
      await this.exec("docker", brainRunArgs(access.port), {
        timeout: 180000,
        env: { ...process.env, POSTGRES_PASSWORD: access.password },
      });
    } else {
      await this.exec("docker", ["start", BRAIN_CONTAINER], { timeout: 30000 });
    }
    for (let i = 0; i < 60; i += 1) {
      try {
        await this.exec("docker", ["exec", BRAIN_CONTAINER, "pg_isready", "-U", BRAIN_USER, "-d", BRAIN_DATABASE], { timeout: 5000 });
        return { started: true, port: access.port };
      } catch {
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    throw new Error("cora-brain-db did not become ready within 60 s");
  }

  async installSystemdUnit({ serverSrc = this.serverSrc, start = true } = {}) {
    if (this.platform !== "linux") throw new Error("systemd unit is Linux-only");
    if (!serverSrc) throw new Error("serverSrc is required");
    const unitDir = join(homedir(), ".config", "systemd", "user");
    mkdirSync(unitDir, { recursive: true });
    const unitPath = join(unitDir, SYSTEMD_SERVICE);
    writeFileSync(
      unitPath,
      systemdUnit({
        nodeBin: this.nodeBin,
        serverEntry: join(serverSrc, "src", "main.js"),
        envFile: this.envFile,
        workDir: serverSrc,
        pathPrefix: join(this.root, "harness", "bin"),
      }),
      "utf8",
    );
    if (!start) return { unitPath, active: false };
    try {
      await this.exec("systemctl", ["--user", "daemon-reload"], { timeout: 10000 });
      await this.exec("systemctl", ["--user", "enable", "--now", SYSTEMD_SERVICE], { timeout: 15000 });
      await this.exec("loginctl", ["enable-linger", process.env.USER || ""], { timeout: 5000 }).catch(() => {});
      return { unitPath, active: true };
    } catch (error) {
      return { unitPath, active: false, systemdUnavailable: error.message };
    }
  }

  /** Completes an older space missing BRAIN_DATABASE_URL or VAPID_KEY while preserving all earlier settings. */
  async completeOlderSpace({ startBrain = true } = {}) {
    if (!this.exists()) return { upgraded: false, added: [] };
    const existing = this.readEnv();
    const brainPort = parseBrainAccess(existing.BRAIN_DATABASE_URL || "")?.port || (await firstFreePort(BRAIN_PORT)) || BRAIN_PORT;
    const { env, added } = ensureSpaceEnv(existing, { homeDir: this.homeDir, brainPort });
    if (added.length > 0) this.writeEnv(env);
    let brain = null;
    if (startBrain && this.platform === "linux") {
      brain = await this.ensureBrainContainer(env).catch((error) => ({ error: error.message }));
    }
    return { upgraded: added.length > 0, added, env, brain };
  }

  async status() {
    const port = Number(this.readEnv().PORT || LOCAL_PORT);
    let health = null;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(2500) });
      if (res.ok) { const txt = await res.text(); try { health = JSON.parse(txt); } catch { health = { ok: true, text: txt.trim() }; } }
    } catch {}
    const docker = this.platform === "linux" ? await checkDockerReady(this.exec) : null;
    const wsl = this.platform === "win32" ? await checkWslStatus(this.exec) : null;
    const engines = await detectInstalledEngines(this.exec);
    return {
      platform: this.platform,
      exists: this.exists(),
      root: this.root,
      port,
      running: Boolean(health),
      health,
      docker,
      wsl,
      engines,
    };
  }
}
