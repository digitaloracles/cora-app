#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const coraCheckout = resolve(process.argv[2] || "");
const outDir = resolve(process.argv[3] || "android-e2e-out");
const pkg = "space.usecora.android";

if (!coraCheckout) {
  console.error("Usage: node scripts/android-e2e-real-server.mjs <cora-checkout> <out-dir>");
  process.exit(2);
}

mkdirSync(outDir, { recursive: true });
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", timeout: 30000 }).trim();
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
  const buf = execFileSync("adb", ["exec-out", "screencap", "-p"], { timeout: 20000 });
  writeFileSync(join(outDir, `${name}.png`), buf);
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
  // Capture clean demo screenshots via host adb screencap (immune to Android 14 scoped storage)
  adb("shell", "am", "start", "-W", "-n", `${pkg}/.MainActivity`, "--ez", "cora_demo", "true", "--es", "cora_demo_tab", "AGENTS");
  await sleep(1500);
  dumpUi();
  screencap("01-demo-agents");
  for (const [tabLabel, shotName] of [["Subscriptions", "02-demo-subscriptions"], ["Threads", "03-demo-threads"], ["Plans", "04-demo-plans"]]) {
    const tabBtn = findNodeCenter(dumpUi(), ({ text }) => text === tabLabel);
    if (tabBtn) {
      adb("shell", "input", "tap", String(tabBtn.x), String(tabBtn.y));
      await sleep(900);
      screencap(shotName);
    }
  }
  adb("shell", "am", "force-stop", pkg);
  adb("shell", "pm", "clear", pkg);
  try { adb("shell", "pm", "grant", pkg, "android.permission.POST_NOTIFICATIONS"); } catch {}
  console.log(`[android-e2e] Real Cora server on ${f.base}, adb reverse tcp:${port} active`);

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
  const devices = (await f.request(f.alice, "/api/app/devices")).data.devices;
  assert.equal(devices.length, 1, "Android device registered on Cora server");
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

  // Force-stop and relaunch to prove Keystore session restoration
  adb("shell", "am", "force-stop", pkg);
  await sleep(1000);
  adb("shell", "am", "start", "-W", "-n", `${pkg}/.MainActivity`);
  let restoredXml = "";
  for (let i = 0; i < 20; i += 1) {
    await sleep(800);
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
  screencap("real-server-restored");
  console.log("ANDROID REAL SERVER E2E PASS");
} finally {
  try { adb("reverse", "--remove", `tcp:${port}`); } catch {}
  await f.close().catch(() => {});
}
