import { createHash } from "node:crypto";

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

export function selectPlatformAsset(assets, platform = process.platform, arch = process.arch) {
  const list = Array.isArray(assets) ? assets.filter((a) => a && typeof a.name === "string" && typeof a.browser_download_url === "string") : [];
  const archTokens = arch === "arm64" ? ["arm64", "aarch64"] : ["x86_64", "amd64", "x64"];
  const hasArch = (n) => archTokens.some((tok) => n.includes(tok));
  const match = (predicate) => list.find((a) => predicate(a.name.toLowerCase()));
  if (platform === "linux") {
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

export function decodeRelease(raw, { platform = process.platform, arch = process.arch } = {}) {
  if (!raw || typeof raw !== "object") throw new Error("Invalid release payload");
  if (raw.draft || raw.prerelease) return null;
  const version = parseVersion(raw.tag_name);
  if (!version) throw new Error(`Invalid release tag: ${raw.tag_name}`);
  const assets = Array.isArray(raw.assets) ? raw.assets : [];
  const asset = selectPlatformAsset(assets, platform, arch);
  const checksums = assets.find((a) => a && typeof a.name === "string" && /^sha256sums/i.test(a.name) && typeof a.browser_download_url === "string") || null;
  return {
    tag: String(raw.tag_name),
    version: version.text,
    name: String(raw.name || raw.tag_name),
    htmlUrl: String(raw.html_url || `https://github.com/${REPO}/releases/tag/${raw.tag_name}`),
    publishedAt: String(raw.published_at || ""),
    asset: asset ? { name: asset.name, url: asset.browser_download_url, size: Number(asset.size) || 0 } : null,
    checksumsUrl: checksums ? checksums.browser_download_url : null,
  };
}

export function parseSha256Sums(text) {
  const map = new Map();
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line.trim());
    if (m) map.set(m[2], m[1].toLowerCase());
  }
  return map;
}

export function verifySha256(buffer, expectedHex) {
  const actual = createHash("sha256").update(buffer).digest("hex").toLowerCase();
  const expected = String(expectedHex || "").trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(expected) && actual === expected;
}

export async function checkLatestRelease({ currentVersion, platform = process.platform, arch = process.arch, feedUrl = "", token = "", fetchImpl = fetch } = {}) {
  const url = feedUrl || process.env.CORA_UPDATE_FEED || LATEST_API;
  const headers = { Accept: "application/vnd.github+json", "User-Agent": `Cora/${currentVersion} (${platform})` };
  const authToken = token || process.env.CORA_UPDATE_GITHUB_TOKEN || "";
  if (authToken && url.startsWith("https://api.github.com/")) headers.Authorization = `Bearer ${authToken}`;
  const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20000) });
  if (response.status === 404) return { status: "up-to-date", release: null };
  if (!response.ok) throw new Error(`Release feed returned HTTP ${response.status}`);
  const release = decodeRelease(await response.json(), { platform, arch });
  if (!release) return { status: "up-to-date", release: null };
  if (compareVersions(release.version, currentVersion) > 0) {
    return { status: "update-available", release };
  }
  return { status: "up-to-date", release };
}
