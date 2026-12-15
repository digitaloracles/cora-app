import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { _electron as electron } from "playwright";
import {
  LocalSpaceManager,
  WSL_DISTRO,
  checkWslStatus,
  firstFreePort,
  parseBrainAccess,
} from "../src/core/local-space.mjs";

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = resolve(__dirname, "..");

if (process.platform !== "win32") {
  console.error("e2e-local-windows-wsl.mjs must run on a real Windows host with WSL2 (nested virtualization enabled).");
  process.exit(1);
}

const coraCheckout = resolve(process.argv[2] || process.env.CORA_SERVER_SRC || "");
const outDir = resolve(process.argv[3] || join(DESKTOP_DIR, "dist", "local-wsl-e2e-shots"));
if (!coraCheckout) {
  console.error("Usage: node test/e2e-local-windows-wsl.mjs <cora-checkout> [shots-dir]");
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const root = mkdtempSync(join(tmpdir(), "cora-win-wsl-e2e-"));
const profileDir = join(root, "electron-profile");
const localRoot = join(root, "local-space");
mkdirSync(profileDir, { recursive: true });

const port = await firstFreePort(14370, 50);
assert.ok(port, "found free port for local Cora server");
const brainPort = await firstFreePort(15442, 50);
assert.ok(brainPort, "found free port for cora-brain-db");

const mgr = new LocalSpaceManager({
  root: localRoot,
  platform: "win32",
  env: { ...process.env, CORA_LOCAL_PORT: String(port), CORA_BRAIN_PORT: String(brainPort) },
});

let electronApp = null;
let electronApp2 = null;

try {
  const wslBefore = await checkWslStatus(execFileAsync, "win32", { probeDistro: false });
  assert.equal(wslBefore.ready, true, `WSL2 must be enabled on this Windows test host: ${wslBefore.error || ""}`);
  console.log(`[win-wsl-e2e] WSL2 ready (existing distros: ${wslBefore.distros.join(", ") || "none"})`);

  // 1. Stage Cora server and package Windows win-unpacked bundle (identical contents to Cora-windows-x64.exe)
  console.log("[win-wsl-e2e] Staging Cora server and packaging win-unpacked app...");
  execFileSync(process.execPath, [join(DESKTOP_DIR, "scripts", "stage-server.mjs"), coraCheckout], {
    cwd: DESKTOP_DIR,
    stdio: "inherit",
  });
  execFileSync("npx.cmd", ["electron-builder", "--win", "dir", "--publish", "never"], {
    cwd: DESKTOP_DIR,
    stdio: "inherit",
  });

  const packagedBin = join(DESKTOP_DIR, "dist", "win-unpacked", "Cora.exe");
  const bundledMain = join(DESKTOP_DIR, "dist", "win-unpacked", "resources", "server", "src", "main.js");
  assert.equal(existsSync(packagedBin), true, `Packaged Windows binary exists at ${packagedBin}`);
  assert.equal(existsSync(bundledMain), true, `Bundled Cora server exists inside package at ${bundledMain}`);
  console.log(`[win-wsl-e2e] Verified packaged Windows app & bundled server: ${bundledMain}`);

  // 2. Launch packaged Windows app with NO CORA_SERVER_SRC — must discover its own resources/server
  const cleanEnv = { ...process.env };
  delete cleanEnv.CORA_SERVER_SRC;
  cleanEnv.CORA_LOCAL_ROOT = localRoot;
  cleanEnv.CORA_LOCAL_PORT = String(port);
  cleanEnv.CORA_BRAIN_PORT = String(brainPort);
  cleanEnv.CORA_LOCALE = "en";
  cleanEnv.CORA_WSL_START_TIMEOUT_MS = "300000";
  cleanEnv.ELECTRON_DISABLE_SECURITY_WARNINGS = "1";

  electronApp = await electron.launch({
    executablePath: packagedBin,
    args: ["--data-dir", profileDir, "--locale", "en", "--mode", "local"],
    env: cleanEnv,
  });
  const win = await electronApp.firstWindow();
  await win.waitForSelector("#local-create-btn", { timeout: 30000 });
  assert.equal(await win.locator("[data-local-state=\"ready\"]").count(), 1, "Windows Local view must be ready when Create button mounts");
  assert.equal(await win.locator("#local-status-loading").count(), 0, "Loading state must clear once ready");
  await win.screenshot({ path: join(outDir, "win-wsl-before-create.png") });

  const bodyBefore = await win.locator("body").innerText();
  assert.ok(bodyBefore.includes("Bundled"), `Packaged Windows app must detect bundled server immediately on ready, got: ${bodyBefore}`);
  assert.ok(bodyBefore.includes("WSL2 ready") || bodyBefore.includes("cora-local ready"), `UI must show WSL2 readiness immediately on ready, got: ${bodyBefore}`);

  // 3. Click "Create local space" in the real Windows UI — auto-imports cora-local (if absent), provisions Node 22 Linux, starts Cora!
  console.log("[win-wsl-e2e] Clicking Create local space inside packaged Windows app...");
  await win.click("#local-create-btn");
  await win.waitForSelector("#local-wizard", { timeout: 10000 });
  assert.equal(await win.locator("#local-create-btn").count(), 0, "Create button must disappear once wizard starts");

  await win.waitForFunction(
    () => {
      const err = document.getElementById("local-error-msg")?.textContent || "";
      if (err) throw new Error(`Windows Local space UI error: ${err}`);
      const panelPill = document.querySelector('[data-mode="panel"].active');
      const switcher = document.getElementById("space-switcher-btn")?.textContent || "";
      return Boolean(panelPill && switcher.includes("This computer"));
    },
    null,
    { timeout: 600000 },
  );
  await win.screenshot({ path: join(outDir, "win-wsl-running.png") });
  console.log(`[win-wsl-e2e] Packaged Windows UI transitioned to Running (127.0.0.1:${port})`);

  // 4. Verify cora-local distro exists and Node 22 was provisioned inside WSL2
  const wslAfter = await checkWslStatus(execFileAsync, "win32", { probeDistro: true });
  assert.equal(wslAfter.hasCoraDistro, true, `Dedicated ${WSL_DISTRO} WSL2 distro must be present`);
  assert.equal(wslAfter.nodeReady, true, `Node 22 must be ready inside ${WSL_DISTRO} (got ${wslAfter.nodeVersion})`);
  console.log(`[win-wsl-e2e] Verified ${WSL_DISTRO}: node=${wslAfter.nodeVersion}, docker=${wslAfter.dockerVersion || "none"}, brain=${wslAfter.brainRunning}`);

  // 5. Verify live Cora server answers /healthz and /api/me on Windows loopback
  const healthRes = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(healthRes.status, 200, "/healthz must respond 200 from WSL2 local server");
  const meRes = await fetch(`http://127.0.0.1:${port}/api/me`);
  assert.equal(meRes.status, 200, "/api/me must respond 200");

  // 6. Close the packaged Windows app and prove the WSL2 Local Space stays alive!
  await electronApp.close();
  electronApp = null;
  await new Promise((r) => setTimeout(r, 10000));
  const afterCloseRes = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(afterCloseRes.status, 200, "WSL2 Cora server must stay alive after Windows app closes (past WSL idle window)");
  console.log("[win-wsl-e2e] Verified WSL2 local server ALIVE 10s after Windows app closed");

  // 7. Older-space auto-upgrade on relaunch
  const envBefore = mgr.readEnv();
  const originalAdmin = envBefore.CORA_ADMIN_PASSWORD;
  const originalSession = envBefore.CORA_SESSION_KEY;
  assert.ok(originalAdmin && originalSession, "initial secrets exist in Windows env");
  const older = { ...envBefore };
  delete older.BRAIN_DATABASE_URL;
  delete older.VAPID_KEY;
  mgr.writeEnv(older);

  electronApp2 = await electron.launch({
    executablePath: packagedBin,
    args: ["--data-dir", profileDir, "--locale", "en", "--mode", "local"],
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
  assert.ok(restored.VAPID_KEY && parseBrainAccess(restored.BRAIN_DATABASE_URL), "older space upgraded cleanly");
  console.log("[win-wsl-e2e] Older-space auto-upgrade PASS");

  // 8. Stop local space via Stop button in UI and verify /healthz goes down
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
    { timeout: 20000 },
  );
  await win2.screenshot({ path: join(outDir, "win-wsl-stopped.png") });
  let stillUp = false;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
    stillUp = r.ok;
  } catch {}
  assert.equal(stillUp, false, "WSL2 local server stopped cleanly via UI Stop button");
  console.log("PACKAGED WINDOWS WSL2 LOCAL SPACE E2E PASS");
} finally {
  if (electronApp) await electronApp.close().catch(() => {});
  if (electronApp2) await electronApp2.close().catch(() => {});
  await mgr.stop().catch(() => {});
  rmSync(root, { recursive: true, force: true });
}
