#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const coraCheckout = resolve(process.argv[2] || "");
const outDir = resolve(process.argv[3] || "android-e2e-out");
const debugApk = resolve(process.argv[4] || join(__dirname, "..", "android", "dist", "Cora-android-debug.apk"));
const pkg = "space.usecora.android";

if (!coraCheckout) {
  console.error("Usage: node scripts/android-e2e-real-server.mjs <cora-checkout> <out-dir> [debug-apk]");
  process.exit(2);
}

mkdirSync(outDir, { recursive: true });
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", timeout: 45000, maxBuffer: 25 * 1024 * 1024 }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function dumpUi() {
  adb("shell", "uiautomator", "dump", "/sdcard/ui.xml");
  let xml = adb("shell", "cat", "/sdcard/ui.xml");
  if (xml.includes("isn&#39;t responding") || xml.includes("isn't responding") || xml.includes("aerr_close") || xml.includes("aerr_wait")) {
    const closeBtn = findNodeCenter(xml, ({ resId, text }) => resId === "android:id/aerr_close" || resId === "android:id/aerr_wait" || text === "Close app" || text === "Wait");
    if (closeBtn) {
      console.log("[android-e2e] Dismissing system ANR dialog at", closeBtn);
      adb("shell", "input", "tap", String(closeBtn.x), String(closeBtn.y));
      execFileSync("sleep", ["1"]);
      adb("shell", "uiautomator", "dump", "/sdcard/ui.xml");
      xml = adb("shell", "cat", "/sdcard/ui.xml");
    }
  }
  return xml;
}

function findNodeCenter(xml, predicate) {
  const regex = /<node\s+([^>]+?)\/?>/g;
  let m;
  while ((m = regex.exec(xml)) !== null) {
    const attrs = m[1];
    const get = (k) => {
      const r = new RegExp(`${k}="([^"]*)"`).exec(attrs);
      return r ? r[1] : "";
    };
    const text = get("text");
    const desc = get("content-desc");
    const resId = get("resource-id");
    const bounds = get("bounds");
    if (!predicate({ text, desc, resId })) continue;
    const bm = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(bounds);
    if (bm) {
      return {
        x: Math.round((Number(bm[1]) + Number(bm[3])) / 2),
        y: Math.round((Number(bm[2]) + Number(bm[4])) / 2),
      };
    }
  }
  return null;
}

function screencap(name) {
  const buf = execFileSync("adb", ["exec-out", "screencap", "-p"], { timeout: 20000, maxBuffer: 25 * 1024 * 1024 });
  writeFileSync(join(outDir, `${name}.png`), buf);
}

function isPostNotificationsGranted() {
  const dump = adb("shell", "dumpsys", "package", pkg);
  return /android\.permission\.POST_NOTIFICATIONS:\s*granted=true/.test(dump);
}

const { knowledgeWorld } = await import(pathToFileURL(join(coraCheckout, "test", "knowledge-fixtures.js")).href);
const f = await knowledgeWorld();
const port = new URL(f.base).port;

try {
  const { store } = f.app;
  const sub = store.createSubscription({ provider: "claude", label: "Claude Max", connectedBy: { id: f.alice.user.id, name: "alice" } });
  store.updateSubscription(sub.id, { status: "ready", email: "alice@example.com", plan: "max" });
  store.setValue(`subscriptionUsage:${sub.id}`, {
    identity: f.app.subscriptions.usage.identity(store.subscription(sub.id)),
    state: "ready",
    fetchedAt: new Date().toISOString(),
    windows: [{ id: "five_hour", kind: "session", group: "", usedPercent: 30, resetsAt: new Date(Date.now() + 3600000).toISOString(), minutes: null }],
    balances: [],
  });
  const buzz = store.createAgent({ name: "Buzz", brainOwnerId: f.alice.user.id, tools: false, enabled: true, model: "claude/claude-opus-5-5", subscriptionId: sub.id, color: "#f2a93b" });
  const p = store.plans.create("800000000000000245", buzz.id, { name: "Android real-server E2E", items: ["Pair over cora://", "Verify Keystore session"] });
  store.plans.change("800000000000000245", buzz.id, "advance", { ...p, step: 1 });
  store.createAgent({ name: "Ada", brainOwnerId: f.alice.user.id, tools: false, enabled: true, model: "claude/claude-opus-5-5", subscriptionId: sub.id, color: "#4f9cf7" });
  store.createAgent({ name: "BobPrivate", brainOwnerId: f.bob.user.id, tools: false, enabled: true });

  adb("reverse", `tcp:${port}`, `tcp:${port}`);

  // Ensure debug APK is installed (without -g) before demo captures
  assert.ok(existsSync(debugApk), `debug APK must exist at ${debugApk}`);
  adb("install", "-r", debugApk);

  // 1. EN demo screenshots via host adb screencap
  adb("shell", "am", "start", "-W", "-n", `${pkg}/.MainActivity`, "--ez", "cora_demo", "true", "--es", "cora_demo_tab", "AGENTS", "--es", "cora_demo_locale", "en");
  await sleep(1500);
  dumpUi();
  screencap("01-demo-en-agents");
  for (const [tabLabel, shotName] of [["Subscriptions", "02-demo-en-subscriptions"], ["Threads", "03-demo-en-threads"], ["Plans", "04-demo-en-plans"]]) {
    const tabBtn = findNodeCenter(dumpUi(), ({ text }) => text === tabLabel);
    if (tabBtn) {
      adb("shell", "input", "tap", String(tabBtn.x), String(tabBtn.y));
      await sleep(900);
      screencap(shotName);
    }
  }

  // 2. IT demo screenshots via host adb screencap (verifies Italian bottom nav labels without truncation)
  adb("shell", "am", "force-stop", pkg);
  adb("shell", "am", "start", "-W", "-n", `${pkg}/.MainActivity`, "--ez", "cora_demo", "true", "--es", "cora_demo_tab", "AGENTS", "--es", "cora_demo_locale", "it");
  let itAgentsXml = "";
  for (let i = 0; i < 15; i += 1) {
    await sleep(600);
    itAgentsXml = dumpUi();
    if (itAgentsXml.includes("Abbonamenti")) break;
  }
  assert.ok(itAgentsXml.includes("Abbonamenti"), "Italian bottom nav label Abbonamenti rendered");
  assert.ok(itAgentsXml.includes("Domande"), "Italian section header Domande rendered");
  screencap("05-demo-it-agents");
  for (const [tabLabel, shotName] of [["Abbonamenti", "06-demo-it-subscriptions"], ["Piani", "07-demo-it-plans"]]) {
    const tabBtn = findNodeCenter(dumpUi(), ({ text }) => text === tabLabel);
    if (tabBtn) {
      adb("shell", "input", "tap", String(tabBtn.x), String(tabBtn.y));
      await sleep(900);
      screencap(shotName);
    }
  }

  // 3. True fresh install (uninstall + install without -g, NO pm grant)
  assert.ok(existsSync(debugApk), `debug APK must exist at ${debugApk}`);
  adb("shell", "am", "force-stop", pkg);
  try { adb("uninstall", pkg); } catch {}
  adb("install", debugApk);
  assert.equal(isPostNotificationsGranted(), false, "Fresh install must start with POST_NOTIFICATIONS not granted");
  console.log(`[android-e2e] Fresh install ready (POST_NOTIFICATIONS=false); real Cora server on ${f.base}, adb reverse tcp:${port} active`);

  // Cold launch on empty Connect screen first (exercises onCreate with 0 spaces)
  adb("shell", "am", "start", "-W", "-n", `${pkg}/.MainActivity`);
  await sleep(1800);
  const initialXml = dumpUi();
  assert.equal(isPostNotificationsGranted(), false, "POST_NOTIFICATIONS must remain ungranted before pairing");
  assert.equal(initialXml.includes("permission_allow_button"), false, "Must not prompt for POST_NOTIFICATIONS before pairing a space");

  // Confirm cora_alerts channel ALREADY exists with importance=4 (IMPORTANCE_HIGH) right after first launch
  const notifDump = adb("shell", "dumpsys", "notification", "--noredact");
  const coraAlertsMatch = /NotificationChannel\{[^}]*mId='cora_alerts'[^}]*mImportance=4/.test(notifDump)
    || (notifDump.includes("cora_alerts") && /cora_alerts[\s\S]{0,400}importance=4/i.test(notifDump));
  assert.equal(coraAlertsMatch, true, "High-importance notification channel cora_alerts (importance=4) must exist on first launch");
  console.log("[android-e2e] NotificationChannel cora_alerts (IMPORTANCE_HIGH) verified via dumpsys on fresh launch");

  // Deliver cora://connect while MainActivity is already open -> exercises onNewIntent pairing flow
  const pairing = await f.request(f.alice, "/api/app/pairings", { method: "POST", body: {} });
  assert.equal(pairing.status, 201);
  const quotedLink = `'${pairing.data.link.replace(/'/g, "'\\''")}'`;
  adb("shell", "am", "start", "-W", "-n", `${pkg}/.MainActivity`, "-a", "android.intent.action.VIEW", "-d", quotedLink);

  // Confirm unsolicited pairing dialog
  let confirmed = false;
  for (let i = 0; i < 20; i += 1) {
    await sleep(600);
    const xml = dumpUi();
    const btn = findNodeCenter(xml, ({ text }) => text === "Connect" || text === "Collega");
    if (btn && (xml.includes("127.0.0.1") || xml.includes("follow work") || xml.includes("seguire il lavoro"))) {
      adb("shell", "input", "tap", String(btn.x), String(btn.y));
      confirmed = true;
      break;
    }
  }
  if (!confirmed) { screencap("failed-confirm"); console.error("[android-e2e] last UI XML:", dumpUi().slice(0, 3000)); }
  assert.equal(confirmed, true, "unsolicited cora://connect confirmation dialog appeared and was confirmed");

  // Right after fresh-install pairing succeeds, Android 13+ POST_NOTIFICATIONS prompt MUST appear automatically
  let notifPromptAllowed = false;
  for (let i = 0; i < 25; i += 1) {
    await sleep(600);
    const xml = dumpUi();
    const allowBtn = findNodeCenter(xml, ({ resId, text }) =>
      resId === "com.android.permissioncontroller:id/permission_allow_button"
      || resId === "com.android.packageinstaller:id/permission_allow_button"
      || text === "Allow"
      || text === "Consenti"
    );
    if (allowBtn) {
      screencap("real-server-notif-prompt");
      adb("shell", "input", "tap", String(allowBtn.x), String(allowBtn.y));
      notifPromptAllowed = true;
      break;
    }
  }
  if (!notifPromptAllowed) {
    screencap("failed-notif-prompt");
    console.error("[android-e2e] last UI XML waiting for POST_NOTIFICATIONS prompt:", dumpUi().slice(0, 3000));
  }
  assert.equal(notifPromptAllowed, true, "POST_NOTIFICATIONS permission dialog must appear automatically right after pairing via onNewIntent");
  await sleep(800);
  assert.equal(isPostNotificationsGranted(), true, "POST_NOTIFICATIONS must be granted=true after tapping Allow");
  console.log("[android-e2e] Fresh-install POST_NOTIFICATIONS runtime prompt verified and granted via UI (no pm grant)");

  // Wait for Buzz and Ada to appear on screen from real Cora server
  let pairedXml = "";
  for (let i = 0; i < 25; i += 1) {
    await sleep(800);
    pairedXml = dumpUi();
    if (pairedXml.includes("Buzz") && pairedXml.includes("Ada")) break;
  }
  assert.ok(pairedXml.includes("Buzz"), "Buzz loaded from real Cora server");
  assert.ok(pairedXml.includes("Ada"), "Ada loaded from real Cora server");
  assert.ok(!pairedXml.includes("BobPrivate"), "Bob's private agent never leaks to Alice's phone");

  // 4. Verify real /app/v1/push with provider: "fcm" against live Cora server
  // When google-services.json is bundled and Play Services issues a real FCM token, accept it directly;
  // otherwise inject the debug test token so CI stays deterministic even offline.
  const testFcmToken = "fcm_e2e_token_0123456789abcdef_real_server_check";
  const isValidFcmToken = (token) => typeof token === "string" && (token === testFcmToken || token.length > 100);
  let fcmRegistered = store.value("appDevices", []).find((d) => d.push?.provider === "fcm" && isValidFcmToken(d.push?.token));
  if (!fcmRegistered) {
    adb("shell", "am", "start", "-W", "-n", `${pkg}/.MainActivity`, "--es", "cora_test_fcm_token", testFcmToken);
    for (let i = 0; i < 20; i += 1) {
      await sleep(500);
      const storedDevices = store.value("appDevices", []);
      fcmRegistered = storedDevices.find((d) => d.push?.provider === "fcm" && isValidFcmToken(d.push?.token));
      if (fcmRegistered) break;
    }
  }
  assert.ok(fcmRegistered, "Android app registered provider=fcm token via POST /app/v1/push on real Cora server");
  const observedFcmToken = fcmRegistered.push.token;
  const fcmSource = observedFcmToken === testFcmToken ? "debug hook" : `real Firebase (len=${observedFcmToken.length})`;
  const devices = (await f.request(f.alice, "/api/app/devices")).data.devices;
  assert.equal(devices.length, 1, "Android device registered on Cora server");
  assert.equal(devices[0].notifications, true, "Device shows notifications=true after FCM registration");
  console.log(`[android-e2e] Real /app/v1/push (provider=fcm, source=${fcmSource}) verified on live Cora server`);

  // Verify on-disk SharedPreferences: encrypted Keystore file only, zero plaintext fallback, zero plaintext secrets
  const prefsFiles = adb("shell", "run-as", pkg, "ls", "shared_prefs");
  assert.ok(prefsFiles.includes("cora_spaces_secrets.xml"), "Encrypted Keystore prefs file must exist");
  assert.ok(!prefsFiles.includes("cora_spaces_secrets_fallback"), "Plaintext fallback prefs file must never exist");
  const metaXml = adb("shell", "run-as", pkg, "cat", "shared_prefs/cora_spaces_meta.xml");
  const secretXml = adb("shell", "run-as", pkg, "cat", "shared_prefs/cora_spaces_secrets.xml");
  assert.ok(!metaXml.includes(observedFcmToken) && !metaXml.includes(testFcmToken) && !metaXml.includes("cora_app_"), "Metadata prefs must not store plaintext tokens");
  assert.ok(!secretXml.includes(observedFcmToken) && !secretXml.includes(testFcmToken) && !secretXml.includes("cora_app_"), "Encrypted prefs must encrypt tokens at rest (no plaintext in XML)");
  console.log("[android-e2e] Keystore encryption at rest verified on device shared_prefs");

  screencap("real-server-agents");
  for (const [tabLabel, shotName] of [["Subscriptions", "real-server-subscriptions"], ["Plans", "real-server-plans"]]) {
    const tabBtn = findNodeCenter(dumpUi(), ({ text }) => text === tabLabel);
    if (tabBtn) {
      adb("shell", "input", "tap", String(tabBtn.x), String(tabBtn.y));
      await sleep(900);
      screencap(shotName);
    }
  }
  console.log("[android-e2e] Real server pairing + tenant isolation verified");

  // 5. Force-stop, clear server push token, relaunch to prove Keystore session AND FCM token survive and re-register
  adb("shell", "am", "force-stop", pkg);
  const clearedDevices = store.value("appDevices", []).map(({ push, ...rest }) => rest);
  store.setValue("appDevices", clearedDevices);
  await sleep(1000);
  adb("shell", "am", "start", "-W", "-n", `${pkg}/.MainActivity`);
  let restoredXml = "";
  let fcmResynced = null;
  for (let i = 0; i < 20; i += 1) {
    await sleep(800);
    const storedDevices = store.value("appDevices", []);
    if (!fcmResynced) {
      fcmResynced = storedDevices.find((d) => d.push?.provider === "fcm" && isValidFcmToken(d.push?.token));
    }
    restoredXml = dumpUi();
    if (restoredXml.includes("Agents") || restoredXml.includes("Agenti")) {
      const tab = findNodeCenter(restoredXml, ({ text }) => text === "Agents" || text === "Agenti");
      if (tab) adb("shell", "input", "tap", String(tab.x), String(tab.y));
      await sleep(1200);
      restoredXml = dumpUi();
      if (restoredXml.includes("Buzz")) break;
    }
  }
  assert.ok(restoredXml.includes("Buzz"), "Session restored from Keystore after force-stop");
  assert.ok(fcmResynced, "Persisted FCM token survived restart and re-registered provider=fcm automatically");
  assert.equal(isPostNotificationsGranted(), true, "POST_NOTIFICATIONS remains granted across restarts");
  screencap("real-server-restored");
  console.log("ANDROID REAL SERVER E2E PASS");
} finally {
  try { adb("reverse", "--remove", `tcp:${port}`); } catch {}
  await f.close().catch(() => {});
}
