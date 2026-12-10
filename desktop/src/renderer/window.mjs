import { buildHeatmap, formatTokens, quotaLevel } from "../core/models.mjs";
import { describeLocalSpaceView } from "../core/local-space-view.mjs";

let state = null;
let selectedAgentId = null;
let pendingClosePlan = null;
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

function currentSpace() {
  if (!state) return null;
  return state.spaces.find((s) => s.connection.server === state.selectedServer) || state.spaces[0] || null;
}

function avatarHtml(agent, serverOrigin) {
  const initial = (agent.name || "?").slice(0, 1).toUpperCase();
  const workingClass = agent.state === "working" ? "working-ring" : "";
  const img = agent.avatar ? `<img src="${esc(serverOrigin + agent.avatar)}" alt="" />` : esc(initial);
  return `<div class="avatar ${workingClass}" style="background:${esc(agent.color)};--agent-color:${esc(agent.color)}">${img}</div>`;
}

function renderTopbar() {
  const bar = $("topbar");
  const space = currentSpace();
  const options = state.spaces.map((s) =>
    `<option value="${esc(s.connection.server)}" ${s.connection.server === state.selectedServer ? "selected" : ""}>${esc(s.connection.spaceName)}</option>`,
  ).join("");
  const upd = state.update;
  let updateChip = "";
  if (upd?.status === "update-available" && !upd.dismissed && upd.release) {
    let chipLabel = tr("updateAvailable", { version: upd.release.version });
    if (upd.stage === "downloading") chipLabel = tr("downloadingUpdate");
    else if (upd.stage === "verifying") chipLabel = tr("verifyingUpdate");
    else if (upd.stage === "installed") chipLabel = `✓ ${tr("updateReady")}`;
    else if (upd.stage === "error") chipLabel = `! ${tr("tryAgain")}`;
    updateChip = `<button class="update-chip" id="update-chip" data-action="open-update" data-update-stage="${esc(upd.stage || "idle")}" title="${esc(upd.error || "")}">${esc(chipLabel)}</button>`;
  }
  const tabCount = state.browser?.tabs?.length || 0;
  bar.innerHTML = `
    <div class="brand-mark"><img src="../../assets/icon.svg" alt="Cora" /></div>
    <select class="space-select" id="space-select" aria-label="Space">
      ${options || `<option value="">${esc(tr("connectSpace"))}</option>`}
      <option value="__add__">+ ${esc(tr("connectSpace"))}</option>
    </select>
    <nav class="nav-pills" role="tablist">
      <button class="nav-pill ${state.mode === "panel" ? "active" : ""}" data-mode="panel">${esc(tr("panel"))}</button>
      <button class="nav-pill ${state.mode === "live" ? "active" : ""}" data-mode="live">${esc(tr("live"))}</button>
      <button class="nav-pill ${state.mode === "plans" ? "active" : ""}" data-mode="plans">${esc(tr("plans"))}</button>
      <button class="nav-pill ${state.mode === "local" ? "active" : ""}" data-mode="local">${esc(tr("localSpace"))}</button>
    </nav>
    <div class="spacer"></div>
    ${updateChip}
    ${space ? `<button class="btn-subtle small" data-action="refresh">${esc(tr("refresh"))}</button>` : ""}
    <button class="btn-subtle small" data-action="toggle-browser" aria-pressed="${state.browser.open ? "true" : "false"}">
      ${esc(tr("browser"))}${tabCount ? ` (${tabCount})` : ""}
    </button>
  `;

  $("space-select").addEventListener("change", (ev) => {
    const val = ev.target.value;
    if (val === "__add__") window.coraDesktop.setMode("connect");
    else if (val) window.coraDesktop.selectSpace(val);
  });
  bar.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => window.coraDesktop.setMode(btn.dataset.mode));
  });
  bar.querySelector('[data-action="refresh"]')?.addEventListener("click", () => window.coraDesktop.refreshSpace(state.selectedServer));
  bar.querySelector('[data-action="toggle-browser"]')?.addEventListener("click", () => window.coraDesktop.toggleBrowser(!state.browser.open));
  bar.querySelector('[data-action="open-update"]')?.addEventListener("click", () => {
    if (state.update?.stage === "downloading" || state.update?.stage === "verifying") return;
    window.coraDesktop.installUpdate();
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
          <span class="tab-title">${esc(tab.title || tr("newTab"))}</span>
          <button class="tab-close" data-tab-close="${esc(tab.id)}" aria-label="Close tab">×</button>
        </div>
      `).join("")}
      <button class="btn-subtle small" id="browser-new-tab" aria-label="${esc(tr("newTab"))}">+</button>
      <div class="spacer"></div>
      ${banner}
    </div>
    <form class="browser-nav" id="browser-nav-form">
      <button type="button" class="btn-subtle small" id="browser-back" aria-label="Back">←</button>
      <button type="button" class="btn-subtle small" id="browser-reload" aria-label="Reload">↻</button>
      <input class="url-input" id="browser-url" value="${esc(active?.url || "")}" placeholder="https://..." />
    </form>
  `;
  empty.textContent = tabs.length ? "" : tr("browserEmpty");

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
  const busy = waiting || connecting;
  const hasSpaces = (state.spaces || []).length > 0;
  pane.innerHTML = `
    <div class="center-card connect-card">
      <div class="connect-head">
        <div class="brand-mark" style="width:38px;height:38px;border-radius:10px"><img src="../../assets/icon.svg" alt="Cora" /></div>
        <div style="flex:1;min-width:0">
          <h1 style="margin:0;font-size:18px;font-weight:600">${esc(tr("connectSpace"))}</h1>
          <div class="small muted" style="margin-top:2px">${esc(tr("welcomeSubtitle"))}</div>
        </div>
        ${hasSpaces ? `<button class="btn-subtle small" id="connect-back">${esc(tr("backToSpace"))}</button>` : ""}
      </div>
      <form id="pair-form" class="field-row">
        <input class="text-input" id="space-addr" value="${esc(draftSpaceAddr)}" placeholder="yourspace.usecora.space" autocomplete="url" spellcheck="false" ${connecting ? "disabled" : ""} required />
        <button type="submit" class="btn-primary" id="pair-submit" ${connecting ? "disabled" : ""}>${esc(connecting ? tr("connecting") : tr("connect"))}</button>
      </form>
      ${waiting ? `
        <div class="pairing-status-card" id="pairing-waiting" role="status">
          <div class="pairing-status-title"><span class="state-dot working"></span>${esc(tr("pairingWaitingTitle", { host: pairing.host || draftSpaceAddr }))}</div>
          <div class="small muted">${esc(tr("pairingWaitingBody"))}</div>
          <div class="field-row" style="margin-top:4px">
            <button type="button" class="btn-subtle small" id="pairing-reopen">${esc(tr("reopenBrowser"))}</button>
            <button type="button" class="btn-subtle small" id="pairing-cancel">${esc(tr("cancel"))}</button>
          </div>
        </div>
      ` : ""}
      ${connecting ? `
        <div class="pairing-status-card" id="pairing-connecting" role="status">
          <div class="pairing-status-title"><span class="state-dot working"></span>${esc(tr("connecting"))}</div>
        </div>
      ` : ""}
      ${pairing.error ? `<div class="small" id="pairing-error" role="alert" style="color:var(--level-critical)">${esc(pairing.error)}</div>` : ""}
      <details id="manual-link-details" class="manual-link-details" ${manualLinkOpen ? "open" : ""}>
        <summary class="small muted">${esc(tr("manualLinkToggle"))}</summary>
        <form id="direct-link-form" class="field-row" style="margin-top:8px">
          <input class="text-input mono small" id="connect-link" value="${esc(draftConnectLink)}" placeholder="cora://connect?server=..." />
          <button type="submit" class="btn-subtle">${esc(tr("connect"))}</button>
        </form>
      </details>
      <div class="connect-footer">
        <span class="small muted">${esc(state.platform === "win32" ? tr("localWinTitle") : tr("localLinuxTitle"))}</span>
        <button class="btn-subtle" id="go-local" ${busy ? "" : ""}>${esc(tr("localSpace"))}</button>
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
  $("go-local").addEventListener("click", () => window.coraDesktop.setMode("local"));
}

function renderPanelView(pane, space) {
  if (!space) return renderConnectView(pane);
  if (space.revoked) {
    pane.innerHTML = `
      <div class="center-card">
        <h2 style="margin:0;font-size:16px">${esc(space.connection.spaceName)}</h2>
        <p class="muted" style="margin:0">${esc(tr("revoked"))}</p>
        <div class="field-row">
          <button class="btn-primary" id="reconnect-btn">${esc(tr("connect"))}</button>
          <button class="btn-danger" id="disconnect-btn">${esc(tr("disconnect"))}</button>
        </div>
      </div>
    `;
    $("reconnect-btn").addEventListener("click", () => window.coraDesktop.startPairing(space.connection.server));
    $("disconnect-btn").addEventListener("click", () => window.coraDesktop.disconnectSpace(space.connection.server));
    return;
  }
  // Behind the native WebContentsView
  pane.innerHTML = `<div class="browser-empty">${esc(space.connection.spaceName)} · ${esc(space.connection.server)}</div>`;
}

function renderLiveView(pane, space) {
  if (!space || !space.snapshot) {
    pane.innerHTML = `<div class="center-card"><div class="muted">${esc(space?.error || tr("connecting"))}</div></div>`;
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
      <button class="agent-row ${a.state === "working" ? "working" : ""} ${a.id === selectedAgentId ? "selected" : ""} ${!a.enabled ? "disabled" : ""}" data-agent="${esc(a.id)}">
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
      <div class="section-label">${esc(tr("questions"))} (${choices.length})</div>
      <div style="display:flex;flex-direction:column;gap:8px;margin-top:6px">
        ${choices.map((ch) => `
          <div class="question-card" data-choice-id="${esc(ch.id)}">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <strong>${esc(ch.agentName || ch.agentId)}</strong>
              <button class="small muted" data-dismiss-choice="${esc(ch.id)}">${esc(tr("dismiss"))}</button>
            </div>
            <div>${esc(ch.question)}</div>
            <div class="choice-buttons">
              ${ch.choices.map((label, idx) => `<button class="btn-subtle" data-answer-choice="${esc(ch.id)}" data-choice-index="${idx}">${esc(label)}</button>`).join("")}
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
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;margin-top:6px">
        ${accounts.map((acc) => {
          const isPinned = pinnedSet.has(acc.id);
          return `
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
              <strong style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(acc.label || acc.provider)}</strong>
              <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
                <span class="badge">${esc(acc.plan || acc.status)}</span>
                <button type="button" class="pin-btn ${isPinned ? "pinned" : ""}" data-pin-account="${esc(acc.id)}" aria-pressed="${isPinned ? "true" : "false"}" title="${esc(tr(isPinned ? "unpinTooltip" : "pinTooltip"))}">${esc(tr(isPinned ? "pinnedInBar" : "pinInBar"))}</button>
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
    const liveTurns = (agent.live || []).map((turn) => {
      const steps = space.liveSteps?.[turn.traceId] || (turn.lastStep ? [turn.lastStep] : []);
      return `
        <div class="live-turn-card" style="--turn-border:${esc(agent.color)}80">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <strong>${esc(turn.threadName || turn.goal || turn.traceId)}</strong>
            <span class="badge">${esc(turn.model || agent.model)}</span>
          </div>
          ${steps.slice(-10).map((step) => `
            <div class="step-row ${esc(step.type)}">
              <span class="step-tag">${esc(step.name || step.type)}</span>
              <span class="step-body">${esc(step.text || (step.result ? String(step.result).slice(0, 140) : ""))}</span>
            </div>
          `).join("")}
        </div>
      `;
    }).join("");

    agentDetailHtml = `
      <div class="detail-header">
        ${avatarHtml(agent, space.connection.server)}
        <div>
          <h2 class="detail-title">${esc(agent.name)}</h2>
          <div class="small muted">${esc(agent.model || tr(agent.enabled ? "idle" : "off"))}</div>
        </div>
        <div class="spacer"></div>
        <button class="btn-danger small" id="disconnect-space-btn">${esc(tr("disconnect"))}</button>
      </div>
      ${questionsHtml}
      ${liveTurns}
      <div class="card">
        <div class="usage-strip">
          <div><div class="small muted">24h</div><div class="usage-figure">${esc(formatTokens(todayTotal))}</div></div>
          <div><div class="small muted">7d</div><div class="usage-figure">${esc(formatTokens(weekTotal))}</div></div>
          <div><div class="small muted">30d</div><div class="usage-figure">${esc(formatTokens(monthTotal))}</div></div>
        </div>
        <div class="heatmap">${heat.map((cell) => `<div class="heat-cell l${cell.level}" title="${esc(cell.day)}: ${cell.tokens}"></div>`).join("")}</div>
      </div>
      ${quotasHtml}
      ${(agent.threads || []).length ? `
        <div>
          <div class="section-label">Threads</div>
          <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px">
            ${agent.threads.map((th) => `
              <div class="thread-row">
                <div><strong>${esc(th.name || th.id)}</strong><div class="small muted">${esc(th.reasoning)}</div></div>
                <span class="badge">${esc(th.status || th.kind)}</span>
              </div>
            `).join("")}
          </div>
        </div>
      ` : ""}
    `;
  }

  pane.innerHTML = `
    <div class="live-shell">
      <aside class="live-sidebar">
        <div class="section-label">${esc(tr("agents"))} (${agents.length})</div>
        ${sidebarRows || `<div class="small muted">${esc(tr("noAgents"))}</div>`}
      </aside>
      <div class="live-detail">${agentDetailHtml}</div>
    </div>
  `;

  pane.querySelectorAll("[data-agent]").forEach((btn) => {
    btn.addEventListener("click", () => { selectedAgentId = btn.dataset.agent; render(); });
  });
  pane.querySelectorAll("[data-answer-choice]").forEach((btn) => {
    btn.addEventListener("click", () => {
      window.coraDesktop.answerChoice(space.connection.server, btn.dataset.answerChoice, Number(btn.dataset.choiceIndex));
    });
  });
  pane.querySelectorAll("[data-pin-account]").forEach((btn) => {
    btn.addEventListener("click", () => window.coraDesktop.togglePin(space.connection.server, btn.dataset.pinAccount));
  });
  pane.querySelectorAll("[data-dismiss-choice]").forEach((btn) => {
    btn.addEventListener("click", () => {
      window.coraDesktop.dismissChoice(space.connection.server, btn.dataset.dismissChoice);
    });
  });
  $("disconnect-space-btn")?.addEventListener("click", () => window.coraDesktop.disconnectSpace(space.connection.server));
}

function renderPlansView(pane, space) {
  if (!space || !space.snapshot) {
    pane.innerHTML = `<div class="center-card"><div class="muted">${esc(tr("connecting"))}</div></div>`;
    return;
  }
  const open = space.snapshot.plans?.open || [];
  const history = space.snapshot.plans?.history || [];
  const renderCard = (plan, canClose) => {
    const pct = plan.items.length ? Math.round((plan.done / plan.items.length) * 100) : 0;
    return `
      <div class="plan-card" data-plan-id="${esc(plan.id)}">
        <div class="plan-head">
          <div>
            <strong>${esc(plan.name)}</strong>
            <div class="small muted">${esc(plan.agentName || plan.agentId)} · ${esc(plan.threadName || plan.channelId)} · ${plan.done}/${plan.items.length}</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <span class="badge">${esc(tr(plan.status))}</span>
            ${canClose ? `<button class="btn-danger small" data-close-plan="${esc(plan.id)}">${esc(tr("closePlan"))}</button>` : ""}
          </div>
        </div>
        ${plan.blockedReason ? `<div class="small" style="color:var(--level-warning)">${esc(tr("blocked"))}: ${esc(plan.blockedReason)}</div>` : ""}
        <div class="quota-bar-track"><div class="quota-bar-fill normal" style="width:${pct}%"></div></div>
        <ul class="plan-items">
          ${plan.items.map((item, idx) => `<li class="plan-item ${idx < plan.done ? "done" : ""}"><span>${idx < plan.done ? "✓" : `${idx + 1}.`}</span><span>${esc(item.text)}</span></li>`).join("")}
        </ul>
      </div>
    `;
  };
  pane.innerHTML = `
    <div class="page-pad">
      <div class="section-label">${esc(tr("activePlans"))} (${open.length})</div>
      ${open.length ? open.map((p) => renderCard(p, true)).join("") : `<div class="small muted">${esc(tr("noPlans"))}</div>`}
      <div class="section-label" style="margin-top:8px">${esc(tr("planHistory"))} (${history.length})</div>
      ${history.length ? history.map((p) => renderCard(p, false)).join("") : `<div class="small muted">${esc(tr("noHistory"))}</div>`}
      ${space.snapshot.plans?.next ? `<button class="btn-subtle" id="load-more-plans">Load more</button>` : ""}
    </div>
  `;
  pane.querySelectorAll("[data-close-plan]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const plan = open.find((p) => p.id === btn.dataset.closePlan);
      if (plan) { pendingClosePlan = { server: space.connection.server, plan }; renderModal(); }
    });
  });
  $("load-more-plans")?.addEventListener("click", () => window.coraDesktop.loadMorePlans(space.connection.server));
}

function renderLocalView(pane) {
  const ls = state.localSpace;
  const prog = state.localProgress || { busy: false, step: "", error: "" };
  const view = describeLocalSpaceView(ls, {
    platform: state.platform,
    tr,
    error: prog.error || state.localStatusError || "",
  });

  if (view.state === "loading") {
    pane.innerHTML = `
      <div class="page-pad" data-local-state="loading">
        <div class="card" style="display:flex;flex-direction:column;gap:10px">
          <h2 style="margin:0;font-size:18px">${esc(view.title)}</h2>
          <div class="small muted">${esc(view.subtitle)}</div>
          <div class="card" id="local-status-loading" role="status" aria-live="polite" style="display:flex;align-items:center;gap:8px;margin-top:4px">
            <span class="dot idle" aria-hidden="true"></span>
            <span class="small muted">${esc(view.loadingLabel)}</span>
          </div>
          ${view.error ? `<div class="small" id="local-error-msg" style="color:var(--level-critical);white-space:pre-wrap">${esc(view.error)}</div><div class="field-row"><button class="btn-subtle" id="local-refresh-btn">${esc(tr("refresh"))}</button></div>` : ""}
        </div>
      </div>
    `;
    $("local-refresh-btn")?.addEventListener("click", () => window.coraDesktop.localSpaceStatus());
    return;
  }

  const cardsHtml = view.cards.map((card) => {
    const spanStyle = card.span ? ` style="grid-column:span ${card.span}"` : "";
    const idAttr = card.id ? ` id="${esc(card.id)}"` : "";
    const body = card.mono
      ? `<div class="mono small"${idAttr} style="word-break:break-word;overflow-wrap:anywhere">${esc(card.value)}</div>`
      : `<strong${idAttr}>${esc(card.value)}</strong>`;
    return `<div class="card"${spanStyle}><div class="small muted">${esc(card.label)}</div>${body}</div>`;
  }).join("");

  pane.innerHTML = `
    <div class="page-pad" data-local-state="ready">
      <div class="card" style="display:flex;flex-direction:column;gap:10px">
        <h2 style="margin:0;font-size:18px">${esc(view.title)}</h2>
        <div class="small muted">${esc(view.subtitle)}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-top:4px">
          ${cardsHtml}
        </div>
        ${view.showWslHint ? `<div class="card small" id="local-prereq-hint" style="border-color:var(--level-warning);color:var(--ink)">${esc(tr("localWslPrereqHint"))}</div>` : ""}
        <div class="card">
          <div class="section-label">${esc(tr("localEnginesLabel"))}</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">
            ${view.engines.map((eng) => `<span class="badge">${esc(eng.label)}</span>`).join("")}
          </div>
        </div>
        ${prog.busy ? `<div class="small" id="local-progress-msg" style="color:var(--accent)">${esc(prog.step || "Working…")}</div>` : ""}
        ${view.error ? `<div class="small" id="local-error-msg" style="color:var(--level-critical);white-space:pre-wrap">${esc(view.error)}</div>` : ""}
        <div class="field-row">
          <button class="btn-primary" id="local-create-btn" ${prog.busy ? "disabled" : ""}>${esc(view.primaryLabel)}</button>
          ${ls.running ? `<button class="btn-subtle" id="local-stop-btn" ${prog.busy ? "disabled" : ""}>${esc(tr("stopLocalSpace"))}</button>` : ""}
          <button class="btn-subtle" id="local-refresh-btn" ${prog.busy ? "disabled" : ""}>${esc(tr("refresh"))}</button>
        </div>
      </div>
    </div>
  `;
  $("local-create-btn").addEventListener("click", () => {
    if (ls.running) window.coraDesktop.localSpaceOpen();
    else window.coraDesktop.localSpaceCreate();
  });
  $("local-stop-btn")?.addEventListener("click", () => window.coraDesktop.localSpaceStop());
  $("local-refresh-btn").addEventListener("click", () => window.coraDesktop.localSpaceStatus());
}
function renderModal() {
  const root = $("modal-root");
  if (state.unrequested) {
    root.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-box" role="dialog" aria-modal="true">
          <strong>${esc(tr("unrequestedTitle", { host: state.unrequested.host }))}</strong>
          <div class="small muted">${esc(tr("unrequestedBody"))}</div>
          <div class="modal-actions">
            <button class="btn-subtle" id="unreq-cancel">${esc(tr("cancel"))}</button>
            <button class="btn-primary" id="unreq-accept">${esc(tr("connect"))}</button>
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
          <strong>${esc(tr("closePlanConfirmTitle"))}</strong>
          <div>${esc(pendingClosePlan.plan.name)}</div>
          <div class="small muted">${esc(tr("closePlanConfirmBody"))}</div>
          <div class="modal-actions">
            <button class="btn-subtle" id="close-plan-cancel">${esc(tr("cancel"))}</button>
            <button class="btn-danger" id="close-plan-confirm">${esc(tr("confirmClose"))}</button>
          </div>
        </div>
      </div>
    `;
    $("close-plan-cancel").addEventListener("click", () => { pendingClosePlan = null; renderModal(); });
    $("close-plan-confirm").addEventListener("click", async () => {
      const target = pendingClosePlan;
      pendingClosePlan = null;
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

if (typeof ResizeObserver === "function") {
  const ro = new ResizeObserver(() => emitLayoutBounds());
  const ws = document.getElementById("workspace");
  if (ws) ro.observe(ws);
}
window.addEventListener("resize", () => emitLayoutBounds());

window.coraDesktop.getState().then((initial) => { state = initial; render(); emitLayoutBounds(); });
window.coraDesktop.onState((next) => { state = next; render(); });
