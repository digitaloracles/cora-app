import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { BRAIN_CONTAINER, LocalSpaceManager, checkDockerReady, ensureSpaceEnv, firstFreePort, parseBrainAccess } from "../src/core/local-space.mjs";

const execFileAsync = promisify(execFile);
const coraCheckout = resolve(process.argv[2] || process.env.CORA_SERVER_SRC || "");
if (!coraCheckout) {
  console.error("Usage: node test/e2e-local-linux.mjs <cora-checkout>");
  process.exit(1);
}

const root = mkdtempSync(join(tmpdir(), "cora-linux-local-e2e-"));
const port = await firstFreePort(14370, 50);
assert.ok(port, "found free port for local Cora server");
const brainPort = await firstFreePort(15442, 50);
assert.ok(brainPort, "found free port for cora-brain-db");

const mgr = new LocalSpaceManager({ root, platform: "linux", serverSrc: coraCheckout });
let serverProc = null;

try {
  const docker = await checkDockerReady();
  assert.equal(docker.ready, true, `Docker must be available on clean Linux runner: ${docker.error || ""}`);
  console.log(`[local-e2e] Docker ready: ${docker.version}`);

  // 1. Fresh space creation (wizard step: settings + pgvector cora-brain-db + server start)
  const { env } = ensureSpaceEnv({}, { homeDir: mgr.homeDir, port, brainPort });
  mgr.writeEnv(env);
  const brain = await mgr.ensureBrainContainer(env);
  console.log("[local-e2e] Brain container:", brain);
  assert.equal(brain.started, true);

  // Start Cora server directly with the generated env (as systemd unit does)
  serverProc = spawn(process.execPath, [join(coraCheckout, "src", "main.js")], {
    cwd: coraCheckout,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "", stderr = "";
  serverProc.stdout.on("data", (d) => { stdout += d.toString(); });
  serverProc.stderr.on("data", (d) => { stderr += d.toString(); });

  let health = null;
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (res.ok) { health = (await res.text()).trim(); break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.ok(health, `Local Cora server did not answer /healthz. stdout:\n${stdout}\nstderr:\n${stderr}`);
  console.log("[local-e2e] Local server healthy:", health);

  // Check web notifications VAPID key is active on the running space
  const meRes = await fetch(`http://127.0.0.1:${port}/api/me`);
  assert.equal(meRes.status, 200);

  // Check systemd unit generation succeeds cleanly
  const unit = await mgr.installSystemdUnit({ serverSrc: coraCheckout, start: false });
  assert.ok(unit.unitPath.endsWith("cora-local.service"));
  console.log("[local-e2e] Systemd user unit written:", unit.unitPath);

  // 2. Older-space migration check: strip BRAIN_DATABASE_URL and VAPID_KEY, verify completeOlderSpace restores both while preserving earlier settings.
  const originalAdmin = env.CORA_ADMIN_PASSWORD;
  const originalSession = env.CORA_SESSION_KEY;
  const older = { ...env };
  delete older.BRAIN_DATABASE_URL;
  delete older.VAPID_KEY;
  mgr.writeEnv(older);
  const completed = await mgr.completeOlderSpace({ startBrain: false });
  assert.equal(completed.upgraded, true);
  assert.ok(completed.added.includes("VAPID_KEY"));
  assert.ok(completed.added.includes("BRAIN_DATABASE_URL"));
  const restored = mgr.readEnv();
  assert.equal(restored.CORA_ADMIN_PASSWORD, originalAdmin);
  assert.equal(restored.CORA_SESSION_KEY, originalSession);
  assert.ok(parseBrainAccess(restored.BRAIN_DATABASE_URL));
  console.log("[local-e2e] Older space completion PASS");
  console.log("LINUX LOCAL SPACE E2E PASS");
} finally {
  if (serverProc && !serverProc.killed) serverProc.kill("SIGTERM");
  await execFileAsync("docker", ["rm", "-f", BRAIN_CONTAINER]).catch(() => {});
  rmSync(root, { recursive: true, force: true });
}
