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
