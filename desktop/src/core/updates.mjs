import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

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

export function detectLinuxInstallKind({ env = process.env, execPath = process.execPath, existsSyncImpl = existsSync } = {}) {
  const explicit = String(env.CORA_INSTALL_KIND || "").trim().toLowerCase();
  if (explicit === "deb" || explicit === "appimage") return explicit;
  if (env.APPIMAGE) return "appimage";
  const bin = String(execPath || "");
  if (/^\/opt\/cora\//i.test(bin) || /^\/usr\/(bin|lib|share)\//i.test(bin)) {
    return "deb";
  }
  if (bin && !bin.includes("/.mount_") && !bin.includes("node_modules") && existsSyncImpl("/var/lib/dpkg/info/cora-desktop.list") && bin.startsWith("/opt/")) {
    return "deb";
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
  onProgress({ stage: "downloading", detail: "SHA256SUMS" });
  const sumsRes = await fetchImpl(release.checksumsUrl, { signal: AbortSignal.timeout(30000) });
  if (!sumsRes.ok) throw new Error(`Could not fetch checksums (HTTP ${sumsRes.status})`);
  const sums = parseSha256Sums(await sumsRes.text());
  const expected = sums.get(release.asset.name) || sums.get(basename(release.asset.name));
  if (!expected) {
    throw new Error(`No SHA-256 entry for ${release.asset.name} in checksums file`);
  }

  onProgress({ stage: "downloading", detail: release.asset.name });
  const binRes = await fetchImpl(release.asset.url, { signal: AbortSignal.timeout(300000) });
  if (!binRes.ok) throw new Error(`Package download failed (HTTP ${binRes.status})`);
  const buffer = Buffer.from(await binRes.arrayBuffer());

  const safeName = basename(release.asset.name).replace(/[^a-zA-Z0-9._-]/g, "_");
  const partPath = join(destDir, `${safeName}.part`);
  const finalPath = join(destDir, safeName);
  writeFileSync(partPath, buffer, { mode: 0o600 });

  onProgress({ stage: "verifying", detail: release.asset.name });
  if (!verifySha256(buffer, expected)) {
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
    bytes: buffer.length,
  };
}

export function installVerifiedUpdate({
  filePath,
  platform = process.platform,
  env = process.env,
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
      const child = spawnImpl(target, [], { detached: true, stdio: "ignore" });
      child?.unref?.();
    }
    return { installed: true, mode: "appimage-replace", targetPath: target, filePath };
  }
  if (dryRun) {
    return { installed: true, mode: "verified-staged", targetPath: filePath, filePath };
  }
  if (platform === "win32" && filePath.toLowerCase().endsWith(".exe")) {
    const child = spawnImpl(filePath, [], { detached: true, stdio: "ignore" });
    child?.unref?.();
    return { installed: true, mode: "nsis-installer", targetPath: filePath, filePath };
  }
  if (platform === "linux" && filePath.toLowerCase().endsWith(".deb")) {
    const child = spawnImpl("xdg-open", [filePath], { detached: true, stdio: "ignore" });
    child?.unref?.();
    return { installed: true, mode: "deb-package-open", targetPath: filePath, filePath };
  }
  if (platform === "linux") {
    const child = spawnImpl("xdg-open", [filePath], { detached: true, stdio: "ignore" });
    child?.unref?.();
    return { installed: true, mode: "linux-package-open", targetPath: filePath, filePath };
  }
  return { installed: true, mode: "verified-staged", targetPath: filePath, filePath };
}
