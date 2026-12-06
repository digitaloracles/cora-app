import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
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
  if (env.CORA_LOCAL_ROOT) return env.CORA_LOCAL_ROOT;
  if (platform === "win32") {
    return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Cora", "Local");
  }
  const xdg = env.XDG_DATA_HOME || join(home, ".local", "share");
  return join(xdg, "cora", "local");
}

export function systemdUnitPath(env = process.env, home = homedir()) {
  const cfg = env.XDG_CONFIG_HOME || join(home, ".config");
  return join(cfg, "systemd", "user", SYSTEMD_SERVICE);
}

export function windowsPathToWslPath(winPath) {
  const raw = String(winPath || "").trim();
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(raw);
  if (drive) {
    return `/mnt/${drive[1].toLowerCase()}/${drive[2].replace(/\\/g, "/")}`;
  }
  return raw.replace(/\\/g, "/");
}

export function resolveBundledServerDir({ resourcesPath = process.resourcesPath || "", rootDir = "", localRoot = "", env = process.env } = {}) {
  const candidates = [
    env.CORA_SERVER_SRC,
    resourcesPath ? join(resourcesPath, "server") : "",
    rootDir ? join(rootDir, "server-bundle") : "",
    localRoot ? join(localRoot, "server") : "",
    rootDir ? resolve(rootDir, "..", "cora") : "",
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, "src", "main.js"))) return dir;
  }
  return "";
}

export function computeBoxHash(boxDir) {
  if (!boxDir || !existsSync(boxDir)) return "";
  const entries = readdirSync(boxDir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (!entries.length) return "";
  const h = createHash("sha256");
  for (const name of entries) {
    h.update(readFileSync(join(boxDir, name)));
  }
  return h.digest("hex").slice(0, 16);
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

export function systemdUnit({ nodeBin, serverEntry, envFile, workDir, pathPrefix = "", extraEnv = {} }) {
  const pathLine = pathPrefix ? `Environment=PATH=${pathPrefix}:/usr/local/bin:/usr/bin:/bin` : null;
  const extraLines = Object.entries(extraEnv || {}).map(([k, v]) => `Environment=${k}=${v}`);
  return [
    "[Unit]",
    "Description=Cora Local Space",
    "After=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${workDir}`,
    `EnvironmentFile=${envFile}`,
    pathLine,
    ...extraLines,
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
  return new Promise((resolvePort) => {
    const server = net.createServer();
    server.once("error", () => resolvePort(false));
    server.once("listening", () => server.close(() => resolvePort(true)));
    server.listen(port, "127.0.0.1");
  });
}

export async function firstFreePort(start = BRAIN_PORT, count = 20, probe = isPortFree) {
  for (let p = start; p < start + count; p += 1) {
    if (await probe(p)) return p;
  }
  return null;
}

export async function detectInstalledEngines(exec = execFileAsync, platform = process.platform) {
  const found = {};
  const cmd = platform === "win32" ? "where" : "which";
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

export async function checkWslStatus(exec = execFileAsync, platform = process.platform) {
  if (platform !== "win32") return { supported: false, ready: false, distros: [], hasCoraDistro: false };
  try {
    await exec("wsl.exe", ["--status"], { timeout: 8000 });
    const { stdout } = await exec("wsl.exe", ["-l", "-q"], { timeout: 8000 });
    const distros = stdout.replace(/\u0000/g, "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    return { supported: true, ready: true, distros, hasCoraDistro: distros.includes(WSL_DISTRO) };
  } catch (error) {
    return { supported: true, ready: false, distros: [], hasCoraDistro: false, error: error.message };
  }
}

export async function resolveNodeCommand({ exec = execFileAsync, processExecPath = process.execPath, platform = process.platform } = {}) {
  const isElectronBinary = Boolean(process.versions?.electron) || /electron|cora(\.exe)?$/i.test(basename(processExecPath));
  if (platform !== "win32") {
    try {
      const { stdout } = await exec("which", ["node"], { timeout: 3000 });
      const bin = stdout.trim().split(/\r?\n/)[0];
      if (bin) {
        const ver = await exec(bin, ["-v"], { timeout: 3000 });
        const major = Number(/^v(\d+)/.exec(ver.stdout.trim())?.[1] || 0);
        if (major >= 20) return { command: bin, envExtra: {}, bundledElectronNode: false };
      }
    } catch {}
  }
  return {
    command: processExecPath,
    envExtra: isElectronBinary ? { ELECTRON_RUN_AS_NODE: "1" } : {},
    bundledElectronNode: isElectronBinary,
  };
}

export class LocalSpaceManager {
  constructor({
    root = defaultLocalRoot(),
    platform = process.platform,
    serverSrc = "",
    rootDir = "",
    resourcesPath = process.resourcesPath || "",
    nodeBin = "",
    exec = execFileAsync,
    spawnImpl = spawn,
    fetchImpl = fetch,
    env = process.env,
  } = {}) {
    this.root = root;
    this.platform = platform;
    this.rootDir = rootDir;
    this.resourcesPath = resourcesPath;
    this.serverSrc = serverSrc || resolveBundledServerDir({ resourcesPath, rootDir, localRoot: root, env });
    this.nodeBin = nodeBin;
    this.exec = exec;
    this.spawnImpl = spawnImpl;
    this.fetchImpl = fetchImpl;
    this.env = env;
    this.homeDir = join(root, "home");
    this.envFile = join(root, "env");
    this.pidFile = join(root, "server.pid");
    this.logFile = join(root, "cora.log");
    this.harnessBinDir = join(root, "harness", "bin");
    this.wslScriptPath = join(root, "bootstrap-wsl.sh");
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

  resolveServerDir() {
    if (this.serverSrc && existsSync(join(this.serverSrc, "src", "main.js"))) return this.serverSrc;
    const found = resolveBundledServerDir({
      resourcesPath: this.resourcesPath,
      rootDir: this.rootDir,
      localRoot: this.root,
      env: this.env,
    });
    if (found) this.serverSrc = found;
    return found;
  }

  async ensureServerAvailable(onProgress = () => {}) {
    const existing = this.resolveServerDir();
    if (existing) return existing;

    // Fallback: download the official Cora server tarball if running an unpackaged build without a local checkout.
    onProgress("Downloading Cora server bundle…");
    const targetDir = join(this.root, "server");
    const releaseApi = this.env.CORA_SERVER_RELEASE_API || "https://api.github.com/repos/digitaloracles/cora/releases/latest";
    const res = await this.fetchImpl(releaseApi, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Cora-Desktop" },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`No bundled Cora server found and release lookup failed (HTTP ${res.status})`);
    const rel = await res.json();
    const asset = (rel.assets || []).find((a) => /\.tar\.gz$|\.tgz$/i.test(a.name || "")) || null;
    const tarballUrl = asset?.browser_download_url || rel.tarball_url;
    if (!tarballUrl) throw new Error("Cora server release has no downloadable tarball");

    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const tgzPath = join(this.root, "cora-server.tar.gz");
    const dl = await this.fetchImpl(tarballUrl, { signal: AbortSignal.timeout(180000) });
    if (!dl.ok) throw new Error(`Server bundle download failed (HTTP ${dl.status})`);
    writeFileSync(tgzPath, Buffer.from(await dl.arrayBuffer()));

    rmSync(targetDir, { recursive: true, force: true });
    mkdirSync(targetDir, { recursive: true });
    await this.exec("tar", ["-xzf", tgzPath, "-C", targetDir, "--strip-components=1"], { timeout: 60000 });
    rmSync(tgzPath, { force: true });
    if (!existsSync(join(targetDir, "node_modules"))) {
      onProgress("Installing server dependencies…");
      const npmCmd = this.platform === "win32" ? "npm.cmd" : "npm";
      await this.exec(npmCmd, ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd: targetDir, timeout: 180000 });
    }
    if (!existsSync(join(targetDir, "src", "main.js"))) {
      throw new Error("Downloaded Cora server bundle is missing src/main.js");
    }
    this.serverSrc = targetDir;
    return targetDir;
  }

  prepareHarnesses(engines = {}) {
    mkdirSync(this.harnessBinDir, { recursive: true, mode: 0o700 });
    const linked = [];
    for (const [name, target] of Object.entries(engines)) {
      if (!target || !existsSync(target)) continue;
      const dest = join(this.harnessBinDir, name);
      try { unlinkSync(dest); } catch {}
      try {
        symlinkSync(target, dest);
        linked.push(name);
      } catch {}
    }
    return { dir: this.harnessBinDir, linked };
  }

  async ensureBrainContainer(envObj) {
    if (this.env.CORA_SKIP_BRAIN_DOCKER === "1") return { skipped: true, reason: "CORA_SKIP_BRAIN_DOCKER=1" };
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

  async ensureBoxImage({ serverSrc = this.resolveServerDir(), onProgress = () => {} } = {}) {
    const docker = await checkDockerReady(this.exec);
    if (!docker.ready) return { ready: false, skipped: true, reason: `Docker not ready: ${docker.error}` };
    try {
      await this.exec("docker", ["image", "inspect", BOX_IMAGE], { timeout: 8000 });
      return { ready: true, cached: true };
    } catch {}
    if (this.env.CORA_SKIP_BOX_BUILD === "1") {
      return { ready: false, skipped: true, reason: "CORA_SKIP_BOX_BUILD=1" };
    }
    const boxDir = serverSrc ? join(serverSrc, "box") : "";
    const hash = computeBoxHash(boxDir);
    if (hash) {
      const arch = process.arch === "arm64" ? "arm64" : "x86_64";
      const assetUrl = `https://github.com/digitaloracles/cora-app/releases/download/cora-box-${hash}/cora-box-${arch}.tar.gz`;
      try {
        onProgress(`Downloading cora-box (${hash})…`);
        const res = await this.fetchImpl(assetUrl, { signal: AbortSignal.timeout(300000) });
        if (res.ok) {
          const tgz = join(this.root, `cora-box-${hash}.tar.gz`);
          writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
          onProgress("Loading cora-box image into Docker…");
          await this.exec("docker", ["load", "-i", tgz], { timeout: 300000 });
          rmSync(tgz, { force: true });
          return { ready: true, downloaded: true, hash };
        }
      } catch {}
    }
    if (boxDir && existsSync(join(boxDir, "Dockerfile"))) {
      onProgress("Building cora-box image locally…");
      const labelArgs = hash ? ["--label", `cora.box=${hash}`] : [];
      await this.exec("docker", ["build", "-q", ...labelArgs, "-t", BOX_IMAGE, boxDir], { timeout: 900000 });
      return { ready: true, built: true, hash };
    }
    return { ready: false, skipped: true, reason: "box/Dockerfile not found" };
  }

  async installSystemdUnit({ serverSrc = this.resolveServerDir(), start = true, nodeCmd = null } = {}) {
    if (this.platform !== "linux") throw new Error("systemd unit is Linux-only");
    if (!serverSrc) throw new Error("Cora server directory is required to install cora-local.service");
    const resolvedNode = nodeCmd || (this.nodeBin
      ? { command: this.nodeBin, envExtra: {} }
      : await resolveNodeCommand({ exec: this.exec, platform: this.platform }));
    const unitPath = systemdUnitPath(this.env);
    mkdirSync(join(unitPath, ".."), { recursive: true });
    writeFileSync(
      unitPath,
      systemdUnit({
        nodeBin: resolvedNode.command,
        serverEntry: join(serverSrc, "src", "main.js"),
        envFile: this.envFile,
        workDir: serverSrc,
        pathPrefix: this.harnessBinDir,
        extraEnv: resolvedNode.envExtra,
      }),
      "utf8",
    );
    if (!start) return { unitPath, active: false, nodeCmd: resolvedNode };
    try {
      await this.exec("systemctl", ["--user", "daemon-reload"], { timeout: 10000 });
      await this.exec("systemctl", ["--user", "enable", "--now", SYSTEMD_SERVICE], { timeout: 15000 });
      await this.exec("loginctl", ["enable-linger", this.env.USER || process.env.USER || ""], { timeout: 5000 }).catch(() => {});
      return { unitPath, active: true, nodeCmd: resolvedNode };
    } catch (error) {
      return { unitPath, active: false, systemdUnavailable: error.message, nodeCmd: resolvedNode };
    }
  }

  async startDetachedServer({ serverSrc, envObj, nodeCmd }) {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const logFd = openSync(this.logFile, "a", 0o600);
    const pathPrefix = existsSync(this.harnessBinDir) ? `${this.harnessBinDir}:` : "";
    const cleanEnv = {
      ...process.env,
      ...envObj,
      ...nodeCmd.envExtra,
      PATH: `${pathPrefix}${process.env.PATH || "/usr/local/bin:/usr/bin:/bin"}`,
    };
    delete cleanEnv.NODE_OPTIONS;
    delete cleanEnv.ELECTRON_NO_ATTACH_CONSOLE;
    if (!nodeCmd.envExtra?.ELECTRON_RUN_AS_NODE) delete cleanEnv.ELECTRON_RUN_AS_NODE;

    // Close inherited Electron/Chromium FDs (>2) before exec so the detached server never holds
    // app.asar, LevelDB locks, or Playwright/parent IPC pipes open after the desktop app exits.
    const entry = join(serverSrc, "src", "main.js");
    const spawnCmd = this.platform === "linux" ? "bash" : nodeCmd.command;
    const spawnArgs = this.platform === "linux"
      ? ["-c", 'for fd in /proc/$$/fd/*; do n="${fd##*/}"; [ "$n" -gt 2 ] 2>/dev/null && eval "exec ${n}>&-" 2>/dev/null || true; done; exec "$1" "$2"', "_", nodeCmd.command, entry]
      : [entry];

    const child = this.spawnImpl(spawnCmd, spawnArgs, {
      cwd: serverSrc,
      env: cleanEnv,
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
    child.unref();
    closeSync(logFd);
    if (child.pid) writeFileSync(this.pidFile, `${child.pid}\n`, { mode: 0o600 });
    return { pid: child.pid || null, logFile: this.logFile };
  }

  async waitForHealth(port = LOCAL_PORT, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const health = await this.probeHealth(port);
      if (health) return health;
      await new Promise((r) => setTimeout(r, 400));
    }
    let tail = "";
    try {
      tail = readFileSync(this.logFile, "utf8").split(/\r?\n/).slice(-20).join("\n");
    } catch {}
    throw new Error(`Local Cora server did not answer /healthz on 127.0.0.1:${port} within ${Math.round(timeoutMs / 1000)} s${tail ? `:\n${tail}` : ""}`);
  }

  /** Creates/upgrades and starts the Local Space end-to-end from the app (Linux native or Windows WSL2). */
  async createAndStart({ onProgress = () => {}, startBrain = true, ensureBox = true, port, brainPort } = {}) {
    const requestedPort = port || Number(this.env.CORA_LOCAL_PORT) || LOCAL_PORT;
    const requestedBrainPort = brainPort || Number(this.env.CORA_BRAIN_PORT) || BRAIN_PORT;

    let created = false;
    let upgraded = false;
    let envObj;
    if (!this.exists()) {
      onProgress("Creating local space configuration…");
      const generated = ensureSpaceEnv({}, { homeDir: this.homeDir, port: requestedPort, brainPort: requestedBrainPort });
      envObj = generated.env;
      this.writeEnv(envObj);
      created = true;
    } else {
      const existing = this.readEnv();
      const updated = ensureSpaceEnv(existing, { homeDir: this.homeDir, port: requestedPort, brainPort: requestedBrainPort });
      envObj = updated.env;
      if (updated.added.length > 0) {
        this.writeEnv(envObj);
        upgraded = true;
      }
    }

    const activePort = Number(envObj.PORT) || requestedPort;
    const activeBrainPort = parseBrainAccess(envObj.BRAIN_DATABASE_URL || "")?.port || requestedBrainPort;
    const serverSrc = await this.ensureServerAvailable(onProgress);

    if (this.platform === "win32") {
      onProgress("Checking WSL2…");
      const wsl = await checkWslStatus(this.exec, this.platform);
      if (!wsl.ready) {
        throw new Error('WSL2 is not enabled on this Windows PC. Run "wsl --install" in an elevated PowerShell, reboot, then click Create local space again.');
      }
      let targetDistro = wsl.hasCoraDistro ? WSL_DISTRO : (wsl.distros[0] || "");
      if (!wsl.hasCoraDistro && this.env.CORA_WSL_ROOTFS && existsSync(this.env.CORA_WSL_ROOTFS)) {
        onProgress(`Importing WSL2 distribution ${WSL_DISTRO}…`);
        const wslDir = join(this.root, "wsl");
        mkdirSync(wslDir, { recursive: true });
        await this.exec("wsl.exe", ["--import", WSL_DISTRO, wslDir, this.env.CORA_WSL_ROOTFS, "--version", "2"], { timeout: 180000 });
        targetDistro = WSL_DISTRO;
      }
      if (!targetDistro) {
        throw new Error('WSL2 is enabled, but no Linux distribution is installed yet. Run "wsl --install -d Ubuntu" or import cora-local, then retry.');
      }
      const wslServerDir = windowsPathToWslPath(serverSrc);
      const scriptContent = wslBootstrapScript({ serverDir: wslServerDir, port: activePort, brainPort: activeBrainPort });
      writeFileSync(this.wslScriptPath, scriptContent.replace(/\r\n/g, "\n"), "utf8");
      const wslScript = windowsPathToWslPath(this.wslScriptPath);

      onProgress(`Starting Cora inside WSL2 (${targetDistro})…`);
      await this.exec(
        "wsl.exe",
        ["-d", targetDistro, "--", "bash", "-lc", `mkdir -p "$HOME/.cora-local" && nohup bash "${wslScript}" > "$HOME/.cora-local/cora.log" 2>&1 < /dev/null &`],
        { timeout: 30000 },
      );
      onProgress(`Waiting for 127.0.0.1:${activePort}/healthz…`);
      const health = await this.waitForHealth(activePort, 30000);
      return {
        ok: true,
        created,
        upgraded,
        running: true,
        port: activePort,
        serverSrc,
        distro: targetDistro,
        bootstrapScriptPath: this.wslScriptPath,
        health,
      };
    }

    // Linux native Local Space (no VM)
    const engines = await detectInstalledEngines(this.exec, this.platform);
    const harnesses = this.prepareHarnesses(engines);

    let brain = { skipped: true };
    if (startBrain) {
      onProgress("Starting pgvector Brain database (cora-brain-db)…");
      brain = await this.ensureBrainContainer(envObj);
    }

    let box = { skipped: true };
    if (ensureBox) {
      onProgress("Checking agent container image (cora-box)…");
      box = await this.ensureBoxImage({ serverSrc, onProgress });
    }

    onProgress("Installing cora-local.service…");
    const nodeCmd = this.nodeBin
      ? { command: this.nodeBin, envExtra: {} }
      : await resolveNodeCommand({ exec: this.exec, platform: this.platform });
    const unit = await this.installSystemdUnit({ serverSrc, start: true, nodeCmd });

    let pid = null;
    const alreadyHealthy = await this.probeHealth(activePort);
    if (!alreadyHealthy && !unit.active) {
      onProgress("Starting persistent local Cora server…");
      const started = await this.startDetachedServer({ serverSrc, envObj, nodeCmd });
      pid = started.pid;
    }

    onProgress(`Waiting for 127.0.0.1:${activePort}/healthz…`);
    const health = await this.waitForHealth(activePort, 30000);
    return {
      ok: true,
      created,
      upgraded,
      running: true,
      port: activePort,
      serverSrc,
      unitPath: unit.unitPath,
      systemdActive: unit.active,
      pid,
      brain,
      box,
      harnesses,
      health,
    };
  }

  async stop() {
    const envObj = this.readEnv();
    const port = Number(envObj.PORT) || LOCAL_PORT;
    if (this.platform === "win32") {
      const wsl = await checkWslStatus(this.exec, this.platform);
      const distro = wsl.hasCoraDistro ? WSL_DISTRO : wsl.distros[0];
      if (distro) {
        await this.exec("wsl.exe", ["-d", distro, "--", "pkill", "-f", "src/main.js"], { timeout: 10000 }).catch(() => {});
      }
      return { stopped: true, port };
    }
    await this.exec("systemctl", ["--user", "stop", SYSTEMD_SERVICE], { timeout: 10000 }).catch(() => {});
    if (existsSync(this.pidFile)) {
      const pid = Number(readFileSync(this.pidFile, "utf8").trim());
      if (pid > 1) {
        try { process.kill(pid, "SIGTERM"); } catch {}
      }
      rmSync(this.pidFile, { force: true });
    }
    return { stopped: true, port };
  }

  /** Completes an older space missing BRAIN_DATABASE_URL or VAPID_KEY while preserving all earlier settings. */
  async completeOlderSpace({ startBrain = true } = {}) {
    if (!this.exists()) return { upgraded: false, added: [] };
    const current = this.readEnv();
    const port = Number(current.PORT) || Number(this.env.CORA_LOCAL_PORT) || LOCAL_PORT;
    const freeBrain = await firstFreePort(Number(this.env.CORA_BRAIN_PORT) || BRAIN_PORT, 20);
    const { env, added } = ensureSpaceEnv(current, {
      homeDir: this.homeDir,
      port,
      brainPort: freeBrain || BRAIN_PORT,
    });
    if (added.length > 0) this.writeEnv(env);
    let brain = null;
    if (startBrain && this.platform === "linux") {
      brain = await this.ensureBrainContainer(env).catch((e) => ({ skipped: true, reason: e.message }));
    }
    return { upgraded: added.length > 0, added, env, brain };
  }

  async probeHealth(port = LOCAL_PORT) {
    try {
      const res = await this.fetchImpl(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return null;
      const text = await res.text();
      try { return JSON.parse(text); } catch { return { status: text.trim() || "ok" }; }
    } catch {
      return null;
    }
  }

  async status() {
    const envObj = this.readEnv();
    const port = Number(envObj.PORT) || Number(this.env.CORA_LOCAL_PORT) || LOCAL_PORT;
    const health = await this.probeHealth(port);
    const docker = this.platform === "linux" ? await checkDockerReady(this.exec) : null;
    const wsl = this.platform === "win32" ? await checkWslStatus(this.exec, this.platform) : null;
    const engines = await detectInstalledEngines(this.exec, this.platform);
    const serverSrc = this.resolveServerDir();
    const unitPath = this.platform === "linux" ? systemdUnitPath(this.env) : null;
    return {
      platform: this.platform,
      exists: this.exists(),
      root: this.root,
      port,
      running: Boolean(health),
      health,
      serverBundled: Boolean(serverSrc),
      serverSrc: serverSrc || "",
      unitPath,
      unitInstalled: Boolean(unitPath && existsSync(unitPath)),
      docker,
      wsl,
      engines,
    };
  }
}
