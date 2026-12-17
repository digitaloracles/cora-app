const num = (value, fallback = 0) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const str = (value, fallback = "") => (typeof value === "string" ? value : fallback);
const bool = (value, fallback = false) => (typeof value === "boolean" ? value : fallback);
const arr = (value) => (Array.isArray(value) ? value : []);

export function decodeWindow(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return null;
  const usedPercent = num(raw.usedPercent, 0);
  const leftPercent = Math.max(0, Math.min(100, Math.round((100 - usedPercent) * 10) / 10));
  return {
    id: raw.id,
    kind: str(raw.kind, "other"),
    group: str(raw.group),
    usedPercent,
    leftPercent,
    resetsAt: typeof raw.resetsAt === "string" ? raw.resetsAt : null,
    minutes: typeof raw.minutes === "number" ? raw.minutes : null,
  };
}

export function quotaLevel(leftPercent) {
  if (leftPercent <= 5) return "critical";
  if (leftPercent <= 20) return "warning";
  return "normal";
}

export function decodeAccount(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return null;
  const usage = raw.usage && typeof raw.usage === "object" ? raw.usage : {};
  const windows = arr(usage.windows).map(decodeWindow).filter(Boolean);
  const balances = arr(usage.balances)
    .filter((b) => b && typeof b === "object")
    .map((b) => ({ kind: str(b.kind), currency: str(b.currency), amount: str(b.amount) }));
  return {
    id: raw.id,
    provider: str(raw.provider, "unknown"),
    label: str(raw.label),
    email: str(raw.email),
    plan: str(raw.plan),
    status: str(raw.status, "unknown"),
    server: bool(raw.server),
    resident: bool(raw.resident),
    agentIds: arr(raw.agentIds).filter((v) => typeof v === "string"),
    usage: {
      state: str(usage.state, "unavailable"),
      windows,
      balances,
      fetchedAt: typeof usage.fetchedAt === "string" ? usage.fetchedAt : null,
      issue: typeof usage.issue === "string" ? usage.issue : null,
      stale: bool(usage.stale),
    },
  };
}

export function decodeStep(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    type: str(raw.type, "note"),
    at: str(raw.at),
    name: str(raw.name),
    text: str(raw.text),
    args: raw.args ?? null,
    result: raw.result ?? null,
  };
}

export function decodeUsageSlice(raw) {
  if (!raw || typeof raw !== "object") return { tokensIn: 0, tokensOut: 0, turns: 0 };
  return {
    tokensIn: num(raw.tokensIn),
    tokensOut: num(raw.tokensOut),
    turns: num(raw.turns),
  };
}

export function decodeAgent(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return null;
  const usage = raw.usage && typeof raw.usage === "object" ? raw.usage : {};
  const live = arr(raw.live)
    .filter((entry) => entry && typeof entry === "object" && typeof entry.traceId === "string")
    .map((entry) => ({
      traceId: entry.traceId,
      kind: str(entry.kind, "chat"),
      channelId: str(entry.channelId),
      threadName: str(entry.threadName),
      link: str(entry.link),
      startedAt: str(entry.startedAt),
      model: str(entry.model),
      goal: str(entry.goal),
      tokensIn: num(entry.tokensIn),
      tokensOut: num(entry.tokensOut),
      stepCount: num(entry.stepCount),
      lastStep: decodeStep(entry.lastStep),
    }));
  const threads = arr(raw.threads)
    .filter((entry) => entry && typeof entry === "object" && typeof entry.id === "string")
    .map((entry) => ({
      id: entry.id,
      name: str(entry.name),
      kind: str(entry.kind),
      link: str(entry.link),
      open: bool(entry.open),
      listening: bool(entry.listening),
      status: str(entry.status),
      lastAt: str(entry.lastAt),
      traceId: str(entry.traceId),
      reasoning: str(entry.reasoning),
      tokensIn: num(entry.tokensIn),
      tokensOut: num(entry.tokensOut),
    }));
  const days = arr(usage.days)
    .filter((d) => d && typeof d === "object" && typeof d.day === "string")
    .map((d) => ({ day: d.day, tokensIn: num(d.tokensIn), tokensOut: num(d.tokensOut), turns: num(d.turns) }));
  return {
    id: raw.id,
    name: str(raw.name, raw.id),
    color: /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(str(raw.color)) ? str(raw.color) : "#e8a33d",
    enabled: bool(raw.enabled, true),
    sealed: bool(raw.sealed),
    model: str(raw.model),
    avatar: str(raw.avatar),
    state: str(raw.state, "idle"),
    accountIds: arr(raw.accountIds).filter((v) => typeof v === "string"),
    usage: {
      today: decodeUsageSlice(usage.today),
      week: decodeUsageSlice(usage.week),
      month: decodeUsageSlice(usage.month),
      days,
    },
    live,
    threads,
  };
}

export function decodePlan(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return null;
  const items = arr(raw.items)
    .filter((it) => it && typeof it === "object")
    .map((it, idx) => ({ id: str(it.id, `item-${idx}`), text: str(it.text) }));
  const tasksWithReasoning = arr(raw.tasksWithReasoning)
    .filter((it) => it && typeof it === "object" && typeof it.id === "string")
    .map((it) => ({ planId: str(it.planId, raw.id), id: it.id, text: str(it.text), count: num(it.count) }));
  return {
    id: raw.id,
    agentId: str(raw.agentId),
    agentName: str(raw.agentName),
    color: /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(str(raw.color)) ? str(raw.color) : "#e8a33d",
    channelId: str(raw.channelId),
    threadName: str(raw.threadName),
    threadKind: str(raw.threadKind),
    link: str(raw.link),
    name: str(raw.name),
    status: str(raw.status, "active"),
    items,
    done: num(raw.done),
    next: typeof raw.next === "number" ? raw.next : null,
    blockedReason: str(raw.blockedReason),
    revision: num(raw.revision, 1),
    updatedAt: str(raw.updatedAt),
    tasksWithReasoning,
  };
}

export function decodeChoice(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return null;
  return {
    id: raw.id,
    agentId: str(raw.agentId),
    agentName: str(raw.agentName),
    color: /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(str(raw.color)) ? str(raw.color) : "#e8a33d",
    channelId: str(raw.channelId),
    threadName: str(raw.threadName),
    question: str(raw.question),
    choices: arr(raw.choices).map((c) => String(c)),
    createdAt: str(raw.askedAt || raw.createdAt),
    link: str(raw.link),
    status: str(raw.status, "open"),
  };
}

export function decodeSnapshot(raw) {
  if (!raw || typeof raw !== "object") throw new Error("Invalid snapshot payload");
  const space = raw.space && typeof raw.space === "object" ? raw.space : {};
  const user = raw.user && typeof raw.user === "object" ? raw.user : {};
  const plans = raw.plans && typeof raw.plans === "object" ? raw.plans : {};
  return {
    version: num(raw.version, 1),
    generatedAt: str(raw.generatedAt),
    timezone: str(raw.timezone, "UTC"),
    space: { name: str(space.name), origin: str(space.origin) },
    user: { id: str(user.id), name: str(user.name), email: str(user.email), role: str(user.role) },
    accounts: arr(raw.accounts).map(decodeAccount).filter(Boolean),
    agents: arr(raw.agents).map(decodeAgent).filter(Boolean),
    plans: {
      open: arr(plans.open).map(decodePlan).filter(Boolean),
      history: arr(plans.history).map(decodePlan).filter(Boolean),
      next: typeof plans.next === "string" ? plans.next : null,
    },
    choices: arr(raw.requests ?? raw.choices).map(decodeChoice).filter(Boolean),
  };
}

export function decodeServerEvent(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== "object") return null;
  return {
    type: str(raw.type),
    event: str(raw.event),
    traceId: str(raw.traceId),
    agentId: str(raw.agentId),
    channelId: str(raw.channelId),
    step: decodeStep(raw.step),
    trace: raw.trace && typeof raw.trace === "object" ? raw.trace : null,
    planId: str(raw.planId),
    status: str(raw.status),
    done: num(raw.done),
    total: num(raw.total),
    choiceId: str(raw.id),
    payload: raw.type === "page-command" ? text : "",
    raw,
  };
}

export function buildHeatmap(daysList, totalDays = 84) {
  const byDay = new Map();
  for (const row of arr(daysList)) {
    const total = num(row.tokensIn) + num(row.tokensOut);
    byDay.set(row.day, (byDay.get(row.day) || 0) + total);
  }
  const values = [...byDay.values()].filter((v) => v > 0).sort((a, b) => a - b);
  const quantile = (q) => (values.length ? values[Math.min(values.length - 1, Math.floor(values.length * q))] : 0);
  const q1 = quantile(0.25), q2 = quantile(0.5), q3 = quantile(0.75);
  const out = [];
  const today = new Date();
  for (let i = totalDays - 1; i >= 0; i -= 1) {
    const d = new Date(today.getTime() - i * 86400000);
    const key = d.toISOString().slice(0, 10);
    const total = byDay.get(key) || 0;
    let level = 0;
    if (total > 0) {
      if (total <= q1) level = 1;
      else if (total <= q2) level = 2;
      else if (total <= q3) level = 3;
      else level = 4;
    }
    out.push({ day: key, tokens: total, level });
  }
  return out;
}

export function formatTokens(count) {
  const n = num(count, 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

const PROVIDER_NAMES = {
  claude: "Claude",
  anthropic: "Claude",
  codex: "Codex",
  openai: "OpenAI",
  gemini: "Gemini",
  antigravity: "Antigravity",
  grok: "Grok",
  xai: "Grok",
  kimi: "Kimi",
  deepseek: "DeepSeek",
  ollama: "Ollama",
  openrouter: "OpenRouter",
  mistral: "Mistral",
  qwen: "Qwen",
  copilot: "Copilot",
  cursor: "Cursor",
  muse: "Muse",
  minimax: "MiniMax",
  fireworks: "Fireworks",
};

export function providerName(provider) {
  const key = String(provider || "").trim().toLowerCase();
  if (!key) return "Account";
  return PROVIDER_NAMES[key] || (key.charAt(0).toUpperCase() + key.slice(1));
}

export function windowTag(win) {
  if (!win) return "";
  const id = String(win.id || "").toLowerCase();
  const kind = String(win.kind || "").toLowerCase();
  const mins = Number(win.minutes);
  if (Number.isFinite(mins) && mins > 0) {
    if (mins % 1440 === 0) return `${mins / 1440}d`;
    if (mins % 60 === 0) return `${mins / 60}h`;
    return `${mins}m`;
  }
  if (id.includes("five_hour") || id.includes("5h") || kind === "session") return "5h";
  if (id.includes("seven_day") || id.includes("7d") || id.includes("week") || kind === "weekly") return "7d";
  if (id.includes("month") || id.includes("30d") || kind === "monthly") return "30d";
  if (id.includes("day") || id.includes("24h") || kind === "daily") return "1d";
  const label = String(win.label || win.id || "").trim();
  const match = label.match(/(\d+\s*[hdwm])/i);
  if (match) return match[1].replace(/\s+/g, "").toLowerCase();
  return label.slice(0, 4);
}

export function accountTitle(account, allAccounts = []) {
  const name = providerName(account?.provider);
  const siblings = allAccounts.filter((a) => String(a?.provider || "").toLowerCase() === String(account?.provider || "").toLowerCase());
  const shared = siblings.length > 1;
  if (!shared) return name;
  const label = String(account?.label || "").trim();
  const named = Boolean(label) && label.toLowerCase() !== name.toLowerCase();
  const labelShared = named && siblings.filter((a) => String(a?.label || "").trim().toLowerCase() === label.toLowerCase()).length > 1;
  const emailHead = String(account?.email || "").split("@")[0] || "";
  const idTail = String(account?.id || "").slice(-4);
  const detail = (named && !labelShared) ? label : (emailHead || idTail);
  return detail && detail.toLowerCase() !== name.toLowerCase() ? `${name} · ${detail}` : name;
}

export function accountMainWindows(account) {
  const all = Array.isArray(account?.usage?.windows) ? account.usage.windows : [];
  const general = all.filter((w) => !w.group);
  const list = general.length ? general : all;
  const weight = (w) => {
    if (Number.isFinite(Number(w.minutes)) && Number(w.minutes) > 0) return Number(w.minutes);
    const t = windowTag(w);
    if (t === "5h") return 300;
    if (t === "1d") return 1440;
    if (t === "7d") return 10080;
    return 999999;
  };
  return [...list].sort((a, b) => weight(a) - weight(b)).slice(0, 2);
}

export function accountPrimaryBalance(account) {
  const balances = Array.isArray(account?.usage?.balances) ? account.usage.balances : [];
  if (!balances.length) return null;
  return balances.find((b) => b.kind === "total") || balances[0];
}

export function formatBalanceText(balance) {
  if (!balance) return "";
  const amount = Number(balance.amount);
  if (!Number.isFinite(amount)) return "";
  const cur = String(balance.currency || "USD").toUpperCase();
  const fixed = amount.toFixed(2);
  if (cur === "USD") return `$${fixed}`;
  if (cur === "EUR") return `€${fixed}`;
  return `${fixed} ${cur}`;
}

export function accountTightestWindow(account) {
  const wins = accountMainWindows(account);
  if (!wins.length) return null;
  return wins.reduce((best, cur) => (cur.leftPercent < best.leftPercent ? cur : best), wins[0]);
}

export function selectBarAccounts(accounts = [], pinnedIds = []) {
  const list = Array.isArray(accounts) ? accounts : [];
  const pins = Array.isArray(pinnedIds) ? pinnedIds.filter(Boolean) : [];
  if (pins.length === 0) return [];
  const pinSet = new Set(pins);
  return list.filter((a) => pinSet.has(a.id));
}

/**
 * Builds a secret-free snapshot consumed by the native Omarchy top-bar widget.
 * Never includes tokens, cookies, raw credentials, or private message content.
 */
export function buildBarSnapshot({
  spaces = [],
  pinsByServer = {},
  appVersion = "",
  pid = 0,
  appCommand = "cora",
  running = true,
  update = null,
  autostart = null,
  updatedAt = new Date().toISOString(),
} = {}) {
  let workingCount = 0;
  let openQuestions = 0;
  let activePlans = 0;
  const barGroups = [];
  const spaceViews = [];

  for (const space of spaces) {
    const conn = space?.connection || {};
    const server = String(conn.server || "");
    const snap = space?.snapshot || null;
    const spaceName = snap?.space?.name || conn.spaceName || server;
    const agents = Array.isArray(snap?.agents) ? snap.agents : [];
    const accounts = Array.isArray(snap?.accounts) ? snap.accounts : [];
    const choices = Array.isArray(snap?.choices) ? snap.choices : [];
    const openPlans = Array.isArray(snap?.plans?.open) ? snap.plans.open : [];
    const spaceWorking = agents.filter((a) => a.state === "working").length;
    workingCount += spaceWorking;
    openQuestions += choices.length;
    activePlans += openPlans.length;

    const pinnedIds = Array.isArray(pinsByServer[server]) ? pinsByServer[server] : [];
    const pinSet = new Set(pinnedIds);
    const barAccounts = selectBarAccounts(accounts, pinnedIds);
    const shownSet = new Set(barAccounts.map((a) => a.id));

    const quotas = accounts.map((acc) => {
      const mainWins = accountMainWindows(acc);
      const tight = accountTightestWindow(acc);
      const bal = accountPrimaryBalance(acc);
      const balText = formatBalanceText(bal);
      const value = tight ? `${Math.round(tight.leftPercent)}%` : (balText || "–");
      const level = tight ? quotaLevel(tight.leftPercent) : (bal && Number(bal.amount) <= 0 ? "critical" : "normal");
      const title = accountTitle(acc, accounts);
      return {
        accountId: acc.id,
        provider: String(acc.provider || "").toLowerCase(),
        providerName: providerName(acc.provider),
        title,
        label: acc.label || "",
        plan: acc.plan || "",
        pinned: pinSet.has(acc.id),
        shownInBar: shownSet.has(acc.id),
        value,
        level,
        fetchedAt: acc.usage?.fetchedAt || null,
        stale: Boolean(acc.usage?.stale),
        issue: acc.usage?.issue || null,
        mainWindows: mainWins.map((w) => ({
          id: w.id,
          tag: windowTag(w),
          label: w.label || windowTag(w),
          leftPercent: Math.round(w.leftPercent),
          usedPercent: Math.round(w.usedPercent),
          level: quotaLevel(w.leftPercent),
          resetsAt: w.resetsAt || null,
        })),
        windows: (acc.usage?.windows || []).map((w) => ({
          id: w.id,
          tag: windowTag(w),
          label: w.label || windowTag(w),
          group: w.group || "",
          leftPercent: Math.round(w.leftPercent),
          usedPercent: Math.round(w.usedPercent),
          level: quotaLevel(w.leftPercent),
          resetsAt: w.resetsAt || null,
        })),
        balances: (acc.usage?.balances || []).map((b) => ({
          kind: b.kind || "total",
          text: formatBalanceText(b),
          empty: Number(b.amount) <= 0,
        })),
      };
    });

    for (const q of quotas) {
      if (!q.shownInBar) continue;
      const lines = q.mainWindows.length > 1
        ? q.mainWindows.map((w) => ({ tag: w.tag, value: `${w.leftPercent}%`, level: w.level }))
        : [];
      const item = {
        server,
        spaceName,
        accountId: q.accountId,
        provider: q.provider,
        providerName: q.providerName,
        title: q.title,
        value: q.value,
        level: q.level,
        lines,
      };
      let group = barGroups.find((g) => g.provider === q.provider);
      if (!group) {
        group = { provider: q.provider, providerName: q.providerName, items: [] };
        barGroups.push(group);
      }
      group.items.push(item);
    }

    spaceViews.push({
      server,
      name: spaceName,
      connected: Boolean(space?.connected),
      revoked: Boolean(space?.revoked),
      error: space?.error || "",
      workingCount: spaceWorking,
      openQuestions: choices.length,
      activePlans: openPlans.length,
      hasExplicitPins: pinnedIds.length > 0,
      agents: agents
        .filter((a) => a.enabled || a.state === "working")
        .map((a) => ({
          id: a.id,
          name: a.name,
          state: a.state,
          color: a.color || "#f2a93b",
          step: a.live?.[0]?.lastStep?.text || "",
        })),
      quotas,
    });
  }

  return {
    version: 1,
    running: Boolean(running),
    pid: Number(pid) || 0,
    appVersion: String(appVersion || ""),
    appCommand: String(appCommand || "cora"),
    updatedAt,
    workingCount,
    openQuestions,
    activePlans,
    update: update && update.status === "update-available" && !update.dismissed && update.release
      ? {
        available: true,
        version: String(update.release.version || ""),
        stage: String(update.stage || "idle"),
        percent: Number(update.percent) || 0,
        error: String(update.error || ""),
      }
      : null,
    autostart: autostart && autostart.supported
      ? {
        supported: true,
        enabled: Boolean(autostart.enabled),
        status: String(autostart.status || (autostart.enabled ? "enabled" : "disabled")),
      }
      : null,
    spaces: spaceViews,
    barGroups,
  };
}
