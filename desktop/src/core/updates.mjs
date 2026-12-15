import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const REPO = "digitaloracles/cora-app";
const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`;

export function parseVersion(raw) {
  const clean = String(raw || "").trim().replace(/^v/i, "").split("-")[0];
  const parts = clean.split(".");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const [major, minor, patch = 0] = parts.map(Number);
  return { major, minor, patch, text: `${major}.${minor}.${patch}` };
}

export function compareVersions(a, b) {
  const va = typeof a === "string" ? parseVersion(a) : a;
  const vb = typeof b === "string" ? parseVersion(b) : b;
  if (!va || !vb) return 0;
  if (va.major !== vb.major) return va.major - vb.major;
  if (va.minor !== vb.minor) return va.minor - vb.minor;
  return va.patch - vb.patch;
}

function isDirWritable(dir, accessSyncImpl = accessSync) {
  if (!dir) return false;
  try {
    accessSyncImpl(dir, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Detects a user-writable extracted AppImage installation (e.g. ~/.local/share/cora-app on systems without libfuse2).
 */
export function detectExtractedAppDir({
  env = process.env,
  execPath = process.execPath,
  existsSyncImpl = existsSync,
  accessSyncImpl = accessSync,
} = {}) {
  if (env.APPIMAGE) return "";
  const explicitDir = String(env.CORA_INSTALL_DIR || "").trim();
  if (explicitDir && existsSyncImpl(explicitDir) && isDirWritable(explicitDir, accessSyncImpl) && isDirWritable(dirname(explicitDir), accessSyncImpl)) {
    return explicitDir;
  }
  const bin = String(execPath || "").trim();
  if (!bin) return "";
  if (bin.includes("/.mount_") || bin.includes("node_modules")) return "";
  if (/^\/opt\/cora\//i.test(bin) || /^\/usr\/(bin|lib|share)\//i.test(bin)) return "";
  const dir = dirname(bin);
  const looksLikeExtracted = existsSyncImpl(join(dir, "AppRun")) || existsSyncImpl(join(dir, "resources", "app.asar"));
  if (!looksLikeExtracted) return "";
  if (!isDirWritable(dir, accessSyncImpl) || !isDirWritable(dirname(dir), accessSyncImpl)) return "";
  return dir;
}

export function detectLinuxInstallKind({
  env = process.env,
  execPath = process.execPath,
  existsSyncImpl = existsSync,
  accessSyncImpl = accessSync,
} = {}) {
  const explicit = String(env.CORA_INSTALL_KIND || "").trim().toLowerCase();
  if (explicit === "deb" || explicit === "appimage" || explicit === "extracted-appimage") return explicit;
  if (env.APPIMAGE) return "appimage";
  const bin = String(execPath || "");
  if (/^\/opt\/cora\//i.test(bin) || /^\/usr\/(bin|lib|share)\//i.test(bin)) {
    return "deb";
  }
  if (bin && !bin.includes("/.mount_") && !bin.includes("node_modules") && existsSyncImpl("/var/lib/dpkg/info/cora-desktop.list") && bin.startsWith("/opt/")) {
    return "deb";
  }
  if (detectExtractedAppDir({ env, execPath, existsSyncImpl, accessSyncImpl })) {
    return "extracted-appimage";
  }
  return "appimage";
}

export function selectPlatformAsset(assets, platform = process.platform, arch = process.arch, { installKind = "" } = {}) {
  const list = Array.isArray(assets) ? assets.filter((a) => a && typeof a.name === "string" && typeof a.browser_download_url === "string") : [];
  const archTokens = arch === "arm64" ? ["arm64", "aarch64"] : ["x86_64", "amd64", "x64"];
  const hasArch = (n) => archTokens.some((tok) => n.includes(tok));
  const match = (predicate) => list.find((a) => predicate(a.name.toLowerCase()));
  if (platform === "linux") {
    const kind = installKind || detectLinuxInstallKind();
    if (kind === "deb") {
      return (
        match((n) => n.endsWith(".deb") && hasArch(n)) ||
        match((n) => n.endsWith(".deb")) ||
        match((n) => n.endsWith(".appimage") && hasArch(n)) ||
        match((n) => n.endsWith(".appimage")) ||
        null
      );
    }
    return (
      match((n) => n.endsWith(".appimage") && hasArch(n)) ||
      match((n) => n.endsWith(".appimage")) ||
      match((n) => n.endsWith(".deb") && hasArch(n)) ||
      match((n) => n.endsWith(".deb")) ||
      null
    );
  }
  if (platform === "win32") {
    return (
      match((n) => n.endsWith(".exe") && hasArch(n)) ||
      match((n) => n.endsWith(".exe")) ||
      null
    );
  }
  return match((n) => n === "cora.zip") || match((n) => n.endsWith(".zip")) || null;
}

export function selectChecksumsAsset(assets, platform = process.platform) {
  const list = Array.isArray(assets) ? assets.filter((a) => a && typeof a.name === "string" && typeof a.browser_download_url === "string") : [];
  const platformToken = platform === "win32" ? "windows" : (platform === "linux" ? "linux" : "macos");
  return (
    list.find((a) => a.name.toLowerCase().includes("sha256sums") && a.name.toLowerCase().includes(platformToken)) ||
    list.find((a) => /^sha256sums(\.txt)?$/i.test(a.name)) ||
    list.find((a) => /^sha256sums/i.test(a.name)) ||
    null
  );
}

export function decodeRelease(raw, { platform = process.platform, arch = process.arch, installKind = "" } = {}) {
  if (!raw || typeof raw !== "object") throw new Error("Invalid release payload");
  if (raw.draft || raw.prerelease) return null;
  const version = parseVersion(raw.tag_name);
  if (!version) throw new Error(`Invalid release tag: ${raw.tag_name}`);
  const assets = Array.isArray(raw.assets) ? raw.assets : [];
  const resolvedInstallKind = platform === "linux" ? (installKind || detectLinuxInstallKind()) : "";
  const asset = selectPlatformAsset(assets, platform, arch, { installKind: resolvedInstallKind });
  const checksums = selectChecksumsAsset(assets, platform);
  return {
    tag: String(raw.tag_name),
    version: version.text,
    name: String(raw.name || raw.tag_name),
    htmlUrl: String(raw.html_url || `https://github.com/${REPO}/releases/tag/${raw.tag_name}`),
    publishedAt: String(raw.published_at || ""),
    installKind: resolvedInstallKind,
    asset: asset ? { name: asset.name, url: asset.browser_download_url, size: Number(asset.size) || 0 } : null,
    checksumsUrl: checksums ? checksums.browser_download_url : null,
  };
}

export function parseSha256Sums(text) {
  const map = new Map();
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line.trim());
    if (m) {
      const name = m[2].trim();
      const digest = m[1].toLowerCase();
      map.set(name, digest);
      map.set(basename(name), digest);
    }
  }
  return map;
}

export function verifySha256(buffer, expectedHex) {
  const actual = createHash("sha256").update(buffer).digest("hex").toLowerCase();
  const expected = String(expectedHex || "").trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(expected) && actual === expected;
}

export async function checkLatestRelease({ currentVersion, platform = process.platform, arch = process.arch, installKind = "", feedUrl = "", token = "", fetchImpl = fetch } = {}) {
  const url = feedUrl || process.env.CORA_UPDATE_FEED || LATEST_API;
  const headers = { Accept: "application/vnd.github+json", "User-Agent": `Cora/${currentVersion} (${platform})` };
  const authToken = token || process.env.CORA_UPDATE_GITHUB_TOKEN || "";
  if (authToken && url.startsWith("https://api.github.com/")) headers.Authorization = `Bearer ${authToken}`;
  const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20000) });
  if (response.status === 404) return { status: "up-to-date", release: null };
  if (!response.ok) throw new Error(`Release feed returned HTTP ${response.status}`);
  const release = decodeRelease(await response.json(), { platform, arch, installKind });
  if (!release) return { status: "up-to-date", release: null };
  if (compareVersions(release.version, currentVersion) > 0) {
    return { status: "update-available", release };
  }
  return { status: "up-to-date", release };
}

export async function downloadAndVerifyUpdate({
  currentVersion,
  release,
  destDir,
  fetchImpl = fetch,
  onProgress = () => {},
} = {}) {
  if (!release || !release.version) throw new Error("Missing release metadata");
  if (!parseVersion(currentVersion) || !parseVersion(release.version)) {
    throw new Error("Invalid version string for update check");
  }
  if (compareVersions(release.version, currentVersion) <= 0) {
    throw new Error(`Refusing to install Cora ${release.version} over ${currentVersion} (downgrade protection)`);
  }
  if (!release.asset?.url || !release.asset?.name) {
    throw new Error(`No downloadable package found for this platform in release ${release.tag}`);
  }
  if (!release.checksumsUrl) {
    throw new Error(`Release ${release.tag} has no SHA256SUMS file; refusing unverified download`);
  }

  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  onProgress({ stage: "downloading", detail: "SHA256SUMS", percent: 0 });
  const sumsRes = await fetchImpl(release.checksumsUrl, { signal: AbortSignal.timeout(30000) });
  if (!sumsRes.ok) throw new Error(`Could not fetch checksums (HTTP ${sumsRes.status})`);
  const sums = parseSha256Sums(await sumsRes.text());
  const expected = sums.get(release.asset.name) || sums.get(basename(release.asset.name));
  if (!expected) {
    throw new Error(`No SHA-256 entry for ${release.asset.name} in checksums file`);
  }

  onProgress({ stage: "downloading", detail: release.asset.name, percent: 0 });
  const binRes = await fetchImpl(release.asset.url, { signal: AbortSignal.timeout(300000) });
  if (!binRes.ok) throw new Error(`Package download failed (HTTP ${binRes.status})`);

  const safeName = basename(release.asset.name).replace(/[^a-zA-Z0-9._-]/g, "_");
  const partPath = join(destDir, `${safeName}.part`);
  const finalPath = join(destDir, safeName);

  const headerLen = Number(binRes.headers?.get?.("content-length") || 0);
  const totalBytes = headerLen > 0 ? headerLen : (Number(release.asset.size) || 0);
  let actualSha = "";
  let received = 0;

  if (binRes.body && typeof binRes.body.getReader === "function") {
    const hash = createHash("sha256");
    const out = createWriteStream(partPath, { mode: 0o600 });
    const reader = binRes.body.getReader();
    let lastPct = -1;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        hash.update(chunk);
        received += chunk.length;
        if (!out.write(chunk)) {
          await new Promise((resolve, reject) => {
            out.once("drain", resolve);
            out.once("error", reject);
          });
        }
        if (totalBytes > 0) {
          const pct = Math.min(99, Math.floor((received / totalBytes) * 100));
          if (pct !== lastPct) {
            lastPct = pct;
            onProgress({ stage: "downloading", detail: release.asset.name, percent: pct });
          }
        }
      }
      await new Promise((resolve, reject) => {
        out.end((err) => (err ? reject(err) : resolve()));
      });
    } catch (err) {
      out.destroy();
      rmSync(partPath, { force: true });
      throw err;
    }
    actualSha = hash.digest("hex").toLowerCase();
  } else {
    const buffer = Buffer.from(await binRes.arrayBuffer());
    received = buffer.length;
    writeFileSync(partPath, buffer, { mode: 0o600 });
    actualSha = createHash("sha256").update(buffer).digest("hex").toLowerCase();
  }

  onProgress({ stage: "verifying", detail: release.asset.name, percent: 100 });
  if (!/^[a-f0-9]{64}$/.test(expected) || actualSha !== expected.toLowerCase()) {
    rmSync(partPath, { force: true });
    throw new Error(`SHA-256 verification failed for ${release.asset.name}`);
  }

  renameSync(partPath, finalPath);
  if (safeName.toLowerCase().endsWith(".appimage")) {
    try { chmodSync(finalPath, 0o755); } catch {}
  }
  return {
    filePath: finalPath,
    assetName: release.asset.name,
    version: release.version,
    sha256: expected,
    bytes: received,
  };
}

/**
 * POSIX helper script run detached via /bin/sh -c <script> _ <oldPid> <relaunchCmd> <swapFrom> <swapTo> <backupDir> <cleanupDir> <cleanupFile>.
 * Waits until the previous Electron process releases its SingleInstanceLock before swapping and relaunching.
 */
export const LINUX_RELAUNCH_SCRIPT = [
  'OLD_PID="$1"',
  'RELAUNCH="$2"',
  'SWAP_FROM="$3"',
  'SWAP_TO="$4"',
  'BACKUP_DIR="$5"',
  'CLEANUP_DIR="$6"',
  'CLEANUP_FILE="$7"',
  'i=0',
  'while [ "$i" -lt 150 ] && [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; do',
  '  sleep 0.2',
  '  i=$((i + 1))',
  'done',
  'if [ -n "$SWAP_FROM" ] && [ -n "$SWAP_TO" ]; then',
  '  rm -rf "$BACKUP_DIR"',
  '  if [ -e "$SWAP_TO" ]; then',
  '    mv "$SWAP_TO" "$BACKUP_DIR" || exit 1',
  '  fi',
  '  if ! mv "$SWAP_FROM" "$SWAP_TO"; then',
  '    if [ -e "$BACKUP_DIR" ]; then mv "$BACKUP_DIR" "$SWAP_TO" 2>/dev/null || true; fi',
  '    exit 1',
  '  fi',
  '  rm -rf "$BACKUP_DIR"',
  'fi',
  'if [ -n "$CLEANUP_DIR" ]; then rm -rf "$CLEANUP_DIR"; fi',
  'if [ -n "$CLEANUP_FILE" ]; then rm -f "$CLEANUP_FILE"; fi',
  'if [ -n "$RELAUNCH" ]; then',
  '  nohup "$RELAUNCH" >/dev/null 2>&1 &',
  'fi',
].join("\n");

export function syncExtractedDesktopMetadata({ squashfsRoot, homeDir = homedir(), version = "" } = {}) {
  if (!squashfsRoot || !homeDir) return { iconsUpdated: 0, desktopUpdated: false };
  let iconsUpdated = 0;
  const hicolorBase = join(homeDir, ".local", "share", "icons", "hicolor");
  if (existsSync(hicolorBase)) {
    const srcIcons = [
      ["1024x1024", join(squashfsRoot, "usr", "share", "icons", "hicolor", "1024x1024", "apps", "cora.png")],
      ["512x512", join(squashfsRoot, "usr", "share", "icons", "hicolor", "512x512", "apps", "cora.png")],
      ["192x192", join(squashfsRoot, "usr", "share", "icons", "hicolor", "192x192", "apps", "cora.png")],
    ];
    for (const [size, srcPath] of srcIcons) {
      const dstDir = join(hicolorBase, size, "apps");
      if (existsSync(srcPath) && existsSync(dstDir)) {
        try {
          copyFileSync(srcPath, join(dstDir, "cora.png"));
          iconsUpdated += 1;
        } catch {}
      }
    }
  }
  let desktopUpdated = false;
  const desktopFile = join(homeDir, ".local", "share", "applications", "cora.desktop");
  if (version && existsSync(desktopFile)) {
    try {
      const raw = readFileSync(desktopFile, "utf8");
      const next = /^X-Cora-Version=.*$/m.test(raw)
        ? raw.replace(/^X-Cora-Version=.*$/m, `X-Cora-Version=${version}`)
        : `${raw.trimEnd()}\nX-Cora-Version=${version}\n`;
      if (next !== raw) {
        writeFileSync(desktopFile, next, "utf8");
        desktopUpdated = true;
      }
    } catch {}
  }
  return { iconsUpdated, desktopUpdated };
}

function resolveExtractedRelaunchCommand({ installDir, homeDir = homedir(), explicitCommand = "", existsSyncImpl = existsSync } = {}) {
  if (explicitCommand && existsSyncImpl(explicitCommand)) return explicitCommand;
  const userBin = join(homeDir, ".local", "bin", "cora");
  if (existsSyncImpl(userBin)) return userBin;
  return join(installDir, "cora");
}

function spawnLinuxRelaunch({
  pid = process.pid,
  relaunchCmd = "",
  swapFrom = "",
  swapTo = "",
  backupDir = "",
  cleanupDir = "",
  cleanupFile = "",
  env = process.env,
  spawnImpl = spawn,
} = {}) {
  const childEnv = { ...env };
  delete childEnv.APPIMAGE;
  delete childEnv.APPDIR;
  delete childEnv.OWD;
  delete childEnv.ARGV0;
  delete childEnv.CORA_MODE;
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const child = spawnImpl(
    "/bin/sh",
    ["-c", LINUX_RELAUNCH_SCRIPT, "_", String(pid || ""), relaunchCmd, swapFrom, swapTo, backupDir, cleanupDir, cleanupFile],
    { detached: true, stdio: "ignore", env: childEnv },
  );
  child?.unref?.();
  return child;
}

export async function installVerifiedUpdateAsync({
  filePath,
  platform = process.platform,
  env = process.env,
  execPath = process.execPath,
  pid = process.pid,
  version = "",
  homeDir = homedir(),
  relaunchCommand = "",
  spawnImpl = spawn,
  execFileImpl = execFileAsync,
  existsSyncImpl = existsSync,
  accessSyncImpl = accessSync,
  dryRun = env.CORA_UPDATE_DRY_INSTALL === "1",
} = {}) {
  if (!filePath) throw new Error("Verified update path is required");

  // 1. Direct AppImage self-update (FUSE-mounted APPIMAGE)
  if (platform === "linux" && filePath.toLowerCase().endsWith(".appimage") && env.APPIMAGE) {
    const target = env.APPIMAGE;
    const staged = `${target}.new`;
    copyFileSync(filePath, staged);
    chmodSync(staged, 0o755);
    renameSync(staged, target);
    if (!dryRun) {
      spawnLinuxRelaunch({
        pid,
        relaunchCmd: target,
        cleanupFile: filePath !== target ? filePath : "",
        env,
        spawnImpl,
      });
    }
    return { installed: true, mode: "appimage-replace", targetPath: target, filePath, shouldQuit: !dryRun };
  }

  // 2. Extracted AppImage directory self-update (FUSE-less Omarchy / Arch / Fedora / Ubuntu 24+)
  if (platform === "linux" && filePath.toLowerCase().endsWith(".appimage")) {
    const installDir = detectExtractedAppDir({ env, execPath, existsSyncImpl, accessSyncImpl });
    if (installDir) {
      const parentDir = dirname(installDir);
      const stamp = `${process.pid}-${Date.now()}`;
      const stageDir = join(parentDir, `.cora-app-update-${stamp}`);
      const backupDir = join(parentDir, `.cora-app-prev-${stamp}`);
      mkdirSync(stageDir, { recursive: true, mode: 0o700 });
      try {
        try { chmodSync(filePath, 0o755); } catch {}
        await execFileImpl(filePath, ["--appimage-extract"], {
          cwd: stageDir,
          env: { ...env, APPIMAGE_EXTRACT_AND_RUN: "0" },
          timeout: 180000,
        });
        const squashfsRoot = join(stageDir, "squashfs-root");
        const extractedBin = join(squashfsRoot, "cora");
        const extractedAsar = join(squashfsRoot, "resources", "app.asar");
        if (!existsSyncImpl(extractedBin) || !existsSyncImpl(extractedAsar)) {
          throw new Error("Extracted AppImage is incomplete (missing cora binary or resources/app.asar)");
        }
        try { chmodSync(extractedBin, 0o755); } catch {}
        syncExtractedDesktopMetadata({ squashfsRoot, homeDir, version });
        const relaunch = resolveExtractedRelaunchCommand({
          installDir,
          homeDir,
          explicitCommand: relaunchCommand,
          existsSyncImpl,
        });
        if (dryRun) {
          rmSync(backupDir, { recursive: true, force: true });
          renameSync(installDir, backupDir);
          try {
            renameSync(squashfsRoot, installDir);
          } catch (swapErr) {
            try { renameSync(backupDir, installDir); } catch {}
            throw swapErr;
          }
          rmSync(backupDir, { recursive: true, force: true });
          rmSync(stageDir, { recursive: true, force: true });
          return {
            installed: true,
            mode: "extracted-appimage-replace",
            targetPath: installDir,
            filePath,
            relaunchCommand: relaunch,
            shouldQuit: false,
          };
        }
        spawnLinuxRelaunch({
          pid,
          relaunchCmd: relaunch,
          swapFrom: squashfsRoot,
          swapTo: installDir,
          backupDir,
          cleanupDir: stageDir,
          cleanupFile: filePath,
          env,
          spawnImpl,
        });
        return {
          installed: true,
          mode: "extracted-appimage-replace",
          targetPath: installDir,
          filePath,
          relaunchCommand: relaunch,
          shouldQuit: true,
        };
      } catch (err) {
        rmSync(stageDir, { recursive: true, force: true });
        throw err;
      }
    }
  }

  return installVerifiedUpdate({ filePath, platform, env, pid, spawnImpl, dryRun });
}

export function installVerifiedUpdate({
  filePath,
  platform = process.platform,
  env = process.env,
  pid = process.pid,
  spawnImpl = spawn,
  dryRun = env.CORA_UPDATE_DRY_INSTALL === "1",
} = {}) {
  if (!filePath) throw new Error("Verified update path is required");
  if (platform === "linux" && filePath.toLowerCase().endsWith(".appimage") && env.APPIMAGE) {
    const target = env.APPIMAGE;
    const staged = `${target}.new`;
    copyFileSync(filePath, staged);
    chmodSync(staged, 0o755);
    renameSync(staged, target);
    if (!dryRun) {
      spawnLinuxRelaunch({
        pid,
        relaunchCmd: target,
        cleanupFile: filePath !== target ? filePath : "",
        env,
        spawnImpl,
      });
    }
    return { installed: true, mode: "appimage-replace", targetPath: target, filePath, shouldQuit: !dryRun };
  }
  if (dryRun) {
    return { installed: true, mode: "verified-staged", targetPath: filePath, filePath, shouldQuit: false };
  }
  if (platform === "win32" && filePath.toLowerCase().endsWith(".exe")) {
    const child = spawnImpl(filePath, [], { detached: true, stdio: "ignore" });
    child?.unref?.();
    return { installed: true, mode: "nsis-installer", targetPath: filePath, filePath, shouldQuit: false };
  }
  if (platform === "linux" && filePath.toLowerCase().endsWith(".deb")) {
    const child = spawnImpl("xdg-open", [filePath], { detached: true, stdio: "ignore" });
    child?.unref?.();
    return { installed: true, mode: "deb-package-open", targetPath: filePath, filePath, shouldQuit: false };
  }
  if (platform === "linux") {
    const child = spawnImpl("xdg-open", [filePath], { detached: true, stdio: "ignore" });
    child?.unref?.();
    return { installed: true, mode: "linux-package-open", targetPath: filePath, filePath, shouldQuit: false };
  }
  return { installed: true, mode: "verified-staged", targetPath: filePath, filePath, shouldQuit: false };
}
