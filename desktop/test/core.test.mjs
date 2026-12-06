import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildHeatmap, decodeServerEvent, decodeSnapshot, formatTokens, quotaLevel } from "../src/core/models.mjs";
import { authorizeURL, isLoopback, newState, normalizeOrigin, panelChallenge, parseConnectLink, parseSessionCookie } from "../src/core/pairing.mjs";
import { SpaceStorage } from "../src/core/storage.mjs";
import http from "node:http";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { compareVersions, decodeRelease, detectLinuxInstallKind, downloadAndVerifyUpdate, installVerifiedUpdate, parseSha256Sums, parseVersion, selectChecksumsAsset, selectPlatformAsset, verifySha256 } from "../src/core/updates.mjs";
import { BRAIN_CONTAINER, BRAIN_DATABASE, BRAIN_USER, LocalSpaceManager, brainRunArgs, brainURL, checkSystemdUnitStatus, downloadVerifiedWslRootfs, ensureSpaceEnv, formatEnvFile, inspectDockerResources, parseBrainAccess, parseEnvFile, resolveBundledServerDir, systemdUnit, windowsPathToWslPath, wslBootstrapScript } from "../src/core/local-space.mjs";
import { normalizeBrowserAddress, plainJson, sanitizeAgentColor } from "../src/main/page-bridge.mjs";
import { describeLocalSpaceView } from "../src/core/local-space-view.mjs";
import { t } from "../src/core/i18n.mjs";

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
  assert.ok(url.includes(`panelChallenge=${challenge}`));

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

test("Windows LocalSpace view marks WSL2 provisioning as Preview in EN and IT without affecting Linux", () => {
  const trEn = (key, vars) => t(key, vars, "en");
  const trIt = (key, vars) => t(key, vars, "it");

  const makeWinStatus = (wsl) => ({
    platform: "win32",
    exists: false,
    root: "C:\\Users\\demo\\.cora-local",
    port: 4370,
    running: false,
    serverBundled: true,
    wsl,
    engines: { claude: null, codex: null },
  });

  // Loading state on Windows still carries preview badge and notice
  const loadingWinEn = describeLocalSpaceView(null, { platform: "win32", tr: trEn });
  assert.equal(loadingWinEn.previewBadge, "Preview");
  assert.match(loadingWinEn.previewNotice, /Hyper-V/);

  const loadingWinIt = describeLocalSpaceView(null, { platform: "win32", tr: trIt });
  assert.equal(loadingWinIt.previewBadge, "Anteprima");
  assert.match(loadingWinIt.previewNotice, /Hyper-V/);

  // Ready state with WSL2 detected (no cora-local yet): honest preview labels, never over-claiming readiness
  const wslReady = { ready: true, hasCoraDistro: false, nodeReady: false, dockerReady: false, isRoot: true };
  const readyEn = describeLocalSpaceView(makeWinStatus(wslReady), { platform: "win32", tr: trEn });
  assert.equal(readyEn.previewBadge, "Preview");
  assert.match(readyEn.previewNotice, /Hyper-V/);
  assert.equal(readyEn.primaryLabel, "Create local space (Preview)");
  const cardEn = (id) => readyEn.cards.find((c) => c.id === id)?.value || "";
  assert.equal(cardEn("local-wsl-status"), "WSL2 detected (Preview · imports cora-local)");
  assert.equal(cardEn("local-node-status"), "Installed during setup (Preview)");
  assert.equal(cardEn("local-brain-status"), "Installed in cora-local (Preview)");
  assert.doesNotMatch(JSON.stringify(readyEn), /WSL2 ready|Auto-installed on setup|Auto-installed in cora-local/);

  const readyIt = describeLocalSpaceView(makeWinStatus(wslReady), { platform: "win32", tr: trIt });
  assert.equal(readyIt.previewBadge, "Anteprima");
  assert.equal(readyIt.primaryLabel, "Crea spazio locale (Anteprima)");
  const cardIt = (id) => readyIt.cards.find((c) => c.id === id)?.value || "";
  assert.equal(cardIt("local-wsl-status"), "WSL2 rilevato (Anteprima · importa cora-local)");
  assert.equal(cardIt("local-node-status"), "Installato durante il setup (Anteprima)");
  assert.equal(cardIt("local-brain-status"), "Installato in cora-local (Anteprima)");
  assert.doesNotMatch(JSON.stringify(readyIt), /WSL2 pronto|Installato automaticamente al setup/);

  // Ready state with cora-local already present
  const coraReadyEn = describeLocalSpaceView(
    makeWinStatus({ ready: true, hasCoraDistro: true, nodeReady: true, nodeVersion: "v22.21.1", dockerReady: false, isRoot: true }),
    { platform: "win32", tr: trEn },
  );
  assert.equal(coraReadyEn.cards.find((c) => c.id === "local-wsl-status")?.value, "cora-local detected (Preview)");
  assert.equal(coraReadyEn.cards.find((c) => c.id === "local-node-status")?.value, "v22.21.1 ready");

  // Linux stays clean with no preview badge or notice
  const linuxView = describeLocalSpaceView(
    {
      platform: "linux",
      exists: false,
      root: "/home/demo/.cora-local",
      port: 4370,
      running: false,
      serverBundled: true,
      docker: { ready: true, version: "28.0.0" },
      brain: { exists: false, running: false },
      box: { ready: false, hash: "" },
      systemd: { installed: false, active: false, enabled: false, available: true, state: "not-installed" },
      engines: {},
    },
    { platform: "linux", tr: trEn },
  );
  assert.equal(linuxView.previewBadge, "");
  assert.equal(linuxView.previewNotice, "");
  assert.equal(linuxView.primaryLabel, "Create local space");
});
