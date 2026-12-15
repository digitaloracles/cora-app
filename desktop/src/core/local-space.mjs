import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { exchangePairing } from "./client.mjs";
import { newState, panelChallenge, parseConnectLink, parseSessionCookie } from "./pairing.mjs";
import { parseSha256Sums } from "./updates.mjs";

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
export const WSL_UBUNTU_ROOTFS_BASE = "https://cloud-images.ubuntu.com/wsl/releases/24.04/current";
export const NODE_LINUX_DIST_BASE = "https://nodejs.org/dist/latest-v22.x";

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

export function readBundledServerInfo(serverSrc) {
  if (!serverSrc || !existsSync(serverSrc)) return { version: "", commit: "" };
  let version = "";
  let commit = "";
  try {
    const pkg = JSON.parse(readFileSync(join(serverSrc, "package.json"), "utf8"));
    if (typeof pkg?.version === "string") version = pkg.version.trim();
  } catch {}
  try {
    const meta = JSON.parse(readFileSync(join(serverSrc, ".cora-bundled-version.json"), "utf8"));
    if (typeof meta?.commit === "string") commit = meta.commit.trim();
  } catch {}
  return { version, commit };
}

export function isEphemeralAppImageServerDir(serverSrc, env = process.env) {
  const dir = String(serverSrc || "");
  if (!dir) return false;
  if (/^\/tmp\/\.mount_/.test(dir)) return true;
  if (env?.APPIMAGE && env?.APPDIR) {
    const appDir = resolve(env.APPDIR);
    const resolved = resolve(dir);
    return resolved === appDir || resolved.startsWith(`${appDir}${sep}`) || resolved.startsWith(`${appDir}/`);
  }
  return false;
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

export async function sha256File(filePath) {
  const h = createHash("sha256");
  await new Promise((resolveHash, rejectHash) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => h.update(chunk));
    stream.on("error", rejectHash);
    stream.on("end", resolveHash);
  });
  return h.digest("hex").toLowerCase();
}

export async function downloadToFile(url, destPath, { fetchImpl = fetch, timeoutMs = 300000 } = {}) {
  mkdirSync(join(destPath, ".."), { recursive: true, mode: 0o700 });
  const partPath = `${destPath}.part`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Download failed for ${url} (HTTP ${res.status})`);
  const h = createHash("sha256");
  try {
    if (res.body && typeof res.body.getReader === "function") {
      const out = createWriteStream(partPath, { mode: 0o600 });
      const reader = Readable.fromWeb(res.body);
      reader.on("data", (chunk) => h.update(chunk));
      await pipeline(reader, out);
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      h.update(buf);
      writeFileSync(partPath, buf, { mode: 0o600 });
    }
    renameSync(partPath, destPath);
    return { filePath: destPath, sha256: h.digest("hex").toLowerCase() };
  } catch (error) {
    rmSync(partPath, { force: true });
    throw error;
  }
}

export async function downloadVerifiedWslRootfs({
  destDir,
  arch = process.arch,
  baseUrl = WSL_UBUNTU_ROOTFS_BASE,
  fetchImpl = fetch,
  onProgress = () => {},
} = {}) {
  const cleanBase = String(baseUrl || WSL_UBUNTU_ROOTFS_BASE).replace(/\/+$/, "");
  const ubuntuArch = arch === "arm64" ? "arm64" : "amd64";
  const fileName = `ubuntu-noble-wsl-${ubuntuArch}-24.04lts.rootfs.tar.gz`;
  mkdirSync(destDir, { recursive: true, mode: 0o700 });

  onProgress("Fetching Ubuntu 24.04 WSL2 checksums…");
  const sumsRes = await fetchImpl(`${cleanBase}/SHA256SUMS`, { signal: AbortSignal.timeout(30000) });
  if (!sumsRes.ok) throw new Error(`Could not fetch Ubuntu WSL2 SHA256SUMS (HTTP ${sumsRes.status})`);
  const sums = parseSha256Sums(await sumsRes.text());
  const expected = sums.get(fileName);
  if (!expected) throw new Error(`No SHA-256 entry for ${fileName} in Ubuntu WSL2 SHA256SUMS`);

  const targetPath = join(destDir, fileName);
  if (existsSync(targetPath)) {
    const existingHash = await sha256File(targetPath).catch(() => "");
    if (existingHash === expected) {
      return { filePath: targetPath, fileName, sha256: expected, cached: true };
    }
    rmSync(targetPath, { force: true });
  }

  onProgress(`Downloading ${fileName}…`);
  const dl = await downloadToFile(`${cleanBase}/${fileName}`, targetPath, { fetchImpl, timeoutMs: 600000 });
  if (dl.sha256 !== expected) {
    rmSync(targetPath, { force: true });
    throw new Error(`SHA-256 verification failed for ${fileName} (expected ${expected}, got ${dl.sha256})`);
  }
  return { filePath: targetPath, fileName, sha256: expected, cached: false };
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

function shellSingleQuote(value) {
  return `'${String(value || "").replace(/'/g, "'\\''")}'`;
}

export function wslBootstrapScript({
  serverDir,
  envFileWsl = "",
  port = LOCAL_PORT,
  brainPort = BRAIN_PORT,
  nodeDistBase = NODE_LINUX_DIST_BASE,
  skipDockerInstall = false,
  skipBrainDocker = false,
  skipBoxBuild = false,
}) {
  const qServerDir = shellSingleQuote(serverDir);
  const qEnvFileWsl = shellSingleQuote(envFileWsl);
  const qNodeDistBase = shellSingleQuote(String(nodeDistBase || NODE_LINUX_DIST_BASE).replace(/\/+$/, ""));
  return `#!/usr/bin/env bash
set -euo pipefail

SERVER_DIR=${qServerDir}
WIN_ENV_FILE=${qEnvFileWsl}
NODE_DIST_BASE=${qNodeDistBase}
export CORA_SKIP_WSL_DOCKER_INSTALL="\${CORA_SKIP_WSL_DOCKER_INSTALL:-${skipDockerInstall ? "1" : "0"}}"
export CORA_SKIP_BRAIN_DOCKER="\${CORA_SKIP_BRAIN_DOCKER:-${skipBrainDocker ? "1" : "0"}}"
export CORA_SKIP_BOX_BUILD="\${CORA_SKIP_BOX_BUILD:-${skipBoxBuild ? "1" : "0"}}"

LOCAL_DIR="$HOME/.cora-local"
export CORA_HOME="$LOCAL_DIR/home"
RUNTIME_NODE_DIR="$LOCAL_DIR/runtime/node"
ENV_FILE="$LOCAL_DIR/env"
PID_FILE="$LOCAL_DIR/server.pid"
mkdir -p "$CORA_HOME" "$LOCAL_DIR/runtime"

# Sync canonical settings from Windows env file while preserving ext4 CORA_HOME and existing secrets.
umask 077
touch "$ENV_FILE"
chmod 600 "$ENV_FILE"
if [ -n "$WIN_ENV_FILE" ] && [ -f "$WIN_ENV_FILE" ]; then
  while IFS= read -r raw_line || [ -n "$raw_line" ]; do
    line="\${raw_line%$'\\r'}"
    case "$line" in
      ""|\\#*) continue ;;
    esac
    key="\${line%%=*}"
    val="\${line#*=}"
    [ -z "$key" ] && continue
    [ "$key" = "CORA_HOME" ] && continue
    if ! grep -q "^$key=" "$ENV_FILE" 2>/dev/null; then
      printf '%s=%s\\n' "$key" "$val" >> "$ENV_FILE"
    fi
  done < "$WIN_ENV_FILE"
fi

ensure_env_key() {
  local key="$1"
  local val="$2"
  if ! grep -q "^$key=" "$ENV_FILE" 2>/dev/null; then
    printf '%s=%s\\n' "$key" "$val" >> "$ENV_FILE"
  fi
}

rand_hex() {
  local bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    od -An -tx1 -N "$bytes" /dev/urandom | tr -d ' \\n'
  fi
}

ensure_env_key PORT "${port}"
ensure_env_key CORA_LISTEN_HOST "127.0.0.1"
ensure_env_key CORA_INSECURE_COOKIES "1"
ensure_env_key CORA_ADMIN_PASSWORD "$(rand_hex 16)"
ensure_env_key CORA_SESSION_KEY "$(rand_hex 32)"
ensure_env_key VAPID_KEY "$(rand_hex 32)"
ensure_env_key BRAIN_DATABASE_URL "postgres://${BRAIN_USER}:$(rand_hex 24)@127.0.0.1:${brainPort}/${BRAIN_DATABASE}"

set -a
source "$ENV_FILE"
set +a
export CORA_HOME="$LOCAL_DIR/home"

if [ "$(id -u)" = "0" ] && [ ! -f /etc/wsl.conf ]; then
  printf '[boot]\\nsystemd=true\\n' > /etc/wsl.conf || true
fi

download_to() {
  local url="$1"
  local dest="$2"
  if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1 && [ "$(id -u)" = "0" ] && command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq && apt-get install -y -qq --no-install-recommends curl ca-certificates >/dev/null 2>&1 || true
  fi
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 -o "$dest" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    echo "[cora-wsl] Neither curl nor wget is installed; cannot download $url" >&2
    return 1
  fi
}

node_major_ok() {
  local bin="$1"
  [ -x "$bin" ] || return 1
  local ver
  ver="$("$bin" -v 2>/dev/null || true)"
  local major="\${ver#v}"
  major="\${major%%.*}"
  [ -n "$major" ] && [ "$major" -ge 22 ] 2>/dev/null
}

ensure_node() {
  if command -v node >/dev/null 2>&1 && node_major_ok "$(command -v node)"; then
    NODE_BIN="$(command -v node)"
    return 0
  fi
  if node_major_ok "$RUNTIME_NODE_DIR/bin/node"; then
    NODE_BIN="$RUNTIME_NODE_DIR/bin/node"
    export PATH="$RUNTIME_NODE_DIR/bin:$PATH"
    return 0
  fi

  local uname_arch node_arch
  uname_arch="$(uname -m)"
  case "$uname_arch" in
    aarch64|arm64) node_arch="arm64" ;;
    *) node_arch="x64" ;;
  esac

  local tmp_tgz="$LOCAL_DIR/runtime/node.tar.gz"
  if [ -n "\${CORA_WSL_NODE_TARBALL:-}" ] && [ -f "\${CORA_WSL_NODE_TARBALL}" ]; then
    cp "\${CORA_WSL_NODE_TARBALL}" "$tmp_tgz"
  else
    echo "[cora-wsl] Provisioning Node.js 22 Linux ($node_arch) runtime..."
    local sums_file="$LOCAL_DIR/runtime/SHASUMS256.txt"
    download_to "$NODE_DIST_BASE/SHASUMS256.txt" "$sums_file"
    local entry
    entry="$(grep -E "node-v22\\.[0-9]+\\.[0-9]+-linux-\${node_arch}\\.tar\\.gz$" "$sums_file" | head -n 1)"
    if [ -z "$entry" ]; then
      echo "[cora-wsl] Could not resolve Node.js 22 linux-\${node_arch} entry from $NODE_DIST_BASE/SHASUMS256.txt" >&2
      return 1
    fi
    local expected_sha fname
    expected_sha="$(printf '%s' "$entry" | awk '{print $1}')"
    fname="$(printf '%s' "$entry" | awk '{print $2}')"
    download_to "$NODE_DIST_BASE/$fname" "$tmp_tgz"
    local actual_sha
    actual_sha="$(sha256sum "$tmp_tgz" | awk '{print $1}')"
    if [ "$actual_sha" != "$expected_sha" ]; then
      rm -f "$tmp_tgz"
      echo "[cora-wsl] SHA-256 mismatch for $fname (expected $expected_sha, got $actual_sha)" >&2
      return 1
    fi
  fi

  rm -rf "$RUNTIME_NODE_DIR"
  mkdir -p "$RUNTIME_NODE_DIR"
  tar -xzf "$tmp_tgz" -C "$RUNTIME_NODE_DIR" --strip-components=1
  rm -f "$tmp_tgz"
  NODE_BIN="$RUNTIME_NODE_DIR/bin/node"
  export PATH="$RUNTIME_NODE_DIR/bin:$PATH"
  if ! node_major_ok "$NODE_BIN"; then
    echo "[cora-wsl] Provisioned Node binary failed version check: $NODE_BIN" >&2
    return 1
  fi
  echo "[cora-wsl] Node ready: $("$NODE_BIN" -v)"
}

ensure_docker() {
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    return 0
  fi
  if [ "$(id -u)" != "0" ] || [ "$CORA_SKIP_WSL_DOCKER_INSTALL" = "1" ]; then
    return 1
  fi
  if ! command -v docker >/dev/null 2>&1; then
    if command -v apt-get >/dev/null 2>&1; then
      echo "[cora-wsl] Installing Docker Engine inside cora-local..."
      export DEBIAN_FRONTEND=noninteractive
      apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates curl docker.io iptables >/dev/null 2>&1 || return 1
    else
      return 1
    fi
  fi
  if ! docker info >/dev/null 2>&1; then
    if command -v update-alternatives >/dev/null 2>&1 && [ -x /usr/sbin/iptables-legacy ]; then
      update-alternatives --set iptables /usr/sbin/iptables-legacy >/dev/null 2>&1 || true
      update-alternatives --set ip6tables /usr/sbin/ip6tables-legacy >/dev/null 2>&1 || true
    fi
    nohup dockerd > "$LOCAL_DIR/dockerd.log" 2>&1 < /dev/null &
    for _ in $(seq 1 25); do
      docker info >/dev/null 2>&1 && return 0
      sleep 1
    done
    nohup dockerd --iptables=false > "$LOCAL_DIR/dockerd.log" 2>&1 < /dev/null &
    for _ in $(seq 1 15); do
      docker info >/dev/null 2>&1 && return 0
      sleep 1
    done
    return 1
  fi
  return 0
}

ensure_node

if [ "$CORA_SKIP_BRAIN_DOCKER" != "1" ]; then
  if ensure_docker; then
    BRAIN_PW="$("$NODE_BIN" -e 'console.log(decodeURIComponent(new URL(process.env.BRAIN_DATABASE_URL).password))')"
    BRAIN_PORT_ACTIVE="$("$NODE_BIN" -e 'console.log(new URL(process.env.BRAIN_DATABASE_URL).port || "${brainPort}")')"
    if ! docker inspect ${BRAIN_CONTAINER} >/dev/null 2>&1; then
      POSTGRES_PASSWORD="$BRAIN_PW" docker run -d --name ${BRAIN_CONTAINER} --restart unless-stopped \
        -e POSTGRES_USER=${BRAIN_USER} -e POSTGRES_DB=${BRAIN_DATABASE} -e POSTGRES_PASSWORD \
        -p "127.0.0.1:\${BRAIN_PORT_ACTIVE}:5432" -v "${BRAIN_CONTAINER}:/var/lib/postgresql/data" ${BRAIN_IMAGE} >/dev/null || true
    else
      docker start ${BRAIN_CONTAINER} >/dev/null 2>&1 || true
    fi
    for _ in $(seq 1 45); do
      docker exec ${BRAIN_CONTAINER} pg_isready -U ${BRAIN_USER} -d ${BRAIN_DATABASE} >/dev/null 2>&1 && break
      sleep 1
    done

    if [ "$CORA_SKIP_BOX_BUILD" != "1" ] && [ -d "$SERVER_DIR/box" ]; then
      BOX_HASH="$(cd "$SERVER_DIR/box" && LC_ALL=C ls -1A | while IFS= read -r f; do [ -f "$f" ] && cat "$f"; done | sha256sum | cut -c1-16)"
      CURRENT_BOX="$(docker image inspect ${BOX_IMAGE} --format '{{index .Config.Labels "cora.box"}}' 2>/dev/null || true)"
      if [ "$CURRENT_BOX" != "$BOX_HASH" ]; then
        BOX_ARCH="$(uname -m)"
        [ "$BOX_ARCH" = "aarch64" ] && BOX_ARCH="arm64" || BOX_ARCH="x86_64"
        BOX_TGZ="$LOCAL_DIR/runtime/cora-box-\${BOX_HASH}.tar.gz"
        if download_to "https://github.com/digitaloracles/cora-app/releases/download/cora-box-\${BOX_HASH}/cora-box-\${BOX_ARCH}.tar.gz" "$BOX_TGZ" 2>/dev/null; then
          docker load -i "$BOX_TGZ" >/dev/null 2>&1 || true
          rm -f "$BOX_TGZ"
        elif [ -f "$SERVER_DIR/box/Dockerfile" ]; then
          docker build -q --label "cora.box=\${BOX_HASH}" -t ${BOX_IMAGE} "$SERVER_DIR/box" >/dev/null 2>&1 || true
        fi
      fi
    fi
  else
    echo "[cora-wsl] Docker daemon unavailable inside WSL2; starting Cora server without local pgvector Brain / cora-box." >&2
  fi
fi

if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    kill "$OLD_PID" 2>/dev/null || true
    sleep 1
  fi
fi

echo "$$" > "$PID_FILE"
cd "$SERVER_DIR"
exec "$NODE_BIN" "$SERVER_DIR/src/main.js"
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

export async function inspectDockerResources(exec = execFileAsync) {
  let brainExists = false;
  let brainRunning = false;
  try {
    const { stdout } = await exec("docker", ["inspect", "-f", "{{.State.Running}}", BRAIN_CONTAINER], { timeout: 6000 });
    brainExists = true;
    brainRunning = stdout.trim() === "true";
  } catch {}
  let boxReady = false;
  let boxHash = "";
  try {
    const { stdout } = await exec("docker", ["image", "inspect", "-f", '{{index .Config.Labels "cora.box"}}', BOX_IMAGE], { timeout: 6000 });
    boxReady = true;
    boxHash = stdout.trim();
  } catch {}
  return { brainExists, brainRunning, boxReady, boxHash };
}

export async function checkSystemdUnitStatus(exec = execFileAsync, unitPath = "") {
  const installed = Boolean(unitPath && existsSync(unitPath));
  let active = false;
  let enabled = false;
  let available = true;
  let state = installed ? "inactive" : "not-installed";
  try {
    const { stdout } = await exec("systemctl", ["--user", "is-active", SYSTEMD_SERVICE], { timeout: 5000 });
    const raw = String(stdout || "").trim().toLowerCase();
    active = raw === "active";
    state = raw || (installed ? "inactive" : "not-installed");
  } catch (error) {
    const rawOut = String(error?.stdout || "").trim().toLowerCase();
    const msg = `${error?.stderr || ""} ${error?.stdout || ""} ${error?.message || ""}`;
    if (/failed to connect to bus|system has not been booted|no medium found|enoent|not found/i.test(msg)) {
      available = false;
      state = "unavailable";
    } else if (rawOut) {
      state = rawOut;
    } else {
      state = installed ? "inactive" : "not-installed";
    }
    active = false;
  }
  if (available && installed) {
    try {
      const { stdout } = await exec("systemctl", ["--user", "is-enabled", SYSTEMD_SERVICE], { timeout: 5000 });
      enabled = stdout.trim() === "enabled";
    } catch {
      enabled = false;
    }
  }
  return { installed, active, enabled, available, state };
}

export async function checkWslStatus(exec = execFileAsync, platform = process.platform, { probeDistro = true } = {}) {
  if (platform !== "win32") return { supported: false, ready: false, distros: [], hasCoraDistro: false };
  try {
    await exec("wsl.exe", ["--status"], { timeout: 8000 });
    const { stdout } = await exec("wsl.exe", ["-l", "-q"], { timeout: 8000 });
    const distros = stdout.replace(/\u0000/g, "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const hasCoraDistro = distros.includes(WSL_DISTRO);
    const targetDistro = hasCoraDistro ? WSL_DISTRO : (distros[0] || "");
    const status = {
      supported: true,
      ready: true,
      distros,
      hasCoraDistro,
      targetDistro,
      autoImportsDistro: !hasCoraDistro,
      autoProvisionsNode: true,
      nodeReady: false,
      nodeVersion: "",
      dockerReady: false,
      dockerVersion: "",
      brainRunning: false,
      boxReady: false,
      isRoot: false,
    };
    if (probeDistro && targetDistro) {
      const probeCmd = [
        'NODE_BIN=""',
        'if command -v node >/dev/null 2>&1; then NODE_BIN="$(command -v node)"; elif [ -x "$HOME/.cora-local/runtime/node/bin/node" ]; then NODE_BIN="$HOME/.cora-local/runtime/node/bin/node"; fi',
        'if [ -n "$NODE_BIN" ]; then echo "node_version=$("$NODE_BIN" -v 2>/dev/null || true)"; fi',
        'echo "is_root=$([ "$(id -u)" = "0" ] && echo 1 || echo 0)"',
        'if command -v docker >/dev/null 2>&1 && DV="$(docker info --format "{{.ServerVersion}}" 2>/dev/null)"; then echo "docker_version=$DV"; echo "brain_running=$(docker inspect -f "{{.State.Running}}" cora-brain-db 2>/dev/null || echo false)"; echo "box_ready=$(docker image inspect cora-box:latest >/dev/null 2>&1 && echo true || echo false)"; fi',
      ].join("; ");
      try {
        const probe = await exec("wsl.exe", ["-d", targetDistro, "--", "bash", "-lc", probeCmd], { timeout: 6000 });
        const parsed = parseEnvFile(String(probe.stdout || "").replace(/\u0000/g, ""));
        if (parsed.node_version) {
          status.nodeVersion = parsed.node_version;
          const major = Number(/^v(\d+)/.exec(parsed.node_version)?.[1] || 0);
          status.nodeReady = major >= 22;
        }
        status.isRoot = parsed.is_root === "1";
        if (parsed.docker_version) {
          status.dockerReady = true;
          status.dockerVersion = parsed.docker_version;
        }
        status.brainRunning = parsed.brain_running === "true";
        status.boxReady = parsed.box_ready === "true";
      } catch {}
    }
    return status;
  } catch (error) {
    return {
      supported: true,
      ready: false,
      distros: [],
      hasCoraDistro: false,
      targetDistro: "",
      autoImportsDistro: true,
      autoProvisionsNode: true,
      nodeReady: false,
      nodeVersion: "",
      dockerReady: false,
      dockerVersion: "",
      brainRunning: false,
      boxReady: false,
      isRoot: false,
      error: error.message,
    };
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
    await downloadToFile(tarballUrl, tgzPath, { fetchImpl: this.fetchImpl, timeoutMs: 180000 });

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
    const boxDir = serverSrc ? join(serverSrc, "box") : "";
    const hash = computeBoxHash(boxDir);
    try {
      const { stdout } = await this.exec(
        "docker",
        ["image", "inspect", "-f", '{{index .Config.Labels "cora.box"}}', BOX_IMAGE],
        { timeout: 8000 },
      );
      const currentLabel = stdout.trim();
      if (!hash || currentLabel === hash) {
        return { ready: true, cached: true, hash: currentLabel };
      }
    } catch {}
    if (this.env.CORA_SKIP_BOX_BUILD === "1") {
      return { ready: false, skipped: true, reason: "CORA_SKIP_BOX_BUILD=1" };
    }
    if (hash) {
      const arch = process.arch === "arm64" ? "arm64" : "x86_64";
      const assetUrl = `https://github.com/digitaloracles/cora-app/releases/download/cora-box-${hash}/cora-box-${arch}.tar.gz`;
      const tgz = join(this.root, `cora-box-${hash}.tar.gz`);
      try {
        onProgress(`Downloading cora-box (${hash})…`);
        await downloadToFile(assetUrl, tgz, { fetchImpl: this.fetchImpl, timeoutMs: 300000 });
        onProgress("Loading cora-box image into Docker…");
        await this.exec("docker", ["load", "-i", tgz], { timeout: 300000 });
        rmSync(tgz, { force: true });
        return { ready: true, downloaded: true, hash };
      } catch {
        rmSync(tgz, { force: true });
      }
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
      tail = readFileSync(this.logFile, "utf8").split(/\r?\n/).slice(-25).join("\n");
    } catch {}
    throw new Error(`Local Cora server did not answer /healthz on 127.0.0.1:${port} within ${Math.round(timeoutMs / 1000)} s${tail ? `:\n${tail}` : ""}`);
  }

  port() {
    const envObj = this.readEnv();
    return Number(envObj.PORT) || Number(this.env.CORA_LOCAL_PORT) || LOCAL_PORT;
  }

  localServerOrigin(port = null) {
    return `http://127.0.0.1:${Number(port) || this.port()}`;
  }

  /** Signs into the local Cora space using its generated admin password and returns the session cookie. */
  async signIn({ port = null } = {}) {
    const envObj = this.readEnv();
    const activePort = Number(port) || Number(envObj.PORT) || Number(this.env.CORA_LOCAL_PORT) || LOCAL_PORT;
    const origin = `http://127.0.0.1:${activePort}`;
    const password = String(envObj.CORA_ADMIN_PASSWORD || "");
    if (!password) throw new Error("Local space password is missing from env");
    const response = await this.fetchImpl(`${origin}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Cora": "1" },
      body: JSON.stringify({ password }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      let msg = `HTTP ${response.status}`;
      try { msg = (await response.json()).error || msg; } catch {}
      throw new Error(`Local panel sign-in failed: ${msg}`);
    }
    const setCookie = typeof response.headers?.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : (response.headers?.get?.("set-cookie") ? [response.headers.get("set-cookie")] : []);
    const sessionCookie = parseSessionCookie(setCookie, origin);
    if (!sessionCookie || !sessionCookie.value) {
      throw new Error("Local panel sign-in returned no session cookie");
    }
    const cookieHeader = `${sessionCookie.name}=${sessionCookie.value}`;
    return { origin, port: activePort, sessionCookie, cookieHeader };
  }

  /** Signs into the local space, creates an owner pairing link, and exchanges it for an app token + panel session cookie. */
  async pairApp({ port = null, deviceName = "Desktop", platform = this.platform } = {}) {
    const login = await this.signIn({ port });
    const state = newState();
    const verifier = newState();
    const challenge = panelChallenge(verifier);
    const pairRes = await this.fetchImpl(`${login.origin}/api/app/pairings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Cora": "1",
        Cookie: login.cookieHeader,
      },
      body: JSON.stringify({ state, panelChallenge: challenge }),
      signal: AbortSignal.timeout(15000),
    });
    if (!pairRes.ok) {
      let msg = `HTTP ${pairRes.status}`;
      try { msg = (await pairRes.json()).error || msg; } catch {}
      throw new Error(`Could not pair local space: ${msg}`);
    }
    const pairJson = await pairRes.json();
    if (!pairJson?.link) throw new Error("Local space returned no pairing link");
    const link = parseConnectLink(pairJson.link);
    const exchanged = await exchangePairing(link, {
      deviceName,
      platform,
      panelVerifier: verifier,
      fetchImpl: this.fetchImpl,
    });
    return {
      server: login.origin,
      port: login.port,
      paired: exchanged.paired,
      sessionCookie: exchanged.sessionCookie || login.sessionCookie,
    };
  }

  /** Creates/upgrades and starts the Local Space end-to-end from the app (Linux native or Windows WSL2). */
  async createAndStart({ onProgress = () => {}, onStep = () => {}, startBrain = true, ensureBox = true, port, brainPort } = {}) {
    const step = (id, status, extra = {}) => {
      try { onStep({ id, status, ...extra }); } catch {}
    };
    const requestedPort = port || Number(this.env.CORA_LOCAL_PORT) || LOCAL_PORT;
    const requestedBrainPort = brainPort || Number(this.env.CORA_BRAIN_PORT) || BRAIN_PORT;

    step("folder", "running", { activity: this.root });
    let created = false;
    let upgraded = false;
    let envObj;
    let activePort = requestedPort;
    let activeBrainPort = requestedBrainPort;
    let serverSrc = "";
    try {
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
      activePort = Number(envObj.PORT) || requestedPort;
      activeBrainPort = parseBrainAccess(envObj.BRAIN_DATABASE_URL || "")?.port || requestedBrainPort;
      serverSrc = await this.ensureServerAvailable((msg) => {
        onProgress(msg);
        step("folder", "running", { activity: msg });
      });
      step("folder", "done", { activity: this.root });
    } catch (err) {
      step("folder", "failed", { error: err.message || String(err) });
      throw err;
    }

    if (this.platform === "win32") {
      step("wsl", "running", { activity: "Checking WSL2…" });
      let targetDistro = "";
      let importedDistro = false;
      try {
        onProgress("Checking WSL2…");
        const wsl = await checkWslStatus(this.exec, this.platform, { probeDistro: false });
        if (!wsl.ready) {
          throw new Error('WSL2 is not enabled on this Windows PC. Run "wsl --install" in an elevated PowerShell, reboot, then click Create local space again.');
        }

        if (wsl.hasCoraDistro) {
          targetDistro = WSL_DISTRO;
        } else if (this.env.CORA_WSL_DISTRO && wsl.distros.includes(this.env.CORA_WSL_DISTRO)) {
          targetDistro = this.env.CORA_WSL_DISTRO;
        } else {
          let rootfsPath = this.env.CORA_WSL_ROOTFS && existsSync(this.env.CORA_WSL_ROOTFS) ? this.env.CORA_WSL_ROOTFS : "";
          if (!rootfsPath) {
            const downloaded = await downloadVerifiedWslRootfs({
              destDir: join(this.root, "wsl-cache"),
              arch: process.arch,
              baseUrl: this.env.CORA_WSL_ROOTFS_BASE || WSL_UBUNTU_ROOTFS_BASE,
              fetchImpl: this.fetchImpl,
              onProgress: (msg) => {
                onProgress(msg);
                step("wsl", "running", { activity: msg });
              },
            });
            rootfsPath = downloaded.filePath;
          }
          onProgress(`Importing dedicated WSL2 distribution ${WSL_DISTRO}…`);
          step("wsl", "running", { activity: `Importing ${WSL_DISTRO}…` });
          const wslDir = join(this.root, "wsl");
          mkdirSync(wslDir, { recursive: true });
          await this.exec("wsl.exe", ["--import", WSL_DISTRO, wslDir, rootfsPath, "--version", "2"], { timeout: 300000 });
          targetDistro = WSL_DISTRO;
          importedDistro = true;
        }
        step("wsl", "done", { activity: targetDistro });
      } catch (err) {
        step("wsl", "failed", { error: err.message || String(err) });
        throw err;
      }

      step("server", "running", { activity: `Bootstrapping Node 22 & Cora in ${targetDistro}…` });
      try {
        const wslServerDir = windowsPathToWslPath(serverSrc);
        const wslEnvFile = windowsPathToWslPath(this.envFile);
        const scriptContent = wslBootstrapScript({
          serverDir: wslServerDir,
          envFileWsl: wslEnvFile,
          port: activePort,
          brainPort: activeBrainPort,
          nodeDistBase: this.env.CORA_WSL_NODE_DIST_BASE || NODE_LINUX_DIST_BASE,
          skipDockerInstall: this.env.CORA_SKIP_WSL_DOCKER_INSTALL === "1",
          skipBrainDocker: !startBrain || this.env.CORA_SKIP_BRAIN_DOCKER === "1",
          skipBoxBuild: !ensureBox || this.env.CORA_SKIP_BOX_BUILD === "1",
        });
        writeFileSync(this.wslScriptPath, scriptContent.replace(/\r\n/g, "\n"), "utf8");
        const wslScript = windowsPathToWslPath(this.wslScriptPath);

        onProgress(`Bootstrapping Node 22 & starting Cora inside WSL2 (${targetDistro})…`);
        mkdirSync(this.root, { recursive: true, mode: 0o700 });
        const logFd = openSync(this.logFile, "a", 0o600);
        const wslArgs = ["-d", targetDistro, "--", "bash", wslScript];
        const child = this.spawnImpl("wsl.exe", wslArgs, {
          detached: true,
          windowsHide: true,
          stdio: ["ignore", logFd, logFd],
        });
        child?.unref?.();
        closeSync(logFd);
        if (child?.pid) writeFileSync(this.pidFile, `${child.pid}\n`, { mode: 0o600 });

        const timeoutMs = Number(this.env.CORA_WSL_START_TIMEOUT_MS) || 180000;
        onProgress(`Waiting for 127.0.0.1:${activePort}/healthz…`);
        step("server", "running", { activity: `Waiting for 127.0.0.1:${activePort}/healthz…` });
        const health = await this.waitForHealth(activePort, timeoutMs);
        step("server", "done", { activity: `127.0.0.1:${activePort}` });
        return {
          ok: true,
          created,
          upgraded,
          importedDistro,
          running: true,
          port: activePort,
          serverSrc,
          distro: targetDistro,
          bootstrapScriptPath: this.wslScriptPath,
          pid: child?.pid || null,
          health,
        };
      } catch (err) {
        step("server", "failed", { error: err.message || String(err) });
        throw err;
      }
    }

    // Linux native Local Space (no VM)
    step("engines", "running", { activity: "Detecting agent CLIs…" });
    let harnesses;
    try {
      const engines = await detectInstalledEngines(this.exec, this.platform);
      harnesses = this.prepareHarnesses(engines);
      step("engines", "done", { activity: harnesses.linked.length ? harnesses.linked.join(", ") : "none linked" });
    } catch (err) {
      step("engines", "failed", { error: err.message || String(err) });
      throw err;
    }

    let brain = { skipped: true };
    if (startBrain) {
      step("brain", "running", { activity: "Checking Docker & cora-brain-db…" });
      onProgress("Starting pgvector Brain database (cora-brain-db)…");
      try {
        brain = await this.ensureBrainContainer(envObj);
        if (brain?.skipped) {
          step("brain", "skipped", { note: brain.reason || "Docker unavailable" });
        } else {
          step("brain", "done", { activity: `pgvector on 127.0.0.1:${brain.port || activeBrainPort}` });
        }
      } catch (err) {
        step("brain", "failed", { error: err.message || String(err) });
        throw err;
      }
    } else {
      step("brain", "skipped", { note: "Skipped" });
    }

    const { dir: runtimeServerSrc } = this.preparePersistentServerDir(serverSrc);

    let box = { skipped: true };
    if (ensureBox) {
      step("box", "running", { activity: "Checking cora-box image…" });
      onProgress("Checking agent container image (cora-box)…");
      try {
        box = await this.ensureBoxImage({
          serverSrc: runtimeServerSrc,
          onProgress: (msg) => {
            onProgress(msg);
            step("box", "running", { activity: msg });
          },
        });
        if (box?.skipped) {
          step("box", "skipped", { note: box.reason || "Docker unavailable" });
        } else {
          step("box", "done", { activity: box.hash ? `cora-box (${box.hash})` : "cora-box ready" });
        }
      } catch (err) {
        step("box", "failed", { error: err.message || String(err) });
        throw err;
      }
    } else {
      step("box", "skipped", { note: "Skipped" });
    }

    step("server", "running", { activity: "Installing cora-local.service…" });
    try {
      onProgress("Installing cora-local.service…");
      const nodeCmd = this.nodeBin
        ? { command: this.nodeBin, envExtra: {} }
        : await resolveNodeCommand({ exec: this.exec, platform: this.platform });
      const unit = await this.installSystemdUnit({ serverSrc: runtimeServerSrc, start: true, nodeCmd });

      let pid = null;
      const alreadyHealthy = await this.probeHealth(activePort);
      if (!alreadyHealthy && !unit.active) {
        onProgress("Starting persistent local Cora server…");
        step("server", "running", { activity: "Starting persistent local server…" });
        const started = await this.startDetachedServer({ serverSrc: runtimeServerSrc, envObj, nodeCmd });
        pid = started.pid;
      }

      onProgress(`Waiting for 127.0.0.1:${activePort}/healthz…`);
      step("server", "running", { activity: `Waiting for 127.0.0.1:${activePort}/healthz…` });
      const health = await this.waitForHealth(activePort, 30000);
      step("server", "done", { activity: `127.0.0.1:${activePort}` });
      return {
        ok: true,
        created,
        upgraded,
        running: true,
        port: activePort,
        serverSrc: runtimeServerSrc,
        unitPath: unit.unitPath,
        systemdActive: unit.active,
        pid,
        brain,
        box,
        harnesses,
        health,
      };
    } catch (err) {
      step("server", "failed", { error: err.message || String(err) });
      throw err;
    }
  }

  async stop() {
    const envObj = this.readEnv();
    const port = Number(envObj.PORT) || LOCAL_PORT;
    if (this.platform === "win32") {
      const wsl = await checkWslStatus(this.exec, this.platform, { probeDistro: false });
      const distro = wsl.hasCoraDistro
        ? WSL_DISTRO
        : (this.env.CORA_WSL_DISTRO && wsl.distros.includes(this.env.CORA_WSL_DISTRO) ? this.env.CORA_WSL_DISTRO : wsl.distros[0]);
      if (distro) {
        await this.exec(
          "wsl.exe",
          [
            "-d",
            distro,
            "--",
            "bash",
            "-lc",
            'if [ -f "$HOME/.cora-local/server.pid" ]; then kill "$(cat "$HOME/.cora-local/server.pid")" 2>/dev/null || true; rm -f "$HOME/.cora-local/server.pid"; fi; pkill -f "src/main.js" 2>/dev/null || true',
          ],
          { timeout: 10000 },
        ).catch(() => {});
      }
      if (existsSync(this.pidFile)) {
        const pid = Number(readFileSync(this.pidFile, "utf8").trim());
        if (pid > 1) {
          try { process.kill(pid, "SIGTERM"); } catch {}
        }
        rmSync(this.pidFile, { force: true });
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

  preparePersistentServerDir(serverSrc) {
    if (this.platform !== "linux" || !serverSrc || !isEphemeralAppImageServerDir(serverSrc, this.env)) {
      return { dir: serverSrc, synced: false };
    }
    const targetDir = join(this.root, "server");
    if (resolve(serverSrc) === resolve(targetDir)) {
      return { dir: targetDir, synced: false };
    }
    const incoming = readBundledServerInfo(serverSrc);
    const markerPath = join(targetDir, ".cora-synced-version.json");
    if (existsSync(join(targetDir, "src", "main.js")) && existsSync(markerPath)) {
      try {
        const current = JSON.parse(readFileSync(markerPath, "utf8"));
        if (incoming.version && current.version === incoming.version && (!incoming.commit || current.commit === incoming.commit)) {
          return { dir: targetDir, synced: false };
        }
      } catch {}
    }
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const stageDir = join(this.root, `.server-stage-${process.pid}-${Date.now()}`);
    rmSync(stageDir, { recursive: true, force: true });
    cpSync(serverSrc, stageDir, { recursive: true, dereference: true });
    writeFileSync(
      join(stageDir, ".cora-synced-version.json"),
      JSON.stringify({ version: incoming.version, commit: incoming.commit, syncedAt: new Date().toISOString() }, null, 2) + "\n",
      "utf8",
    );
    const backupDir = join(this.root, `.server-prev-${process.pid}-${Date.now()}`);
    if (existsSync(targetDir)) renameSync(targetDir, backupDir);
    renameSync(stageDir, targetDir);
    rmSync(backupDir, { recursive: true, force: true });
    return { dir: targetDir, synced: true };
  }

  async restartLinuxLocalServer({ serverSrc, envObj, port }) {
    const nodeCmd = this.nodeBin
      ? { command: this.nodeBin, envExtra: {} }
      : await resolveNodeCommand({ exec: this.exec, platform: this.platform });
    const unitPath = systemdUnitPath(this.env);
    const systemd = await checkSystemdUnitStatus(this.exec, unitPath);
    if (systemd.installed || systemd.active) {
      await this.installSystemdUnit({ serverSrc, start: false, nodeCmd });
    }
    let restartedViaSystemd = false;
    if (systemd.available && (systemd.active || systemd.installed)) {
      try {
        await this.exec("systemctl", ["--user", "daemon-reload"], { timeout: 10000 });
        await this.exec("systemctl", ["--user", "restart", SYSTEMD_SERVICE], { timeout: 15000 });
        restartedViaSystemd = true;
      } catch {}
    }
    if (!restartedViaSystemd) {
      if (existsSync(this.pidFile)) {
        const oldPid = Number(readFileSync(this.pidFile, "utf8").trim());
        if (oldPid > 1) {
          try { process.kill(oldPid, "SIGTERM"); } catch {}
        }
        rmSync(this.pidFile, { force: true });
      }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (await isPortFree(port)) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      await this.startDetachedServer({ serverSrc, envObj, nodeCmd });
    }
    const health = await this.waitForHealth(port, 30000);
    return { restarted: true, via: restartedViaSystemd ? "systemd" : "detached", health };
  }

  /** Completes an older space missing BRAIN_DATABASE_URL or VAPID_KEY and restarts a running Linux space when the bundled server version changes. */
  async completeOlderSpace({ startBrain = true, syncRunningServer = true } = {}) {
    if (!this.exists()) return { upgraded: false, added: [], restarted: false };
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
    if (added.length > 0 && this.platform === "win32") {
      const wsl = await checkWslStatus(this.exec, this.platform, { probeDistro: false }).catch(() => null);
      const distro = wsl?.hasCoraDistro ? WSL_DISTRO : (this.env.CORA_WSL_DISTRO || "");
      if (wsl?.ready && distro && wsl.distros.includes(distro)) {
        const wslEnv = windowsPathToWslPath(this.envFile);
        const syncCmd = `ENV_FILE="$HOME/.cora-local/env"; mkdir -p "$HOME/.cora-local"; touch "$ENV_FILE"; chmod 600 "$ENV_FILE"; while IFS= read -r r || [ -n "$r" ]; do l="\${r%$'\\r'}"; k="\${l%%=*}"; v="\${l#*=}"; [ -z "$k" ] || [ "$k" = "CORA_HOME" ] && continue; grep -q "^$k=" "$ENV_FILE" || printf '%s=%s\\n' "$k" "$v" >> "$ENV_FILE"; done < ${shellSingleQuote(wslEnv)}`;
        await this.exec("wsl.exe", ["-d", distro, "--", "bash", "-lc", syncCmd], { timeout: 10000 }).catch(() => {});
      }
    }

    let restarted = false;
    let previousVersion = "";
    let serverVersion = "";
    let restartVia = "";
    if (syncRunningServer && this.platform === "linux") {
      const rawServerSrc = this.resolveServerDir();
      if (rawServerSrc) {
        const { dir: targetServerSrc, synced } = this.preparePersistentServerDir(rawServerSrc);
        const bundled = readBundledServerInfo(targetServerSrc);
        const health = await this.probeHealth(port);
        if (health) {
          previousVersion = health.version || "";
          const unitPath = systemdUnitPath(this.env);
          const unitText = existsSync(unitPath) ? readFileSync(unitPath, "utf8") : "";
          const expectedEntry = join(targetServerSrc, "src", "main.js");
          const versionMismatch = Boolean(bundled.version && health.version && bundled.version !== health.version);
          const commitMismatch = Boolean(bundled.commit && health.commit && bundled.commit !== health.commit);
          const unitMismatch = Boolean(unitText && !unitText.includes(expectedEntry));
          if (added.length > 0 || synced || versionMismatch || commitMismatch || unitMismatch) {
            const res = await this.restartLinuxLocalServer({ serverSrc: targetServerSrc, envObj: env, port });
            restarted = res.restarted;
            restartVia = res.via;
            serverVersion = res.health?.version || bundled.version || "";
          } else {
            serverVersion = health.version || bundled.version || "";
          }
        }
      }
    }

    return { upgraded: added.length > 0 || restarted, added, env, brain, restarted, restartVia, previousVersion, serverVersion };
  }

  async probeHealth(port = LOCAL_PORT) {
    try {
      const res = await this.fetchImpl(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return null;
      const version = res.headers?.get?.("x-cora-release-version")?.trim() || "";
      const commit = res.headers?.get?.("x-cora-release-commit")?.trim() || "";
      const text = await res.text();
      let payload;
      try {
        const parsed = JSON.parse(text);
        payload = parsed && typeof parsed === "object" ? parsed : { status: String(parsed || "ok") };
      } catch {
        payload = { status: text.trim() || "ok" };
      }
      if (version && !payload.version) payload.version = version;
      if (commit && !payload.commit) payload.commit = commit;
      return payload;
    } catch {
      return null;
    }
  }

  async status() {
    const envObj = this.readEnv();
    const port = Number(envObj.PORT) || Number(this.env.CORA_LOCAL_PORT) || LOCAL_PORT;
    const health = await this.probeHealth(port);
    const running = Boolean(health);
    const docker = this.platform === "linux" ? await checkDockerReady(this.exec) : null;
    const dockerResources = this.platform === "linux" && docker?.ready
      ? await inspectDockerResources(this.exec)
      : { brainExists: false, brainRunning: false, boxReady: false, boxHash: "" };
    const wsl = this.platform === "win32" ? await checkWslStatus(this.exec, this.platform) : null;
    const engines = await detectInstalledEngines(this.exec, this.platform);
    const serverSrc = this.resolveServerDir();
    const unitPath = this.platform === "linux" ? systemdUnitPath(this.env) : null;
    const systemd = this.platform === "linux" ? await checkSystemdUnitStatus(this.exec, unitPath) : null;
    const serviceMode = this.platform === "linux"
      ? (systemd?.active ? "systemd" : (running ? "detached" : "stopped"))
      : (running ? "wsl2" : "stopped");
    return {
      platform: this.platform,
      exists: this.exists(),
      root: this.root,
      port,
      running,
      health,
      serverBundled: Boolean(serverSrc),
      serverSrc: serverSrc || "",
      unitPath,
      unitInstalled: Boolean(systemd?.installed),
      systemd,
      serviceMode,
      brain: this.platform === "win32"
        ? { exists: Boolean(wsl?.brainRunning), running: Boolean(wsl?.brainRunning) }
        : { exists: dockerResources.brainExists, running: dockerResources.brainRunning },
      box: this.platform === "win32"
        ? { ready: Boolean(wsl?.boxReady), hash: "" }
        : { ready: dockerResources.boxReady, hash: dockerResources.boxHash },
      docker,
      wsl,
      engines,
    };
  }
}
