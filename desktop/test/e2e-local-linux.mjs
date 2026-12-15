import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { _electron as electron } from "playwright";
import {
  BOX_IMAGE,
  BRAIN_CONTAINER,
  BRAIN_DATABASE,
  BRAIN_USER,
  LocalSpaceManager,
  checkDockerReady,
  computeBoxHash,
  firstFreePort,
  parseBrainAccess,
  SYSTEMD_SERVICE,
} from "../src/core/local-space.mjs";

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = resolve(__dirname, "..");

const coraCheckout = resolve(process.argv[2] || process.env.CORA_SERVER_SRC || "");
const outDir = resolve(process.argv[3] || join(DESKTOP_DIR, "dist", "local-e2e-shots"));
if (!coraCheckout) {
  console.error("Usage: node test/e2e-local-linux.mjs <cora-checkout> [shots-dir]");
  process.exit(1);
}

// Re-exec under xvfb-run automatically when headless without DISPLAY (e.g. CI job step)
if (process.platform === "linux" && !process.env.DISPLAY && !process.env.CORA_IN_XVFB) {
  execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1440x900x24", process.execPath, fileURLToPath(import.meta.url), coraCheckout, outDir], {
    stdio: "inherit",
    env: { ...process.env, CORA_IN_XVFB: "1" },
  });
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });
const root = mkdtempSync(join(tmpdir(), "cora-linux-local-e2e-"));
const xdgConfig = join(root, "xdg-config");
const profileDir = join(root, "electron-profile");
const localRoot = join(root, "local-space");
mkdirSync(xdgConfig, { recursive: true });
mkdirSync(profileDir, { recursive: true });

const port = await firstFreePort(14370, 50);
assert.ok(port, "found free port for local Cora server");
const brainPort = await firstFreePort(15442, 50);
assert.ok(brainPort, "found free port for cora-brain-db");

const mgr = new LocalSpaceManager({
  root: localRoot,
  platform: "linux",
  env: { ...process.env, XDG_CONFIG_HOME: xdgConfig, CORA_LOCAL_PORT: String(port), CORA_BRAIN_PORT: String(brainPort) },
});

let electronApp = null;
let electronApp2 = null;

try {
  const docker = await checkDockerReady();
  assert.equal(docker.ready, true, `Docker must be available on clean Linux runner: ${docker.error || ""}`);
  console.log(`[local-e2e] Docker ready: ${docker.version}`);

  // 1. Stage Cora server and package the Linux unpacked Electron bundle (identical contents to .deb/.AppImage)
  console.log("[local-e2e] Staging Cora server and packaging linux-unpacked app...");
  execFileSync(process.execPath, [join(DESKTOP_DIR, "scripts", "stage-server.mjs"), coraCheckout], {
    cwd: DESKTOP_DIR,
    stdio: "inherit",
  });
  execFileSync("npx", ["electron-builder", "--linux", "dir", "--publish", "never"], {
    cwd: DESKTOP_DIR,
    stdio: "inherit",
  });

  const packagedBin = join(DESKTOP_DIR, "dist", "linux-unpacked", "cora");
  const bundledServerDir = join(DESKTOP_DIR, "dist", "linux-unpacked", "resources", "server");
  const bundledMain = join(bundledServerDir, "src", "main.js");
  assert.equal(existsSync(packagedBin), true, `Packaged Linux binary exists at ${packagedBin}`);
  assert.equal(existsSync(bundledMain), true, `Bundled Cora server exists inside package at ${bundledMain}`);
  assert.equal(existsSync(join(bundledServerDir, "node_modules")), true, "Bundled Cora server includes node_modules");
  const expectedBoxHash = computeBoxHash(join(bundledServerDir, "box"));
  assert.ok(expectedBoxHash, "Bundled Cora server includes box/ directory with valid hash");
  console.log(`[local-e2e] Verified packaged app & bundled server (box hash ${expectedBoxHash}): ${bundledMain}`);

  // 2. Launch the PACKAGED app with NO CORA_SERVER_SRC in env — it must discover its own resources/server!
  const cleanEnv = { ...process.env };
  delete cleanEnv.CORA_SERVER_SRC;
  delete cleanEnv.CORA_SKIP_BOX_BUILD;
  delete cleanEnv.CORA_SKIP_BRAIN_DOCKER;
  cleanEnv.CORA_LOCAL_ROOT = localRoot;
  cleanEnv.CORA_LOCAL_PORT = String(port);
  cleanEnv.CORA_BRAIN_PORT = String(brainPort);
  cleanEnv.XDG_CONFIG_HOME = xdgConfig;
  cleanEnv.CORA_LOCALE = "en";
  cleanEnv.ELECTRON_DISABLE_SECURITY_WARNINGS = "1";

  // Wrap real docker once on PATH so the initial status() probe genuinely takes ~2.5s
  // with zero production hooks, letting E2E assert the real loading/unknown initial UI state.
  const realDockerBin = execFileSync("which", ["docker"], { encoding: "utf8" }).trim();
  const slowBinDir = join(root, "slow-bin");
  const slowOnceStamp = join(root, "slow-probe-once.stamp");
  mkdirSync(slowBinDir, { recursive: true });
  const dockerWrapper = join(slowBinDir, "docker");
  writeFileSync(
    dockerWrapper,
    `#!/bin/sh\nif [ ! -f "${slowOnceStamp}" ]; then\n  : > "${slowOnceStamp}"\n  sleep 2.5\nfi\nexec "${realDockerBin}" "$@"\n`,
    "utf8",
  );
  chmodSync(dockerWrapper, 0o755);

  electronApp = await electron.launch({
    executablePath: packagedBin,
    args: ["--no-sandbox", "--disable-gpu", "--data-dir", profileDir, "--locale", "en", "--mode", "local"],
    env: { ...cleanEnv, PATH: `${slowBinDir}:${cleanEnv.PATH || ""}` },
  });
  const win = await electronApp.firstWindow();

  // 2a. Explicitly assert the initial unknown/loading state BEFORE status() resolves
  await win.waitForSelector("#local-status-loading", { timeout: 15000 });
  assert.equal(await win.locator("[data-local-state=\"loading\"]").count(), 1, "Local view must start in loading state");
  assert.equal(await win.locator("#local-create-btn").count(), 0, "Create button must not render before status() resolves");
  const loadingText = await win.locator("body").innerText();
  assert.ok(loadingText.includes("Checking local environment"), `Expected loading copy before status(), got: ${loadingText}`);
  for (const forbidden of ["Configured", "Detached", "Not created", "Docker required", "Not installed", "Download on setup"]) {
    assert.ok(!loadingText.includes(forbidden), `Optimistic status "${forbidden}" leaked before status() resolved: ${loadingText}`);
  }
  await win.screenshot({ path: join(outDir, "local-space-loading.png") });
  console.log("[local-e2e] Verified initial loading/unknown UI state before status() resolved (0 optimistic labels)");

  // 2b. Once status() resolves, #local-create-btn mounts with real probed state immediately (no waitForFunction)
  await win.waitForSelector("#local-create-btn", { timeout: 20000 });
  assert.equal(await win.locator("[data-local-state=\"ready\"]").count(), 1, "Local view must transition to ready state");
  assert.equal(await win.locator("#local-status-loading").count(), 0, "Loading card must disappear once ready");
  const bodyBefore = await win.locator("body").innerText();
  assert.ok(bodyBefore.includes("Bundled"), `Packaged app must detect its bundled server immediately on ready, got: ${bodyBefore}`);
  assert.ok(bodyBefore.includes("Docker ") && !bodyBefore.includes("Docker required"), `Packaged app must report real Docker version immediately on ready, got: ${bodyBefore}`);
  assert.ok(!bodyBefore.includes("Checking local environment"), "Loading copy must be gone once ready");
  console.log("[local-e2e] Verified immediate ready transition with real bundled server & Docker status");

  // 3. Click "Create local space" in the real UI — Create button must disappear immediately and reveal the step-by-step wizard!
  console.log("[local-e2e] Clicking Create local space inside packaged app (including cora-brain-db + cora-box)...");
  await win.click("#local-create-btn");
  await win.waitForSelector("#local-wizard", { timeout: 10000 });
  assert.equal(await win.locator("#local-create-btn").count(), 0, "Create local space button must disappear once setup wizard starts");
  await win.screenshot({ path: join(outDir, "local-space-wizard.png") });
  console.log("[local-e2e] Verified step-by-step wizard mounted and Create button disappeared (local-space-wizard.png)");

  // Wait for wizard to finish and automatically open the authenticated Local Space Panel inside the app!
  await win.waitForFunction(
    () => {
      const err = document.getElementById("local-error-msg")?.textContent || "";
      if (err) throw new Error(`Local space UI error: ${err}`);
      const panelPill = document.querySelector('[data-mode="panel"].active');
      const switcher = document.getElementById("space-switcher-btn")?.textContent || "";
      return Boolean(panelPill && switcher.includes("This computer"));
    },
    null,
    { timeout: 600000 },
  );
  // Verify embedded WebContentsView for the Local Space is authenticated inside the app
  const localPanelCheck = await electronApp.evaluate(async ({ webContents }, expectedPort) => {
    const prefix = `http://127.0.0.1:${expectedPort}`;
    let panelWc = null;
    for (let i = 0; i < 40; i += 1) {
      panelWc = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith(prefix));
      if (panelWc && !panelWc.isLoading()) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!panelWc) return { found: false };
    const cookies = await panelWc.session.cookies.get({ name: "cora_session" });
    const apiStateStatus = await panelWc.executeJavaScript(`fetch("/api/state", { headers: { "X-Cora": "1" }, credentials: "same-origin" }).then((r) => r.status)`);
    return { found: true, url: panelWc.getURL(), cookieCount: cookies.length, apiStateStatus };
  }, port);
  assert.equal(localPanelCheck.found, true, "Local space panel WebContentsView must load inside the app");
  assert.equal(localPanelCheck.cookieCount, 1, "Local space panel WebContentsView must have cora_session cookie");
  assert.equal(localPanelCheck.apiStateStatus, 200, `Local space panel must be authenticated (/api/state 200), got ${localPanelCheck.apiStateStatus}`);
  await win.screenshot({ path: join(outDir, "local-space-panel.png") });
  console.log(`[local-e2e] Local Space auto-connected and opened authenticated inside the app panel (127.0.0.1:${port})`);

  // Open top-left Space Switcher and verify This computer appears there, then open Manage local space
  await win.click("#space-switcher-btn");
  await win.waitForSelector("#space-menu", { timeout: 5000 });
  const menuText = await win.locator("#space-menu").innerText();
  assert.ok(menuText.includes("This computer"), `Space switcher must list This computer, got: ${menuText}`);
  await win.screenshot({ path: join(outDir, "local-space-switcher.png") });
  await win.click('#space-menu [data-space-action="manage-local"]');
  await win.waitForFunction(
    (expectedPort) => (document.getElementById("local-status-value")?.textContent || "").includes(`Running (127.0.0.1:${expectedPort})`),
    port,
    { timeout: 15000 },
  );
  await win.screenshot({ path: join(outDir, "local-space-running.png") });
  console.log(`[local-e2e] Local Space management view verified (Running 127.0.0.1:${port})`);

  // 3b. Verify accurate UI reporting for systemd vs detached, Brain DB, and Agent Box
  const serviceText = (await win.locator("#local-unit-status").innerText()).trim();
  assert.ok(
    serviceText === "Active (systemd)" || serviceText === "Running (detached)",
    `Service status must honestly report active systemd or detached mode, got: ${serviceText}`,
  );
  assert.equal((await win.locator("#local-brain-status").innerText()).trim(), "Running", "UI must show Brain DB Running");
  assert.equal((await win.locator("#local-box-status").innerText()).trim(), "Ready", "UI must show Agent Box Ready");
  console.log(`[local-e2e] UI status verified: service=${serviceText}, brain=Running, box=Ready`);

  // 3c. Verify Docker cora-brain-db container is running & accepts pg_isready, and cora-box:latest matches expected hash
  const brainRunning = (await execFileAsync("docker", ["inspect", "-f", "{{.State.Running}}", BRAIN_CONTAINER])).stdout.trim();
  assert.equal(brainRunning, "true", "cora-brain-db container must be running");
  await execFileAsync("docker", ["exec", BRAIN_CONTAINER, "pg_isready", "-U", BRAIN_USER, "-d", BRAIN_DATABASE]);
  const actualBoxHash = (await execFileAsync("docker", ["image", "inspect", "-f", '{{index .Config.Labels "cora.box"}}', BOX_IMAGE])).stdout.trim();
  assert.equal(actualBoxHash, expectedBoxHash, `cora-box:latest label (${actualBoxHash}) must match bundled box hash (${expectedBoxHash})`);
  console.log(`[local-e2e] Verified Docker cora-brain-db (pg_isready OK) and cora-box:latest (${actualBoxHash})`);

  // 4. Verify systemd user unit was written by the app pointing to bundled resources/server/src/main.js
  const unitPath = join(xdgConfig, "systemd", "user", SYSTEMD_SERVICE);
  assert.equal(existsSync(unitPath), true, `cora-local.service must be written by the app at ${unitPath}`);
  const unitText = readFileSync(unitPath, "utf8");
  assert.ok(unitText.includes("resources/server/src/main.js"), `systemd unit must reference bundled server:\n${unitText}`);
  console.log("[local-e2e] Verified cora-local.service unit written by app:", unitPath);

  // 5. Verify live Cora server answers /healthz and /api/me
  const healthRes = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(healthRes.status, 200, "/healthz must respond 200 from app-started local server");
  const meRes = await fetch(`http://127.0.0.1:${port}/api/me`);
  assert.equal(meRes.status, 200, "/api/me must respond 200");
  console.log("[local-e2e] Local server healthy while packaged app is open");

  // 6. Close the packaged app completely and prove the Local Space stays alive!
  await electronApp.close();
  electronApp = null;
  await new Promise((r) => setTimeout(r, 2000));
  const afterCloseRes = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(afterCloseRes.status, 200, "Local Cora server must remain alive after the desktop app closes");
  console.log("[local-e2e] Local server verified ALIVE after packaged app closed");

  // 7. Older-space auto-upgrade on launch: strip BRAIN_DATABASE_URL and VAPID_KEY, relaunch packaged app, verify restored without clobbering secrets
  const envBefore = mgr.readEnv();
  const originalAdmin = envBefore.CORA_ADMIN_PASSWORD;
  const originalSession = envBefore.CORA_SESSION_KEY;
  assert.ok(originalAdmin && originalSession, "initial secrets exist in env");
  const older = { ...envBefore };
  delete older.BRAIN_DATABASE_URL;
  delete older.VAPID_KEY;
  mgr.writeEnv(older);

  electronApp2 = await electron.launch({
    executablePath: packagedBin,
    args: ["--no-sandbox", "--disable-gpu", "--data-dir", profileDir, "--locale", "en", "--mode", "local"],
    env: cleanEnv,
  });
  await electronApp2.firstWindow();
  let restored = {};
  for (let i = 0; i < 30; i += 1) {
    restored = mgr.readEnv();
    if (restored.VAPID_KEY && restored.BRAIN_DATABASE_URL) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(restored.CORA_ADMIN_PASSWORD, originalAdmin, "existing admin password preserved");
  assert.equal(restored.CORA_SESSION_KEY, originalSession, "existing session key preserved");
  assert.ok(restored.VAPID_KEY, "VAPID_KEY restored on app startup");
  assert.ok(parseBrainAccess(restored.BRAIN_DATABASE_URL), "BRAIN_DATABASE_URL restored on app startup");
  console.log("[local-e2e] Older-space auto-upgrade on packaged app launch PASS");

  // 8. Stop local space via Stop button in the UI and confirm /healthz goes down
  let win2 = null;
  for (let i = 0; i < 40; i += 1) {
    win2 = electronApp2.windows().find((w) => w.url().includes("window.html")) || null;
    if (win2) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(win2, "relaunched window.html found");
  await win2.waitForSelector("#local-stop-btn", { timeout: 30000 });
  await win2.click("#local-stop-btn");
  await win2.waitForFunction(
    () => (document.getElementById("local-status-value")?.textContent || "").includes("Configured (stopped)"),
    { timeout: 15000 },
  );
  let stillUp = false;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) });
    stillUp = r.ok;
  } catch {}
  assert.equal(stillUp, false, "Local space stopped cleanly via UI Stop button");
  const stoppedUnitText = (await win2.locator("#local-unit-status").innerText()).trim();
  assert.ok(
    stoppedUnitText === "Inactive (systemd)" || stoppedUnitText === "Stopped (no systemd bus)",
    `Stopped service status must reflect real systemd runtime state (not Installed), got: ${stoppedUnitText}`,
  );
  console.log(`[local-e2e] Local space UI Stop button PASS (service=${stoppedUnitText})`);
  console.log("PACKAGED LINUX LOCAL SPACE E2E PASS");
} finally {
  if (electronApp) await electronApp.close().catch(() => {});
  if (electronApp2) await electronApp2.close().catch(() => {});
  await mgr.stop().catch(() => {});
  await execFileAsync("docker", ["rm", "-f", BRAIN_CONTAINER]).catch(() => {});
  rmSync(root, { recursive: true, force: true });
}
