import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildBarSnapshot, buildHeatmap, decodeServerEvent, decodeSnapshot, formatTokens, quotaLevel } from "../src/core/models.mjs";
import { barStatePath, OMARCHY_PLUGIN_ID, resolveBundledOmarchyPluginDir, syncOmarchyPlugin, writeBarState } from "../src/core/omarchy.mjs";
import { authorizeURL, isLoopback, newState, normalizeOrigin, panelChallenge, parseConnectLink, parseSessionCookie } from "../src/core/pairing.mjs";
import { SpaceStorage } from "../src/core/storage.mjs";
import http from "node:http";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { compareVersions, decodeRelease, detectExtractedAppDir, detectLinuxInstallKind, downloadAndVerifyUpdate, installVerifiedUpdate, installVerifiedUpdateAsync, LINUX_RELAUNCH_SCRIPT, parseSha256Sums, parseVersion, selectChecksumsAsset, selectPlatformAsset, syncExtractedDesktopMetadata, verifySha256 } from "../src/core/updates.mjs";
import { chmodSync } from "node:fs";
import { spawn } from "node:child_process";
import vm from "node:vm";
import { BRAIN_CONTAINER, BRAIN_DATABASE, BRAIN_USER, LocalSpaceManager, SYSTEMD_SERVICE, brainRunArgs, brainURL, checkSystemdUnitStatus, downloadVerifiedWslRootfs, ensureSpaceEnv, formatEnvFile, inspectDockerResources, isEphemeralAppImageServerDir, parseBrainAccess, parseEnvFile, readBundledServerInfo, resolveBundledServerDir, systemdUnit, windowsPathToWslPath, wslBootstrapScript } from "../src/core/local-space.mjs";
import { normalizeBrowserAddress, plainJson, sanitizeAgentColor } from "../src/main/page-bridge.mjs";
import { describeLocalSpaceView } from "../src/core/local-space-view.mjs";
import { t } from "../src/core/i18n.mjs";
import { AUTOSTART_FLAG, AutostartManager, buildDesktopEntry, escapeDesktopExecArg, escapePosixShellArg, formatWindowsLoginArg, hyprlandAutostartFile, parseDesktopEntryEnabled, xdgAutostartFile } from "../src/core/autostart.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(__dirname, "..", "..", "Tests", "CoraKitTests", "Fixtures");

test("lenient snapshot decoding reuses shared CoraKit snapshot.json fixture and skips broken entries", () => {
  const raw = JSON.parse(readFileSync(join(FIXTURES, "snapshot.json"), "utf8"));
  const snap = decodeSnapshot(raw);
  assert.equal(snap.space.name, "notseb");
  assert.equal(snap.user.id, "u1");
  assert.equal(snap.accounts.length, 2, "broken third account object is skipped");
  assert.equal(snap.accounts[0].usage.windows.length, 4, "unknown hourly-new window kind is kept safely");
  assert.equal(quotaLevel(snap.accounts[0].usage.windows[0].leftPercent), "normal");
  assert.equal(quotaLevel(snap.accounts[0].usage.windows[1].leftPercent), "warning");
  assert.equal(quotaLevel(snap.accounts[0].usage.windows[2].leftPercent), "critical");
  assert.equal(snap.agents.length, 2);
  assert.equal(snap.agents[0].name, "Buzz");
  assert.equal(snap.agents[0].state, "working");
  assert.equal(snap.agents[0].live[0].lastStep.text, "Checking the quotas");
  assert.equal(snap.agents[1].color, "#e8a33d", "empty agent color falls back safely");
  assert.equal(snap.plans.open.length, 3);
  assert.equal(snap.plans.history.length, 2);
  assert.equal(snap.plans.next, "2026-11-18T19:00:00.000Z|pl-4");
  assert.equal(formatTokens(1500), "1.5k");
  assert.equal(buildHeatmap(snap.agents[0].usage.days, 14).length, 14);
});

test("server events preserve raw page-command payload and decode trace steps", () => {
  const rawCmd = JSON.stringify({ type: "page-command", id: "pc_1", action: "tabs", args: {}, agent: { name: "Buzz", color: "#f2a93b" } });
  const ev = decodeServerEvent(rawCmd);
  assert.equal(ev.type, "page-command");
  assert.equal(ev.payload, rawCmd);
  assert.equal(decodeServerEvent("not json"), null);
});

test("pairing link validation accepts https or loopback http, rejects plaintext remote http and bad codes", () => {
  const code = `cora_pair_${"a".repeat(43)}`;
  const valid = parseConnectLink(`cora://connect?server=https://notseb.usecora.space&code=${code}&state=abc1234567890123`);
  assert.equal(valid.server, "https://notseb.usecora.space");
  assert.equal(valid.code, code);
  assert.equal(valid.state, "abc1234567890123");

  const local = parseConnectLink(`cora://connect?server=http://127.0.0.1:4370&code=${code}`);
  assert.equal(local.server, "http://127.0.0.1:4370");
  assert.equal(local.state, null);
  assert.equal(isLoopback(local.server), true);

  assert.throws(() => parseConnectLink(`cora://connect?server=http://evil.example.com&code=${code}`), { code: "insecureServer" });
  assert.throws(() => parseConnectLink(`cora://connect?server=https://notseb.usecora.space&code=bad`), { code: "missingCode" });
  assert.equal(normalizeOrigin("notseb.usecora.space/#/agents"), "https://notseb.usecora.space");

  const verifier = newState();
  const challenge = panelChallenge(verifier);
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
  const url = authorizeURL("notseb.usecora.space", "st1234567890123456", challenge);
  assert.ok(url.startsWith("https://notseb.usecora.space/#/app?"));
  assert.ok(url.includes(`panel_challenge=${challenge}`), "must use snake_case panel_challenge matching Cora web/app.js");
  assert.ok(!url.includes("panelChallenge="), "must not emit camelCase panelChallenge");

  const cookie = parseSessionCookie(["__Host-cora_session=abc.def; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=3600"], "https://notseb.usecora.space");
  assert.equal(cookie?.name, "__Host-cora_session");
  assert.equal(cookie?.value, "abc.def");
  assert.equal(parseSessionCookie(["cora_session=wrong; Path=/; HttpOnly"], "https://notseb.usecora.space"), null);
  const localCookie = parseSessionCookie(["cora_session=local.tok; Path=/; HttpOnly; SameSite=Strict"], "http://127.0.0.1:4370");
  assert.equal(localCookie?.name, "cora_session");
});

test("updates decode shared release.json, select Linux/Windows assets and verify SHA-256", () => {
  const raw = JSON.parse(readFileSync(join(FIXTURES, "release.json"), "utf8"));
  const macRel = decodeRelease(raw, { platform: "darwin", arch: "arm64" });
  assert.equal(macRel.version, "0.3.6");
  assert.equal(macRel.asset?.name, "Cora.zip");
  assert.ok(compareVersions("0.3.10", "0.3.6") > 0);
  assert.equal(parseVersion("not-a-ver"), null);

  const multi = {
    ...raw,
    tag_name: "v0.4.0",
    assets: [
      { name: "Cora-linux-x64.AppImage", browser_download_url: "https://example.test/Cora-linux-x64.AppImage", size: 100 },
      { name: "Cora-linux-x64.deb", browser_download_url: "https://example.test/Cora-linux-x64.deb", size: 90 },
      { name: "Cora-windows-x64.exe", browser_download_url: "https://example.test/Cora-windows-x64.exe", size: 110 },
      { name: "SHA256SUMS.txt", browser_download_url: "https://example.test/SHA256SUMS.txt", size: 10 },
    ],
  };
  assert.equal(selectPlatformAsset(multi.assets, "linux", "x64")?.name, "Cora-linux-x64.AppImage");
  assert.equal(selectPlatformAsset(multi.assets, "win32", "x64")?.name, "Cora-windows-x64.exe");
  const dec = decodeRelease(multi, { platform: "linux", arch: "x64" });
  assert.equal(dec.checksumsUrl, "https://example.test/SHA256SUMS.txt");

  const buf = Buffer.from("cora-release-binary");
  const digest = createHash("sha256").update(buf).digest("hex");
  const sums = parseSha256Sums(`${digest}  Cora-linux-x64.AppImage\n`);
  assert.equal(verifySha256(buf, sums.get("Cora-linux-x64.AppImage")), true);
  assert.equal(verifySha256(Buffer.from("tampered"), sums.get("Cora-linux-x64.AppImage")), false);
});

test("SpaceStorage keeps tokens encrypted and never writes plaintext tokens into connections.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "cora-desktop-store-"));
  try {
    const store = new SpaceStorage({ dir });
    const secretToken = "cora_app_0123456789abcdef.SecretTokenValueMustNotBePlaintext12345678901";
    store.saveConnection({ server: "https://notseb.usecora.space", spaceName: "notseb", userName: "Seb", email: "seb@example.com", deviceId: "0123456789abcdef" }, secretToken);
    const metaRaw = readFileSync(join(dir, "connections.json"), "utf8");
    const secRaw = readFileSync(join(dir, "secrets.enc"), "utf8");
    assert.ok(!metaRaw.includes(secretToken), "connections.json must never contain tokens");
    assert.ok(!secRaw.includes(secretToken), "secrets.enc must be encrypted");
    assert.equal(store.getToken("https://notseb.usecora.space"), secretToken);
    store.removeConnection("https://notseb.usecora.space");
    assert.equal(store.getToken("https://notseb.usecora.space"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("LocalSpace generates settings, upgrades older spaces without clobbering, and builds Linux systemd + Windows WSL2 configs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cora-desktop-local-"));
  try {
    const mgr = new LocalSpaceManager({ root: dir, platform: "linux" });
    const initial = { CORA_ADMIN_PASSWORD: "keep-my-password", CORA_SESSION_KEY: "keep-my-session", CUSTOM_FLAG: "yes" };
    mgr.writeEnv(initial);
    const upgraded = await mgr.completeOlderSpace({ startBrain: false });
    assert.equal(upgraded.upgraded, true);
    assert.ok(upgraded.added.includes("VAPID_KEY"));
    assert.ok(upgraded.added.includes("BRAIN_DATABASE_URL"));
    const after = mgr.readEnv();
    assert.equal(after.CORA_ADMIN_PASSWORD, "keep-my-password");
    assert.equal(after.CORA_SESSION_KEY, "keep-my-session");
    assert.equal(after.CUSTOM_FLAG, "yes");
    const access = parseBrainAccess(after.BRAIN_DATABASE_URL);
    assert.ok(access && access.port >= 5442 && access.password.length === 48);

    const args = brainRunArgs(5442);
    assert.ok(args.includes(BRAIN_CONTAINER));
    assert.ok(args.includes(`POSTGRES_USER=${BRAIN_USER}`));
    assert.ok(args.includes(`POSTGRES_DB=${BRAIN_DATABASE}`));
    assert.ok(args.includes("127.0.0.1:5442:5432"));

    const unit = systemdUnit({ nodeBin: "/usr/bin/node", serverEntry: "/opt/cora/src/main.js", envFile: "/tmp/env", workDir: "/opt/cora" });
    assert.match(unit, /ExecStart=\/usr\/bin\/node \/opt\/cora\/src\/main\.js/);
    assert.match(unit, /Restart=always/);

    const wsl = wslBootstrapScript({ serverDir: "/opt/cora" });
    assert.match(wsl, /cora-brain-db/);
    assert.match(wsl, /BRAIN_DATABASE_URL/);

    const parsed = parseEnvFile(formatEnvFile(ensureSpaceEnv({}, { homeDir: "/tmp/h" }).env));
    assert.equal(parsed.PORT, "4370");
    assert.ok(brainURL("pw", 5442).startsWith("postgres://cora:pw@127.0.0.1:5442/"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PageBridge helpers normalize addresses, agent colors and plain JSON values", () => {
  assert.equal(sanitizeAgentColor("#f2a93b"), "#f2a93b");
  assert.equal(sanitizeAgentColor("javascript:alert(1)"), "#e8a33d");
  assert.equal(normalizeBrowserAddress("127.0.0.1:8080/test"), "http://127.0.0.1:8080/test");
  assert.equal(normalizeBrowserAddress("example.com"), "https://example.com");
  assert.deepEqual(plainJson({ a: 1, b: [true, null, "x"] }), { a: 1, b: [true, null, "x"] });
});

test("downloadAndVerifyUpdate enforces downgrade protection, platform SHA256SUMS verification, and atomic AppImage replace", async () => {
  const payload = Buffer.from("#!/bin/sh\necho cora-0.4.0\n");
  const goodSha = createHash("sha256").update(payload).digest("hex");
  let serveCorrupt = false;
  const server = http.createServer((req, res) => {
    if (req.url === "/SHA256SUMS-linux.txt") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(`${goodSha}  Cora-linux-x64.AppImage\n`);
      return;
    }
    if (req.url === "/Cora-linux-x64.AppImage") {
      res.writeHead(200);
      res.end(serveCorrupt ? Buffer.from("tampered-bytes") : payload);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const work = mkdtempSync(join(tmpdir(), "cora-upd-test-"));
  try {
    const assets = [
      { name: "SHA256SUMS-android.txt", browser_download_url: `${base}/SHA256SUMS-android.txt` },
      { name: "SHA256SUMS-linux.txt", browser_download_url: `${base}/SHA256SUMS-linux.txt` },
      { name: "SHA256SUMS-windows.txt", browser_download_url: `${base}/SHA256SUMS-windows.txt` },
      { name: "Cora-linux-x64.AppImage", browser_download_url: `${base}/Cora-linux-x64.AppImage`, size: payload.length },
      { name: "Cora-windows-x64.exe", browser_download_url: `${base}/Cora-windows-x64.exe`, size: payload.length },
    ];
    assert.equal(selectChecksumsAsset(assets, "linux")?.name, "SHA256SUMS-linux.txt");
    assert.equal(selectChecksumsAsset(assets, "win32")?.name, "SHA256SUMS-windows.txt");

    const release = decodeRelease({ tag_name: "v0.4.0", html_url: `${base}/rel`, assets }, { platform: "linux", arch: "x64" });

    // Downgrade & same-version must be rejected
    await assert.rejects(() => downloadAndVerifyUpdate({ currentVersion: "0.4.0", release, destDir: work }), /downgrade protection/i);
    await assert.rejects(() => downloadAndVerifyUpdate({ currentVersion: "0.5.0", release, destDir: work }), /downgrade protection/i);

    // Missing checksums must be rejected
    await assert.rejects(() => downloadAndVerifyUpdate({ currentVersion: "0.0.1", release: { ...release, checksumsUrl: null }, destDir: work }), /SHA256SUMS/);

    // Corrupt binary must be rejected and partial file deleted
    serveCorrupt = true;
    await assert.rejects(() => downloadAndVerifyUpdate({ currentVersion: "0.0.1", release, destDir: work }), /SHA-256 verification failed/);
    assert.equal(existsSync(join(work, "Cora-linux-x64.AppImage.part")), false);

    // Valid binary passes and atomically replaces APPIMAGE
    serveCorrupt = false;
    const verified = await downloadAndVerifyUpdate({ currentVersion: "0.0.1", release, destDir: work });
    assert.equal(verified.sha256, goodSha);
    assert.equal(existsSync(verified.filePath), true);

    const fakeAppImage = join(work, "live.AppImage");
    writeFileSync(fakeAppImage, "old-version");
    const installed = installVerifiedUpdate({
      filePath: verified.filePath,
      platform: "linux",
      env: { APPIMAGE: fakeAppImage },
      dryRun: true,
    });
    assert.equal(installed.mode, "appimage-replace");
    assert.equal(readFileSync(fakeAppImage, "utf8"), payload.toString("utf8"));
  } finally {
    server.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("Linux updater selects .deb for deb installations and .AppImage for AppImage installations", async () => {
  assert.equal(detectLinuxInstallKind({ env: { APPIMAGE: "/home/u/Cora.AppImage" }, execPath: "/tmp/.mount_Cora/cora" }), "appimage");
  assert.equal(detectLinuxInstallKind({ env: {}, execPath: "/opt/Cora/cora" }), "deb");
  assert.equal(detectLinuxInstallKind({ env: { CORA_INSTALL_KIND: "deb" }, execPath: "/tmp/electron" }), "deb");

  const debBytes = Buffer.from("!<arch>\ndebian-binary\n");
  const appImgBytes = Buffer.from("#!/bin/sh\necho appimage\n");
  const debSha = createHash("sha256").update(debBytes).digest("hex");
  const appImgSha = createHash("sha256").update(appImgBytes).digest("hex");

  const server = http.createServer((req, res) => {
    if (req.url === "/SHA256SUMS-linux.txt") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(`${appImgSha}  Cora-linux-x86_64.AppImage\n${debSha}  Cora-linux-amd64.deb\n`);
      return;
    }
    if (req.url === "/Cora-linux-amd64.deb") { res.writeHead(200); res.end(debBytes); return; }
    if (req.url === "/Cora-linux-x86_64.AppImage") { res.writeHead(200); res.end(appImgBytes); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const work = mkdtempSync(join(tmpdir(), "cora-deb-upd-"));
  try {
    const assets = [
      { name: "SHA256SUMS-linux.txt", browser_download_url: `${base}/SHA256SUMS-linux.txt` },
      { name: "Cora-linux-x86_64.AppImage", browser_download_url: `${base}/Cora-linux-x86_64.AppImage`, size: appImgBytes.length },
      { name: "Cora-linux-amd64.deb", browser_download_url: `${base}/Cora-linux-amd64.deb`, size: debBytes.length },
    ];
    assert.equal(selectPlatformAsset(assets, "linux", "x64", { installKind: "deb" })?.name, "Cora-linux-amd64.deb");
    assert.equal(selectPlatformAsset(assets, "linux", "x64", { installKind: "appimage" })?.name, "Cora-linux-x86_64.AppImage");

    const debRel = decodeRelease({ tag_name: "v0.4.0", html_url: `${base}/rel`, assets }, { platform: "linux", arch: "x64", installKind: "deb" });
    assert.equal(debRel.asset.name, "Cora-linux-amd64.deb");
    const verified = await downloadAndVerifyUpdate({ currentVersion: "0.3.10", release: debRel, destDir: work });
    assert.equal(verified.assetName, "Cora-linux-amd64.deb");
    assert.equal(verified.sha256, debSha);

    let opened = null;
    const installed = installVerifiedUpdate({
      filePath: verified.filePath,
      platform: "linux",
      env: {},
      dryRun: false,
      spawnImpl: (cmd, args) => { opened = [cmd, ...args]; return { unref() {} }; },
    });
    assert.equal(installed.mode, "deb-package-open");
    assert.deepEqual(opened, ["xdg-open", verified.filePath]);
  } finally {
    server.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("Linux status distinguishes systemd active vs detached running and reports Brain DB and Agent Box state", async () => {
  const work = mkdtempSync(join(tmpdir(), "cora-sysd-status-"));
  const xdg = join(work, "xdg");
  const unitDir = join(xdg, "systemd", "user");
  mkdirSync(unitDir, { recursive: true });
  const unitFile = join(unitDir, "cora-local.service");
  writeFileSync(unitFile, "[Unit]\nDescription=Cora\n");
  try {
    const activeStatus = await checkSystemdUnitStatus(async (_cmd, args) => {
      if (args.includes("is-active")) return { stdout: "active\n" };
      if (args.includes("is-enabled")) return { stdout: "enabled\n" };
      return { stdout: "" };
    }, unitFile);
    assert.deepEqual(activeStatus, { installed: true, active: true, enabled: true, available: true, state: "active" });

    const detachedStatus = await checkSystemdUnitStatus(async () => {
      const err = new Error("Failed to connect to bus: No medium found");
      throw err;
    }, unitFile);
    assert.deepEqual(detachedStatus, { installed: true, active: false, enabled: false, available: false, state: "unavailable" });

    const dockerRes = await inspectDockerResources(async (_cmd, args) => {
      if (args[0] === "inspect") return { stdout: "true\n" };
      if (args[0] === "image") return { stdout: "6c7143b2334dcf9c\n" };
      throw new Error("unexpected");
    });
    assert.deepEqual(dockerRes, { brainExists: true, brainRunning: true, boxReady: true, boxHash: "6c7143b2334dcf9c" });

    const mgr = new LocalSpaceManager({
      root: join(work, "local"),
      platform: "linux",
      env: { XDG_CONFIG_HOME: xdg },
      exec: async (cmd, args) => {
        if (cmd === "docker" && args[0] === "info") return { stdout: "27.5.1\n" };
        if (cmd === "docker" && args[0] === "inspect") return { stdout: "true\n" };
        if (cmd === "docker" && args[0] === "image") return { stdout: "6c7143b2334dcf9c\n" };
        if (cmd === "systemctl") throw new Error("Failed to connect to bus");
        throw new Error("not installed");
      },
      fetchImpl: async (url) => (url.endsWith("/healthz") ? { ok: true, text: async () => "ok" } : { ok: false }),
    });
    const st = await mgr.status();
    assert.equal(st.running, true);
    assert.equal(st.unitInstalled, true);
    assert.equal(st.systemd.active, false);
    assert.equal(st.systemd.available, false);
    assert.equal(st.serviceMode, "detached");
    assert.equal(st.brain.running, true);
    assert.equal(st.box.ready, true);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("LocalSpaceManager resolves bundled server, auto-imports verified Ubuntu WSL2 rootfs, provisions Node 22 in bootstrap script, and manages Windows lifecycle", async () => {
  const work = mkdtempSync(join(tmpdir(), "cora-win-wsl-"));
  const rootfsPayload = Buffer.from("fake-ubuntu-24.04-wsl-rootfs-tar-gz");
  const rootfsSha = createHash("sha256").update(rootfsPayload).digest("hex");
  let corruptRootfs = false;
  const rootfsServer = http.createServer((req, res) => {
    if (req.url === "/SHA256SUMS") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(`${rootfsSha}  ubuntu-noble-wsl-amd64-24.04lts.rootfs.tar.gz\n${rootfsSha}  ubuntu-noble-wsl-arm64-24.04lts.rootfs.tar.gz\n`);
      return;
    }
    if (req.url?.endsWith(".rootfs.tar.gz")) {
      res.writeHead(200);
      res.end(corruptRootfs ? Buffer.from("tampered") : rootfsPayload);
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => rootfsServer.listen(0, "127.0.0.1", r));
  const rootfsBase = `http://127.0.0.1:${rootfsServer.address().port}`;

  try {
    const resDir = join(work, "resources");
    mkdirSync(join(resDir, "server", "src"), { recursive: true });
    writeFileSync(join(resDir, "server", "src", "main.js"), "// stub");
    assert.equal(resolveBundledServerDir({ resourcesPath: resDir, env: {} }), join(resDir, "server"));

    const unit = systemdUnit({
      nodeBin: "/opt/Cora/cora",
      serverEntry: "/opt/Cora/resources/server/src/main.js",
      envFile: "/tmp/env",
      workDir: "/opt/Cora/resources/server",
      extraEnv: { ELECTRON_RUN_AS_NODE: "1" },
    });
    assert.match(unit, /Environment=ELECTRON_RUN_AS_NODE=1/);
    assert.equal(windowsPathToWslPath("C:\\Program Files\\Cora\\resources\\server"), "/mnt/c/Program Files/Cora/resources/server");

    // Verify corrupt Ubuntu WSL2 rootfs is rejected
    corruptRootfs = true;
    await assert.rejects(
      () => downloadVerifiedWslRootfs({ destDir: join(work, "bad-cache"), baseUrl: rootfsBase }),
      /SHA-256 verification failed/,
    );
    corruptRootfs = false;

    // Windows WSL2 createAndStart with NO pre-existing distro: must auto-download verified Ubuntu rootfs, import cora-local, launch detached wsl.exe, and stop cleanly
    const execCalls = [];
    const spawnCalls = [];
    let imported = false;
    const stubExec = async (cmd, args) => {
      execCalls.push([cmd, ...args]);
      if (cmd === "wsl.exe" && args[0] === "--status") return { stdout: "Default Version: 2\n" };
      if (cmd === "wsl.exe" && args[0] === "-l") return { stdout: imported ? "cora-local\n" : "" };
      if (cmd === "wsl.exe" && args[0] === "--import") { imported = true; return { stdout: "" }; }
      if (cmd === "wsl.exe" && args[0] === "-d") return { stdout: "node_version=v22.23.5\nis_root=1\n" };
      throw new Error(`unexpected exec: ${cmd} ${args.join(" ")}`);
    };
    const stubSpawn = (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, opts });
      return { pid: 999999, unref() {} };
    };
    const stubFetch = async (url, opts) => {
      if (url.endsWith("/healthz")) return { ok: true, text: async () => "ok" };
      return fetch(url, opts);
    };

    const winMgr = new LocalSpaceManager({
      root: join(work, "local"),
      platform: "win32",
      resourcesPath: resDir,
      exec: stubExec,
      spawnImpl: stubSpawn,
      fetchImpl: stubFetch,
      env: { CORA_WSL_ROOTFS_BASE: rootfsBase, CORA_WSL_START_TIMEOUT_MS: "5000" },
    });
    const res = await winMgr.createAndStart({ port: 14379 });
    assert.equal(res.running, true);
    assert.equal(res.importedDistro, true);
    assert.equal(res.distro, "cora-local");
    assert.equal(existsSync(res.bootstrapScriptPath), true);
    assert.ok(execCalls.some((c) => c[0] === "wsl.exe" && c[1] === "--import" && c[2] === "cora-local" && c.includes("--version") && c.includes("2")));
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].cmd, "wsl.exe");
    assert.equal(spawnCalls[0].opts.detached, true);
    assert.equal(spawnCalls[0].opts.windowsHide, true);
    assert.ok(spawnCalls[0].args.includes("cora-local"));
    assert.ok(spawnCalls[0].args.join(" ").includes("bootstrap-wsl.sh"));

    const script = readFileSync(res.bootstrapScriptPath, "utf8");
    assert.match(script, /ensure_node/);
    assert.match(script, /SHASUMS256.txt/);
    assert.match(script, /ensure_docker/);
    assert.match(script, /WIN_ENV_FILE=/);
    assert.match(script, /server.pid/);

    // Verify older-space upgrade on Windows preserves secrets and syncs to WSL2
    const envBefore = winMgr.readEnv();
    const older = { ...envBefore };
    delete older.VAPID_KEY;
    delete older.BRAIN_DATABASE_URL;
    winMgr.writeEnv(older);
    const upg = await winMgr.completeOlderSpace({ startBrain: false });
    assert.equal(upg.upgraded, true);
    assert.equal(upg.env.CORA_ADMIN_PASSWORD, envBefore.CORA_ADMIN_PASSWORD);
    assert.equal(upg.env.CORA_SESSION_KEY, envBefore.CORA_SESSION_KEY);
    assert.ok(upg.env.VAPID_KEY && upg.env.BRAIN_DATABASE_URL);

    // Verify stop kills server inside cora-local
    await winMgr.stop();
    assert.ok(execCalls.some((c) => c[0] === "wsl.exe" && c[1] === "-d" && c[2] === "cora-local" && c.join(" ").includes("server.pid")));

    // When WSL2 is missing, fail with actionable error
    const missingWslMgr = new LocalSpaceManager({
      root: join(work, "local2"),
      platform: "win32",
      resourcesPath: resDir,
      exec: async () => { throw new Error("wsl.exe not found"); },
      fetchImpl: stubFetch,
      env: {},
    });
    await assert.rejects(() => missingWslMgr.createAndStart({ port: 14380 }), /wsl --install/i);
  } finally {
    rootfsServer.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("LocalSpace view starts in loading/unknown state before status() resolves and reports real systemd states", async () => {
  const trEn = (key, vars) => t(key, vars, "en");
  const trIt = (key, vars) => t(key, vars, "it");

  // Null status -> loading state, zero optimistic values
  for (const platform of ["linux", "win32"]) {
    const loadingEn = describeLocalSpaceView(null, { platform, tr: trEn });
    assert.equal(loadingEn.state, "loading");
    assert.equal(loadingEn.canAct, false);
    assert.deepEqual(loadingEn.cards, []);
    assert.match(loadingEn.loadingLabel, /Checking local environment/);
    const serialized = JSON.stringify(loadingEn);
    assert.doesNotMatch(serialized, /Configured|Detached|Not created|Docker required|Not installed/);

    const loadingIt = describeLocalSpaceView(null, { platform, tr: trIt });
    assert.equal(loadingIt.state, "loading");
    assert.match(loadingIt.loadingLabel, /Verifica ambiente locale/);
  }

  // Real checkSystemdUnitStatus reads systemctl --user is-active output (active / failed / inactive / unavailable)
  const dir = mkdtempSync(join(tmpdir(), "cora-systemd-state-"));
  try {
    const unitFile = join(dir, "cora-local.service");
    writeFileSync(unitFile, "[Unit]\nDescription=Test\n");

    const activeRes = await checkSystemdUnitStatus(async (_cmd, args) => {
      if (args.includes("is-active")) return { stdout: "active\n" };
      if (args.includes("is-enabled")) return { stdout: "enabled\n" };
      throw new Error("unexpected");
    }, unitFile);
    assert.equal(activeRes.active, true);
    assert.equal(activeRes.enabled, true);
    assert.equal(activeRes.available, true);
    assert.equal(activeRes.state, "active");

    const failedRes = await checkSystemdUnitStatus(async (_cmd, args) => {
      if (args.includes("is-active")) {
        const err = new Error("failed");
        err.stdout = "failed\n";
        throw err;
      }
      return { stdout: "enabled\n" };
    }, unitFile);
    assert.equal(failedRes.active, false);
    assert.equal(failedRes.available, true);
    assert.equal(failedRes.state, "failed");

    const noBusRes = await checkSystemdUnitStatus(async () => {
      const err = new Error("Failed to connect to bus: No medium found");
      err.stderr = "Failed to connect to bus: No medium found";
      throw err;
    }, unitFile);
    assert.equal(noBusRes.installed, true);
    assert.equal(noBusRes.active, false);
    assert.equal(noBusRes.available, false);
    assert.equal(noBusRes.state, "unavailable");

    // Verify view-model reflects each real systemd state honestly
    const makeLinuxStatus = (systemd, running = false) => ({
      platform: "linux",
      exists: true,
      root: "/tmp/cora-local",
      port: 4370,
      running,
      serverBundled: true,
      docker: { ready: true, version: "28.0.0" },
      brain: { exists: true, running },
      box: { ready: true, hash: "abc" },
      systemd,
      engines: {},
    });

    const unitCard = (v) => v.cards.find((c) => c.id === "local-unit-status")?.value;
    assert.equal(unitCard(describeLocalSpaceView(makeLinuxStatus(activeRes, true), { platform: "linux", tr: trEn })), "Active (systemd)");
    assert.equal(unitCard(describeLocalSpaceView(makeLinuxStatus(noBusRes, true), { platform: "linux", tr: trEn })), "Running (detached)");
    assert.equal(unitCard(describeLocalSpaceView(makeLinuxStatus(failedRes, false), { platform: "linux", tr: trEn })), "Failed (systemd)");
    assert.equal(unitCard(describeLocalSpaceView(makeLinuxStatus(noBusRes, false), { platform: "linux", tr: trEn })), "Stopped (no systemd bus)");
    assert.equal(
      unitCard(describeLocalSpaceView(makeLinuxStatus({ installed: true, active: false, enabled: true, available: true, state: "inactive" }, false), { platform: "linux", tr: trEn })),
      "Inactive (systemd)",
    );
    assert.equal(
      unitCard(describeLocalSpaceView(makeLinuxStatus({ installed: false, active: false, enabled: false, available: true, state: "not-installed" }, false), { platform: "linux", tr: trEn })),
      "Not installed",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SpaceStorage pins accounts per space, buildBarSnapshot groups quotas without secrets, and Omarchy plugin Model.js parses state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cora-pins-test-"));
  try {
    const store = new SpaceStorage({ dir });
    store.saveConnection({ server: "https://notseb.usecora.space", spaceName: "notseb", userName: "Seb", deviceId: "dev1" }, "cora_app_super_secret_token", { name: "__Host-cora_session", value: "v3.secret.cookie" });
    assert.deepEqual(store.pinnedFor("https://notseb.usecora.space"), []);
    store.togglePinned("https://notseb.usecora.space", "acc-claude");
    assert.deepEqual(store.pinnedFor("https://notseb.usecora.space"), ["acc-claude"]);
    store.togglePinned("https://notseb.usecora.space", "acc-codex");
    assert.deepEqual(store.pinnedFor("https://notseb.usecora.space"), ["acc-claude", "acc-codex"]);
    store.togglePinned("https://notseb.usecora.space", "acc-claude");
    assert.deepEqual(store.pinnedFor("https://notseb.usecora.space"), ["acc-codex"]);

    const sampleSpace = {
      connection: { server: "https://notseb.usecora.space", spaceName: "notseb" },
      connected: true,
      revoked: false,
      error: "",
      snapshot: {
        space: { name: "notseb" },
        agents: [{ id: "ag1", name: "Radix", state: "working", enabled: true, color: "#f2a93b", live: [{ lastStep: { text: "Checking bar" } }] }],
        choices: [],
        plans: { open: [{ id: "p1", name: "Omarchy bar", items: ["a"], done: 0 }], history: [], next: null },
        accounts: [
          {
            id: "acc-claude",
            provider: "claude",
            label: "Claude Max",
            email: "seb@example.com",
            plan: "max",
            status: "ready",
            usage: {
              state: "ready",
              windows: [
                { id: "five_hour", kind: "session", label: "5-hour", group: "", usedPercent: 34, leftPercent: 66, resetsAt: new Date(Date.now() + 7200000).toISOString(), minutes: 300 },
                { id: "seven_day", kind: "weekly", label: "7-day", group: "", usedPercent: 84, leftPercent: 16, resetsAt: new Date(Date.now() + 86400000).toISOString(), minutes: 10080 },
              ],
              balances: [],
            },
          },
          {
            id: "acc-codex",
            provider: "codex",
            label: "Codex Pro",
            email: "seb@example.com",
            plan: "pro",
            status: "ready",
            usage: {
              state: "ready",
              windows: [
                { id: "five_hour", kind: "session", label: "5-hour", group: "", usedPercent: 95, leftPercent: 5, resetsAt: new Date(Date.now() + 1800000).toISOString(), minutes: 300 },
              ],
              balances: [],
            },
          },
        ],
      },
    };

    // Unpinned default: shows ONLY Cora mark (no unrequested quotas in bar, matching macOS)
    const emptyPinSnap = buildBarSnapshot({ spaces: [sampleSpace], pinsByServer: {}, appVersion: "0.4.1", pid: 42, appCommand: "/home/u/.local/bin/cora", running: true });
    assert.equal(emptyPinSnap.workingCount, 1);
    assert.equal(emptyPinSnap.activePlans, 1);
    assert.equal(emptyPinSnap.barGroups.length, 0);
    assert.equal(emptyPinSnap.spaces[0].quotas.length, 2);

    // Explicitly pinned accounts appear in barGroups grouped by provider
    const bothSnap = buildBarSnapshot({
      spaces: [sampleSpace],
      pinsByServer: { "https://notseb.usecora.space": ["acc-claude", "acc-codex"] },
      appVersion: "0.4.1",
      pid: 42,
      appCommand: "/home/u/.local/bin/cora",
      running: true,
    });
    assert.equal(bothSnap.barGroups.length, 2);
    assert.equal(bothSnap.barGroups[0].provider, "claude");
    assert.equal(bothSnap.barGroups[0].items[0].lines.length, 2);
    assert.equal(bothSnap.barGroups[0].items[0].lines[0].tag, "5h");
    assert.equal(bothSnap.barGroups[0].items[0].lines[0].value, "66%");
    assert.equal(bothSnap.barGroups[0].items[0].lines[1].tag, "7d");
    assert.equal(bothSnap.barGroups[0].items[0].lines[1].value, "16%");
    assert.equal(bothSnap.barGroups[1].items[0].level, "critical");

    // Pinned filter: shows only pinned account
    const pinnedSnap = buildBarSnapshot({ spaces: [sampleSpace], pinsByServer: store.allPins(), appVersion: "0.4.1", pid: 42, running: true });
    assert.equal(pinnedSnap.barGroups.length, 1);
    assert.equal(pinnedSnap.barGroups[0].provider, "codex");

    // Must never leak tokens or cookies
    const rawJson = JSON.stringify(bothSnap);
    assert.ok(!rawJson.includes("cora_app_super_secret_token"));
    assert.ok(!rawJson.includes("v3.secret.cookie"));

    // Atomic bar-state write + Model.js contract verification
    const stateFile = join(dir, "runtime", "cora", "bar-state.json");
    writeBarState(bothSnap, { path: stateFile });
    assert.equal(existsSync(stateFile), true);

    const modelSrc = readFileSync(join(__dirname, "..", "omarchy-plugin", OMARCHY_PLUGIN_ID, "Model.js"), "utf8").replace(/^\.pragma library\s*/m, "");
    const modelApi = new Function(`${modelSrc}; return { parseState, visibleBarGroups, worstLevel, formatReset, formatAgo, summaryTooltip, iconForProvider };`)();
    const parsed = modelApi.parseState(readFileSync(stateFile, "utf8"));
    assert.equal(parsed.running, true);
    assert.equal(parsed.barGroups.length, 2);
    assert.equal(modelApi.worstLevel(parsed), "critical");
    assert.equal(modelApi.iconForProvider("claude"), "icons/claude.svg");
    assert.match(modelApi.summaryTooltip(parsed), /notseb/);
    assert.equal(modelApi.parseState("{broken").running, false);

    // Manifest schema sanity
    const manifest = JSON.parse(readFileSync(join(__dirname, "..", "omarchy-plugin", OMARCHY_PLUGIN_ID, "manifest.json"), "utf8"));
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.id, OMARCHY_PLUGIN_ID);
    assert.deepEqual(manifest.kinds, ["bar-widget"]);
    assert.equal(manifest.entryPoints.barWidget, "Panel.qml");
    assert.equal(manifest.barWidget.defaultSection, "tray");

    store.removeConnection("https://notseb.usecora.space");
    assert.deepEqual(store.pinnedFor("https://notseb.usecora.space"), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("syncOmarchyPlugin installs bundled cora.bar in tray drawer by default and preserves user placement/removal", async () => {
  const src = resolveBundledOmarchyPluginDir({ rootDir: join(__dirname, "..") });
  assert.ok(src && existsSync(join(src, "Panel.qml")), "bundled cora.bar plugin must exist");

  // 1. Fresh install: enables in collapsible tray drawer (--section tray), then idempotent on second run even if removed
  const dir = mkdtempSync(join(tmpdir(), "cora-omarchy-sync-"));
  try {
    const omarchyDir = join(dir, ".config", "omarchy");
    mkdirSync(join(omarchyDir, "plugins"), { recursive: true });
    writeFileSync(join(omarchyDir, "shell.json"), JSON.stringify({
      bar: { layout: { left: [{ id: "omarchy.workspaces" }], right: [{ id: "omarchy.tray" }], tray: [] } },
    }, null, 2));

    const calls = [];
    const fakeExec = async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { stdout: "", stderr: "" };
    };
    const stateDir = join(dir, "cora-state");
    const env = { XDG_CONFIG_HOME: join(dir, ".config"), XDG_RUNTIME_DIR: dir };
    assert.equal(barStatePath({ env, homeDir: dir }), join(dir, "cora", "bar-state.json"));

    const r1 = await syncOmarchyPlugin({ homeDir: dir, env, stateDir, sourceDir: src, appVersion: "0.4.1", exec: fakeExec });
    assert.equal(r1.installed, true);
    assert.equal(r1.changed, true);
    assert.equal(r1.enabledNow, true);
    assert.equal(existsSync(join(omarchyDir, "plugins", OMARCHY_PLUGIN_ID, "Panel.qml")), true);
    assert.deepEqual(calls, [
      ["omarchy-shell", "shell", "rescanPlugins"],
      ["omarchy", "plugin", "enable", OMARCHY_PLUGIN_ID, "--section", "tray"],
    ]);

    // Second sync (even if user removed cora.bar from shell.json): idempotent, no re-enable
    calls.length = 0;
    const r2 = await syncOmarchyPlugin({ homeDir: dir, env, stateDir, sourceDir: src, appVersion: "0.4.1", exec: fakeExec });
    assert.equal(r2.installed, true);
    assert.equal(r2.changed, false);
    assert.equal(r2.enabledNow, false);
    assert.equal(calls.length, 0, "must not rescan or re-enable when unchanged and already enabled once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // 2. Already present in tray or right without marker: respects existing placement and records enabledOnce
  for (const layout of [
    { tray: [{ id: OMARCHY_PLUGIN_ID }], right: [{ id: "omarchy.tray" }] },
    { tray: [], right: [OMARCHY_PLUGIN_ID, { id: "omarchy.tray" }] },
  ]) {
    const existingDir = mkdtempSync(join(tmpdir(), "cora-omarchy-existing-"));
    try {
      const omarchyDir = join(existingDir, ".config", "omarchy");
      mkdirSync(join(omarchyDir, "plugins"), { recursive: true });
      writeFileSync(join(omarchyDir, "shell.json"), JSON.stringify({ bar: { layout } }, null, 2));

      const calls = [];
      const fakeExec = async (cmd, args) => {
        calls.push([cmd, ...args]);
        return { stdout: "", stderr: "" };
      };
      const stateDir = join(existingDir, "cora-state");
      const env = { XDG_CONFIG_HOME: join(existingDir, ".config"), XDG_RUNTIME_DIR: existingDir };

      const r1 = await syncOmarchyPlugin({ homeDir: existingDir, env, stateDir, sourceDir: src, appVersion: "0.4.1", exec: fakeExec });
      assert.equal(r1.alreadyPresent, true);
      assert.equal(r1.enabledNow, false);
      assert.deepEqual(calls, [["omarchy-shell", "shell", "rescanPlugins"]]);

      calls.length = 0;
      const r2 = await syncOmarchyPlugin({ homeDir: existingDir, env, stateDir, sourceDir: src, appVersion: "0.4.1", exec: fakeExec });
      assert.equal(r2.changed, false);
      assert.equal(r2.enabledNow, false);
      assert.equal(calls.length, 0);
    } finally {
      rmSync(existingDir, { recursive: true, force: true });
    }
  }

  // 3. Fallback to plain enable if --section tray is rejected
  const fbDir = mkdtempSync(join(tmpdir(), "cora-omarchy-fallback-"));
  try {
    const omarchyDir = join(fbDir, ".config", "omarchy");
    mkdirSync(join(omarchyDir, "plugins"), { recursive: true });
    writeFileSync(join(omarchyDir, "shell.json"), JSON.stringify({ bar: { layout: { right: [] } } }, null, 2));

    const calls = [];
    const fakeExec = async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args.includes("--section")) throw new Error("unsupported section");
      return { stdout: "", stderr: "" };
    };
    const stateDir = join(fbDir, "cora-state");
    const env = { XDG_CONFIG_HOME: join(fbDir, ".config"), XDG_RUNTIME_DIR: fbDir };

    const r = await syncOmarchyPlugin({ homeDir: fbDir, env, stateDir, sourceDir: src, appVersion: "0.4.1", exec: fakeExec });
    assert.equal(r.enabledNow, true);
    assert.deepEqual(calls, [
      ["omarchy-shell", "shell", "rescanPlugins"],
      ["omarchy", "plugin", "enable", OMARCHY_PLUGIN_ID, "--section", "tray"],
      ["omarchy", "plugin", "enable", OMARCHY_PLUGIN_ID],
    ]);
  } finally {
    rmSync(fbDir, { recursive: true, force: true });
  }
});


test("Linux local space auto-restarts running server when bundled version upgrades and stays idempotent once aligned", async () => {
  const work = mkdtempSync(join(tmpdir(), "cora-local-upgrade-"));
  try {
    const localRoot = join(work, "local");
    const xdgConfig = join(work, "xdg-config");
    const bundledServer = join(work, "opt-cora", "resources", "server");
    mkdirSync(join(bundledServer, "src"), { recursive: true });
    writeFileSync(join(bundledServer, "src", "main.js"), "// cora 0.21.3\n");
    writeFileSync(join(bundledServer, "package.json"), JSON.stringify({ name: "cora", version: "0.21.3" }));
    writeFileSync(join(bundledServer, ".cora-bundled-version.json"), JSON.stringify({ commit: "ae25131" }));

    const unitDir = join(xdgConfig, "systemd", "user");
    mkdirSync(unitDir, { recursive: true });
    const unitFile = join(unitDir, SYSTEMD_SERVICE);
    writeFileSync(unitFile, "[Service]\nExecStart=/usr/bin/node /old/cora/src/main.js\n", "utf8");

    let runningVersion = "0.17.0";
    let runningCommit = "1111111";
    const calls = [];
    const fakeExec = async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === "systemctl" && args[1] === "is-active") return { stdout: "active\n", stderr: "" };
      if (cmd === "systemctl" && args[1] === "is-enabled") return { stdout: "enabled\n", stderr: "" };
      if (cmd === "systemctl" && args[1] === "restart") {
        runningVersion = "0.21.3";
        runningCommit = "ae25131";
        return { stdout: "", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    };
    const fakeFetch = async (url) => {
      assert.ok(String(url).endsWith("/healthz"));
      return {
        ok: true,
        headers: new Headers({
          "x-cora-release-version": runningVersion,
          "x-cora-release-commit": runningCommit,
        }),
        text: async () => "ok",
      };
    };

    const mgr = new LocalSpaceManager({
      root: localRoot,
      platform: "linux",
      serverSrc: bundledServer,
      nodeBin: "/usr/bin/node",
      exec: fakeExec,
      fetchImpl: fakeFetch,
      env: { XDG_CONFIG_HOME: xdgConfig, USER: "tester" },
    });
    const initial = ensureSpaceEnv({}, { homeDir: mgr.homeDir, port: 4370, brainPort: 5442 }).env;
    mgr.writeEnv(initial);

    // 1. Version mismatch (0.17.0 running vs 0.21.3 bundled) triggers unit rewrite + systemd restart
    const res1 = await mgr.completeOlderSpace({ startBrain: false });
    assert.equal(res1.restarted, true);
    assert.equal(res1.restartVia, "systemd");
    assert.equal(res1.previousVersion, "0.17.0");
    assert.equal(res1.serverVersion, "0.21.3");
    assert.equal(res1.added.length, 0);
    assert.equal(mgr.readEnv().CORA_ADMIN_PASSWORD, initial.CORA_ADMIN_PASSWORD);
    assert.ok(readFileSync(unitFile, "utf8").includes(join(bundledServer, "src", "main.js")));
    assert.ok(calls.some((c) => c[0] === "systemctl" && c[2] === "daemon-reload"));
    assert.ok(calls.some((c) => c[0] === "systemctl" && c[2] === "restart" && c[3] === SYSTEMD_SERVICE));

    // 2. Second launch with matching 0.21.3 + aligned unit is a no-op
    calls.length = 0;
    const res2 = await mgr.completeOlderSpace({ startBrain: false });
    assert.equal(res2.restarted, false);
    assert.equal(res2.serverVersion, "0.21.3");
    assert.equal(calls.some((c) => c[0] === "systemctl" && c[2] === "restart"), false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("AppImage ephemeral mount syncs bundled Cora server into persistent local root and updates on version change", () => {
  const work = mkdtempSync(join(tmpdir(), "cora-appimage-sync-"));
  try {
    const localRoot = join(work, "local");
    const appDir = join(work, "mount-appdir");
    const ephemeralServer = join(appDir, "resources", "server");
    mkdirSync(join(ephemeralServer, "src"), { recursive: true });
    writeFileSync(join(ephemeralServer, "src", "main.js"), "// v0.17.0\n");
    writeFileSync(join(ephemeralServer, "package.json"), JSON.stringify({ name: "cora", version: "0.17.0" }));
    writeFileSync(join(ephemeralServer, ".cora-bundled-version.json"), JSON.stringify({ commit: "1111111" }));

    assert.equal(isEphemeralAppImageServerDir("/tmp/.mount_Cora123/resources/server", {}), true);
    assert.equal(isEphemeralAppImageServerDir(ephemeralServer, { APPIMAGE: "/home/u/Cora.AppImage", APPDIR: appDir }), true);
    assert.equal(isEphemeralAppImageServerDir("/opt/Cora/resources/server", {}), false);

    const mgr = new LocalSpaceManager({
      root: localRoot,
      platform: "linux",
      serverSrc: ephemeralServer,
      env: { APPIMAGE: "/home/u/Cora.AppImage", APPDIR: appDir },
    });

    const s1 = mgr.preparePersistentServerDir(ephemeralServer);
    assert.equal(s1.synced, true);
    assert.equal(s1.dir, join(localRoot, "server"));
    assert.equal(readBundledServerInfo(s1.dir).version, "0.17.0");

    // Re-running with same version skips re-copy
    const s2 = mgr.preparePersistentServerDir(ephemeralServer);
    assert.equal(s2.synced, false);
    assert.equal(s2.dir, join(localRoot, "server"));

    // Updating bundled server to 0.21.3 syncs the new version cleanly
    writeFileSync(join(ephemeralServer, "src", "main.js"), "// v0.21.3\n");
    writeFileSync(join(ephemeralServer, "package.json"), JSON.stringify({ name: "cora", version: "0.21.3" }));
    writeFileSync(join(ephemeralServer, ".cora-bundled-version.json"), JSON.stringify({ commit: "ae25131" }));
    const s3 = mgr.preparePersistentServerDir(ephemeralServer);
    assert.equal(s3.synced, true);
    assert.equal(readBundledServerInfo(s3.dir).version, "0.21.3");
    assert.ok(readFileSync(join(s3.dir, "src", "main.js"), "utf8").includes("0.21.3"));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("Linux extracted AppImage self-update (FUSE-less): detects dir, extracts, swaps atomically, syncs desktop/icons, and waits for PID exit", async () => {
  const work = mkdtempSync(join(tmpdir(), "cora-extracted-update-"));
  try {
    const fakeHome = join(work, "home");
    const shareDir = join(fakeHome, ".local", "share");
    const installDir = join(shareDir, "cora-app");
    const binDir = join(fakeHome, ".local", "bin");
    const appsDir = join(shareDir, "applications");
    const iconDir = join(shareDir, "icons", "hicolor", "1024x1024", "apps");
    mkdirSync(join(installDir, "resources"), { recursive: true });
    mkdirSync(binDir, { recursive: true });
    mkdirSync(appsDir, { recursive: true });
    mkdirSync(iconDir, { recursive: true });

    writeFileSync(join(installDir, "AppRun"), "#!/bin/sh\n");
    writeFileSync(join(installDir, "cora"), "OLD_BINARY");
    writeFileSync(join(installDir, "resources", "app.asar"), "OLD_ASAR");
    writeFileSync(join(appsDir, "cora.desktop"), "[Desktop Entry]\nName=Cora\nX-Cora-Version=0.4.0\n");
    writeFileSync(join(iconDir, "cora.png"), "OLD_ICON");
    const launcherPath = join(binDir, "cora");
    writeFileSync(launcherPath, "#!/bin/sh\nexit 0\n");
    chmodSync(launcherPath, 0o755);

    const execPath = join(installDir, "cora");
    assert.equal(detectExtractedAppDir({ env: {}, execPath }), installDir);
    assert.equal(detectLinuxInstallKind({ env: {}, execPath }), "extracted-appimage");
    assert.equal(detectExtractedAppDir({ env: { APPIMAGE: "/tmp/Cora.AppImage" }, execPath }), "");
    assert.equal(detectLinuxInstallKind({ env: { APPIMAGE: "/tmp/Cora.AppImage" }, execPath }), "appimage");
    assert.equal(detectLinuxInstallKind({ env: {}, execPath: "/opt/Cora/cora" }), "deb");

    // Fake AppImage script implementing --appimage-extract
    const fakeAppImage = join(work, "Cora-linux-x64.AppImage");
    writeFileSync(
      fakeAppImage,
      [
        "#!/bin/sh",
        "set -e",
        "if [ \"$1\" != \"--appimage-extract\" ]; then exit 2; fi",
        "mkdir -p squashfs-root/resources squashfs-root/usr/share/icons/hicolor/1024x1024/apps",
        "printf %s NEW_BINARY > squashfs-root/cora",
        "chmod 755 squashfs-root/cora",
        "printf %s NEW_ASAR > squashfs-root/resources/app.asar",
        "printf %s NEW_ICON > squashfs-root/usr/share/icons/hicolor/1024x1024/apps/cora.png",
      ].join("\n") + "\n",
    );
    chmodSync(fakeAppImage, 0o755);

    const crossExec = process.platform === "linux" ? undefined : async (_file, args, opts) => {
      assert.deepEqual(args, ["--appimage-extract"]);
      const sq = join(opts.cwd, "squashfs-root");
      mkdirSync(join(sq, "resources"), { recursive: true });
      mkdirSync(join(sq, "usr", "share", "icons", "hicolor", "1024x1024", "apps"), { recursive: true });
      writeFileSync(join(sq, "cora"), "NEW_BINARY");
      writeFileSync(join(sq, "resources", "app.asar"), "NEW_ASAR");
      writeFileSync(join(sq, "usr", "share", "icons", "hicolor", "1024x1024", "apps", "cora.png"), "NEW_ICON");
      return { stdout: "", stderr: "" };
    };

    // 1. Dry-run swaps atomically and syncs desktop/icons immediately
    const dryRes = await installVerifiedUpdateAsync({
      filePath: fakeAppImage,
      platform: "linux",
      env: {},
      execPath,
      version: "0.5.5",
      homeDir: fakeHome,
      ...(crossExec ? { execFileImpl: crossExec } : {}),
      dryRun: true,
    });
    assert.equal(dryRes.installed, true);
    assert.equal(dryRes.mode, "extracted-appimage-replace");
    assert.equal(dryRes.targetPath, installDir);
    assert.equal(dryRes.relaunchCommand, launcherPath);
    assert.equal(dryRes.shouldQuit, false);
    assert.equal(readFileSync(join(installDir, "cora"), "utf8"), "NEW_BINARY");
    assert.equal(readFileSync(join(installDir, "resources", "app.asar"), "utf8"), "NEW_ASAR");
    assert.equal(readFileSync(join(iconDir, "cora.png"), "utf8"), "NEW_ICON");
    assert.match(readFileSync(join(appsDir, "cora.desktop"), "utf8"), /X-Cora-Version=0\.5\.5/);

    // 2. Live relaunch spawns detached shell helper waiting on old PID with sanitized env
    const spawned = [];
    const liveRes = await installVerifiedUpdateAsync({
      filePath: fakeAppImage,
      platform: "linux",
      env: { APPDIR: "/tmp/.mount_stale", OWD: "/tmp", CORA_MODE: "connect", PATH: process.env.PATH },
      execPath,
      pid: 987654,
      version: "0.5.6",
      homeDir: fakeHome,
      ...(crossExec ? { execFileImpl: crossExec } : {}),
      dryRun: false,
      spawnImpl: (cmd, args, opts) => {
        spawned.push({ cmd, args, opts });
        return { unref() {} };
      },
    });
    assert.equal(liveRes.installed, true);
    assert.equal(liveRes.mode, "extracted-appimage-replace");
    assert.equal(liveRes.shouldQuit, true);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].cmd, "/bin/sh");
    assert.equal(spawned[0].args[3], "987654");
    assert.equal(spawned[0].args[4], launcherPath);
    assert.equal(spawned[0].args[6], installDir);
    assert.equal(spawned[0].opts.env.APPDIR, undefined);
    assert.equal(spawned[0].opts.env.OWD, undefined);
    assert.equal(spawned[0].opts.env.CORA_MODE, undefined);

    // 3. Real execution of LINUX_RELAUNCH_SCRIPT waits until old PID exits before swapping and relaunching
    if (process.platform === "linux") {
    const swapFrom = join(work, "swap-from");
    const swapTo = join(work, "swap-to");
    const backupDir = join(work, "swap-backup");
    const cleanupDir = join(work, "swap-stage");
    const cleanupFile = join(work, "downloaded.AppImage");
    const relaunchProof = join(work, "relaunch-proof.txt");
    const relaunchScript = join(work, "relaunch.sh");
    mkdirSync(swapFrom, { recursive: true });
    mkdirSync(swapTo, { recursive: true });
    mkdirSync(cleanupDir, { recursive: true });
    writeFileSync(join(swapFrom, "ver.txt"), "0.5.6");
    writeFileSync(join(swapTo, "ver.txt"), "0.4.0");
    writeFileSync(cleanupFile, "archive");
    writeFileSync(relaunchScript, `#!/bin/sh\nprintf "%s" "$(cat "${swapTo}/ver.txt")" > "${relaunchProof}"\n`);
    chmodSync(relaunchScript, 0o755);

    const oldProc = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 250)"], { stdio: "ignore" });
    const helper = spawn(
      "/bin/sh",
      ["-c", LINUX_RELAUNCH_SCRIPT, "_", String(oldProc.pid), relaunchScript, swapFrom, swapTo, backupDir, cleanupDir, cleanupFile],
      { stdio: "ignore" },
    );
    await new Promise((resolve) => helper.once("exit", resolve));
    for (let i = 0; i < 30 && !existsSync(relaunchProof); i += 1) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(readFileSync(join(swapTo, "ver.txt"), "utf8"), "0.5.6");
    assert.equal(readFileSync(relaunchProof, "utf8"), "0.5.6");
    assert.equal(existsSync(backupDir), false);
    assert.equal(existsSync(cleanupDir), false);
    assert.equal(existsSync(cleanupFile), false);

    }

    // 4. FUSE APPIMAGE mode also waits on old PID instead of racing SingleInstanceLock
    const appImageTarget = join(work, "Installed.AppImage");
    writeFileSync(appImageTarget, "old-appimage");
    const appImgSpawns = [];
    const appImgRes = installVerifiedUpdate({
      filePath: fakeAppImage,
      platform: "linux",
      env: { APPIMAGE: appImageTarget, APPDIR: "/tmp/.mount_old" },
      pid: 555123,
      dryRun: false,
      spawnImpl: (cmd, args, opts) => {
        appImgSpawns.push({ cmd, args, opts });
        return { unref() {} };
      },
    });
    assert.equal(appImgRes.mode, "appimage-replace");
    assert.equal(appImgRes.shouldQuit, true);
    assert.equal(appImgSpawns.length, 1);
    assert.equal(appImgSpawns[0].cmd, "/bin/sh");
    assert.equal(appImgSpawns[0].args[3], "555123");
    assert.equal(appImgSpawns[0].args[4], appImageTarget);
    assert.equal(appImgSpawns[0].opts.env.APPIMAGE, undefined);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("buildBarSnapshot and Omarchy Model.js expose update metadata cleanly", () => {
  const snap = buildBarSnapshot({
    spaces: [],
    appVersion: "0.4.0",
    pid: 123,
    appCommand: "/home/u/.local/bin/cora",
    running: true,
    update: {
      status: "update-available",
      stage: "downloading",
      percent: 42,
      dismissed: false,
      release: { version: "0.5.5" },
      error: "",
    },
  });
  assert.deepEqual(snap.update, { available: true, version: "0.5.5", stage: "downloading", percent: 42, error: "" });

  const dismissedSnap = buildBarSnapshot({
    spaces: [],
    appVersion: "0.4.0",
    running: true,
    update: { status: "update-available", dismissed: true, release: { version: "0.5.5" } },
  });
  assert.equal(dismissedSnap.update, null);

  // Verify Omarchy QML Model.js parses update object
  const modelSrc = readFileSync(join(__dirname, "..", "omarchy-plugin", "cora.bar", "Model.js"), "utf8").replace(/^\.pragma library\s*/m, "");
  const sandbox = {};
  vm.runInNewContext(modelSrc, sandbox);
  const parsed = sandbox.parseState(JSON.stringify(snap));
  assert.equal(parsed.update.available, true);
  assert.equal(parsed.update.version, "0.5.5");
  assert.equal(parsed.update.stage, "downloading");
  assert.equal(parsed.update.percent, 42);
});

test("describeLocalSpaceView transitions from create -> wizard (hiding create button) -> manage", () => {
  const trEn = (key, vars) => t(key, vars, "en");
  const baseStatus = {
    exists: false,
    running: false,
    port: 4370,
    root: "/home/u/.cora/local",
    bundledServerDir: "/app/resources/server",
    serverVersion: "0.24.0",
    docker: { installed: true, ready: true, version: "28.0.1" },
    brain: { exists: false, running: false },
    box: { ready: false },
    unit: { installed: false, active: false, state: "inactive" },
    engines: [{ id: "claude", name: "claude", product: "Claude Code", provider: "claude", ready: true, path: "/usr/bin/claude" }],
  };

  const pre = describeLocalSpaceView(baseStatus, { platform: "linux", tr: trEn });
  assert.equal(pre.viewMode, "pre-create");
  assert.equal(pre.engines.length, 1);

  const runningWizard = describeLocalSpaceView(baseStatus, {
    platform: "linux",
    tr: trEn,
    wizard: { active: true, finished: false, failed: false, steps: { folder: { status: "done" }, server: { status: "running", activity: "Starting…" } } },
  });
  assert.equal(runningWizard.viewMode, "wizard");
  assert.equal(runningWizard.wizardActive, true);
  assert.equal(runningWizard.steps.length, 7);
  assert.equal(runningWizard.steps.find((s) => s.id === "folder")?.status, "done");
  assert.equal(runningWizard.steps.find((s) => s.id === "server")?.status, "running");

  const manage = describeLocalSpaceView({ ...baseStatus, exists: true, running: true, brain: { exists: true, running: true }, box: { ready: true }, unit: { installed: true, active: true, state: "active" } }, { platform: "linux", tr: trEn });
  assert.equal(manage.viewMode, "manage");
  assert.equal(manage.cards.find((c) => c.id === "local-status-value")?.value, "Running (127.0.0.1:4370)");
});

test("LocalSpaceManager signIn and pairApp authenticate and exchange pairing with panel session cookie", async () => {
  const work = mkdtempSync(join(tmpdir(), "cora-local-pair-"));
  let server = null;
  try {
    let seenLoginPassword = "";
    let seenChallenge = "";
    let seenVerifier = "";
    server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      const origin = `http://127.0.0.1:${server.address().port}`;
      if (req.url === "/api/login" && req.method === "POST") {
        seenLoginPassword = body.password;
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": "cora_session=v3.login.cookie; Path=/; HttpOnly; SameSite=Strict",
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === "/api/app/pairings" && req.method === "POST") {
        assert.equal(req.headers.cookie, "cora_session=v3.login.cookie");
        seenChallenge = body.panelChallenge;
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          link: `cora://connect?server=${encodeURIComponent(origin)}&code=cora_pair_0123456789abcdef0123456789abcdef0123456789a&state=${encodeURIComponent(body.state)}`,
        }));
        return;
      }
      if (req.url === "/app/v1/session" && req.method === "POST") {
        seenVerifier = body.panelVerifier;
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": "cora_session=v3.paired.cookie; Path=/; HttpOnly; SameSite=Strict",
        });
        res.end(JSON.stringify({
          token: "cora_app_local_token_xyz",
          user: { id: "u_owner", name: "Owner", email: "" },
          device: { id: "dev_local", name: body.deviceName },
          space: { name: "Cora" },
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    const mgr = new LocalSpaceManager({ root: work, platform: "linux", env: { CORA_LOCAL_PORT: String(port) } });
    mgr.writeEnv({ PORT: String(port), CORA_ADMIN_PASSWORD: "secret-local-pass-42" });

    const res = await mgr.pairApp({ port, deviceName: "TestLinux", platform: "Linux" });
    assert.equal(seenLoginPassword, "secret-local-pass-42");
    assert.equal(seenChallenge.length, 43);
    assert.equal(panelChallenge(seenVerifier), seenChallenge);
    assert.equal(res.paired.token, "cora_app_local_token_xyz");
    assert.equal(res.sessionCookie?.value, "v3.paired.cookie");
  } finally {
    if (server) server.close();
    rmSync(work, { recursive: true, force: true });
  }
});


test("AutostartManager Linux XDG creates, reads, respects GNOME disabled flag, reconciles, and cleans up", () => {
  const work = mkdtempSync(join(tmpdir(), "cora-autostart-xdg-"));
  try {
    const env = { XDG_CONFIG_HOME: join(work, "config") };
    let currentCmd = "/home/user/My Apps/Cora-linux-x86_64.AppImage";
    const mgr = new AutostartManager({
      platform: "linux",
      homeDir: work,
      env,
      resolveCommand: () => currentCmd,
    });

    const initial = mgr.getStatus();
    assert.equal(initial.supported, true);
    assert.equal(initial.enabled, false);
    assert.equal(initial.method, "xdg-autostart");

    const on = mgr.setEnabled(true);
    assert.equal(on.enabled, true);
    assert.equal(on.status, "enabled");
    const desktopFile = xdgAutostartFile({ homeDir: work, env });
    assert.equal(existsSync(desktopFile), true);
    const content = readFileSync(desktopFile, "utf8");
    assert.match(content, /^Exec="\/home\/user\/My Apps\/Cora-linux-x86_64\.AppImage" --autostart$/m);
    assert.match(content, /^X-GNOME-Autostart-enabled=true$/m);
    assert.ok(!content.includes("NotShowIn=Hyprland;"));
    assert.equal(parseDesktopEntryEnabled(content), true);

    // Reconcile refreshes Exec= when binary path changes
    currentCmd = "/home/user/.local/bin/cora";
    const reconciled = mgr.reconcile();
    assert.equal(reconciled.enabled, true);
    assert.match(readFileSync(desktopFile, "utf8"), /^Exec=\/home\/user\/\.local\/bin\/cora --autostart$/m);

    // Respect external desktop disable flags (GNOME Tweaks / KDE Autostart)
    writeFileSync(desktopFile, content.replace("X-GNOME-Autostart-enabled=true", "X-GNOME-Autostart-enabled=false"));
    assert.equal(mgr.getStatus().enabled, false);
    writeFileSync(desktopFile, content + "Hidden=true\n");
    assert.equal(mgr.getStatus().enabled, false);

    // Disable removes file cleanly
    const off = mgr.setEnabled(false);
    assert.equal(off.enabled, false);
    assert.equal(existsSync(desktopFile), false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("AutostartManager Linux Hyprland/Omarchy manages ~/.config/hypr/autostart.conf without disturbing user lines", () => {
  const work = mkdtempSync(join(tmpdir(), "cora-autostart-hypr-"));
  try {
    const configHome = join(work, "config");
    const env = { XDG_CONFIG_HOME: configHome };
    const hyprFile = hyprlandAutostartFile({ homeDir: work, env });
    mkdirSync(dirname(hyprFile), { recursive: true });
    writeFileSync(hyprFile, "# User autostart\nexec-once = uwsm-app -- waybar\n");

    const mgr = new AutostartManager({
      platform: "linux",
      homeDir: work,
      env,
      resolveCommand: () => "/home/sebnotseb/.local/bin/cora",
    });

    const on = mgr.setEnabled(true);
    assert.equal(on.enabled, true);
    assert.equal(on.method, "xdg+hyprland");

    const desktopFile = xdgAutostartFile({ homeDir: work, env });
    assert.equal(existsSync(desktopFile), true);
    assert.match(readFileSync(desktopFile, "utf8"), /^NotShowIn=Hyprland;$/m);

    const hyprAfterOn = readFileSync(hyprFile, "utf8");
    assert.match(hyprAfterOn, /exec-once = uwsm-app -- waybar/);
    assert.match(hyprAfterOn, /^exec-once = \/home\/sebnotseb\/\.local\/bin\/cora --autostart # cora-autostart$/m);

    // Enabling twice never duplicates the managed line
    mgr.setEnabled(true);
    const matches = readFileSync(hyprFile, "utf8").match(/# cora-autostart/g) || [];
    assert.equal(matches.length, 1);

    // Disabling removes only Cora's managed line and desktop file
    const off = mgr.setEnabled(false);
    assert.equal(off.enabled, false);
    assert.equal(existsSync(desktopFile), false);
    const hyprAfterOff = readFileSync(hyprFile, "utf8");
    assert.match(hyprAfterOff, /exec-once = uwsm-app -- waybar/);
    assert.ok(!hyprAfterOff.includes("# cora-autostart"));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("AutostartManager Windows uses setLoginItemSettings/getLoginItemSettings and detects StartupApproved OS disable", () => {
  const calls = [];
  let state = { openAtLogin: false, executableWillLaunchAtLogin: false };
  const fakeApp = {
    getLoginItemSettings(opts) {
      calls.push(["get", opts]);
      return { ...state };
    },
    setLoginItemSettings(opts) {
      calls.push(["set", opts]);
      state = { openAtLogin: Boolean(opts.openAtLogin), executableWillLaunchAtLogin: Boolean(opts.openAtLogin) };
    },
  };

  const mgr = new AutostartManager({
    platform: "win32",
    resolveCommand: () => "C:\\Program Files\\Cora\\Cora.exe",
    loginItemArgs: ["C:\\Program Files\\Cora\\app", AUTOSTART_FLAG],
    windowsRegistryName: "Cora",
    electronApp: fakeApp,
  });

  assert.equal(mgr.getStatus().enabled, false);
  const on = mgr.setEnabled(true);
  assert.equal(on.enabled, true);
  assert.equal(on.method, "windows-login-item");
  const setCall = calls.find((c) => c[0] === "set")[1];
  assert.equal(setCall.enabled, true);
  assert.equal(setCall.openAtLogin, true);
  assert.deepEqual(setCall.args, ['"C:\\Program Files\\Cora\\app"', "--autostart"]);

  // Simulate user disabling Cora in Windows Task Manager -> Startup Apps
  state = { openAtLogin: true, executableWillLaunchAtLogin: false };
  const disabledByOs = mgr.getStatus();
  assert.equal(disabledByOs.enabled, false);
  assert.equal(disabledByOs.registered, true);
  assert.equal(disabledByOs.requiresApproval, true);
  assert.equal(disabledByOs.status, "disabled-by-os");

  const off = mgr.setEnabled(false);
  assert.equal(off.enabled, false);
  assert.equal(off.status, "disabled");
});

test("autostart escaping helpers and Omarchy bar-state snapshot", () => {
  assert.equal(escapeDesktopExecArg("/usr/bin/cora"), "/usr/bin/cora");
  assert.equal(escapeDesktopExecArg('/opt/My "Cora"/cora%1'), '"/opt/My \\"Cora\\"/cora%%1"');
  assert.equal(escapePosixShellArg("/home/u/.local/bin/cora"), "/home/u/.local/bin/cora");
  assert.equal(escapePosixShellArg("/home/u/My Apps/cora"), "'/home/u/My Apps/cora'");
  assert.equal(formatWindowsLoginArg("--autostart"), "--autostart");
  assert.equal(formatWindowsLoginArg("C:\\Program Files\\Cora"), '"C:\\Program Files\\Cora"');

  const snap = buildBarSnapshot({
    spaces: [],
    appVersion: "0.5.7",
    running: true,
    autostart: { supported: true, enabled: true, status: "enabled" },
  });
  assert.deepEqual(snap.autostart, { supported: true, enabled: true, status: "enabled" });

  const modelSrc = readFileSync(join(__dirname, "..", "omarchy-plugin", "cora.bar", "Model.js"), "utf8").replace(/^\.pragma library\s*/m, "");
  const sandbox = {};
  vm.runInNewContext(modelSrc, sandbox);
  const parsed = sandbox.parseState(JSON.stringify(snap));
  assert.equal(parsed.autostart.supported, true);
  assert.equal(parsed.autostart.enabled, true);
  assert.equal(parsed.autostart.status, "enabled");
});
