import { app, BrowserWindow, Menu, Tray, WebContentsView, ipcMain, nativeImage, safeStorage, session, shell } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname, release } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AUTOSTART_FLAG, AutostartManager } from "../core/autostart.mjs";
import { CoraClient, exchangePairing } from "../core/client.mjs";
import { getDictionary, resolveLocale, t } from "../core/i18n.mjs";
import { LocalSpaceManager, LOCAL_SERVER } from "../core/local-space.mjs";
import { buildBarSnapshot } from "../core/models.mjs";
import { barStatePath, isOmarchyEnvironment, resolveBundledOmarchyPluginDir, syncOmarchyPlugin, writeBarState } from "../core/omarchy.mjs";
import { authorizeURL, isLoopback, newState, normalizeOrigin, panelChallenge, parseConnectLink } from "../core/pairing.mjs";
import { SpaceStorage } from "../core/storage.mjs";
import { checkLatestRelease, downloadAndVerifyUpdate, installVerifiedUpdateAsync } from "../core/updates.mjs";
import { PageBridge, normalizeBrowserAddress } from "./page-bridge.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..", "..");
const RENDERER_DIR = join(__dirname, "..", "renderer");
const ICON_PATH = join(ROOT_DIR, "assets", "icon.png");
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const PRELOAD_PATH = join(__dirname, "preload.cjs");
const PKG = JSON.parse(readFileSync(join(ROOT_DIR, "package.json"), "utf8"));

function parseArgValue(flag, argv = process.argv) {
  const list = Array.isArray(argv) ? argv : [];
  const prefix = `${flag}=`;
  const eq = list.find((a) => typeof a === "string" && a.startsWith(prefix));
  if (eq) return eq.slice(prefix.length);
  const idx = list.indexOf(flag);
  return idx >= 0 && idx + 1 < list.length && !String(list[idx + 1]).startsWith("-") ? list[idx + 1] : "";
}

const CUSTOM_DATA_DIR = parseArgValue("--data-dir") || process.env.CORA_DATA_DIR || "";
const LOCALE = resolveLocale(parseArgValue("--locale") || process.env.CORA_LOCALE || "");
const APP_VERSION = parseArgValue("--version-override") || process.env.CORA_APP_VERSION || PKG.version;
const OPEN_POPOVER_AT_START = process.argv.includes("--open-popover");
const AUTOSTART_LAUNCH = process.argv.includes(AUTOSTART_FLAG);
const START_MODE = parseArgValue("--mode") || "";
const BAR_STATE_OVERRIDE = parseArgValue("--bar-state-path") || process.env.CORA_BAR_STATE_PATH || "";

function resolveAppCommand() {
  if (process.env.APPIMAGE && existsSync(process.env.APPIMAGE)) return process.env.APPIMAGE;
  const userBin = join(homedir(), ".local", "bin", "cora");
  if (existsSync(userBin)) return userBin;
  if (app.isPackaged && process.execPath) return process.execPath;
  return "cora";
}

if (process.argv.includes("--version") || process.argv.includes("-v")) {
  console.log(`Cora ${APP_VERSION}`);
  process.exit(0);
}
if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Cora ${APP_VERSION} — Desktop client\nUsage: cora [cora://connect?...] [--mode panel|live|plans|local|connect] [--autostart] [--locale en|it] [--version]`);
  process.exit(0);
}

if (process.platform === "linux") {
  try { app.setDesktopName?.("cora.desktop"); } catch {}
}
if (process.platform === "win32") {
  try { app.setAppUserModelId?.(CUSTOM_DATA_DIR ? "space.usecora.desktop.test" : "space.usecora.desktop"); } catch {}
}

if (CUSTOM_DATA_DIR) {
  app.setPath("userData", CUSTOM_DATA_DIR);
}

// Single-instance lock for ordinary interactive launches; bypassed for isolated E2E profiles.
if (!CUSTOM_DATA_DIR) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    process.exit(0);
  }
}

const TOP_BAR_HEIGHT = 44;
const BROWSER_BAR_HEIGHT = 76;

function createSecretBackend() {
  if (!CUSTOM_DATA_DIR && safeStorage.isEncryptionAvailable()) {
    return {
      encrypt: (text) => safeStorage.encryptString(text).toString("base64"),
      decrypt: (blob) => safeStorage.decryptString(Buffer.from(blob, "base64")),
    };
  }
  return null;
}

class SideBrowserManager {
  constructor({ onChange }) {
    this.onChange = onChange;
    this.tabs = [];
    this.activeId = null;
    this.open = false;
    this.seq = 0;
    this.agentBanner = null;
    this.bannerTimer = null;
  }

  activeTab() {
    return this.tabs.find((tab) => tab.id === this.activeId) || this.tabs[0] || null;
  }

  listTabs() {
    return this.tabs.map((tab) => ({
      id: tab.id,
      title: tab.view.webContents.getTitle() || tab.url || "New tab",
      url: tab.view.webContents.getURL() || tab.url || "",
      shown: tab.id === this.activeId,
      loading: tab.loading,
      failure: tab.failure || "",
    }));
  }

  setActiveAgentBanner(text, color) {
    this.agentBanner = { text, color };
    clearTimeout(this.bannerTimer);
    this.bannerTimer = setTimeout(() => {
      this.agentBanner = null;
      this.onChange();
    }, 6000);
    this.onChange();
  }

  async openTab(url = "about:blank", { waitLoadMs = 0 } = {}) {
    this.seq += 1;
    const id = `tab-${this.seq}`;
    const view = new WebContentsView({
      webPreferences: {
        partition: "persist:cora-side-browser",
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const tab = { id, view, url, loading: false, failure: "", attached: false };
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url: nextUrl }) => {
      if (/^https?:\/\//i.test(nextUrl)) this.openTab(nextUrl).catch(() => {});
      return { action: "deny" };
    });
    wc.on("did-start-loading", () => { tab.loading = true; tab.failure = ""; this.onChange(); });
    wc.on("did-stop-loading", () => { tab.loading = false; this.onChange(); });
    wc.on("page-title-updated", () => this.onChange());
    wc.on("did-navigate", (_e, navUrl) => { tab.url = navUrl; this.onChange(); });
    wc.on("did-navigate-in-page", (_e, navUrl) => { tab.url = navUrl; this.onChange(); });
    wc.on("did-fail-load", (_e, code, desc, validatedURL, isMainFrame) => {
      if (isMainFrame && code !== -3) {
        tab.failure = `${desc} (${code})`;
        tab.loading = false;
        this.onChange();
      }
    });

    this.tabs.push(tab);
    this.activeId = id;
    this.open = true;
    this.onChange();

    const target = normalizeBrowserAddress(url);
    if (waitLoadMs > 0) {
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(); } };
        const timer = setTimeout(finish, waitLoadMs);
        wc.once("did-finish-load", finish);
        wc.once("did-fail-load", finish);
        wc.loadURL(target).catch(finish);
      });
    } else {
      wc.loadURL(target).catch(() => {});
    }
    this.onChange();
    return tab;
  }

  selectTab(id) {
    if (!this.tabs.some((tab) => tab.id === id)) return;
    this.activeId = id;
    this.open = true;
    this.onChange();
  }

  closeTab(id) {
    const idx = this.tabs.findIndex((tab) => tab.id === id);
    if (idx < 0) return null;
    const [removed] = this.tabs.splice(idx, 1);
    if (this.activeId === id) {
      const next = this.tabs[Math.min(idx, this.tabs.length - 1)] || null;
      this.activeId = next ? next.id : null;
    }
    if (this.tabs.length === 0) this.open = false;
    this.onChange(removed);
    return removed;
  }

  waitIdle(tab, timeoutMs = 8000) {
    return new Promise((resolve) => {
      const wc = tab.view.webContents;
      if (!wc.isLoadingMainFrame()) return setTimeout(resolve, 120);
      const timer = setTimeout(resolve, timeoutMs);
      wc.once("did-stop-loading", () => { clearTimeout(timer); setTimeout(resolve, 100); });
    });
  }
}

class CoraDesktopApp {
  constructor() {
    this.storage = new SpaceStorage({
      dir: join(app.getPath("userData"), "cora-state"),
      secretBackend: createSecretBackend(),
    });
    this.localSpace = new LocalSpaceManager({
      rootDir: ROOT_DIR,
      resourcesPath: process.resourcesPath || "",
      serverSrc: process.env.CORA_SERVER_SRC || "",
    });
    const loginItemArgs = process.defaultApp
      ? [app.getAppPath(), AUTOSTART_FLAG]
      : [AUTOSTART_FLAG];
    this.autostart = new AutostartManager({
      platform: process.platform,
      resolveCommand: () => (process.platform === "linux" ? resolveAppCommand() : process.execPath),
      loginItemArgs,
      electronApp: app,
    });
    this.autostartState = {
      supported: false,
      enabled: false,
      registered: false,
      requiresApproval: false,
      status: "unsupported",
      method: "unsupported",
      targetPath: "",
      hyprlandPath: "",
      error: "",
    };
    this.mainWindow = null;
    this.popoverWindow = null;
    this.tray = null;
    this.updateTimer = null;
    this.omarchyBarActive = false;
    this.rendererBounds = null;
    this.mode = START_MODE || "panel";
    this.spaces = new Map(); // server -> runtime state
    this.panelViews = new Map(); // server -> WebContentsView
    this.panelNav = new Map(); // server -> { canGoBack, canGoForward, loading, url }
    this.overlayOpen = false;
    this.pendingPairings = new Map(); // state -> { server, verifier, createdAt }
    this.unrequestedLink = null;
    this.pairingState = { status: "idle", error: "", url: "", host: "" };
    this.updateState = { status: "idle", stage: "idle", percent: 0, release: null, dismissed: false, error: "", verifiedPath: "", installMode: "" };
    this.localStatus = null;
    this.localStatusError = "";
    this._localStatusSeq = 0;
    this.localProgress = { busy: false, step: "", error: "" };
    this.localWizard = { active: false, finished: false, failed: false, steps: {}, error: "" };
    this.browser = new SideBrowserManager({
      onChange: (removedTab) => {
        if (removedTab && this.mainWindow && !this.mainWindow.isDestroyed()) {
          try { this.mainWindow.contentView.removeChildView(removedTab.view); } catch {}
          try { removedTab.view.webContents.close(); } catch {}
        }
        this.layoutViews();
        this.broadcastState();
        this.pageBridge?.scheduleReport();
      },
    });
    this.pageBridge = new PageBridge({
      browser: this.browser,
      reveal: () => {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          if (!this.mainWindow.isVisible()) this.mainWindow.showInactive();
          this.browser.open = true;
          this.layoutViews();
          this.broadcastState();
        }
      },
      windowVisible: () => Boolean(this.mainWindow && !this.mainWindow.isDestroyed() && this.mainWindow.isVisible() && !this.mainWindow.isMinimized()),
      locale: LOCALE,
    });
  }

  async start() {
    this.#registerProtocol();
    this.#checkVersionMigration();
    this.autostartState = CUSTOM_DATA_DIR ? this.autostart.getStatus() : this.autostart.reconcile();
    this.#installMenu();
    this.#registerIpc();
    this.omarchyBarActive = process.platform === "linux" && !CUSTOM_DATA_DIR && isOmarchyEnvironment();
    if (!this.omarchyBarActive) this.#createTray();

    // Load saved spaces before creating the window so --autostart knows whether to stay hidden in tray/bar.
    const savedSpaces = this.storage.listSpaces();
    const hasExistingSpace = savedSpaces.length > 0 || this.localSpace.exists();
    const startHidden = AUTOSTART_LAUNCH && hasExistingSpace && (this.omarchyBarActive || Boolean(this.tray));
    this.#createMainWindow({ show: !startHidden });
    if (OPEN_POPOVER_AT_START) this.openPopover();

    for (const conn of savedSpaces) {
      this.#attachSpace(conn);
    }
    if (START_MODE === "live" || START_MODE === "plans" || START_MODE === "local") {
      this.mode = START_MODE;
    } else if (START_MODE === "connect") {
      this.mode = hasExistingSpace ? "panel" : "connect";
    } else {
      this.mode = hasExistingSpace ? "panel" : "connect";
    }
    this.layoutViews();
    this.broadcastState();

    // Upgrade older local spaces, sync running server with bundled version, and auto-connect local space into the space switcher
    if (this.localSpace.exists()) {
      const selectLocal = this.spaces.size === 0;
      this.localSpace.completeOlderSpace({ startBrain: false })
        .then(() => this.refreshLocalStatus())
        .then(() => this.ensureLocalSpaceConnected({ select: selectLocal }))
        .then((res) => {
          if (selectLocal && !res?.ok && this.spaces.size === 0 && this.mode === "panel") {
            this.mode = "local";
            this.layoutViews();
            this.broadcastState();
          }
        })
        .catch(() => {});
    }
    this.refreshLocalStatus().catch(() => {});
    this.checkForUpdates().catch(() => {});
    if (!CUSTOM_DATA_DIR) {
      this.updateTimer = setInterval(() => {
        this.checkForUpdates().catch(() => {});
      }, UPDATE_CHECK_INTERVAL_MS);
      this.updateTimer.unref?.();
    }
    if (process.platform === "linux" && !CUSTOM_DATA_DIR) {
      const pluginSrc = resolveBundledOmarchyPluginDir({ rootDir: ROOT_DIR, resourcesPath: process.resourcesPath });
      syncOmarchyPlugin({ stateDir: join(app.getPath("userData"), "cora-state"), sourceDir: pluginSrc, appVersion: APP_VERSION }).catch(() => {});
    }

    // Handle cora:// link passed on initial argv
    const initialLink = process.argv.find((arg) => typeof arg === "string" && arg.startsWith("cora://"));
    if (initialLink) this.handleIncomingUrl(initialLink).catch(() => {});
  }

  #registerProtocol() {
    try {
      if (process.defaultApp && process.argv.length >= 2) {
        app.setAsDefaultProtocolClient("cora", process.execPath, [process.argv[1]]);
      } else {
        app.setAsDefaultProtocolClient("cora");
      }
    } catch {}
    app.on("second-instance", (_event, argv) => {
      const list = Array.isArray(argv) ? argv : [];
      const pinSpec = parseArgValue("--cora-toggle-pin", list);
      if (pinSpec) {
        const sep = pinSpec.indexOf("|");
        if (sep > 0) {
          const server = decodeURIComponent(pinSpec.slice(0, sep));
          const accountId = decodeURIComponent(pinSpec.slice(sep + 1));
          this.togglePin(server, accountId);
        }
        return;
      }
      if (list.includes("--cora-quit")) {
        app.quit();
        return;
      }
      if (list.includes("--cora-install-update")) {
        this.showMainWindow();
        this.installUpdate().catch(() => {});
        return;
      }
      if (list.includes("--cora-toggle-autostart")) {
        this.setAutostart(!this.autostartState.enabled);
        return;
      }
      if (list.includes("--cora-refresh") || list.includes("--refresh")) {
        this.refreshAllSpaces().catch(() => {});
        return;
      }
      if (
        list.includes(AUTOSTART_FLAG)
        && !list.some((arg) => typeof arg === "string" && arg.startsWith("cora://"))
        && !parseArgValue("--mode", list)
      ) {
        return;
      }
      const hasExisting = this.spaces.size > 0 || this.localSpace.exists();
      const nextMode = parseArgValue("--mode", list);
      if (nextMode === "connect" && hasExisting) {
        this.setMode("panel");
      } else if (nextMode) {
        this.setMode(nextMode);
      } else if (this.mode === "connect" && hasExisting && this.pairingState.status === "idle") {
        this.setMode("panel");
      }
      const link = list.find((arg) => typeof arg === "string" && arg.startsWith("cora://"));
      if (link) this.handleIncomingUrl(link).catch(() => {});
      this.showMainWindow();
    });
    app.on("open-url", (event, url) => {
      event.preventDefault();
      this.handleIncomingUrl(url).catch(() => {});
    });
  }

  #checkVersionMigration() {
    const marker = join(app.getPath("userData"), "last-version.txt");
    const prev = existsSync(marker) ? readFileSync(marker, "utf8").trim() : "";
    if (prev && prev !== APP_VERSION) {
      // Clear cached web assets on upgrade while preserving cookies/storage sessions.
      for (const conn of this.storage.listSpaces()) {
        session.fromPartition(`persist:space-${conn.id}`).clearCache().catch(() => {});
      }
    }
    writeFileSync(marker, APP_VERSION, "utf8");
  }

  #installMenu() {
    const dict = getDictionary(LOCALE);
    const template = [
      {
        label: dict.appName,
        submenu: [
          { label: `${dict.appName} ${APP_VERSION}`, enabled: false },
          { label: dict.refresh, accelerator: "CmdOrCtrl+R", click: () => this.refreshSelected() },
          { label: "Check for Updates…", click: () => this.checkForUpdates() },
          ...(this.autostartState.supported
            ? [{
              label: dict.startAtLogin,
              type: "checkbox",
              checked: Boolean(this.autostartState.enabled),
              click: (item) => this.setAutostart(item.checked),
            }]
            : []),
          { type: "separator" },
          { label: dict.quit, accelerator: "CmdOrCtrl+Q", click: () => app.quit() },
        ],
      },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { label: dict.panel, accelerator: "CmdOrCtrl+1", click: () => this.setMode("panel") },
          { label: dict.live, accelerator: "CmdOrCtrl+2", click: () => this.setMode("live") },
          { label: dict.plans, accelerator: "CmdOrCtrl+3", click: () => this.setMode("plans") },
          { label: dict.browser, accelerator: "CmdOrCtrl+B", click: () => this.toggleBrowser(!this.browser.open) },
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { role: "togglefullscreen" },
        ],
      },
      {
        label: "Help",
        submenu: [
          { label: "Cora Guide", click: () => shell.openExternal("https://usecora.space/docs") },
        ],
      },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  #createMainWindow({ show = true } = {}) {
    const icon = existsSync(ICON_PATH) ? nativeImage.createFromPath(ICON_PATH) : undefined;
    this.mainWindow = new BrowserWindow({
      width: 1200,
      height: 780,
      minWidth: 640,
      minHeight: 480,
      title: "Cora",
      icon,
      show: Boolean(show),
      autoHideMenuBar: process.platform === "linux",
      backgroundColor: "#141416",
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.mainWindow.loadFile(join(RENDERER_DIR, "window.html"));
    const scheduleLayout = () => {
      this.layoutViews();
      setTimeout(() => this.layoutViews(), 50);
    };
    this.mainWindow.on("resize", scheduleLayout);
    this.mainWindow.on("resized", scheduleLayout);
    this.mainWindow.on("maximize", scheduleLayout);
    this.mainWindow.on("unmaximize", scheduleLayout);
    this.mainWindow.on("enter-full-screen", scheduleLayout);
    this.mainWindow.on("leave-full-screen", scheduleLayout);
    this.mainWindow.on("show", () => { scheduleLayout(); this.pageBridge.scheduleReport(); this.refreshAutostart({ silent: true }); });
    this.mainWindow.on("focus", () => this.refreshAutostart({ silent: true }));
    this.mainWindow.on("hide", () => this.pageBridge.scheduleReport());
    this.mainWindow.on("minimize", () => this.pageBridge.scheduleReport());
    this.mainWindow.on("restore", () => this.pageBridge.scheduleReport());
    this.mainWindow.on("closed", () => { this.mainWindow = null; });
  }

  #createTray() {
    try {
      const icon = existsSync(ICON_PATH)
        ? nativeImage.createFromPath(ICON_PATH).resize({ width: 18, height: 18 })
        : nativeImage.createEmpty();
      this.tray = new Tray(icon);
      this.tray.setToolTip("Cora");
      this.tray.on("click", () => this.togglePopover());
      this.#refreshTrayMenu();
    } catch {
      this.tray = null;
    }
  }

  #refreshTrayMenu() {
    if (!this.tray) return;
    const dict = getDictionary(LOCALE);
    const items = [
      { label: dict.openPanel, click: () => this.showMainWindow() },
      { label: dict.live, click: () => { this.setMode("live"); this.showMainWindow(); } },
      { type: "separator" },
    ];
    if (this.autostartState.supported) {
      items.push({
        label: dict.startAtLogin,
        type: "checkbox",
        checked: Boolean(this.autostartState.enabled),
        click: (menuItem) => this.setAutostart(menuItem.checked),
      });
      items.push({ type: "separator" });
    }
    items.push({ label: dict.quit, click: () => app.quit() });
    this.tray.setContextMenu(Menu.buildFromTemplate(items));
  }

  refreshAutostart({ silent = false } = {}) {
    const prev = JSON.stringify(this.autostartState);
    this.autostartState = this.autostart.getStatus();
    if (!silent || JSON.stringify(this.autostartState) !== prev) {
      this.#installMenu();
      this.#refreshTrayMenu();
      this.broadcastState();
    }
    return this.autostartState;
  }

  setAutostart(enabled) {
    this.autostartState = this.autostart.setEnabled(Boolean(enabled));
    this.#installMenu();
    this.#refreshTrayMenu();
    this.broadcastState();
    return this.autostartState;
  }

  openPopover() {
    if (this.popoverWindow && !this.popoverWindow.isDestroyed()) {
      this.popoverWindow.show();
      this.popoverWindow.focus();
      return;
    }
    this.popoverWindow = new BrowserWindow({
      width: 360,
      height: 540,
      resizable: false,
      minimizable: false,
      maximizable: false,
      frame: false,
      title: "Cora",
      backgroundColor: "#1b1c1f",
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.popoverWindow.loadFile(join(RENDERER_DIR, "popover.html"));
    this.popoverWindow.on("closed", () => { this.popoverWindow = null; });
  }

  togglePopover() {
    if (this.popoverWindow && !this.popoverWindow.isDestroyed() && this.popoverWindow.isVisible()) {
      this.popoverWindow.hide();
    } else {
      this.openPopover();
    }
  }

  showMainWindow() {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      this.rendererBounds = null;
      this.#createMainWindow();
      this.layoutViews();
    }
    this.mainWindow.show();
    this.mainWindow.focus();
  }

  setMode(mode) {
    this.mode = mode;
    this.layoutViews();
    this.broadcastState();
    if (mode === "local" && (this.localStatus !== null || this._localStatusSeq === 0)) {
      this.refreshLocalStatus().catch(() => {});
    }
  }

  toggleBrowser(open) {
    this.browser.open = Boolean(open);
    if (this.browser.open && this.browser.tabs.length === 0) {
      this.browser.openTab("about:blank").catch(() => {});
    }
    this.layoutViews();
    this.broadcastState();
  }

  async #applyPanelCookie(conn) {
    const part = `persist:space-${conn.id}`;
    const ses = session.fromPartition(part);
    let savedCookie = this.storage.getSessionCookie(conn.server);
    if ((!savedCookie || !savedCookie.value) && (conn.local || isLoopback(conn.server)) && this.localSpace.exists()) {
      try {
        const login = await this.localSpace.signIn();
        if (login?.sessionCookie?.value) {
          savedCookie = login.sessionCookie;
          const token = this.storage.getToken(conn.server);
          if (token) this.storage.saveConnection(conn, token, savedCookie);
        }
      } catch {}
    }
    if (savedCookie && savedCookie.value) {
      try {
        await ses.cookies.set({
          url: savedCookie.url || conn.server,
          name: savedCookie.name,
          value: savedCookie.value,
          path: savedCookie.path || "/",
          httpOnly: Boolean(savedCookie.httpOnly),
          secure: Boolean(savedCookie.secure),
          sameSite: "strict",
          expirationDate: Math.floor((savedCookie.expiresAt || Date.now() + 86400000) / 1000),
        });
      } catch (err) {
        console.error(`[cora] Failed to set panel session cookie for ${conn.server}:`, err?.message || err);
      }
    }
    return part;
  }

  async #ensurePanelView(conn, initialRoute = "") {
    const targetUrl = initialRoute
      ? `${conn.server.replace(/\/+$/, "")}/${initialRoute.replace(/^\/+/, "")}`
      : conn.server;
    const part = await this.#applyPanelCookie(conn);
    if (this.panelViews.has(conn.server)) {
      const existing = this.panelViews.get(conn.server);
      if (initialRoute) existing.webContents.loadURL(targetUrl).catch(() => {});
      return existing;
    }
    const view = new WebContentsView({
      webPreferences: {
        partition: part,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const wc = view.webContents;
    const updateNav = (loadingOverride = null) => {
      const prev = this.panelNav.get(conn.server) || { canGoBack: false, canGoForward: false, loading: false, url: targetUrl };
      const next = {
        canGoBack: Boolean(wc.navigationHistory?.canGoBack?.()),
        canGoForward: Boolean(wc.navigationHistory?.canGoForward?.()),
        loading: loadingOverride === null ? prev.loading : Boolean(loadingOverride),
        url: wc.getURL() || prev.url || targetUrl,
      };
      this.panelNav.set(conn.server, next);
      if (this.storage.selectedServer() === conn.server) this.broadcastState();
    };
    this.panelNav.set(conn.server, { canGoBack: false, canGoForward: false, loading: true, url: targetUrl });
    wc.on("did-start-loading", () => updateNav(true));
    wc.on("did-stop-loading", () => updateNav(false));
    wc.on("did-navigate", () => updateNav(null));
    wc.on("did-navigate-in-page", () => updateNav(null));
    wc.setWindowOpenHandler(({ url }) => {
      if (/^cora:\/\//i.test(url)) { this.handleIncomingUrl(url).catch(() => {}); return { action: "deny" }; }
      if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
      return { action: "deny" };
    });
    wc.on("will-navigate", (event, url) => {
      if (/^cora:\/\//i.test(url)) {
        event.preventDefault();
        this.handleIncomingUrl(url).catch(() => {});
      }
    });
    wc.loadURL(targetUrl).catch(() => {});
    this.panelViews.set(conn.server, view);
    return view;
  }

  layoutViews() {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    const [winW, winH] = this.mainWindow.getContentSize();
    const rb = this.rendererBounds;
    const topY = rb && rb.top > 0 ? rb.top : TOP_BAR_HEIGHT;
    const width = rb && rb.width > 0 ? rb.width : winW;
    const contentH = rb && rb.height > 0 ? rb.height : Math.max(0, winH - topY);
    const chromeH = rb && rb.browserChromeHeight > 0 ? rb.browserChromeHeight : BROWSER_BAR_HEIGHT;
    const selected = this.storage.selectedServer();
    const showBrowser = this.browser.open;
    const splitX = showBrowser ? Math.round(width * 0.54) : width;

    // Detach all panel views except the selected one in panel mode
    const shouldShowPanel = this.mode === "panel" && Boolean(selected) && this.spaces.has(selected) && !this.spaces.get(selected)?.revoked && !this.unrequestedLink && !this.overlayOpen;
    for (const [server, view] of this.panelViews.entries()) {
      const want = shouldShowPanel && server === selected;
      if (want) {
        if (!this.mainWindow.contentView.children.includes(view)) {
          this.mainWindow.contentView.addChildView(view);
        }
        view.setBounds({ x: 0, y: topY, width: splitX, height: contentH });
      } else if (this.mainWindow.contentView.children.includes(view)) {
        this.mainWindow.contentView.removeChildView(view);
      }
    }

    // Side Browser tabs
    const activeTab = showBrowser ? this.browser.activeTab() : null;
    for (const tab of this.browser.tabs) {
      const want = Boolean(activeTab && tab.id === activeTab.id && !this.unrequestedLink && !this.overlayOpen);
      if (want) {
        if (!this.mainWindow.contentView.children.includes(tab.view)) {
          this.mainWindow.contentView.addChildView(tab.view);
        }
        tab.view.setBounds({
          x: splitX,
          y: topY + chromeH,
          width: Math.max(0, width - splitX),
          height: Math.max(0, contentH - chromeH),
        });
      } else if (this.mainWindow.contentView.children.includes(tab.view)) {
        this.mainWindow.contentView.removeChildView(tab.view);
      }
    }
  }

  #attachSpace(conn) {
    this.#detachSpace(conn.server);
    const token = this.storage.getToken(conn.server);
    if (!token) return;
    const client = new CoraClient({ server: conn.server, token });
    const entry = {
      connection: conn,
      client,
      snapshot: null,
      usageHistory: null,
      liveSteps: {}, // traceId -> Step[]
      connected: false,
      revoked: false,
      error: "",
      abortStream: null,
      reconnectTimer: null,
      pollTimer: null,
    };
    this.spaces.set(conn.server, entry);
    this.#ensurePanelView(conn).then(() => this.layoutViews()).catch(() => {});
    this.#refreshEntry(entry).catch(() => {});
    this.#startStream(entry);
    entry.pollTimer = setInterval(() => this.#refreshEntry(entry).catch(() => {}), 30000);
  }

  #detachSpace(server) {
    const prev = this.spaces.get(server);
    if (!prev) return;
    clearTimeout(prev.reconnectTimer);
    clearInterval(prev.pollTimer);
    prev.abortStream?.();
    this.pageBridge.disconnected(server);
    this.spaces.delete(server);
    const view = this.panelViews.get(server);
    if (view) {
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        try { this.mainWindow.contentView.removeChildView(view); } catch {}
      }
      try { view.webContents.close(); } catch {}
      this.panelViews.delete(server);
    }
    this.panelNav.delete(server);
  }

  async #refreshEntry(entry) {
    try {
      const snap = await entry.client.snapshot();
      entry.snapshot = snap;
      entry.revoked = false;
      entry.error = "";
      const rawSpaceName = String(snap.space.name || "").trim();
      const genericLocalName = !rawSpaceName || /^cora$/i.test(rawSpaceName) || /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(rawSpaceName);
      const displayName = Boolean(entry.connection.local) && genericLocalName
        ? t("thisComputer", {}, LOCALE)
        : (rawSpaceName || entry.connection.spaceName);
      if (displayName && displayName !== entry.connection.spaceName) {
        entry.connection.spaceName = displayName;
        this.storage.updateSpaceName(entry.connection.server, displayName);
      }
      if (!entry.usageHistory) {
        entry.client.usage(365).then((u) => {
          entry.usageHistory = u;
          this.broadcastState();
        }).catch(() => {});
      }
      this.broadcastState();
    } catch (error) {
      if (error.unauthorized) {
        entry.revoked = true;
        entry.connected = false;
        entry.abortStream?.();
        this.layoutViews();
      }
      entry.error = error.message || String(error);
      this.broadcastState();
    }
  }

  #startStream(entry, attempt = 0) {
    if (!this.spaces.has(entry.connection.server) || entry.revoked) return;
    entry.abortStream?.();
    entry.abortStream = entry.client.connectEvents({
      pages: true,
      onOpen: () => {
        entry.connected = true;
        this.pageBridge.connected(entry.client);
        this.broadcastState();
      },
      onEvent: (ev) => {
        if (ev.type === "access-revoked") {
          entry.revoked = true;
          entry.connected = false;
          entry.error = "Accesso dell'app non valido o revocato.";
          entry.abortStream?.();
          this.layoutViews();
          this.broadcastState();
          return;
        }
        if (ev.type === "page-command" && ev.payload) {
          this.pageBridge.receive(ev.payload, entry.client);
          return;
        }
        if (ev.type === "trace" && ev.event === "step" && ev.traceId && ev.step) {
          const list = entry.liveSteps[ev.traceId] || [];
          list.push(ev.step);
          if (list.length > 200) list.shift();
          entry.liveSteps[ev.traceId] = list;
          if (entry.snapshot) {
            const agent = entry.snapshot.agents.find((a) => a.id === ev.agentId);
            if (agent) {
              agent.state = "working";
              let liveTurn = agent.live.find((l) => l.traceId === ev.traceId);
              if (!liveTurn) {
                liveTurn = { traceId: ev.traceId, kind: "chat", channelId: ev.channelId, threadName: "", link: "", startedAt: ev.step.at, model: agent.model, goal: "", tokensIn: 0, tokensOut: 0, stepCount: 0, lastStep: ev.step };
                agent.live.unshift(liveTurn);
              }
              liveTurn.lastStep = ev.step;
              liveTurn.stepCount += 1;
            }
          }
          this.broadcastState();
          return;
        }
        if (["trace", "plan", "choice", "agents", "subscription-usage"].includes(ev.type)) {
          this.#refreshEntry(entry).catch(() => {});
        }
      },
      onError: (error) => {
        entry.connected = false;
        if (error?.unauthorized) {
          entry.revoked = true;
          entry.error = error.message;
          this.layoutViews();
          this.broadcastState();
          return;
        }
        this.broadcastState();
        const delay = Math.min(30000, 1000 * (2 ** Math.min(attempt, 5)));
        entry.reconnectTimer = setTimeout(() => this.#startStream(entry, attempt + 1), delay);
      },
    });
  }

  async startPairing(rawAddress) {
    const origin = normalizeOrigin(rawAddress);
    if (!origin) {
      const message = t("invalidSpaceAddress", {}, LOCALE);
      this.pairingState = { status: "failed", error: message, url: "", host: "" };
      this.broadcastState();
      return { ok: false, error: message };
    }
    const state = newState();
    const verifier = newState();
    const challenge = panelChallenge(verifier);
    const host = new URL(origin).host;
    this.pendingPairings.set(state, { server: origin, verifier, createdAt: Date.now() });
    const url = authorizeURL(origin, state, challenge);
    this.pairingState = { status: "waiting", error: "", url, host };
    this.broadcastState();
    if (!CUSTOM_DATA_DIR) shell.openExternal(url).catch(() => {});
    return { ok: true, url, state, challenge, host };
  }

  cancelPairing() {
    this.pendingPairings.clear();
    this.pairingState = { status: "idle", error: "", url: "", host: "" };
    this.broadcastState();
    return { ok: true };
  }

  reopenPairing() {
    const url = this.pairingState?.url || "";
    if (!url || !/^https?:\/\//i.test(url)) return { ok: false };
    if (!CUSTOM_DATA_DIR) shell.openExternal(url).catch(() => {});
    return { ok: true, url };
  }

  async handleIncomingUrl(rawUrl) {
    let link;
    try { link = parseConnectLink(rawUrl); } catch (error) {
      this.pairingState = { status: "failed", error: error.message, url: "", host: "" };
      this.broadcastState();
      return { ok: false, error: error.message };
    }
    this.showMainWindow();
    const pending = link.state ? this.pendingPairings.get(link.state) : null;
    if (pending && pending.server === link.server) {
      this.pendingPairings.delete(link.state);
      return this.#completePairing(link, pending.verifier);
    }
    this.unrequestedLink = link;
    this.layoutViews();
    this.broadcastState();
    return { ok: true, needsConfirmation: true, server: link.server };
  }

  async #completePairing(link, verifier = "") {
    const host = new URL(link.server).host;
    this.pairingState = { status: "connecting", error: "", url: "", host };
    this.broadcastState();
    try {
      const deviceName = hostname() || (process.platform === "win32" ? "Windows" : "Linux");
      const platformLabel = process.platform === "win32" ? `Windows ${release()}` : `Linux ${release()}`;
      const { paired, sessionCookie } = await exchangePairing(link, {
        deviceName,
        platform: platformLabel,
        panelVerifier: verifier || "",
      });
      const conn = this.storage.saveConnection({
        server: link.server,
        spaceName: host,
        userName: paired.user?.name || "",
        email: paired.user?.email || "",
        deviceId: paired.device?.id || "",
        local: link.server === LOCAL_SERVER,
      }, paired.token, sessionCookie);
      this.unrequestedLink = null;
      this.pairingState = { status: "idle", error: "", url: "", host: "" };
      this.#attachSpace(conn);
      await this.#ensurePanelView(conn).catch(() => {});
      this.mode = "panel";
      this.layoutViews();
      this.broadcastState();
      this.showMainWindow();
      return { ok: true, connection: conn, hasSessionCookie: Boolean(sessionCookie) };
    } catch (error) {
      this.unrequestedLink = null;
      this.pairingState = { status: "failed", error: error.message || String(error), url: "", host: "" };
      this.layoutViews();
      this.broadcastState();
      return { ok: false, error: error.message || String(error) };
    }
  }

  togglePin(server, accountId) {
    const pins = this.storage.togglePinned(server, accountId);
    this.broadcastState();
    return { ok: true, pinnedAccounts: pins };
  }

  async refreshAllSpaces() {
    await Promise.all([...this.spaces.values()].map((entry) => this.#refreshEntry(entry).catch(() => {})));
  }

  publishBarState(state, { running = true } = {}) {
    if (process.platform !== "linux" && !BAR_STATE_OVERRIDE) return;
    if (CUSTOM_DATA_DIR && !BAR_STATE_OVERRIDE) return;
    try {
      const snap = buildBarSnapshot({
        spaces: state?.spaces || [],
        pinsByServer: this.storage.allPins(),
        appVersion: APP_VERSION,
        pid: running ? process.pid : 0,
        appCommand: resolveAppCommand(),
        running,
        update: state?.update || null,
        autostart: state?.autostart || this.autostartState,
      });
      writeBarState(snap, BAR_STATE_OVERRIDE ? { path: BAR_STATE_OVERRIDE } : {});
    } catch {}
  }

  async refreshSelected() {
    const selected = this.storage.selectedServer();
    const entry = selected ? this.spaces.get(selected) : null;
    if (entry) await this.#refreshEntry(entry);
  }

  async refreshLocalStatus() {
    const seq = ++this._localStatusSeq;
    try {
      const status = await this.localSpace.status();
      if (seq === this._localStatusSeq) {
        this.localStatus = status;
        this.localStatusError = "";
        this.broadcastState();
      }
      return this.localStatus;
    } catch (error) {
      if (seq === this._localStatusSeq) {
        this.localStatusError = error?.message || String(error);
        this.broadcastState();
      }
      return this.localStatus;
    }
  }


  async ensureLocalSpaceConnected({ select = false, route = "", onStep = null } = {}) {
    if (!this.localSpace.exists()) return { ok: false, exists: false };
    const port = this.localSpace.port();
    const origin = this.localSpace.localServerOrigin(port);
    const health = await this.localSpace.probeHealth(port);
    if (!health) return { ok: false, exists: true, running: false, server: origin };

    const prevSelected = this.storage.selectedServer();
    const existingConn = this.storage.listSpaces().find((s) => s.server === origin) || null;
    const existingEntry = this.spaces.get(origin) || null;
    const hasToken = Boolean(this.storage.getToken(origin));
    let conn = existingConn;

    if (!existingConn || !hasToken || existingEntry?.revoked) {
      onStep?.("signin", "running", { activity: origin });
      let login;
      try {
        login = await this.localSpace.signIn({ port });
        onStep?.("signin", "done", { activity: origin });
      } catch (err) {
        onStep?.("signin", "failed", { error: err.message || String(err) });
        throw err;
      }

      onStep?.("connect", "running", { activity: t("thisComputer", {}, LOCALE) });
      try {
        const deviceName = hostname() || (process.platform === "win32" ? "Windows" : "Linux");
        const platformLabel = process.platform === "win32" ? `Windows ${release()}` : `Linux ${release()}`;
        const { paired, sessionCookie } = await this.localSpace.pairApp({
          port,
          deviceName,
          platform: platformLabel,
        });
        conn = this.storage.saveConnection({
          server: origin,
          spaceName: t("thisComputer", {}, LOCALE),
          userName: paired.user?.name || "",
          email: paired.user?.email || "",
          deviceId: paired.device?.id || "",
          local: true,
        }, paired.token, sessionCookie || login.sessionCookie);
        if (!select && prevSelected && prevSelected !== origin) {
          this.storage.setSelected(prevSelected);
        }
        this.#attachSpace(conn);
        await this.#ensurePanelView(conn, route);
        onStep?.("connect", "done", { activity: conn.spaceName });
      } catch (err) {
        onStep?.("connect", "failed", { error: err.message || String(err) });
        throw err;
      }
    } else {
      onStep?.("signin", "running", { activity: origin });
      try {
        const login = await this.localSpace.signIn({ port });
        if (login?.sessionCookie?.value) {
          const token = this.storage.getToken(origin);
          if (token) {
            this.storage.saveConnection({ ...existingConn, local: true }, token, login.sessionCookie);
            if (!select && prevSelected && prevSelected !== origin) {
              this.storage.setSelected(prevSelected);
            }
          }
        }
        onStep?.("signin", "done", { activity: origin });
      } catch {
        onStep?.("signin", "done", { activity: origin });
      }
      onStep?.("connect", "running", { activity: existingConn.spaceName || t("thisComputer", {}, LOCALE) });
      if (!existingEntry) this.#attachSpace(existingConn);
      await this.#ensurePanelView(existingConn, route);
      onStep?.("connect", "done", { activity: existingConn.spaceName || t("thisComputer", {}, LOCALE) });
    }

    if (select) {
      this.storage.setSelected(origin);
      this.mode = "panel";
      this.layoutViews();
    }
    this.broadcastState();
    return { ok: true, server: origin, connection: conn };
  }

  async checkForUpdates() {
    try {
      const result = await checkLatestRelease({ currentVersion: APP_VERSION });
      this.updateState = {
        ...result,
        stage: "idle",
        percent: 0,
        dismissed: false,
        error: "",
        verifiedPath: "",
        installMode: "",
      };
    } catch (error) {
      this.updateState = {
        status: "error",
        stage: "error",
        percent: 0,
        release: null,
        dismissed: false,
        error: error.message,
        verifiedPath: "",
        installMode: "",
      };
    }
    this.broadcastState();
    return this.updateState;
  }

  async installUpdate() {
    if (this.updateState.stage === "downloading" || this.updateState.stage === "verifying" || this.updateState.stage === "installing") {
      return this.updateState;
    }
    if (!this.updateState.release) {
      await this.checkForUpdates();
    }
    const release = this.updateState.release;
    if (!release || this.updateState.status !== "update-available") {
      this.updateState = {
        ...this.updateState,
        stage: "error",
        error: "No newer release available to install",
      };
      this.broadcastState();
      return this.updateState;
    }
    try {
      const destDir = join(app.getPath("userData"), "updates");
      const verified = await downloadAndVerifyUpdate({
        currentVersion: APP_VERSION,
        release,
        destDir,
        onProgress: ({ stage, percent }) => {
          this.updateState = {
            ...this.updateState,
            stage,
            percent: typeof percent === "number" ? percent : this.updateState.percent,
            error: "",
          };
          this.broadcastState();
        },
      });
      this.updateState = { ...this.updateState, stage: "installing", percent: 100, verifiedPath: verified.filePath };
      this.broadcastState();
      const installed = await installVerifiedUpdateAsync({
        filePath: verified.filePath,
        version: release.version,
        relaunchCommand: resolveAppCommand(),
      });
      this.updateState = {
        ...this.updateState,
        stage: "installed",
        percent: 100,
        error: "",
        verifiedPath: verified.filePath,
        installMode: installed.mode,
      };
      this.broadcastState();
      if (installed.shouldQuit && process.env.CORA_UPDATE_DRY_INSTALL !== "1") {
        setTimeout(() => app.quit(), 150);
      }
      return this.updateState;
    } catch (error) {
      this.updateState = {
        ...this.updateState,
        stage: "error",
        error: error.message || String(error),
      };
      this.broadcastState();
      return this.updateState;
    }
  }

  buildState() {
    const selected = this.storage.selectedServer();
    const spaces = this.storage.listSpaces().map((conn) => {
      const entry = this.spaces.get(conn.server);
      const dismissed = this.storage.dismissedFor(conn.server);
      const snapshot = entry?.snapshot
        ? {
            ...entry.snapshot,
            choices: (entry.snapshot.choices || []).filter((c) => !dismissed.has(c.id)),
          }
        : null;
      return {
        connection: conn,
        pinnedAccounts: this.storage.pinnedFor(conn.server),
        connected: Boolean(entry?.connected),
        revoked: Boolean(entry?.revoked),
        error: entry?.error || "",
        snapshot,
        usageHistory: entry?.usageHistory || null,
        liveSteps: entry?.liveSteps || {},
      };
    });
    return {
      version: APP_VERSION,
      platform: process.platform,
      locale: LOCALE,
      dict: getDictionary(LOCALE),
      mode: this.mode,
      selectedServer: selected,
      spaces,
      pairing: this.pairingState,
      unrequested: this.unrequestedLink ? { server: this.unrequestedLink.server, host: new URL(this.unrequestedLink.server).host } : null,
      update: this.updateState,
      autostart: this.autostartState,
      localSpace: this.localStatus,
      localStatusError: this.localStatusError,
      localProgress: this.localProgress,
      localWizard: this.localWizard,
      panelNav: (selected && this.panelNav.get(selected)) || { canGoBack: false, canGoForward: false, loading: false, url: selected || "" },
      browser: {
        open: this.browser.open,
        tabs: this.browser.listTabs(),
        agentBanner: this.browser.agentBanner,
      },
    };
  }

  broadcastState() {
    const state = this.buildState();
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send("cora:state", state);
    }
    if (this.popoverWindow && !this.popoverWindow.isDestroyed()) {
      this.popoverWindow.webContents.send("cora:state", state);
    }
    if (this.tray) {
      const working = state.spaces.reduce((sum, s) => sum + (s.snapshot?.agents?.filter((a) => a.state === "working").length || 0), 0);
      this.tray.setToolTip(working > 0 ? `Cora · ${working} working` : "Cora");
    }
    this.publishBarState(state, { running: true });
  }

  #registerIpc() {
    ipcMain.on("cora:layout-bounds", (_e, bounds) => {
      if (bounds && bounds.width > 0 && bounds.height > 0) {
        this.rendererBounds = bounds;
        this.layoutViews();
      }
    });
    ipcMain.handle("cora:get-state", () => this.buildState());
    ipcMain.handle("cora:set-mode", (_e, mode) => {
      this.overlayOpen = false;
      if (mode === "local" && !this.localWizard.active) {
        this.localWizard = { active: false, finished: false, failed: false, steps: {}, error: "" };
      }
      this.setMode(mode);
      return { ok: true };
    });
    ipcMain.handle("cora:set-overlay-open", async (_e, open) => {
      const want = Boolean(open);
      let backdropDataUrl = "";
      if (want && !this.overlayOpen && this.mode === "panel") {
        const selected = this.storage.selectedServer();
        const view = selected ? this.panelViews.get(selected) : null;
        if (view && this.mainWindow && !this.mainWindow.isDestroyed() && this.mainWindow.contentView.children.includes(view)) {
          try {
            backdropDataUrl = await Promise.race([
              view.webContents.capturePage().then((img) => img.toDataURL()),
              new Promise((resolve) => setTimeout(() => resolve(""), 90)),
            ]);
          } catch {}
        }
      }
      this.overlayOpen = want;
      this.layoutViews();
      return { ok: true, backdropDataUrl };
    });
    ipcMain.handle("cora:select-space", async (_e, server) => {
      this.overlayOpen = false;
      this.storage.setSelected(server);
      if (this.mode === "connect" || this.mode === "local") this.mode = "panel";
      const conn = this.storage.listSpaces().find((s) => s.server === server);
      if (conn && (conn.local || isLoopback(conn.server)) && this.localSpace.exists()) {
        const health = await this.localSpace.probeHealth(this.localSpace.port());
        if (!health) {
          this.setMode("local");
          return { ok: true, needsStart: true };
        }
        await this.ensureLocalSpaceConnected({ select: true }).catch(() => {});
      }
      this.layoutViews();
      this.broadcastState();
      return { ok: true };
    });
    ipcMain.handle("cora:select-local-space", async () => {
      this.overlayOpen = false;
      if (!this.localSpace.exists()) {
        this.localWizard = { active: false, finished: false, failed: false, steps: {}, error: "" };
        this.setMode("local");
        return { ok: true, needsCreate: true };
      }
      const health = await this.localSpace.probeHealth(this.localSpace.port());
      if (health) {
        await this.ensureLocalSpaceConnected({ select: true });
        return { ok: true, opened: true };
      }
      this.localWizard = { active: false, finished: false, failed: false, steps: {}, error: "" };
      this.setMode("local");
      return { ok: true, needsStart: true };
    });
    ipcMain.handle("cora:panel-back", () => {
      const selected = this.storage.selectedServer();
      const view = selected ? this.panelViews.get(selected) : null;
      if (view?.webContents.navigationHistory?.canGoBack?.()) view.webContents.navigationHistory.goBack();
      return { ok: true };
    });
    ipcMain.handle("cora:panel-forward", () => {
      const selected = this.storage.selectedServer();
      const view = selected ? this.panelViews.get(selected) : null;
      if (view?.webContents.navigationHistory?.canGoForward?.()) view.webContents.navigationHistory.goForward();
      return { ok: true };
    });
    ipcMain.handle("cora:panel-reload", async () => {
      const selected = this.storage.selectedServer();
      const view = selected ? this.panelViews.get(selected) : null;
      view?.webContents.reload();
      const entry = selected ? this.spaces.get(selected) : null;
      if (entry) await this.#refreshEntry(entry).catch(() => {});
      return { ok: true };
    });
    ipcMain.handle("cora:panel-open-external", () => {
      const selected = this.storage.selectedServer();
      const view = selected ? this.panelViews.get(selected) : null;
      const url = view?.webContents.getURL() || selected || "";
      if (/^https?:\/\//i.test(url) && !CUSTOM_DATA_DIR) shell.openExternal(url).catch(() => {});
      return { ok: true, url };
    });
    ipcMain.handle("cora:toggle-pin", (_e, { server, accountId }) => this.togglePin(server, accountId));
    ipcMain.handle("cora:refresh-space", async (_e, server) => {
      const entry = this.spaces.get(server || this.storage.selectedServer());
      if (entry) await this.#refreshEntry(entry);
      return { ok: true };
    });
    ipcMain.handle("cora:start-pairing", (_e, address) => this.startPairing(address));
    ipcMain.handle("cora:cancel-pairing", () => this.cancelPairing());
    ipcMain.handle("cora:reopen-pairing", () => this.reopenPairing());
    ipcMain.handle("cora:connect-link", (_e, link) => this.handleIncomingUrl(link));
    ipcMain.handle("cora:confirm-unrequested", async (_e, accept) => {
      const pending = this.unrequestedLink;
      this.unrequestedLink = null;
      this.layoutViews();
      if (!accept || !pending) { this.broadcastState(); return { ok: false }; }
      return this.#completePairing(pending);
    });
    ipcMain.handle("cora:disconnect-space", async (_e, server) => {
      const entry = this.spaces.get(server);
      if (entry) await entry.client.signOut().catch(() => {});
      this.#detachSpace(server);
      this.storage.removeConnection(server);
      if (this.spaces.size === 0) this.mode = "connect";
      this.layoutViews();
      this.broadcastState();
      return { ok: true };
    });
    ipcMain.handle("cora:answer-choice", async (_e, { server, choiceId, index }) => {
      const entry = this.spaces.get(server);
      if (!entry) throw new Error("Space not connected");
      const res = await entry.client.answerChoice(choiceId, index);
      await this.#refreshEntry(entry);
      return res;
    });
    ipcMain.handle("cora:dismiss-choice", async (_e, { server, choiceId }) => {
      const entry = this.spaces.get(server);
      if (!entry) throw new Error("Space not connected");
      const remote = await entry.client.dismissChoice(choiceId);
      if (!remote) this.storage.markDismissed(server, choiceId);
      await this.#refreshEntry(entry);
      return { ok: true, remote };
    });
    ipcMain.handle("cora:close-plan", async (_e, { server, plan }) => {
      const entry = this.spaces.get(server);
      if (!entry) throw new Error("Space not connected");
      const res = await entry.client.closePlan(plan);
      await this.#refreshEntry(entry);
      return res;
    });
    ipcMain.handle("cora:load-more-plans", async (_e, server) => {
      const entry = this.spaces.get(server);
      const cursor = entry?.snapshot?.plans?.next;
      if (!entry || !cursor) return { ok: false };
      const more = await entry.client.plans(cursor);
      entry.snapshot.plans.history.push(...more.history);
      entry.snapshot.plans.next = more.next;
      this.broadcastState();
      return { ok: true };
    });
    ipcMain.handle("cora:browser-toggle", (_e, open) => { this.toggleBrowser(open); return { ok: true }; });
    ipcMain.handle("cora:browser-new-tab", (_e, url) => this.browser.openTab(url || "about:blank").then((t) => ({ id: t.id })));
    ipcMain.handle("cora:browser-navigate", async (_e, url) => {
      const active = this.browser.activeTab();
      if (!active) return this.browser.openTab(url).then((t) => ({ id: t.id }));
      await active.view.webContents.loadURL(normalizeBrowserAddress(url)).catch(() => {});
      this.broadcastState();
      return { id: active.id };
    });
    ipcMain.handle("cora:browser-select-tab", (_e, tabId) => { this.browser.selectTab(tabId); return { ok: true }; });
    ipcMain.handle("cora:browser-close-tab", (_e, tabId) => { this.browser.closeTab(tabId); return { ok: true }; });
    ipcMain.handle("cora:browser-back", () => {
      const active = this.browser.activeTab();
      if (active?.view.webContents.navigationHistory.canGoBack()) active.view.webContents.navigationHistory.goBack();
      return { ok: true };
    });
    ipcMain.handle("cora:browser-reload", () => {
      this.browser.activeTab()?.view.webContents.reload();
      return { ok: true };
    });
    ipcMain.handle("cora:check-update", () => this.checkForUpdates());
    ipcMain.handle("cora:install-update", () => this.installUpdate());
    ipcMain.handle("cora:dismiss-update", () => { this.updateState.dismissed = true; this.broadcastState(); return { ok: true }; });
    ipcMain.handle("cora:open-external", (_e, url) => {
      if (/^https?:\/\//i.test(String(url || ""))) return shell.openExternal(url);
      return false;
    });
    ipcMain.handle("cora:open-main", (_e, mode) => {
      if (mode) this.setMode(mode);
      this.showMainWindow();
      return { ok: true };
    });
    ipcMain.handle("cora:local-status", () => this.refreshLocalStatus());
    ipcMain.handle("cora:local-wizard-reset", () => {
      if (!this.localWizard.active) {
        this.localWizard = { active: false, finished: false, failed: false, steps: {}, error: "" };
        this.broadcastState();
      }
      return { ok: true };
    });
    ipcMain.handle("cora:local-create", async () => {
      if (this.localWizard.active) return { ok: false, busy: true };
      const updateWizardStep = (id, status, extra = {}) => {
        this.localWizard = {
          ...this.localWizard,
          steps: {
            ...this.localWizard.steps,
            [id]: { ...(this.localWizard.steps[id] || {}), status, ...extra },
          },
        };
        this.broadcastState();
      };
      this.localWizard = { active: true, finished: false, failed: false, steps: {}, error: "" };
      this.localProgress = { busy: true, step: "Starting local space…", error: "" };
      this.broadcastState();
      try {
        const result = await this.localSpace.createAndStart({
          onProgress: (stepText) => {
            this.localProgress = { busy: true, step: stepText, error: "" };
            this.broadcastState();
          },
          onStep: ({ id, status, ...extra }) => {
            updateWizardStep(id, status, extra);
          },
        });
        const connected = await this.ensureLocalSpaceConnected({
          select: false,
          route: result.created ? "#/new" : "",
          onStep: updateWizardStep,
        });
        this.localProgress = { busy: false, step: "", error: "" };
        this.localWizard = { ...this.localWizard, active: false, finished: true, failed: false, error: "" };
        const status = await this.refreshLocalStatus();
        this.broadcastState();
        if (connected?.ok && process.env.CORA_LOCAL_NO_AUTO_PANEL !== "1") {
          setTimeout(() => {
            if (this.mode === "local" && this.localWizard.finished) {
              this.storage.setSelected(connected.server);
              this.localWizard = { active: false, finished: false, failed: false, steps: {}, error: "" };
              this.mode = "panel";
              this.layoutViews();
              this.broadcastState();
            }
          }, 700);
        }
        return { ...status, ...result, connected: Boolean(connected?.ok), server: connected?.server || "" };
      } catch (error) {
        const errMsg = error.message || String(error);
        this.localProgress = { busy: false, step: "", error: errMsg };
        this.localWizard = { ...this.localWizard, active: false, finished: false, failed: true, error: errMsg };
        const status = await this.refreshLocalStatus();
        return { ...status, ok: false, error: errMsg };
      }
    });
    ipcMain.handle("cora:local-stop", async () => {
      this.localProgress = { busy: true, step: "Stopping local space…", error: "" };
      this.broadcastState();
      try {
        await this.localSpace.stop();
        this.localProgress = { busy: false, step: "", error: "" };
      } catch (error) {
        this.localProgress = { busy: false, step: "", error: error.message || String(error) };
      }
      return this.refreshLocalStatus();
    });
    ipcMain.handle("cora:local-open", async () => {
      const status = await this.refreshLocalStatus();
      const connected = await this.ensureLocalSpaceConnected({ select: true });
      return { ok: Boolean(connected?.ok), url: `http://127.0.0.1:${status.port}`, inApp: true };
    });
    ipcMain.handle("cora:local-open-external", async () => {
      const status = await this.refreshLocalStatus();
      const url = `http://127.0.0.1:${status.port}`;
      if (!CUSTOM_DATA_DIR) shell.openExternal(url).catch(() => {});
      return { ok: true, url };
    });
    ipcMain.handle("cora:get-autostart", () => this.refreshAutostart());
    ipcMain.handle("cora:set-autostart", (_e, enabled) => this.setAutostart(Boolean(enabled)));
    ipcMain.handle("cora:quit", () => { app.quit(); return { ok: true }; });
  }
}

const instance = new CoraDesktopApp();
app.whenReady().then(() => instance.start());
app.on("before-quit", () => {
  if (instance.updateTimer) {
    clearInterval(instance.updateTimer);
    instance.updateTimer = null;
  }
  for (const entry of instance.spaces.values()) {
    try { entry.sseClose?.(); } catch {}
  }
  try { instance.publishBarState(instance.buildState(), { running: false }); } catch {}
});
app.on("window-all-closed", () => {
  if (CUSTOM_DATA_DIR || (!instance.tray && !instance.omarchyBarActive)) app.quit();
});
