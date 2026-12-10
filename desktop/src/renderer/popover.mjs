import { formatTokens, quotaLevel } from "../core/models.mjs";

let state = null;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
function tr(key, vars = {}) {
  let text = state?.dict?.[key] ?? key;
  for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
  return text;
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

  const upd = state.update;
  const updateBanner = upd?.status === "update-available" && !upd.dismissed && upd.release ? `
    <div class="update-banner">
      <strong style="font-size:12px">${esc(tr("updateAvailable", { version: upd.release.version }))}</strong>
      <div class="small muted" id="pop-update-status">${esc(
        upd.stage === "downloading" ? tr("downloadingUpdate")
        : upd.stage === "verifying" ? tr("verifyingUpdate")
        : upd.stage === "installed" ? tr("updateReady")
        : upd.stage === "error" ? (upd.error || tr("tryAgain"))
        : tr("youHave", { version: state.version })
      )}</div>
      <div style="display:flex;gap:8px;align-items:center">
        <button class="btn-primary small" id="pop-update" ${(upd.stage === "downloading" || upd.stage === "verifying") ? "disabled" : ""}>${esc(upd.stage === "error" ? tr("tryAgain") : tr("updateNow"))}</button>
        ${upd.stage === "error" ? `<button class="small muted" id="pop-download">${esc(tr("downloadManually"))}</button>` : `<button class="small muted" id="pop-later">${esc(tr("later"))}</button>`}
        <button class="small muted" id="pop-notes">${esc(tr("whatsNew"))}</button>
      </div>
    </div>
  ` : "";

  root.innerHTML = `
    <div class="popover-header">
      <div style="display:flex;align-items:center;gap:8px">
        <div class="brand-mark"><img src="../../assets/icon.svg" alt="Cora" /></div>
        <div>
          <strong style="font-size:13px">${esc(space?.connection?.spaceName || tr("appName"))}</strong>
          <div class="small muted">v${esc(state.version)}</div>
        </div>
      </div>
      <div style="display:flex;gap:4px">
        <button class="btn-subtle small" id="pop-open">${esc(tr("openPanel"))}</button>
        <button class="btn-subtle small" id="pop-quit" title="${esc(tr("quit"))}">⏻</button>
      </div>
    </div>
    ${updateBanner}
    <div class="popover-body">
      ${choices.length ? `
        <div class="popover-list">
          <div class="section-label">${esc(tr("questions"))}</div>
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
        <div class="section-label">${esc(tr("agents"))}</div>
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
                <strong>${esc(acc.label || acc.provider)}</strong>
                <div style="display:flex;align-items:center;gap:6px">
                  <span class="small muted">${esc(acc.plan)}</span>
                  <button type="button" class="pin-btn ${isPinned ? "pinned" : ""}" data-pop-pin="${esc(acc.id)}" aria-pressed="${isPinned ? "true" : "false"}" title="${esc(tr(isPinned ? "unpinTooltip" : "pinTooltip"))}">${esc(tr(isPinned ? "pinnedInBar" : "pinInBar"))}</button>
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
          <div class="section-label">${esc(tr("activePlans"))}</div>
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
  `;

  document.getElementById("pop-open")?.addEventListener("click", () => window.coraDesktop.openMainWindow("panel"));
  document.getElementById("pop-quit")?.addEventListener("click", () => window.coraDesktop.quitApp());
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
