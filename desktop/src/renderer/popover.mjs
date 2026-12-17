import { formatTokens, quotaLevel } from "../core/models.mjs";
import { icon, providerIcon } from "./icons.mjs";

let state = null;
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

function render() {
  if (!state) return;
  const root = document.getElementById("popover-root");
  const space = state.spaces.find((s) => s.connection.server === state.selectedServer) || state.spaces[0] || null;
  const snap = space?.snapshot || null;
  const agents = snap?.agents || [];
  const accounts = snap?.accounts || [];
  const openPlans = snap?.plans?.open || [];
  const choices = snap?.choices || [];
  const local = isLocalConnection(space?.connection);

  const upd = state.update;
  const updBusy = upd?.stage === "downloading" || upd?.stage === "verifying" || upd?.stage === "installing";
  let updStatusText = tr("youHave", { version: state.version });
  if (upd?.stage === "downloading") {
    updStatusText = upd.percent > 0 ? tr("downloadingUpdatePct", { percent: upd.percent }) : tr("downloadingUpdate");
  } else if (upd?.stage === "verifying") {
    updStatusText = tr("verifyingUpdate");
  } else if (upd?.stage === "installing") {
    updStatusText = tr("installingUpdate");
  } else if (upd?.stage === "installed") {
    updStatusText = tr("updateReady");
  } else if (upd?.stage === "error") {
    updStatusText = upd.error || tr("tryAgain");
  }

  const updateBanner = upd?.status === "update-available" && !upd.dismissed && upd.release ? `
    <div class="update-banner">
      <strong style="font-size:12px;display:flex;align-items:center;gap:6px">
        ${updBusy ? icon("loader", { size: 14, spin: true }) : (upd.stage === "error" ? icon("alertTriangle", { size: 14 }) : icon("arrowDownCircle", { size: 14 }))}
        <span>${esc(tr("updateAvailable", { version: upd.release.version }))}</span>
      </strong>
      <div class="small muted" id="pop-update-status">${esc(updStatusText)}</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button class="btn-primary small" id="pop-update" ${updBusy ? "disabled" : ""}>
          ${updBusy ? icon("loader", { size: 12, spin: true }) : icon("arrowDownCircle", { size: 12 })}
          <span>${esc(upd.stage === "error" ? tr("tryAgain") : tr("updateNow"))}</span>
        </button>
        ${upd.stage === "error" ? `<button class="small muted" id="pop-download">${icon("externalLink", { size: 12 })}<span>${esc(tr("downloadManually"))}</span></button>` : `<button class="small muted" id="pop-later">${esc(tr("later"))}</button>`}
        <button class="small muted" id="pop-notes">${esc(tr("whatsNew"))}</button>
      </div>
    </div>
  ` : "";

  const auto = state.autostart;
  const autoOn = Boolean(auto?.enabled);
  const autoSub = auto?.error
    ? auto.error
    : (auto?.requiresApproval ? tr("startAtLoginDisabledByOs") : "");
  const autoSubCls = auto?.error ? "space-menu-toggle-sub-error" : "space-menu-toggle-sub-warn";
  const autostartFooter = auto?.supported ? `
    <div class="popover-footer">
      <button type="button" class="popover-footer-toggle" id="pop-autostart-toggle" role="switch" aria-checked="${autoOn ? "true" : "false"}">
        <span class="popover-footer-toggle-main">
          <span class="space-menu-icon" style="${autoOn ? "color:var(--accent)" : ""}">${icon("power", { size: 14 })}</span>
          <span class="popover-footer-toggle-copy">
            <span>${esc(tr("startAtLogin"))}</span>
            ${autoSub ? `<span class="small ${autoSubCls}">${esc(autoSub)}</span>` : ""}
          </span>
        </span>
        <span class="switch-track ${autoOn ? "on" : ""}" aria-hidden="true"><span class="switch-thumb"></span></span>
      </button>
    </div>
  ` : "";

  root.innerHTML = `
    <div class="popover-shell">
    <div class="popover-header">
      <div style="display:flex;align-items:center;gap:8px;min-width:0">
        <div class="brand-mark"><img src="../../assets/icon.svg" alt="Cora" /></div>
        <div style="min-width:0">
          <strong style="font-size:13px;display:flex;align-items:center;gap:5px">
            ${space ? icon(local ? "laptop" : "globe", { size: 13, className: "muted" }) : ""}
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(space?.connection?.spaceName || tr("appName"))}</span>
          </strong>
          <div class="small muted">v${esc(state.version)}</div>
        </div>
      </div>
      <div style="display:flex;gap:4px;flex-shrink:0">
        <button class="btn-subtle small" id="pop-open">${icon("layoutPanel", { size: 13 })}<span>${esc(tr("openPanel"))}</span></button>
        <button class="icon-btn" id="pop-quit" aria-label="${esc(tr("quit"))}" title="${esc(tr("quit"))}">${icon("power", { size: 14 })}</button>
      </div>
    </div>
    ${updateBanner}
    <div class="popover-body">
      ${choices.length ? `
        <div class="popover-list">
          <div class="section-label" style="display:flex;align-items:center;gap:5px">${icon("helpCircle", { size: 12 })}<span>${esc(tr("questions"))}</span></div>
          ${choices.map((ch) => `
            <div class="question-card">
              <strong class="small">${esc(ch.agentName)}</strong>
              <div>${esc(ch.question)}</div>
              <div class="choice-buttons">
                ${ch.choices.map((label, idx) => `<button class="btn-subtle small" data-pop-ans="${esc(ch.id)}" data-idx="${idx}">${esc(label)}</button>`).join("")}
              </div>
            </div>
          `).join("")}
        </div>
      ` : ""}
      <div class="popover-list">
        <div class="section-label" style="display:flex;align-items:center;gap:5px">${icon("activity", { size: 12 })}<span>${esc(tr("agents"))}</span></div>
        ${agents.length ? agents.map((a) => {
          const step = a.live?.[0]?.lastStep;
          const sub = step?.text || `${a.model || tr(a.enabled ? "idle" : "off")} · ${formatTokens((a.usage?.week?.tokensIn || 0) + (a.usage?.week?.tokensOut || 0))}`;
          const initial = (a.name || "?").slice(0, 1).toUpperCase();
          return `
            <button class="agent-row ${a.state === "working" ? "working" : ""} ${!a.enabled ? "disabled" : ""}" data-open-live>
              <div class="avatar ${a.state === "working" ? "working-ring" : ""}" style="background:${esc(a.color)};--agent-color:${esc(a.color)}">${esc(initial)}</div>
              <div class="agent-meta">
                <div class="agent-name"><span class="state-dot ${esc(a.state)}"></span>${esc(a.name)}</div>
                <div class="agent-sub ${step?.type === "thinking" ? "thinking" : ""}">${esc(sub)}</div>
              </div>
            </button>
          `;
        }).join("") : `<div class="small muted">${esc(tr("noAgents"))}</div>`}
      </div>
      ${accounts.length ? `
        <div class="popover-list">
          <div class="section-label">${esc(tr("quotas"))}</div>
          ${accounts.map((acc) => {
            const isPinned = (space?.pinnedAccounts || []).includes(acc.id);
            return `
            <div class="card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                <strong class="quota-card-title">
                  ${providerIcon(acc.provider, { size: 14 })}
                  <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(acc.label || acc.provider)}</span>
                </strong>
                <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
                  <span class="small muted">${esc(acc.plan)}</span>
                  <button type="button" class="pin-btn ${isPinned ? "pinned" : ""}" data-pop-pin="${esc(acc.id)}" aria-pressed="${isPinned ? "true" : "false"}" title="${esc(tr(isPinned ? "unpinTooltip" : "pinTooltip"))}">${icon("pin", { size: 11 })}<span>${esc(tr(isPinned ? "pinnedInBar" : "pinInBar"))}</span></button>
                </div>
              </div>
              ${acc.usage.windows.slice(0, 2).map((w) => `
                <div style="margin-top:6px">
                  <div class="small" style="display:flex;justify-content:space-between"><span>${esc(w.group || w.kind)}</span><span>${Math.round(w.leftPercent)}%</span></div>
                  <div class="quota-bar-track"><div class="quota-bar-fill ${quotaLevel(w.leftPercent)}" style="width:${w.leftPercent}%"></div></div>
                </div>
              `).join("")}
            </div>
          `;
          }).join("")}
        </div>
      ` : ""}
      ${openPlans.length ? `
        <div class="popover-list">
          <div class="section-label" style="display:flex;align-items:center;gap:5px">${icon("listChecks", { size: 12 })}<span>${esc(tr("activePlans"))}</span></div>
          ${openPlans.map((p) => {
            const pct = p.items.length ? Math.round((p.done / p.items.length) * 100) : 0;
            return `
              <button class="card" style="text-align:left;width:100%" data-open-plans>
                <div style="display:flex;justify-content:space-between"><strong>${esc(p.name)}</strong><span class="small muted">${p.done}/${p.items.length}</span></div>
                <div class="quota-bar-track"><div class="quota-bar-fill normal" style="width:${pct}%"></div></div>
              </button>
            `;
          }).join("")}
        </div>
      ` : ""}
    </div>
    ${autostartFooter}
    </div>
  `;

  document.getElementById("pop-open")?.addEventListener("click", () => window.coraDesktop.openMainWindow("panel"));
  document.getElementById("pop-quit")?.addEventListener("click", () => window.coraDesktop.quitApp());
  document.getElementById("pop-autostart-toggle")?.addEventListener("click", () => window.coraDesktop.setAutostart(!state.autostart?.enabled));
  document.getElementById("pop-update")?.addEventListener("click", () => {
    window.coraDesktop.installUpdate();
  });
  document.getElementById("pop-download")?.addEventListener("click", () => {
    if (state.update?.release?.htmlUrl) window.coraDesktop.openExternal(state.update.release.htmlUrl);
  });
  document.getElementById("pop-notes")?.addEventListener("click", () => {
    if (state.update?.release?.htmlUrl) window.coraDesktop.openExternal(state.update.release.htmlUrl);
  });
  document.getElementById("pop-later")?.addEventListener("click", () => window.coraDesktop.dismissUpdate());
  root.querySelectorAll("[data-pop-pin]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (space) window.coraDesktop.togglePin(space.connection.server, btn.dataset.popPin);
    });
  });
  root.querySelectorAll("[data-open-live]").forEach((el) => el.addEventListener("click", () => window.coraDesktop.openMainWindow("live")));
  root.querySelectorAll("[data-open-plans]").forEach((el) => el.addEventListener("click", () => window.coraDesktop.openMainWindow("plans")));
  root.querySelectorAll("[data-pop-ans]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (space) window.coraDesktop.answerChoice(space.connection.server, btn.dataset.popAns, Number(btn.dataset.idx));
    });
  });
}

window.coraDesktop.getState().then((initial) => { state = initial; render(); });
window.coraDesktop.onState((next) => { state = next; render(); });
