.pragma library

var KNOWN_ICONS = {
  claude: "icons/claude.svg",
  anthropic: "icons/anthropic.svg",
  codex: "icons/codex.svg",
  openai: "icons/openai.svg",
  gemini: "icons/gemini.svg",
  antigravity: "icons/antigravity.svg",
  grok: "icons/grok.svg",
  xai: "icons/xai.svg",
  kimi: "icons/kimi.svg",
  deepseek: "icons/deepseek.svg",
  ollama: "icons/ollama.svg",
  mistral: "icons/mistral.svg",
  muse: "icons/muse.svg",
  qwen: "icons/qwen.svg"
};

function iconForProvider(provider) {
  var key = String(provider || "").toLowerCase();
  return KNOWN_ICONS[key] || "";
}

function emptyState() {
  return {
    version: 1,
    running: false,
    pid: 0,
    appVersion: "",
    appCommand: "cora",
    updatedAt: "",
    workingCount: 0,
    openQuestions: 0,
    activePlans: 0,
    update: null,
    autostart: null,
    spaces: [],
    barGroups: []
  };
}

function parseState(rawText) {
  if (!rawText || typeof rawText !== "string") return emptyState();
  var trimmed = rawText.trim();
  if (!trimmed) return emptyState();
  try {
    var parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object") return emptyState();
    return {
      version: Number(parsed.version) || 1,
      running: parsed.running === true,
      pid: Number(parsed.pid) || 0,
      appVersion: String(parsed.appVersion || ""),
      appCommand: String(parsed.appCommand || "cora"),
      updatedAt: String(parsed.updatedAt || ""),
      workingCount: Number(parsed.workingCount) || 0,
      openQuestions: Number(parsed.openQuestions) || 0,
      activePlans: Number(parsed.activePlans) || 0,
      update: parsed.update && typeof parsed.update === "object" && parsed.update.available ? {
        available: true,
        version: String(parsed.update.version || ""),
        stage: String(parsed.update.stage || "idle"),
        percent: Number(parsed.update.percent) || 0,
        error: String(parsed.update.error || "")
      } : null,
      autostart: parsed.autostart && typeof parsed.autostart === "object" && parsed.autostart.supported ? {
        supported: true,
        enabled: parsed.autostart.enabled === true,
        status: String(parsed.autostart.status || (parsed.autostart.enabled === true ? "enabled" : "disabled"))
      } : null,
      spaces: Array.isArray(parsed.spaces) ? parsed.spaces : [],
      barGroups: Array.isArray(parsed.barGroups) ? parsed.barGroups : []
    };
  } catch (e) {
    return emptyState();
  }
}

function visibleBarGroups(state, maxGroups) {
  var groups = state && Array.isArray(state.barGroups) ? state.barGroups : [];
  var limit = Math.max(1, Math.min(16, Number(maxGroups) || 12));
  return groups.slice(0, limit);
}

function worstLevel(state) {
  var groups = state && Array.isArray(state.barGroups) ? state.barGroups : [];
  var worst = "normal";
  for (var i = 0; i < groups.length; i++) {
    var items = groups[i] && Array.isArray(groups[i].items) ? groups[i].items : [];
    for (var j = 0; j < items.length; j++) {
      var lvl = String(items[j].level || "normal");
      if (lvl === "critical") return "critical";
      if (lvl === "warning") worst = "warning";
    }
  }
  return worst;
}

function formatReset(isoString, nowMs) {
  if (!isoString) return "";
  var target = Date.parse(isoString);
  if (!isFinite(target)) return "";
  var diffSec = Math.floor((target - (nowMs || Date.now())) / 1000);
  if (diffSec <= 0) return "Reset due";
  var days = Math.floor(diffSec / 86400);
  var hours = Math.floor((diffSec % 86400) / 3600);
  var mins = Math.floor((diffSec % 3600) / 60);
  if (days > 0) return "Resets in " + days + "d " + hours + "h";
  if (hours > 0) return "Resets in " + hours + "h " + mins + "m";
  return "Resets in " + Math.max(1, mins) + "m";
}

function formatAgo(isoString, nowMs) {
  if (!isoString) return "";
  var at = Date.parse(isoString);
  if (!isFinite(at)) return "";
  var diffSec = Math.max(0, Math.floor(((nowMs || Date.now()) - at) / 1000));
  if (diffSec < 45) return "just now";
  var mins = Math.floor(diffSec / 60);
  if (mins < 60) return mins + "m ago";
  var hours = Math.floor(mins / 60);
  if (hours < 24) return hours + "h ago";
  return Math.floor(hours / 24) + "d ago";
}

function shortProviderCode(provider, providerName) {
  var name = String(providerName || provider || "?").trim();
  if (name.length <= 3) return name;
  return name.slice(0, 2).toUpperCase();
}

function summaryTooltip(state) {
  if (!state || !state.running) return "Cora · Not running (click to launch)";
  var lines = [];
  var spaces = state.spaces || [];
  if (spaces.length === 0) {
    lines.push("Cora · No space connected");
  } else {
    for (var i = 0; i < spaces.length; i++) {
      var sp = spaces[i];
      var work = sp.workingCount > 0 ? (sp.workingCount + " working") : (sp.connected ? "connected" : "connecting");
      lines.push((sp.name || "Cora") + " · " + work);
    }
  }
  var groups = state.barGroups || [];
  for (var g = 0; g < groups.length; g++) {
    var items = groups[g].items || [];
    for (var k = 0; k < items.length; k++) {
      var it = items[k];
      if (it.lines && it.lines.length > 1) {
        var parts = [];
        for (var l = 0; l < it.lines.length; l++) parts.push(it.lines[l].tag + " " + it.lines[l].value);
        lines.push(it.title + ": " + parts.join(" · "));
      } else {
        lines.push(it.title + ": " + it.value);
      }
    }
  }
  return lines.join("\n");
}
