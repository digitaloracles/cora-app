import { buildHeatmap, formatTokens, quotaLevel } from "../core/models.mjs";
import { describeLocalSpaceView } from "../core/local-space-view.mjs";
import { icon, providerIcon } from "./icons.mjs";

let state = null;
let selectedAgentId = null;
let pendingClosePlan = null;
let spaceMenuOpen = false;
let overlayBackdropUrl = "";
let overlayRequested = false;
let draftSpaceAddr = "";
let draftConnectLink = "";
let manualLinkOpen = false;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

function tr(key, vars = {}) {
  let text = state?.dict?.[key] ?? key;
  for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
  return text;
}

function isLocalConnection(conn) {
  if (!conn) return false;
  if (conn.local) return true;
  if (state?.localSpace?.exists && state.localSpace.port) {
    try {
      const u = new URL(conn.server);
      const isLoop = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1";
      const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
      return isLoop && port === Number(state.localSpace.port);
    } catch {
      return false;
    }
  }
  return false;
}

function currentSpace() {
  if (!state) return null;
  return state.spaces.find((s) => s.connection.server === state.selectedServer) || state.spaces[0] || null;
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return String(url || ""); }
}

function avatarHtml(agent, serverOrigin) {
  const initial = (agent.name || "?").slice(0, 1).toUpperCase();
  const workingClass = agent.state === "working" ? "working-ring" : "";
  const img = agent.avatar ? `<img src="${esc(serverOrigin + agent.avatar)}" alt="" />` : esc(initial);
  return `<div class="avatar ${workingClass}" style="background:${esc(agent.color)};--agent-color:${esc(agent.color)}">${img}</div>`;
}

async function syncOverlay(open) {
  const want = Boolean(open);
  if (want === overlayRequested) return;
  overlayRequested = want;
  if (!want) {
    overlayBackdropUrl = "";
    try { await window.coraDesktop.setOverlayOpen(false); } catch {}
    return;
  }
  try {
    const res = await window.coraDesktop.setOverlayOpen(true);
    if (overlayRequested) {
      overlayBackdropUrl = res?.backdropDataUrl || "";
      renderSpaceMenu();
    }
  } catch {}
}

async function setSpaceMenuOpen(open) {
  const next = Boolean(open);
  if (spaceMenuOpen === next) return;
  spaceMenuOpen = next;
  if (next) {
    await syncOverlay(true);
  } else if (!pendingClosePlan && !state?.unrequested) {
    await syncOverlay(false);
  }
  renderTopbar();
  renderSpaceMenu();
}

function renderTopbar() {
  const bar = $("topbar");
  const space = currentSpace();
  const inLocalMode = state.mode === "local";
  const inConnectMode = state.mode === "connect";
  const isLocalActive = inLocalMode || (space && isLocalConnection(space.connection));
  const switcherTitle = inLocalMode
    ? tr("thisComputer")
    : (space ? space.connection.spaceName : (inConnectMode ? tr("connectSpace") : tr("appName")));
  let dotClass = "";
  if (inLocalMode) {
    dotClass = state.localSpace?.running ? "connected" : (state.localWizard?.active ? "connecting" : "");
  } else if (space) {
    dotClass = space.revoked ? "error" : (space.connected ? "connected" : "connecting");
  }

  const workingCount = space?.snapshot?.agents?.filter((a) => a.state === "working").length || 0;
  const openPlanCount = space?.snapshot?.plans?.open?.length || 0;

  const upd = state.update;
  let updateChip = "";
  if (upd?.status === "update-available" && !upd.dismissed && upd.release) {
    let chipIcon = icon("arrowDownCircle", { size: 13 });
    let chipLabel = tr("updateChipAvailable", { version: upd.release.version });
    if (upd.stage === "downloading") {
      chipIcon = icon("loader", { size: 13, spin: true });
      chipLabel = upd.percent > 0 ? tr("downloadingUpdatePct", { percent: upd.percent }) : tr("downloadingUpdate");
    } else if (upd.stage === "verifying") {
      chipIcon = icon("loader", { size: 13, spin: true });
      chipLabel = tr("verifyingUpdate");
    } else if (upd.stage === "installing") {
      chipIcon = icon("loader", { size: 13, spin: true });
      chipLabel = tr("installingUpdate");
    } else if (upd.stage === "installed") {
      chipIcon = icon("checkCircle", { size: 13 });
      chipLabel = tr("updateReady");
    } else if (upd.stage === "error") {
      chipIcon = icon("alertTriangle", { size: 13 });
      chipLabel = tr("tryAgain");
    }
    updateChip = `<button class="update-chip" id="update-chip" data-action="open-update" data-update-stage="${esc(upd.stage || "idle")}" title="${esc(upd.error || tr("updateAvailable", { version: upd.release.version }))}">${chipIcon}<span>${esc(chipLabel)}</span></button>`;
  }

  const panelNav = state.panelNav || { canGoBack: false, canGoForward: false, loading: false };
  const showPanelNav = state.mode === "panel" && Boolean(space) && !space.revoked;
  const tabCount = state.browser?.tabs?.length || 0;

  bar.innerHTML = `
    <div class="brand-mark"><img src="../../assets/icon.svg" alt="Cora" /></div>
    <button type="button" class="space-switcher" id="space-switcher-btn" aria-haspopup="menu" aria-expanded="${spaceMenuOpen ? "true" : "false"}" title="${esc(tr("spacesMenuLabel"))}">
      <span class="space-dot ${dotClass}"></span>
      ${icon(isLocalActive ? "laptop" : "globe", { size: 13 })}
      <span class="space-switcher-label">${esc(switcherTitle)}</span>
      ${icon("chevronsUpDown", { size: 12, className: "muted" })}
    </button>
    <nav class="nav-pills" role="tablist">
      <button class="nav-pill ${state.mode === "panel" ? "active" : ""}" data-mode="panel">
        ${icon("layoutPanel", { size: 13 })}<span>${esc(tr("panel"))}</span>
      </button>
      <button class="nav-pill ${state.mode === "live" ? "active" : ""}" data-mode="live">
        ${icon("activity", { size: 13 })}<span>${esc(tr("live"))}</span>${workingCount > 0 ? `<span class="nav-pill-count working">${workingCount}</span>` : ""}
      </button>
      <button class="nav-pill ${state.mode === "plans" ? "active" : ""}" data-mode="plans">
        ${icon("listChecks", { size: 13 })}<span>${esc(tr("plans"))}</span>${openPlanCount > 0 ? `<span class="nav-pill-count">${openPlanCount}</span>` : ""}
      </button>
    </nav>
    ${showPanelNav ? `
      <div class="panel-nav-group">
        <button type="button" class="icon-btn" id="panel-back" aria-label="${esc(tr("back"))}" title="${esc(tr("back"))}" ${panelNav.canGoBack ? "" : "disabled"}>${icon("chevronLeft", { size: 14 })}</button>
        <button type="button" class="icon-btn" id="panel-forward" aria-label="${esc(tr("forward"))}" title="${esc(tr("forward"))}" ${panelNav.canGoForward ? "" : "disabled"}>${icon("chevronRight", { size: 14 })}</button>
        <button type="button" class="icon-btn" id="panel-reload" aria-label="${esc(tr("reload"))}" title="${esc(tr("reload"))}">${icon("rotateCw", { size: 13, spin: Boolean(panelNav.loading) })}</button>
      </div>
    ` : ""}
    <div class="spacer"></div>
    ${updateChip}
    ${showPanelNav ? `<button type="button" class="icon-btn" id="panel-open-external" aria-label="${esc(tr("openExternalBrowser"))}" title="${esc(tr("openExternalBrowser"))}">${icon("externalLink", { size: 14 })}</button>` : ""}
    ${space && !showPanelNav ? `<button type="button" class="icon-btn" data-action="refresh" aria-label="${esc(tr("refresh"))}" title="${esc(tr("refresh"))}">${icon("rotateCw", { size: 14 })}</button>` : ""}
    <button type="button" class="btn-subtle small" data-action="toggle-browser" aria-pressed="${state.browser.open ? "true" : "false"}">
      ${icon("panelRight", { size: 13 })}<span>${esc(tr("browser"))}${tabCount ? ` (${tabCount})` : ""}</span>
    </button>
  `;

  $("space-switcher-btn")?.addEventListener("click", () => {
    setSpaceMenuOpen(!spaceMenuOpen);
  });
  bar.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await setSpaceMenuOpen(false);
      window.coraDesktop.setMode(btn.dataset.mode);
    });
  });
  $("panel-back")?.addEventListener("click", () => window.coraDesktop.panelBack());
  $("panel-forward")?.addEventListener("click", () => window.coraDesktop.panelForward());
  $("panel-reload")?.addEventListener("click", () => window.coraDesktop.panelReload());
  $("panel-open-external")?.addEventListener("click", () => window.coraDesktop.panelOpenExternal());
  bar.querySelector('[data-action="refresh"]')?.addEventListener("click", () => window.coraDesktop.refreshSpace(state.selectedServer));
  bar.querySelector('[data-action="toggle-browser"]')?.addEventListener("click", async () => {
    await setSpaceMenuOpen(false);
    window.coraDesktop.toggleBrowser(!state.browser.open);
  });
  bar.querySelector('[data-action="open-update"]')?.addEventListener("click", () => {
    if (["downloading", "verifying", "installing"].includes(state.update?.stage)) return;
    window.coraDesktop.installUpdate();
  });
}

function renderSpaceMenu() {
  const root = $("space-menu-root");
  if (!spaceMenuOpen || !state) {
    root.innerHTML = "";
    return;
  }
  const connectedSpaces = [...(state.spaces || [])].sort((a, b) => {
    const al = isLocalConnection(a.connection) ? 0 : 1;
    const bl = isLocalConnection(b.connection) ? 0 : 1;
    return al - bl;
  });
  const hasConnectedLocal = connectedSpaces.some((s) => isLocalConnection(s.connection));
  const localDiskExists = Boolean(state.localSpace?.exists);
  const hasAnyLocal = localDiskExists;

  const spaceRows = connectedSpaces.map((s) => {
    const local = isLocalConnection(s.connection);
    const active = state.mode !== "local" && state.mode !== "connect" && s.connection.server === state.selectedServer;
    const dotCls = s.revoked ? "error" : (s.connected ? "connected" : "connecting");
    return `
      <button type="button" class="space-menu-item ${active ? "active" : ""}" role="menuitem" data-select-space="${esc(s.connection.server)}">
        <span class="space-menu-icon">${icon(local ? "laptop" : "globe", { size: 15 })}</span>
        <span class="space-menu-item-body">
          <span class="space-menu-item-title">${esc(s.connection.spaceName)}</span>
          <span class="space-menu-item-sub">${esc(hostOf(s.connection.server))}</span>
        </span>
        <span class="space-dot ${dotCls}"></span>
        ${active ? `<span class="space-menu-check">${icon("check", { size: 14 })}</span>` : ""}
      </button>
    `;
  }).join("");

  const diskLocalRow = !hasConnectedLocal && localDiskExists ? `
    <button type="button" class="space-menu-item ${state.mode === "local" ? "active" : ""}" role="menuitem" data-select-local-disk="1">
      <span class="space-menu-icon">${icon("laptop", { size: 15 })}</span>
      <span class="space-menu-item-body">
        <span class="space-menu-item-title">${esc(tr("thisComputer"))}</span>
        <span class="space-menu-item-sub">${esc(state.localSpace?.running ? `127.0.0.1:${state.localSpace.port}` : tr("localStoppedHint"))}</span>
      </span>
      <span class="space-dot ${state.localSpace?.running ? "connected" : ""}"></span>
    </button>
  ` : "";

  root.innerHTML = `
    <div class="overlay-scrim" id="space-menu-scrim">
      ${overlayBackdropUrl ? `<img class="overlay-backdrop-img" src="${overlayBackdropUrl}" alt="" />` : ""}
    </div>
    <div class="space-menu-popover" id="space-menu" role="menu">
      ${(spaceRows || diskLocalRow) ? `<div class="space-menu-section">${esc(tr("spacesMenuLabel"))}</div>${diskLocalRow}${spaceRows}<div class="space-menu-divider"></div>` : ""}
      ${!hasAnyLocal ? `
        <button type="button" class="space-menu-item" role="menuitem" data-space-action="create-local">
          <span class="space-menu-icon">${icon("laptop", { size: 15 })}</span>
          <span class="space-menu-item-body"><span class="space-menu-item-title">${esc(tr("createLocalSpaceMenu"))}</span></span>
        </button>
      ` : `
        <button type="button" class="space-menu-item" role="menuitem" data-space-action="manage-local">
          <span class="space-menu-icon">${icon("settings", { size: 15 })}</span>
          <span class="space-menu-item-body"><span class="space-menu-item-title">${esc(tr("manageLocalSpaceMenu"))}</span></span>
        </button>
      `}
      <button type="button" class="space-menu-item" role="menuitem" data-space-action="connect-remote">
        <span class="space-menu-icon">${icon("plusCircle", { size: 15 })}</span>
        <span class="space-menu-item-body"><span class="space-menu-item-title">${esc(tr("connectRemoteSpaceMenu"))}</span></span>
      </button>
      ${state.autostart?.supported ? (() => {
        const auto = state.autostart;
        const on = Boolean(auto.enabled);
        const subText = auto.error
          ? auto.error
          : (auto.requiresApproval ? tr("startAtLoginDisabledByOs") : "");
        const subCls = auto.error ? "space-menu-toggle-sub-error" : "space-menu-toggle-sub-warn";
        return `
          <div class="space-menu-divider"></div>
          <button type="button" class="space-menu-item space-menu-toggle" id="space-menu-autostart" role="switch" aria-checked="${on ? "true" : "false"}">
            <span class="space-menu-icon" style="${on ? "color:var(--accent)" : ""}">${icon("power", { size: 15 })}</span>
            <span class="space-menu-item-body">
              <span class="space-menu-item-title">${esc(tr("startAtLogin"))}</span>
              ${subText ? `<span class="space-menu-item-sub ${subCls}">${esc(subText)}</span>` : ""}
            </span>
            <span class="switch-track ${on ? "on" : ""}" aria-hidden="true"><span class="switch-thumb"></span></span>
          </button>
        `;
      })() : ""}
    </div>
  `;

  $("space-menu-scrim")?.addEventListener("click", () => setSpaceMenuOpen(false));
  root.querySelectorAll("[data-select-space]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const server = btn.dataset.selectSpace;
      await setSpaceMenuOpen(false);
      window.coraDesktop.selectSpace(server);
    });
  });
  root.querySelector('[data-select-local-disk="1"]')?.addEventListener("click", async () => {
    await setSpaceMenuOpen(false);
    window.coraDesktop.selectLocalSpace();
  });
  root.querySelector('[data-space-action="create-local"]')?.addEventListener("click", async () => {
    await setSpaceMenuOpen(false);
    window.coraDesktop.setMode("local");
  });
  root.querySelector('[data-space-action="manage-local"]')?.addEventListener("click", async () => {
    await setSpaceMenuOpen(false);
    window.coraDesktop.setMode("local");
  });
  root.querySelector('[data-space-action="connect-remote"]')?.addEventListener("click", async () => {
    await setSpaceMenuOpen(false);
    window.coraDesktop.setMode("connect");
  });
  $("space-menu-autostart")?.addEventListener("click", async () => {
    await window.coraDesktop.setAutostart(!state.autostart?.enabled);
  });
}

function renderBrowserChrome() {
  const ws = $("workspace");
  ws.classList.toggle("browser-open", Boolean(state.browser.open));
  const chrome = $("browser-chrome");
  const empty = $("browser-empty");
  const tabs = state.browser.tabs || [];
  const active = tabs.find((t) => t.shown) || tabs[0] || null;
  const banner = state.browser.agentBanner
    ? `<span class="agent-banner" style="background:${esc(state.browser.agentBanner.color)};color:#15130f">${esc(state.browser.agentBanner.text)}</span>`
    : "";

  chrome.innerHTML = `
    <div class="tab-strip">
      ${tabs.map((tab) => `
        <div class="browser-tab ${tab.shown ? "active" : ""}" data-tab-select="${esc(tab.id)}">
          ${tab.loading ? icon("loader", { size: 11, spin: true }) : icon("globe", { size: 11, className: "muted" })}
          <span class="tab-title">${esc(tab.title || tr("newTab"))}</span>
          <button type="button" class="tab-close" data-tab-close="${esc(tab.id)}" aria-label="Close tab">${icon("x", { size: 11 })}</button>
        </div>
      `).join("")}
      <button type="button" class="icon-btn" id="browser-new-tab" aria-label="${esc(tr("newTab"))}" title="${esc(tr("newTab"))}">${icon("plus", { size: 13 })}</button>
      <div class="spacer"></div>
      ${banner}
    </div>
    <form class="browser-nav" id="browser-nav-form">
      <button type="button" class="icon-btn" id="browser-back" aria-label="${esc(tr("back"))}" title="${esc(tr("back"))}">${icon("chevronLeft", { size: 14 })}</button>
      <button type="button" class="icon-btn" id="browser-reload" aria-label="${esc(tr("reload"))}" title="${esc(tr("reload"))}">${icon("rotateCw", { size: 13 })}</button>
      <input class="url-input" id="browser-url" value="${esc(active?.url || "")}" placeholder="https://..." />
    </form>
  `;
  empty.innerHTML = tabs.length
    ? ""
    : `<div class="panel-placeholder-inner">${icon("panelRight", { size: 24, className: "muted" })}<div>${esc(tr("browserEmpty"))}</div></div>`;

  chrome.querySelectorAll("[data-tab-select]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-tab-close]")) return;
      window.coraDesktop.browserSelectTab(el.dataset.tabSelect);
    });
  });
  chrome.querySelectorAll("[data-tab-close]").forEach((btn) => {
    btn.addEventListener("click", () => window.coraDesktop.browserCloseTab(btn.dataset.tabClose));
  });
  $("browser-new-tab").addEventListener("click", () => window.coraDesktop.browserNewTab("about:blank"));
  $("browser-back").addEventListener("click", () => window.coraDesktop.browserBack());
  $("browser-reload").addEventListener("click", () => window.coraDesktop.browserReload());
  $("browser-nav-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const url = $("browser-url").value.trim();
    if (url) window.coraDesktop.browserNavigate(url);
  });
}

function renderConnectView(pane) {
  const pairing = state.pairing || { status: "idle", error: "", host: "", url: "" };
  const waiting = pairing.status === "waiting";
  const connecting = pairing.status === "connecting";
  const hasSpaces = (state.spaces || []).length > 0;
  pane.innerHTML = `
    <div class="center-card connect-card">
      <div class="connect-head">
        <div class="brand-mark" style="width:38px;height:38px;border-radius:10px"><img src="../../assets/icon.svg" alt="Cora" /></div>
        <div style="flex:1;min-width:0">
          <h1 style="margin:0;font-size:18px;font-weight:600;display:flex;align-items:center;gap:7px">${icon("globe", { size: 17 })}<span>${esc(tr("connectSpace"))}</span></h1>
          <div class="small muted" style="margin-top:2px">${esc(tr("welcomeSubtitle"))}</div>
        </div>
        ${hasSpaces ? `<button type="button" class="btn-subtle small" id="connect-back">${icon("arrowLeft", { size: 13 })}<span>${esc(tr("backToSpace"))}</span></button>` : ""}
      </div>
      <form id="pair-form" class="field-row">
        <input class="text-input" id="space-addr" value="${esc(draftSpaceAddr)}" placeholder="yourspace.usecora.space" autocomplete="url" spellcheck="false" ${connecting ? "disabled" : ""} required />
        <button type="submit" class="btn-primary" id="pair-submit" ${connecting ? "disabled" : ""}>${connecting ? icon("loader", { size: 14, spin: true }) : icon("link", { size: 14 })}<span>${esc(connecting ? tr("connecting") : tr("connect"))}</span></button>
      </form>
      ${waiting ? `
        <div class="pairing-status-card" id="pairing-waiting" role="status">
          <div class="pairing-status-title">${icon("loader", { size: 14, spin: true })}<span>${esc(tr("pairingWaitingTitle", { host: pairing.host || draftSpaceAddr }))}</span></div>
          <div class="small muted">${esc(tr("pairingWaitingBody"))}</div>
          <div class="field-row" style="margin-top:4px">
            <button type="button" class="btn-subtle small" id="pairing-reopen">${icon("externalLink", { size: 13 })}<span>${esc(tr("reopenBrowser"))}</span></button>
            <button type="button" class="btn-subtle small" id="pairing-cancel">${icon("x", { size: 13 })}<span>${esc(tr("cancel"))}</span></button>
          </div>
        </div>
      ` : ""}
      ${connecting ? `
        <div class="pairing-status-card" id="pairing-connecting" role="status">
          <div class="pairing-status-title">${icon("loader", { size: 14, spin: true })}<span>${esc(tr("connecting"))}</span></div>
        </div>
      ` : ""}
      ${pairing.error ? `<div class="small" id="pairing-error" role="alert" style="color:var(--level-critical);display:flex;align-items:center;gap:6px">${icon("alertTriangle", { size: 14 })}<span>${esc(pairing.error)}</span></div>` : ""}
      <details id="manual-link-details" class="manual-link-details" ${manualLinkOpen ? "open" : ""}>
        <summary class="small muted">${esc(tr("manualLinkToggle"))}</summary>
        <form id="direct-link-form" class="field-row" style="margin-top:8px">
          <input class="text-input mono small" id="connect-link" value="${esc(draftConnectLink)}" placeholder="cora://connect?server=..." />
          <button type="submit" class="btn-subtle">${icon("link", { size: 13 })}<span>${esc(tr("connect"))}</span></button>
        </form>
      </details>
      <div class="connect-footer">
        <span class="small muted" style="display:inline-flex;align-items:center;gap:6px">${icon("laptop", { size: 14 })}<span>${esc(state.platform === "win32" ? tr("localWinTitle") : tr("localLinuxTitle"))}</span></span>
        <button type="button" class="btn-subtle" id="go-local">${icon("laptop", { size: 13 })}<span>${esc(state.localSpace?.exists ? tr("thisComputer") : tr("setupLocalSpace"))}</span></button>
      </div>
    </div>
  `;
  $("space-addr").addEventListener("input", (ev) => { draftSpaceAddr = ev.target.value; });
  $("connect-link").addEventListener("input", (ev) => { draftConnectLink = ev.target.value; });
  $("manual-link-details").addEventListener("toggle", (ev) => { manualLinkOpen = ev.currentTarget.open; });
  $("pair-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const addr = $("space-addr").value.trim();
    if (addr) { manualLinkOpen = false; window.coraDesktop.startPairing(addr); }
  });
  $("direct-link-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const link = $("connect-link").value.trim();
    if (link) { draftConnectLink = ""; window.coraDesktop.handleConnectLink(link); }
  });
  $("pairing-reopen")?.addEventListener("click", () => window.coraDesktop.reopenPairing());
  $("pairing-cancel")?.addEventListener("click", () => window.coraDesktop.cancelPairing());
  $("connect-back")?.addEventListener("click", () => window.coraDesktop.setMode("panel"));
  $("go-local").addEventListener("click", () => {
    if (state.localSpace?.exists) window.coraDesktop.selectLocalSpace();
    else window.coraDesktop.setMode("local");
  });
}

function renderPanelView(pane, space) {
  if (!space) {
    if (state.localSpace?.exists && state.localSpace.running === false) {
      return renderLocalView(pane);
    }
    if (state.localSpace?.exists) {
      pane.innerHTML = `
        <div class="panel-placeholder">
          <div class="panel-placeholder-inner">
            ${icon("loader", { size: 22, spin: true, className: "muted" })}
            <div class="muted">${esc(tr("connecting"))}</div>
          </div>
        </div>
      `;
      return;
    }
    return renderConnectView(pane);
  }
  if (space.revoked) {
    pane.innerHTML = `
      <div class="center-card">
        <h2 style="margin:0;font-size:16px;display:flex;align-items:center;gap:8px">${icon("alertTriangle", { size: 17 })}<span>${esc(space.connection.spaceName)}</span></h2>
        <p class="muted" style="margin:0">${esc(tr("revoked"))}</p>
        <div class="field-row">
          <button type="button" class="btn-primary" id="reconnect-btn">${icon("link", { size: 14 })}<span>${esc(tr("connect"))}</span></button>
          <button type="button" class="btn-danger" id="disconnect-btn">${icon("xCircle", { size: 14 })}<span>${esc(tr("disconnect"))}</span></button>
        </div>
      </div>
    `;
    $("reconnect-btn").addEventListener("click", () => window.coraDesktop.startPairing(space.connection.server));
    $("disconnect-btn").addEventListener("click", () => window.coraDesktop.disconnectSpace(space.connection.server));
    return;
  }
  pane.innerHTML = `
    <div class="panel-placeholder">
      <div class="panel-placeholder-inner">
        ${icon("loader", { size: 20, spin: true, className: "muted" })}
        <div class="small muted">${esc(space.connection.spaceName)}</div>
      </div>
    </div>
  `;
}

function stepIconHtml(type) {
  if (type === "thinking") return `<span class="step-icon thinking">${icon("brain", { size: 13 })}</span>`;
  if (type === "tool") return `<span class="step-icon tool">${icon("wrench", { size: 13 })}</span>`;
  if (type === "text") return `<span class="step-icon text">${icon("messageSquare", { size: 13 })}</span>`;
  return `<span class="step-icon note">${icon("info", { size: 13 })}</span>`;
}

function renderLiveView(pane, space) {
  if (!space || !space.snapshot) {
    pane.innerHTML = `
      <div class="center-card">
        <div class="muted" style="display:flex;align-items:center;gap:8px">${icon("loader", { size: 15, spin: true })}<span>${esc(space?.error || tr("connecting"))}</span></div>
      </div>
    `;
    return;
  }
  const snap = space.snapshot;
  const agents = snap.agents || [];
  if (!selectedAgentId || !agents.some((a) => a.id === selectedAgentId)) {
    selectedAgentId = agents.find((a) => a.state === "working")?.id || agents.find((a) => a.enabled)?.id || agents[0]?.id || null;
  }
  const agent = agents.find((a) => a.id === selectedAgentId) || null;
  const choices = snap.choices || [];
  const accounts = snap.accounts || [];

  const sidebarRows = agents.map((a) => {
    const liveStep = a.live?.[0]?.lastStep;
    const sub = liveStep?.text ? liveStep.text : `${a.model || tr(a.enabled ? "idle" : "off")} · ${formatTokens((a.usage?.week?.tokensIn || 0) + (a.usage?.week?.tokensOut || 0))}`;
    return `
      <button type="button" class="agent-row ${a.state === "working" ? "working" : ""} ${a.id === selectedAgentId ? "selected" : ""} ${!a.enabled ? "disabled" : ""}" data-agent="${esc(a.id)}">
        ${avatarHtml(a, space.connection.server)}
        <div class="agent-meta">
          <div class="agent-name"><span class="state-dot ${esc(a.state)}"></span>${esc(a.name)}</div>
          <div class="agent-sub ${liveStep?.type === "thinking" ? "thinking" : ""}">${esc(sub)}</div>
        </div>
      </button>
    `;
  }).join("");

  const questionsHtml = choices.length ? `
    <div>
      <div class="section-label" style="display:flex;align-items:center;gap:5px">${icon("helpCircle", { size: 12 })}<span>${esc(tr("questions"))} (${choices.length})</span></div>
      <div style="display:flex;flex-direction:column;gap:8px;margin-top:6px">
        ${choices.map((ch) => `
          <div class="question-card" data-choice-id="${esc(ch.id)}">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <strong>${esc(ch.agentName || ch.agentId)}</strong>
              <button type="button" class="small muted" data-dismiss-choice="${esc(ch.id)}">${icon("x", { size: 12 })}<span>${esc(tr("dismiss"))}</span></button>
            </div>
            <div>${esc(ch.question)}</div>
            <div class="choice-buttons">
              ${ch.choices.map((label, idx) => `<button type="button" class="btn-subtle" data-answer-choice="${esc(ch.id)}" data-choice-index="${idx}">${esc(label)}</button>`).join("")}
            </div>
          </div>
        `).join("")}
      </div>
    </div>
  ` : "";

  const pinnedSet = new Set(space.pinnedAccounts || []);
  const quotasHtml = accounts.length ? `
    <div>
      <div class="section-label">${esc(tr("quotas"))}</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px;margin-top:6px">
        ${accounts.map((acc) => {
          const isPinned = pinnedSet.has(acc.id);
          return `
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
              <strong class="quota-card-title">
                ${providerIcon(acc.provider, { size: 15 })}
                <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(acc.label || acc.provider)}</span>
              </strong>
              <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
                <span class="badge">${esc(acc.plan || acc.status)}</span>
                <button type="button" class="pin-btn ${isPinned ? "pinned" : ""}" data-pin-account="${esc(acc.id)}" aria-pressed="${isPinned ? "true" : "false"}" title="${esc(tr(isPinned ? "unpinTooltip" : "pinTooltip"))}">${icon("pin", { size: 11 })}<span>${esc(tr(isPinned ? "pinnedInBar" : "pinInBar"))}</span></button>
              </div>
            </div>
            <div class="small muted">${esc(acc.email)}</div>
            ${acc.usage.windows.map((w) => {
              const lvl = quotaLevel(w.leftPercent);
              return `
                <div style="margin-top:8px">
                  <div class="small" style="display:flex;justify-content:space-between">
                    <span>${esc(w.group || w.kind)}</span>
                    <span>${Math.round(w.leftPercent)}% ${esc(tr("left"))}</span>
                  </div>
                  <div class="quota-bar-track"><div class="quota-bar-fill ${lvl}" style="width:${Math.max(0, Math.min(100, w.leftPercent))}%"></div></div>
                </div>
              `;
            }).join("")}
          </div>
        `;
        }).join("")}
      </div>
    </div>
  ` : "";

  let agentDetailHtml = `<div class="muted">${esc(tr("noAgents"))}</div>`;
  if (agent) {
    const usageDays = (space.usageHistory?.usage || []).filter((r) => r.agentId === agent.id);
    const heat = buildHeatmap(usageDays.length ? usageDays : agent.usage?.days || [], 84);
    const todayTotal = (agent.usage?.today?.tokensIn || 0) + (agent.usage?.today?.tokensOut || 0);
    const weekTotal = (agent.usage?.week?.tokensIn || 0) + (agent.usage?.week?.tokensOut || 0);
    const monthTotal = (agent.usage?.month?.tokensIn || 0) + (agent.usage?.month?.tokensOut || 0);
    const liveTurnsHtml = (agent.live || []).map((turn) => {
      const steps = space.liveSteps?.[turn.traceId] || (turn.lastStep ? [turn.lastStep] : []);
      return `
        <div class="live-turn-card" style="--turn-border:${esc(agent.color)}80">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <strong style="display:inline-flex;align-items:center;gap:6px"><span class="state-dot working"></span>${esc(turn.threadName || turn.goal || turn.traceId || "Live")}</strong>
            <span class="badge">${esc(turn.model || agent.model || "")}</span>
          </div>
          ${steps.slice(-10).map((s) => `
            <div class="step-row ${esc(s.type)}">
              ${stepIconHtml(s.type)}
              <div style="min-width:0;flex:1">
                ${s.type === "tool" ? `<span class="step-tool-name">${esc(s.name || s.tool || "tool")}</span> ` : ""}
                <span class="${s.type === "thinking" ? "step-thinking" : "step-body"}">${esc(s.text || (s.result ? String(s.result).slice(0, 140) : ""))}</span>
              </div>
            </div>
          `).join("")}
        </div>
      `;
    }).join("");

    agentDetailHtml = `
      <div class="agent-header">
        ${avatarHtml(agent, space.connection.server)}
        <div>
          <h1>${esc(agent.name)}</h1>
          <div class="small muted" style="display:flex;align-items:center;gap:6px"><span class="state-dot ${esc(agent.state)}"></span><span>${esc(tr(agent.state))} · ${esc(agent.model || "—")}</span></div>
        </div>
      </div>
      <div class="usage-strip">
        <div class="card"><div class="small muted">${esc(tr("today"))}</div><div class="usage-figure">${formatTokens(todayTotal)}</div></div>
        <div class="card"><div class="small muted">${esc(tr("days7"))}</div><div class="usage-figure">${formatTokens(weekTotal)}</div></div>
        <div class="card"><div class="small muted">${esc(tr("days30"))}</div><div class="usage-figure">${formatTokens(monthTotal)}</div></div>
      </div>
      ${liveTurnsHtml}
      <div class="card">
        <div class="section-label">${esc(tr("usage"))}</div>
        <div class="heatmap">
          ${heat.map((c) => `<div class="heat-cell ${c.level ? `l${c.level}` : ""}" title="${esc(c.date)}: ${formatTokens(c.tokens)}"></div>`).join("")}
        </div>
      </div>
    `;
  }

  pane.innerHTML = `
    <div class="live-shell">
      <aside class="live-sidebar">
        <div class="section-label">${esc(tr("agents"))} (${agents.length})</div>
        ${sidebarRows || `<div class="small muted">${esc(tr("noAgents"))}</div>`}
      </aside>
      <div class="live-detail">
        ${questionsHtml}
        ${agentDetailHtml}
        ${quotasHtml}
      </div>
    </div>
  `;

  pane.querySelectorAll("[data-agent]").forEach((btn) => {
    btn.addEventListener("click", () => { selectedAgentId = btn.dataset.agent; render(); });
  });
  pane.querySelectorAll("[data-answer-choice]").forEach((btn) => {
    btn.addEventListener("click", () => window.coraDesktop.answerChoice(space.connection.server, btn.dataset.answerChoice, Number(btn.dataset.choiceIndex)));
  });
  pane.querySelectorAll("[data-dismiss-choice]").forEach((btn) => {
    btn.addEventListener("click", () => window.coraDesktop.dismissChoice(space.connection.server, btn.dataset.dismissChoice));
  });
  pane.querySelectorAll("[data-pin-account]").forEach((btn) => {
    btn.addEventListener("click", () => window.coraDesktop.togglePin(space.connection.server, btn.dataset.pinAccount));
  });
}

function planStatusIcon(status) {
  if (status === "blocked") return icon("alertTriangle", { size: 11 });
  if (status === "completed") return icon("checkCircle", { size: 11 });
  if (status === "closed") return icon("xCircle", { size: 11 });
  return icon("activity", { size: 11 });
}

function renderPlansView(pane, space) {
  if (!space || !space.snapshot) {
    pane.innerHTML = `
      <div class="center-card">
        <div class="muted" style="display:flex;align-items:center;gap:8px">${icon("loader", { size: 15, spin: true })}<span>${esc(space?.error || tr("connecting"))}</span></div>
      </div>
    `;
    return;
  }
  const open = space.snapshot.plans?.open || [];
  const history = space.snapshot.plans?.history || [];
  const renderCard = (plan, allowClose) => {
    const pct = plan.items.length ? Math.round((plan.done / plan.items.length) * 100) : 0;
    const statusKey = plan.blockedReason ? "blocked" : (plan.status || "active");
    return `
      <div class="plan-card" data-plan-id="${esc(plan.id)}">
        <div class="plan-head">
          <div>
            <strong>${esc(plan.name)}</strong>
            <div class="small muted">${esc(plan.agentName || plan.agentId)}${plan.threadName ? ` · ${esc(plan.threadName)}` : ""} · ${plan.done}/${plan.items.length}</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <span class="badge plan-status-badge ${esc(statusKey)}">${planStatusIcon(statusKey)}<span>${esc(tr(statusKey))}</span></span>
            ${allowClose ? `<button type="button" class="btn-danger small" data-close-plan="${esc(plan.id)}">${icon("xCircle", { size: 12 })}<span>${esc(tr("closePlan"))}</span></button>` : ""}
          </div>
        </div>
        ${plan.blockedReason ? `<div class="small" style="color:var(--level-warning);display:flex;align-items:center;gap:6px">${icon("alertTriangle", { size: 13 })}<span>${esc(plan.blockedReason)}</span></div>` : ""}
        <div class="quota-bar-track"><div class="quota-bar-fill normal" style="width:${pct}%"></div></div>
        <ul class="plan-items">
          ${plan.items.map((item, idx) => `
            <li class="plan-item ${idx < plan.done ? "done" : ""}">
              <span style="color:${idx < plan.done ? "var(--level-normal)" : "var(--muted)"};margin-top:1px">${idx < plan.done ? icon("checkCircle", { size: 13 }) : icon("circle", { size: 13 })}</span>
              <span>${esc(item.text)}</span>
            </li>
          `).join("")}
        </ul>
      </div>
    `;
  };
  pane.innerHTML = `
    <div class="page-pad">
      <div class="section-label" style="display:flex;align-items:center;gap:6px">${icon("listChecks", { size: 13 })}<span>${esc(tr("activePlans"))} (${open.length})</span></div>
      ${open.length ? open.map((p) => renderCard(p, true)).join("") : `<div class="small muted">${esc(tr("noPlans"))}</div>`}
      <div class="section-label" style="margin-top:8px">${esc(tr("planHistory"))} (${history.length})</div>
      ${history.length ? history.map((p) => renderCard(p, false)).join("") : `<div class="small muted">${esc(tr("noHistory"))}</div>`}
      ${space.snapshot.plans?.next ? `<button type="button" class="btn-subtle" id="load-more-plans">Load more</button>` : ""}
    </div>
  `;
  pane.querySelectorAll("[data-close-plan]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const plan = open.find((p) => p.id === btn.dataset.closePlan);
      if (plan) {
        pendingClosePlan = { server: space.connection.server, plan };
        await syncOverlay(true);
        renderModal();
      }
    });
  });
  $("load-more-plans")?.addEventListener("click", () => window.coraDesktop.loadMorePlans(space.connection.server));
}

function renderEngineListHtml(engines) {
  return `
    <div>
      <div class="section-label" style="margin-bottom:6px">${esc(tr("localEnginesLabel"))}</div>
      <div class="engine-list">
        ${engines.map((eng) => `
          <div class="engine-row ${eng.ready ? "ready" : "missing"}" data-engine="${esc(eng.id)}">
            <div class="engine-icon-wrap">${providerIcon(eng.provider, { size: 15 })}</div>
            <div class="engine-meta">
              <div class="engine-name">${esc(eng.product)}</div>
              <div class="engine-path ${eng.path ? "mono" : ""}">${esc(eng.path || tr("localEngineMissing"))}</div>
            </div>
            ${eng.ready
              ? `<span class="engine-state-ready">${icon("checkCircle", { size: 14 })}<span>${esc(tr("localEngineReady"))}</span></span>`
              : `<span class="engine-state-missing">${esc(tr("localEngineMissing"))}</span>`}
          </div>
        `).join("")}
      </div>
    </div>
  `;
}

function wizardMarkerHtml(status) {
  if (status === "running") return icon("loader", { size: 16, spin: true });
  if (status === "done") return icon("checkCircle", { size: 17 });
  if (status === "skipped") return icon("info", { size: 16 });
  if (status === "failed") return icon("alertTriangle", { size: 16 });
  return icon("circle", { size: 14 });
}

function renderLocalView(pane) {
  const ls = state.localSpace;
  const prog = state.localProgress || { busy: false, step: "", error: "" };
  const wizard = state.localWizard || { active: false, finished: false, failed: false, steps: {}, error: "" };
  const hasOtherSpaces = (state.spaces || []).length > 0;
  const view = describeLocalSpaceView(ls, {
    platform: state.platform,
    tr,
    error: wizard.error || prog.error || state.localStatusError || "",
    wizard,
  });

  if (view.viewMode === "loading") {
    pane.innerHTML = `
      <div class="local-shell" data-local-state="loading">
        <div class="local-hero">
          <div class="local-hero-mark"><img src="../../assets/icon.svg" alt="Cora" /></div>
          <div>
            <h2 class="local-hero-title">${esc(view.title)}</h2>
            <div class="local-hero-sub">${esc(view.subtitle)}</div>
          </div>
        </div>
        <div class="card" id="local-status-loading" role="status" aria-live="polite" style="display:flex;align-items:center;gap:10px">
          ${icon("loader", { size: 16, spin: true, className: "muted" })}
          <span class="small muted">${esc(view.loadingLabel)}</span>
        </div>
        ${view.error ? `<div class="small" id="local-error-msg" style="color:var(--level-critical);white-space:pre-wrap">${esc(view.error)}</div><div class="field-row"><button type="button" class="btn-subtle" id="local-refresh-btn">${icon("rotateCw", { size: 14 })}<span>${esc(tr("refresh"))}</span></button></div>` : ""}
      </div>
    `;
    $("local-refresh-btn")?.addEventListener("click", () => window.coraDesktop.localSpaceStatus());
    return;
  }

  // WIZARD MODE: Create button & pre-creation form disappear completely while running or completed!
  if (view.viewMode === "wizard") {
    const wizardStateAttr = view.wizardActive ? "running" : (view.wizardFinished ? "finished" : "failed");
    pane.innerHTML = `
      <div class="local-shell" data-local-state="ready" data-local-wizard="${wizardStateAttr}">
        <div class="local-hero">
          <div class="local-hero-mark"><img src="../../assets/icon.svg" alt="Cora" /></div>
          <div>
            <h2 class="local-hero-title">${esc(view.title)}</h2>
            <div class="local-hero-sub">${esc(view.subtitle)}</div>
          </div>
        </div>
        <div class="wizard-timeline" id="local-wizard" role="list">
          ${view.steps.map((st, idx) => {
            const isLast = idx === view.steps.length - 1;
            return `
              <div class="wizard-step" role="listitem" data-step-id="${esc(st.id)}" data-step-status="${esc(st.status)}">
                <div class="wizard-rail">
                  <div class="wizard-marker">${wizardMarkerHtml(st.status)}</div>
                  ${isLast ? "" : `<div class="wizard-line"></div>`}
                </div>
                <div class="wizard-body">
                  <div class="wizard-step-title">${esc(st.title)}</div>
                  ${st.status === "failed" && st.error
                    ? `<div class="wizard-step-error">${esc(st.error)}</div>`
                    : (st.status === "skipped" && st.note
                      ? `<div class="wizard-step-note">${esc(st.note)}</div>`
                      : (st.status === "running" && st.activity
                        ? `<div class="wizard-step-activity">${esc(st.activity)}</div>`
                        : `<div class="wizard-step-detail">${esc(st.detail)}</div>`))}
                </div>
              </div>
            `;
          }).join("")}
        </div>
        ${view.wizardFinished ? `
          <div class="wizard-ready-banner" id="local-wizard-ready" role="status">
            ${icon("checkCircle", { size: 17 })}
            <span>${esc(tr("wizardReadyBanner"))}</span>
          </div>
        ` : ""}
        ${view.wizardFailed ? `
          ${view.error ? `<div class="small" id="local-error-msg" role="alert" style="color:var(--level-critical);white-space:pre-wrap">${esc(view.error)}</div>` : ""}
          <div class="field-row">
            <button type="button" class="btn-primary" id="local-retry-btn">${icon("rotateCw", { size: 14 })}<span>${esc(tr("tryAgain"))}</span></button>
            <button type="button" class="btn-subtle" id="local-back-btn">${icon("arrowLeft", { size: 14 })}<span>${esc(tr("backToSpace"))}</span></button>
          </div>
        ` : ""}
      </div>
    `;
    $("local-retry-btn")?.addEventListener("click", () => window.coraDesktop.localSpaceCreate());
    $("local-back-btn")?.addEventListener("click", async () => {
      await window.coraDesktop.localWizardReset();
      if (hasOtherSpaces) window.coraDesktop.setMode("panel");
    });
    return;
  }

  // PRE-CREATE MODE (first time creating local space)
  if (view.viewMode === "pre-create") {
    const serverPill = ls.serverBundled ? tr("localServerBundled") : tr("localServerDownload");
    const dockerReady = state.platform === "win32" ? Boolean(ls.wsl?.dockerReady) : Boolean(ls.docker?.ready);
    const dockerText = state.platform === "win32"
      ? (ls.wsl?.ready ? (ls.wsl.hasCoraDistro ? tr("localWslCoraReady") : tr("localWslAutoImport")) : tr("localWslRequired"))
      : (ls.docker?.ready ? `Docker ${ls.docker.version}` : tr("localDockerRequired"));
    pane.innerHTML = `
      <div class="local-shell" data-local-state="ready" data-local-mode="pre-create">
        <div class="local-hero">
          <div class="local-hero-mark"><img src="../../assets/icon.svg" alt="Cora" /></div>
          <div>
            <h2 class="local-hero-title">${esc(view.title)}</h2>
            <div class="local-hero-sub">${esc(view.subtitle)}</div>
          </div>
        </div>
        ${renderEngineListHtml(view.engines)}
        <div class="local-info-strip">
          <span class="local-info-pill ok">${icon("server", { size: 13 })}<span>${esc(serverPill)}</span></span>
          <span class="local-info-pill ${dockerReady ? "ok" : "warn"}" id="local-docker-status">${icon("box", { size: 13 })}<span>${esc(dockerText)}</span></span>
        </div>
        ${view.showWslHint ? `<div class="local-callout" id="local-prereq-hint">${icon("alertTriangle", { size: 15 })}<span>${esc(tr("localWslPrereqHint"))}</span></div>` : ""}
        ${view.showDockerNote ? `<div class="local-callout" id="local-docker-note">${icon("info", { size: 15 })}<span>${esc(tr("localDockerOptionalNote"))}</span></div>` : ""}
        ${view.error ? `<div class="small" id="local-error-msg" style="color:var(--level-critical);white-space:pre-wrap">${esc(view.error)}</div>` : ""}
        <div class="field-row">
          <button type="button" class="btn-primary" id="local-create-btn">${icon("laptop", { size: 15 })}<span>${esc(tr("setupLocalSpace"))}</span></button>
          ${hasOtherSpaces ? `<button type="button" class="btn-subtle" id="local-back-btn">${icon("arrowLeft", { size: 14 })}<span>${esc(tr("backToSpace"))}</span></button>` : ""}
        </div>
      </div>
    `;
    $("local-create-btn")?.addEventListener("click", () => window.coraDesktop.localSpaceCreate());
    $("local-back-btn")?.addEventListener("click", () => window.coraDesktop.setMode("panel"));
    return;
  }

  // MANAGE EXISTING LOCAL SPACE MODE (opened from "Manage local space..." in the top-left Space Switcher)
  const cardsHtml = view.cards.map((card) => {
    const spanStyle = card.span ? ` style="grid-column:1 / -1"` : "";
    const idAttr = card.id ? ` id="${esc(card.id)}"` : "";
    const body = card.mono
      ? `<div class="mono small"${idAttr} style="word-break:break-word;overflow-wrap:anywhere">${esc(card.value)}</div>`
      : `<strong${idAttr}>${esc(card.value)}</strong>`;
    return `
      <div class="manage-stat"${spanStyle}>
        <div class="manage-stat-head">${icon(card.icon || "info", { size: 12 })}<span>${esc(card.label)}</span></div>
        ${body}
      </div>
    `;
  }).join("");

  pane.innerHTML = `
    <div class="local-shell" data-local-state="ready" data-local-mode="manage">
      <div class="local-hero">
        <div class="local-hero-mark"><img src="../../assets/icon.svg" alt="Cora" /></div>
        <div style="flex:1;min-width:0">
          <h2 class="local-hero-title">${esc(view.title)}</h2>
          <div class="local-hero-sub">${esc(view.subtitle)}</div>
        </div>
        ${hasOtherSpaces ? `<button type="button" class="btn-subtle small" id="local-back-btn">${icon("arrowLeft", { size: 13 })}<span>${esc(tr("backToSpace"))}</span></button>` : ""}
      </div>
      <div class="field-row" style="flex-wrap:wrap">
        ${ls.running
          ? `<button type="button" class="btn-primary" id="local-open-panel-btn">${icon("layoutPanel", { size: 14 })}<span>${esc(tr("openInAppPanel"))}</span></button>`
          : `<button type="button" class="btn-primary" id="local-create-btn" ${prog.busy ? "disabled" : ""}>${icon("play", { size: 14 })}<span>${esc(tr("startLocalSpace"))}</span></button>`}
        ${ls.running ? `<button type="button" class="btn-subtle" id="local-stop-btn" ${prog.busy ? "disabled" : ""}>${icon("square", { size: 13 })}<span>${esc(tr("stopLocalSpace"))}</span></button>` : ""}
        <button type="button" class="btn-subtle" id="local-refresh-btn" ${prog.busy ? "disabled" : ""}>${icon("rotateCw", { size: 13 })}<span>${esc(tr("refresh"))}</span></button>
        ${ls.running ? `<button type="button" class="icon-btn" id="local-open-external-btn" aria-label="${esc(tr("openExternalBrowser"))}" title="${esc(tr("openExternalBrowser"))}">${icon("externalLink", { size: 14 })}</button>` : ""}
      </div>
      ${prog.busy ? `<div class="small" id="local-progress-msg" style="color:var(--accent);display:flex;align-items:center;gap:6px">${icon("loader", { size: 13, spin: true })}<span>${esc(prog.step || "Working…")}</span></div>` : ""}
      ${view.error ? `<div class="small" id="local-error-msg" style="color:var(--level-critical);white-space:pre-wrap">${esc(view.error)}</div>` : ""}
      <div class="manage-grid">${cardsHtml}</div>
      ${view.showDockerNote ? `<div class="local-callout" id="local-docker-note">${icon("info", { size: 15 })}<span>${esc(tr("localDockerOptionalNote"))}</span></div>` : ""}
      ${renderEngineListHtml(view.engines)}
    </div>
  `;

  $("local-open-panel-btn")?.addEventListener("click", () => window.coraDesktop.localSpaceOpen());
  $("local-create-btn")?.addEventListener("click", () => window.coraDesktop.localSpaceCreate());
  $("local-stop-btn")?.addEventListener("click", () => window.coraDesktop.localSpaceStop());
  $("local-refresh-btn")?.addEventListener("click", () => window.coraDesktop.localSpaceStatus());
  $("local-open-external-btn")?.addEventListener("click", () => window.coraDesktop.localSpaceOpenExternal());
  $("local-back-btn")?.addEventListener("click", () => window.coraDesktop.setMode("panel"));
}

function renderModal() {
  const root = $("modal-root");
  if (state.unrequested) {
    root.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-box" role="dialog" aria-modal="true">
          <strong style="display:flex;align-items:center;gap:7px">${icon("link", { size: 15 })}<span>${esc(tr("unrequestedTitle", { host: state.unrequested.host }))}</span></strong>
          <div class="small muted">${esc(tr("unrequestedBody"))}</div>
          <div class="modal-actions">
            <button type="button" class="btn-subtle" id="unreq-cancel">${esc(tr("cancel"))}</button>
            <button type="button" class="btn-primary" id="unreq-accept">${icon("check", { size: 14 })}<span>${esc(tr("connect"))}</span></button>
          </div>
        </div>
      </div>
    `;
    $("unreq-cancel").addEventListener("click", () => window.coraDesktop.confirmUnrequested(false));
    $("unreq-accept").addEventListener("click", () => window.coraDesktop.confirmUnrequested(true));
    return;
  }
  if (pendingClosePlan) {
    root.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-box" role="dialog" aria-modal="true">
          <strong style="display:flex;align-items:center;gap:7px">${icon("alertTriangle", { size: 15 })}<span>${esc(tr("closePlanConfirmTitle"))}</span></strong>
          <div>${esc(pendingClosePlan.plan.name)}</div>
          <div class="small muted">${esc(tr("closePlanConfirmBody"))}</div>
          <div class="modal-actions">
            <button type="button" class="btn-subtle" id="close-plan-cancel">${esc(tr("cancel"))}</button>
            <button type="button" class="btn-danger" id="close-plan-confirm">${icon("xCircle", { size: 14 })}<span>${esc(tr("confirmClose"))}</span></button>
          </div>
        </div>
      </div>
    `;
    $("close-plan-cancel").addEventListener("click", async () => {
      pendingClosePlan = null;
      if (!spaceMenuOpen) await syncOverlay(false);
      renderModal();
    });
    $("close-plan-confirm").addEventListener("click", async () => {
      const target = pendingClosePlan;
      pendingClosePlan = null;
      if (!spaceMenuOpen) await syncOverlay(false);
      renderModal();
      await window.coraDesktop.closePlan(target.server, target.plan);
    });
    return;
  }
  root.innerHTML = "";
}

function render() {
  if (!state) return;
  const activeId = document.activeElement?.id || "";
  const selStart = typeof document.activeElement?.selectionStart === "number" ? document.activeElement.selectionStart : null;
  const selEnd = typeof document.activeElement?.selectionEnd === "number" ? document.activeElement.selectionEnd : null;
  renderTopbar();
  renderSpaceMenu();
  renderBrowserChrome();
  const pane = $("main-pane");
  const space = currentSpace();
  if (state.mode === "connect") renderConnectView(pane);
  else if (state.mode === "live") renderLiveView(pane, space);
  else if (state.mode === "plans") renderPlansView(pane, space);
  else if (state.mode === "local") renderLocalView(pane);
  else renderPanelView(pane, space);
  renderModal();
  if (activeId) {
    const el = document.getElementById(activeId);
    if (el && el !== document.activeElement) {
      el.focus({ preventScroll: true });
      if (selStart !== null && typeof el.setSelectionRange === "function") {
        try { el.setSelectionRange(selStart, selEnd ?? selStart); } catch {}
      }
    }
  }
}

function emitLayoutBounds() {
  const ws = document.getElementById("workspace");
  const pane = document.getElementById("main-pane");
  if (!ws || !pane) return;
  const wsRect = ws.getBoundingClientRect();
  const paneRect = pane.getBoundingClientRect();
  const chrome = document.getElementById("browser-chrome");
  const chromeH = chrome ? Math.round(chrome.getBoundingClientRect().height) : 76;
  window.coraDesktop.reportLayoutBounds({
    windowWidth: Math.round(window.innerWidth),
    windowHeight: Math.round(window.innerHeight),
    top: Math.round(wsRect.top),
    width: Math.round(wsRect.width),
    height: Math.round(wsRect.height),
    paneWidth: Math.round(paneRect.width),
    paneHeight: Math.round(paneRect.height),
    browserChromeHeight: chromeH > 0 ? chromeH : 76,
  });
}

window.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && spaceMenuOpen) {
    setSpaceMenuOpen(false);
  }
});

if (typeof ResizeObserver === "function") {
  const ro = new ResizeObserver(() => emitLayoutBounds());
  const ws = document.getElementById("workspace");
  if (ws) ro.observe(ws);
}
window.addEventListener("resize", () => emitLayoutBounds());

window.coraDesktop.getState().then((initial) => { state = initial; render(); emitLayoutBounds(); });
window.coraDesktop.onState((next) => { state = next; render(); });
