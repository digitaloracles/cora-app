import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { _electron as electron } from "playwright";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = resolve(__dirname, "..");

const coraCheckout = resolve(process.argv[2] || process.env.CORA_SERVER_SRC || join(DESKTOP_DIR, "..", "..", "cora-not244"));
const outDir = resolve(process.argv[3] || mkdtempSync(join(tmpdir(), "cora-desktop-e2e-out-")));
const locale = process.env.CORA_LOCALE || "it";

mkdirSync(outDir, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), "cora-desktop-e2e-profile-"));
const barStateFile = join(dataDir, "bar-state.json");
const xdgConfigDir = join(dataDir, "xdg-config");
mkdirSync(xdgConfigDir, { recursive: true });
const logLines = [];
const note = (msg) => { const line = `[e2e] ${msg}`; logLines.push(line); console.log(line); };

const { knowledgeWorld } = await import(pathToFileURL(join(coraCheckout, "test", "knowledge-fixtures.js")).href);
const { executeTool } = await import(pathToFileURL(join(coraCheckout, "src", "tools.js")).href);

// 1. Start a real Cora server with fixture agents, quotas, plans and choices.
const f = await knowledgeWorld();
const store = f.app.store;
// Subscription quota reading for Alice
const sub = store.createSubscription({ provider: "claude", label: "Claude Max", connectedBy: { id: f.alice.user.id, name: "alice" } });
store.updateSubscription(sub.id, { status: "ready", email: "alice@example.com", plan: "max" });
store.setValue(`subscriptionUsage:${sub.id}`, {
  identity: f.app.subscriptions.usage.identity(store.subscription(sub.id)),
  state: "ready",
  fetchedAt: new Date().toISOString(),
  windows: [
    { id: "five_hour", kind: "session", group: "", usedPercent: 34, resetsAt: new Date(Date.now() + 3600000).toISOString(), minutes: null },
    { id: "seven_day", kind: "weekly", group: "", usedPercent: 84, resetsAt: new Date(Date.now() + 86400000).toISOString(), minutes: null },
  ],
  balances: [],
});

const buzz = store.createAgent({ name: "Buzz", brainOwnerId: f.alice.user.id, tools: false, enabled: true, color: "#f2a93b", model: "claude/claude-opus-5-5", subscriptionId: sub.id });
const ada = store.createAgent({ name: "Ada", brainOwnerId: f.alice.user.id, tools: false, enabled: false, color: "#60a5fa", model: "claude/claude-opus-5-5", subscriptionId: sub.id });
const hidden = store.createAgent({ name: "BobPrivate", brainOwnerId: f.bob.user.id, tools: false, enabled: true });

for (const [agent, tokens] of [[buzz, [42000, 6100]], [ada, [18000, 2500]]]) {
  const done = f.app.traces.start({ agentId: agent.id, kind: "chat", channelId: `web-${agent.id}`, model: agent.model });
  done.add({ type: "thinking", text: `${agent.name} completed prior check` });
  done.spent({ in: tokens[0], out: tokens[1] });
  done.finish({ status: "ok", output: "done" });
}

// Active plan for Buzz (will be closed from the app with confirmation)
const planChannel = "800000000000000246";
let plan = store.plans.create(planChannel, buzz.id, { name: "Desktop Linux & Windows E2E", items: ["Connect space", "Verify app_browser", "Close plan"] });
plan = store.plans.change(planChannel, buzz.id, "advance", { ...plan, step: 1 });

// Owner question for Buzz
await f.app.orchestrator.askOwner(store.agent(buzz.id), { question: "Promote desktop build now?", choices: ["Now", "Later"] }, { channelId: `web-${buzz.id}` });

// 2. Start a local target web page for app_browser interaction AND a mock release feed for update verification.
const fakeBinary = Buffer.from("cora-update-artifact-bytes");
const fakeSha = createHash("sha256").update(fakeBinary).digest("hex");
const auxServer = http.createServer((req, res) => {
  if (req.url === "/demo") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Cora Browser Target</title><style>
      body{font-family:system-ui,sans-serif;padding:32px;background:#111318;color:#f4f4f6}
      input{padding:8px 12px;border-radius:8px;border:1px solid #333;background:#1b1d24;color:#fff;font-size:15px}
      button{padding:8px 16px;border-radius:8px;border:0;background:#f2a93b;color:#15130f;font-weight:700;margin-left:8px;cursor:pointer}
      #out{margin-top:18px;font-size:16px;color:#4ade80}
    </style></head><body>
      <h1>Agent Browser Demo</h1>
      <p>Driven by Cora app_browser on ${process.platform}.</p>
      <form id="f"><input id="q" aria-label="Note" placeholder="Write note" /><button type="submit" id="go">Apply note</button></form>
      <div id="out">Waiting…</div>
      <script>
        document.getElementById('f').addEventListener('submit', function(e){
          e.preventDefault();
          document.getElementById('out').textContent = 'Submitted: ' + document.getElementById('q').value;
        });
      </script>
    </body></html>`);
    return;
  }
  if (req.url === "/releases/latest") {
    const base = `http://127.0.0.1:${auxServer.address().port}`;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      tag_name: "v9.9.9",
      name: "Cora v9.9.9",
      html_url: `${base}/releases/v9.9.9`,
      published_at: new Date().toISOString(),
      draft: false,
      prerelease: false,
      assets: [
        { name: "Cora-linux-x64.AppImage", browser_download_url: `${base}/bin`, size: fakeBinary.length },
        { name: "Cora-windows-x64.exe", browser_download_url: `${base}/bin`, size: fakeBinary.length },
        { name: "SHA256SUMS.txt", browser_download_url: `${base}/sums`, size: 100 },
      ],
    }));
    return;
  }
  if (req.url === "/sums") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(`${fakeSha}  Cora-linux-x64.AppImage\n${fakeSha}  Cora-windows-x64.exe\n`);
    return;
  }
  res.writeHead(200);
  res.end(fakeBinary);
});
await new Promise((resolveListen) => auxServer.listen(0, "127.0.0.1", resolveListen));
const auxBase = `http://127.0.0.1:${auxServer.address().port}`;
note(`Cora server: ${f.base} · Aux server: ${auxBase}`);

let electronApp = null;
const consoleErrors = [];

try {
  // Launch real Electron app
  const args = [
    DESKTOP_DIR,
    "--data-dir", dataDir,
    "--locale", locale,
    "--version-override", "0.0.1",
    "--open-popover",
  ];
  if (process.platform === "linux") args.push("--no-sandbox", "--disable-gpu-sandbox");

  electronApp = await electron.launch({
    args,
    env: {
      ...process.env,
      CORA_UPDATE_FEED: `${auxBase}/releases/latest`,
      CORA_UPDATE_DRY_INSTALL: "1",
      CORA_DATA_DIR: dataDir,
      CORA_LOCALE: locale,
      CORA_APP_VERSION: "0.0.1",
      CORA_BAR_STATE_PATH: barStateFile,
      XDG_CONFIG_HOME: xdgConfigDir,
    },
    timeout: 45000,
  });

  // Identify main window vs popover window
  const waitWindows = async () => {
    for (let i = 0; i < 40; i += 1) {
      const wins = electronApp.windows();
      if (wins.length >= 2) return wins;
      await new Promise((r) => setTimeout(r, 250));
    }
    return electronApp.windows();
  };
  const wins = await waitWindows();
  const mainWin = wins.find((w) => w.url().includes("window.html")) || wins[0];
  const popWin = wins.find((w) => w.url().includes("popover.html")) || null;
  assert.ok(mainWin, "main window opened");
  mainWin.on("pageerror", (err) => consoleErrors.push(`main pageerror: ${err.message}`));
  mainWin.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(`main console.error: ${msg.text()}`); });
  if (popWin) {
    popWin.on("pageerror", (err) => consoleErrors.push(`popover pageerror: ${err.message}`));
    popWin.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(`popover console.error: ${msg.text()}`); });
  }

  await mainWin.waitForSelector("#space-addr", { timeout: 15000 });
  note("Main window loaded on Connect view");

  // Verify update chip detected v9.9.9 over 0.0.1
  await mainWin.waitForSelector(".update-chip", { timeout: 15000 });
  const chipText = await mainWin.textContent(".update-chip");
  assert.match(chipText, /9\.9\.9/, `update chip shows v9.9.9: ${chipText}`);
  note(`Update chip verified: ${chipText}`);

  // 3a. Verify manual cora:// input is collapsed by default and unsolicited link still asks confirmation
  assert.equal(await mainWin.locator("#manual-link-details[open]").count(), 0, "manual cora:// fallback must be collapsed by default");
  const unsolicited = await f.request(f.alice, "/api/app/pairings", { method: "POST", body: {} });
  assert.equal(unsolicited.status, 201);
  await mainWin.click("#manual-link-details summary");
  await mainWin.waitForSelector("#connect-link", { state: "visible", timeout: 5000 });
  await mainWin.fill("#connect-link", unsolicited.data.link);
  await mainWin.click('#direct-link-form button[type="submit"]');
  await mainWin.waitForSelector("#unreq-accept", { timeout: 10000 });
  note("Unsolicited cora://connect confirmation dialog appeared");
  await mainWin.click("#unreq-cancel");
  await mainWin.waitForSelector("#unreq-accept", { state: "detached", timeout: 5000 });

  // 3b. Primary connect flow: space address -> waiting state -> panel_challenge (snake_case) -> single-login cookie handoff
  await mainWin.fill("#space-addr", f.base);
  await mainWin.click("#pair-submit");
  await mainWin.waitForSelector("#pairing-waiting", { timeout: 10000 });
  await mainWin.screenshot({ path: join(outDir, "00-connect-waiting.png") });
  const waitingState = await mainWin.evaluate(() => window.coraDesktop.getState());
  const authUrl = waitingState.pairing?.url || "";
  assert.ok(authUrl.includes("#/app?"), `expected #/app authorize URL, got ${authUrl}`);
  const hashParams = new URLSearchParams(authUrl.split("?")[1] || "");
  const pairState = hashParams.get("state") || "";
  const pairChallenge = hashParams.get("panel_challenge") || "";
  assert.ok(pairState.length >= 16, "authorize URL includes state");
  assert.equal(pairChallenge.length, 43, "authorize URL includes snake_case panel_challenge matching web/app.js");
  assert.equal(hashParams.get("panelChallenge"), null, "authorize URL must not use camelCase panelChallenge");

  // Simulate Cora web/app.js POST /api/app/pairings with { state, panelChallenge }
  const pairing = await f.request(f.alice, "/api/app/pairings", {
    method: "POST",
    body: { state: pairState, panelChallenge: pairChallenge },
  });
  assert.equal(pairing.status, 201);
  const pairResult = await mainWin.evaluate((link) => window.coraDesktop.handleConnectLink(link), pairing.data.link);
  assert.equal(pairResult.ok, true, `requested pairing failed: ${JSON.stringify(pairResult)}`);
  assert.equal(pairResult.hasSessionCookie, true, "pairing must hand off panel session cookie so no second login is required");
  assert.equal(await mainWin.locator("#unreq-accept").count(), 0, "requested pairing with matching state must not show unsolicited dialog");

  // Verify embedded WebContentsView received the session cookie and opened authenticated without login prompt
  const panelAuthCheck = await electronApp.evaluate(async ({ session, webContents }) => {
    // Also check HTTPS __Host-cora_session cookie setting works in Electron Chromium
    const httpsSes = session.fromPartition("persist:https-cookie-verify");
    await httpsSes.cookies.set({
      url: "https://notseb.usecora.space",
      name: "__Host-cora_session",
      value: "v3.testtoken.device123.sig",
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      expirationDate: Math.floor(Date.now() / 1000) + 3600,
    });
    const httpsCookies = await httpsSes.cookies.get({ url: "https://notseb.usecora.space", name: "__Host-cora_session" });

    // Wait for panel WebContentsView to load the space URL
    let panelWc = null;
    for (let i = 0; i < 40; i += 1) {
      panelWc = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith("http://127.0.0.1:") && !wc.getURL().includes("/demo"));
      if (panelWc && !panelWc.isLoading()) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!panelWc) return { found: false, httpsCookieCount: httpsCookies.length };
    const cookies = await panelWc.session.cookies.get({ name: "cora_session" });
    const apiStateStatus = await panelWc.executeJavaScript(`fetch("/api/state", { headers: { "X-Cora": "1" }, credentials: "same-origin" }).then((r) => r.status)`);
    return {
      found: true,
      url: panelWc.getURL(),
      cookieCount: cookies.length,
      apiStateStatus,
      httpsCookieCount: httpsCookies.length,
    };
  });
  assert.equal(panelAuthCheck.httpsCookieCount, 1, "Electron must accept __Host-cora_session cookie for HTTPS spaces");
  assert.equal(panelAuthCheck.found, true, "panel WebContentsView loaded");
  assert.equal(panelAuthCheck.cookieCount, 1, "cora_session cookie installed in panel WebContentsView session");
  assert.equal(panelAuthCheck.apiStateStatus, 200, `panel WebContentsView must be authenticated (GET /api/state 200), got ${panelAuthCheck.apiStateStatus}`);
  note("Single-login panel handoff verified (panel_challenge + session cookie + /api/state 200 + HTTPS __Host-cora_session)");

  // Wait for Live view to show Buzz and verify storage encryption
  await mainWin.click('[data-mode="live"]');
  await mainWin.waitForSelector('[data-agent]', { timeout: 15000 });
  const liveText = await mainWin.textContent("#main-pane");
  assert.ok(liveText.includes("Buzz"), "Buzz appears in Live view");

  // Verify Start at login toggle end-to-end across Space Switcher menu, tray popover, bar-state.json, and real OS autostart artifact
  await mainWin.click("#space-switcher-btn");
  await mainWin.waitForSelector("#space-menu-autostart", { timeout: 10000 });
  assert.equal(await mainWin.getAttribute("#space-menu-autostart", "aria-checked"), "false", "autostart starts disabled in clean profile");
  await mainWin.click("#space-menu-autostart");
  await mainWin.waitForSelector('#space-menu-autostart[aria-checked="true"]', { timeout: 10000 });
  await mainWin.screenshot({ path: join(outDir, "02b-space-menu-autostart.png") });
  if (process.platform === "linux") {
    const desktopEntry = join(xdgConfigDir, "autostart", "cora.desktop");
    assert.equal(existsSync(desktopEntry), true, "Linux XDG autostart desktop file must be created");
    const entryText = readFileSync(desktopEntry, "utf8");
    assert.match(entryText, /^Exec=.*--autostart$/m, `desktop entry Exec must include --autostart: ${entryText}`);
    assert.match(entryText, /^X-GNOME-Autostart-enabled=true$/m);
  } else if (process.platform === "win32") {
    const winLogin = await electronApp.evaluate(({ app }) => {
      const args = process.defaultApp ? [app.getAppPath(), "--autostart"] : ["--autostart"];
      const formatted = args.map((v) => (/\s/.test(v) ? `"${v}"` : v));
      return app.getLoginItemSettings({ path: process.execPath, args: formatted });
    });
    assert.equal(winLogin.openAtLogin, true, `Windows login item must be registered in HKCU Run: ${JSON.stringify(winLogin)}`);
  }
  const barAutostartOn = JSON.parse(readFileSync(barStateFile, "utf8"));
  assert.equal(barAutostartOn.autostart?.supported, true);
  assert.equal(barAutostartOn.autostart?.enabled, true, "bar-state.json must reflect autostart enabled");
  if (popWin) {
    await popWin.waitForSelector('#pop-autostart-toggle[aria-checked="true"]', { timeout: 10000 });
    await popWin.screenshot({ path: join(outDir, "02c-popover-autostart.png") });
    await popWin.click("#pop-autostart-toggle");
    await popWin.waitForSelector('#pop-autostart-toggle[aria-checked="false"]', { timeout: 10000 });
  } else {
    await mainWin.click("#space-menu-autostart");
  }
  await mainWin.waitForSelector('#space-menu-autostart[aria-checked="false"]', { timeout: 10000 });
  if (process.platform === "linux") {
    assert.equal(existsSync(join(xdgConfigDir, "autostart", "cora.desktop")), false, "Linux XDG autostart desktop file must be removed when disabled");
  } else if (process.platform === "win32") {
    const winLoginOff = await electronApp.evaluate(({ app }) => {
      const args = process.defaultApp ? [app.getAppPath(), "--autostart"] : ["--autostart"];
      const formatted = args.map((v) => (/\s/.test(v) ? `"${v}"` : v));
      return app.getLoginItemSettings({ path: process.execPath, args: formatted });
    });
    assert.equal(winLoginOff.openAtLogin, false, `Windows login item must be removed when disabled: ${JSON.stringify(winLoginOff)}`);
  }
  await mainWin.keyboard.press("Escape");
  await mainWin.waitForSelector("#space-menu", { state: "detached", timeout: 5000 });
  note(`Start at login E2E verified on ${process.platform} (02b-space-menu-autostart.png captured)`);

  // Verify Omarchy bar-state.json bridge published Alice's real Claude Max quotas without secrets, and pin toggle updates it
  await mainWin.waitForSelector(".pin-btn", { timeout: 10000 });
  assert.equal(existsSync(barStateFile), true, "bar-state.json must be written for Omarchy bar widget");
  const barBeforeRaw = readFileSync(barStateFile, "utf8");
  assert.ok(!barBeforeRaw.includes("cora_app_"), "bar-state.json must never contain device tokens");
  assert.ok(!barBeforeRaw.includes("cora_session"), "bar-state.json must never contain session cookies");
  const barBefore = JSON.parse(barBeforeRaw);
  assert.equal(barBefore.running, true);
  assert.equal(barBefore.barGroups.length, 0, "unpinned default shows only Cora mark, no unrequested quotas in bar");
  assert.equal(barBefore.spaces[0].quotas.length, 1);
  assert.equal(barBefore.spaces[0].hasExplicitPins, false);
  await mainWin.click(".pin-btn");
  await mainWin.waitForSelector(".pin-btn.pinned", { timeout: 5000 });
  const barAfterPin = JSON.parse(readFileSync(barStateFile, "utf8"));
  assert.equal(barAfterPin.spaces[0].hasExplicitPins, true, "pinning quota updates bar-state.json immediately");
  assert.equal(barAfterPin.barGroups.length, 1, "pinned quota appears in barGroups");
  assert.equal(barAfterPin.barGroups[0].provider, "claude");
  assert.equal(barAfterPin.spaces[0].quotas[0].pinned, true);
  // Unpin back to clean bar
  await mainWin.click(".pin-btn.pinned");
  await mainWin.waitForFunction(() => document.querySelectorAll(".pin-btn.pinned").length === 0, { timeout: 5000 });
  const barAfterUnpin = JSON.parse(readFileSync(barStateFile, "utf8"));
  assert.equal(barAfterUnpin.barGroups.length, 0, "unpinning clears quota from barGroups");
  note("Omarchy bar-state.json live snapshot and quota pin toggle verified");
  assert.ok(liveText.includes("Ada"), "Ada appears in Live view");
  assert.ok(!liveText.includes("BobPrivate"), "Bob's private agent never appears");
  const connJson = readFileSync(join(dataDir, "cora-state", "connections.json"), "utf8");
  assert.ok(!connJson.includes("cora_app_"), "connections.json holds no plaintext device token");
  note("Pairing + tenant isolation + encrypted token storage verified");

  // 4. Stream real live reasoning steps via SSE and verify they render without refresh
  const trace = f.app.traces.start({ agentId: buzz.id, kind: "chat", channelId: `web-${buzz.id}`, model: "claude/claude-opus-5-5" });
  trace.goal = "Check Linux and Windows desktop E2E";
  await new Promise((r) => setTimeout(r, 800));
  trace.add({ type: "thinking", text: "Verifying live reasoning stream in Electron" });
  trace.add({ type: "tool", name: "app_browser", args: { action: "open" }, result: "ok" });
  await mainWin.waitForFunction(() => document.body.innerText.includes("Verifying live reasoning stream in Electron"), { timeout: 15000 });
  await mainWin.screenshot({ path: join(outDir, "01-live.png") });
  note("Live SSE reasoning stream verified and 01-live.png captured");

  // Capture popover screenshot too (showing working agent + update banner + question + quota)
  if (popWin) {
    await popWin.waitForFunction(() => document.body.innerText.includes("Buzz") && document.body.innerText.includes("9.9.9"), { timeout: 15000 });
    await popWin.screenshot({ path: join(outDir, "05-popover.png") });
    note("Popover verified and 05-popover.png captured");
  }

  // 5. Answer owner question from the app UI
  await mainWin.waitForSelector('[data-answer-choice]', { timeout: 10000 });
  await mainWin.click('[data-answer-choice][data-choice-index="1"]');
  await mainWin.waitForFunction(() => !document.body.innerText.includes("Promote desktop build now?"), { timeout: 10000 });
  const said = f.app.orchestrator.state(`web-${buzz.id}`).history.find((item) => item.kind === "owner" && item.choiceFor === buzz.id);
  assert.equal(said?.content, "Later", "owner choice reached Cora server");
  note("Owner question answered from desktop app");

  // 6. Plans view: inspect active plan and close it with confirmation at displayed revision
  await mainWin.click('[data-mode="plans"]');
  await mainWin.waitForSelector('[data-close-plan]', { timeout: 10000 });
  await mainWin.screenshot({ path: join(outDir, "02-plans.png") });
  await mainWin.click('[data-close-plan]');
  await mainWin.waitForSelector("#close-plan-confirm", { timeout: 5000 });
  await mainWin.click("#close-plan-confirm");
  await mainWin.waitForFunction(() => !document.querySelector('[data-close-plan]'), { timeout: 10000 });
  const serverPlans = store.plans.list(planChannel);
  assert.equal(serverPlans[0].status, "closed", "plan closed on server");
  note("Plan closed with confirmation and 02-plans.png captured");

  // 7. End-to-end app_browser driven by the real Cora server with visible agent cursor!
  const ctx = {
    agent: store.agent(buzz.id),
    store,
    appPages: f.app.appPages,
    boxes: null,
    channelId: `web-${buzz.id}`,
    requester: { kind: "owner", id: f.alice.user.id, name: f.alice.user.name },
  };
  const openRes = await executeTool({ name: "app_browser", args: { action: "open", url: `${auxBase}/demo`, from: "mac" } }, ctx);
  assert.ok(!openRes.text.startsWith("error:"), `app_browser open failed: ${openRes.text}`);
  const readRes = await executeTool({ name: "app_browser", args: { action: "read" } }, ctx);
  assert.ok(!readRes.text.startsWith("error:"), `app_browser read failed: ${readRes.text}`);
  const readData = JSON.parse(readRes.text);
  assert.equal(readData.title, "Cora Browser Target");
  const inputControl = readData.controls.find((c) => c.tag === "input");
  const buttonControl = readData.controls.find((c) => c.tag === "button");
  assert.ok(inputControl && buttonControl, `expected input and button refs: ${JSON.stringify(readData.controls)}`);

  const typeRes = await executeTool({ name: "app_browser", args: { action: "type", ref: inputControl.ref, text: "Hello from Electron E2E" } }, ctx);
  assert.ok(!typeRes.text.startsWith("error:"), `app_browser type failed: ${typeRes.text}`);
  const clickRes = await executeTool({ name: "app_browser", args: { action: "click", ref: buttonControl.ref } }, ctx);
  assert.ok(!clickRes.text.startsWith("error:"), `app_browser click failed: ${clickRes.text}`);

  const evalRes = await executeTool({ name: "app_browser", args: { action: "eval", script: "document.getElementById('out').textContent" } }, ctx);
  assert.equal(evalRes.text, "Submitted: Hello from Electron E2E", "DOM updated by agent click");

  const cursorCheck = await executeTool({ name: "app_browser", args: { action: "eval", script: "Boolean(document.getElementById('__cora_agent_cursor'))" } }, ctx);
  assert.equal(cursorCheck.text, "true", "visible agent cursor element is mounted in the browser page");
  const snapRes = await executeTool({ name: "app_browser", args: { action: "snapshot" } }, ctx);
  assert.ok(snapRes.image && snapRes.image.length > 500, "app_browser snapshot returned real PNG");
  writeFileSync(join(outDir, "app-browser-snapshot.png"), Buffer.from(snapRes.image, "base64"));
  await mainWin.screenshot({ path: join(outDir, "03-browser-agent.png") });
  note("app_browser open/read/type/click/eval/snapshot verified with real agent cursor");

  const closeRes = await executeTool({ name: "app_browser", args: { action: "close" } }, ctx);
  assert.ok(!closeRes.text.startsWith("error:"), `app_browser close failed: ${closeRes.text}`);

  // 7b. Real verified auto-update click: download asset + SHA256SUMS + verify digest on disk
  await mainWin.waitForSelector('#update-chip', { timeout: 10000 });
  await mainWin.click('#update-chip');
  await mainWin.waitForFunction(() => document.getElementById('update-chip')?.dataset.updateStage === 'installed', { timeout: 15000 });
  const expectedAsset = process.platform === "win32" ? "Cora-windows-x64.exe" : "Cora-linux-x64.AppImage";
  const downloadedPath = join(dataDir, "updates", expectedAsset);
  assert.equal(existsSync(downloadedPath), true, `Verified update package written to ${downloadedPath}`);
  assert.equal(createHash("sha256").update(readFileSync(downloadedPath)).digest("hex"), fakeSha, "Downloaded update matches SHA256SUMS");
  note(`Verified auto-update download & SHA-256 check PASS (${expectedAsset})`);

  // 7c. Verify unified topbar: no standalone Local space nav pill, full SVG & provider icons, and Space Switcher dropdown
  assert.equal(await mainWin.locator('[data-mode="local"]').count(), 0, "Local space must live in top-left space switcher, not a standalone nav pill");
  assert.ok(await mainWin.locator("#topbar svg.icon").count() >= 5, "Top bar must render crisp SVG icons");
  await mainWin.click('[data-mode="live"]');
  await mainWin.waitForSelector(".provider-mark[data-provider=\"claude\"]", { timeout: 10000 });
  assert.ok(await mainWin.locator(".step-icon svg.icon").count() >= 1, "Live steps must render SVG icons");
  if (popWin) {
    assert.ok(await popWin.locator("svg.icon").count() >= 3, "Popover must render SVG icons");
    assert.ok(await popWin.locator(".provider-mark[data-provider=\"claude\"]").count() >= 1, "Popover quota cards must render provider icons");
  }
  const barWithUpdate = JSON.parse(readFileSync(barStateFile, "utf8"));
  assert.equal(barWithUpdate.update?.available, true, "bar-state.json must expose available update for Omarchy cora.bar");
  assert.equal(barWithUpdate.update?.version, "9.9.9");

  await mainWin.click('[data-mode="panel"]');
  await mainWin.waitForSelector("#space-switcher-btn", { timeout: 5000 });
  await mainWin.click("#space-switcher-btn");
  await mainWin.waitForSelector("#space-menu", { timeout: 5000 });
  assert.ok(await mainWin.locator("#space-menu [data-select-space]").count() >= 1, "Connected space appears in top-left Space Switcher");
  assert.equal(await mainWin.locator("#space-menu [data-space-action=\"create-local\"]").count(), 1, "Create local space appears in top-left Space Switcher");
  await mainWin.screenshot({ path: join(outDir, "06-space-menu.png") });
  note("Unified Space Switcher menu and icon set verified (06-space-menu.png captured)");

  // 8. Local Space setup view opened via top-left Space Switcher
  await mainWin.click("#space-menu [data-space-action=\"create-local\"]");
  await mainWin.waitForSelector("#local-create-btn", { timeout: 15000 });
  assert.equal(await mainWin.locator('[data-local-state="ready"]').count(), 1, "Local space view must be in ready state");
  assert.equal(await mainWin.locator("#local-status-loading").count(), 0, "Loading state must be gone when ready");
  assert.ok(await mainWin.locator(".engine-row .provider-mark").count() >= 1, "Detected agent engines must display provider icons");
  await mainWin.screenshot({ path: join(outDir, "04-local-space.png") });
  note("Local Space view verified and 04-local-space.png captured");

  // 8b. Direct panel launch on restart: even if launched with --mode=connect while a space is connected, must open directly on Panel
  await electronApp.close();
  electronApp = null;
  const relaunchArgs = [
    DESKTOP_DIR,
    "--data-dir", dataDir,
    "--locale", locale,
    "--version-override", "0.0.1",
    "--mode=connect",
  ];
  if (process.platform === "linux") relaunchArgs.push("--no-sandbox", "--disable-gpu-sandbox");
  electronApp = await electron.launch({
    args: relaunchArgs,
    env: {
      ...process.env,
      CORA_UPDATE_FEED: `${auxBase}/releases/latest`,
      CORA_UPDATE_DRY_INSTALL: "1",
      CORA_DATA_DIR: dataDir,
      CORA_LOCALE: locale,
      CORA_APP_VERSION: "0.0.1",
      CORA_BAR_STATE_PATH: barStateFile,
      XDG_CONFIG_HOME: xdgConfigDir,
    },
    timeout: 45000,
  });
  await electronApp.firstWindow();
  let relaunchedWin = null;
  for (let i = 0; i < 40; i += 1) {
    relaunchedWin = electronApp.windows().find((w) => w.url().includes("window.html")) || null;
    if (relaunchedWin) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(relaunchedWin, "relaunched main window.html opened");
  relaunchedWin.on("pageerror", (err) => consoleErrors.push(`relaunch pageerror: ${err.message}`));
  relaunchedWin.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(`relaunch console.error: ${msg.text()}`); });
  await relaunchedWin.waitForSelector('[data-mode="panel"].active', { timeout: 15000 });
  assert.equal(await relaunchedWin.locator("#space-addr").count(), 0, "Connected app must never open on Connect screen even when passed --mode=connect");
  await relaunchedWin.waitForSelector("#panel-reload", { timeout: 10000 });
  await relaunchedWin.waitForFunction(() => window.innerWidth > 100 && window.innerHeight > 100, { timeout: 10000 });
  await relaunchedWin.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await relaunchedWin.screenshot({ path: join(outDir, "07-relaunch-panel.png") });
  note("Direct Panel launch on restart (ignoring stale --mode=connect) verified (07-relaunch-panel.png captured)");

  // 9. Revoking device from server is detected cleanly via panel reload
  const devicesRes = await f.request(f.alice, "/api/app/devices");
  assert.equal(devicesRes.data.devices.length, 1);
  assert.equal((await f.request(f.alice, `/api/app/devices/${devicesRes.data.devices[0].id}`, { method: "DELETE" })).status, 200);
  if (await relaunchedWin.locator("#panel-reload").count()) await relaunchedWin.click("#panel-reload").catch(() => {});
  await relaunchedWin.waitForSelector("#reconnect-btn", { timeout: 10000 });
  note("Device revocation cleanly detected");

  assert.deepEqual(consoleErrors, [], `Unexpected renderer errors: ${consoleErrors.join("; ")}`);
  trace.finish({ status: "ok", output: "done" });
  note("ELECTRON E2E PASS");
} finally {
  writeFileSync(join(outDir, "e2e-electron.log"), logLines.join("\n") + "\n");
  if (electronApp && process.platform === "win32") {
    await electronApp.evaluate(({ app }) => {
      const args = process.defaultApp ? [app.getAppPath(), "--autostart"] : ["--autostart"];
      const formatted = args.map((v) => (/\s/.test(v) ? `"${v}"` : v));
      app.setLoginItemSettings({ openAtLogin: false, path: process.execPath, args: formatted });
    }).catch(() => {});
  }
  if (electronApp) await electronApp.close().catch(() => {});
  auxServer.close();
  await f.close().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
}
