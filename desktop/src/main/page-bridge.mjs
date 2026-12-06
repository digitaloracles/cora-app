import { t } from "../core/i18n.mjs";
import { CLICK_SCRIPT, CURSOR_SCRIPT, KEY_SCRIPT, READ_SCRIPT, SCROLL_SCRIPT, TARGET_SCRIPT, TYPE_SCRIPT } from "./page-bridge-scripts.mjs";

const ISOLATED_WORLD_ID = 741;

export function sanitizeAgentColor(value) {
  const text = String(value || "").trim();
  return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(text) ? text : "#e8a33d";
}

export function normalizeBrowserAddress(raw) {
  const text = String(raw || "").trim();
  if (!text) return "about:blank";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || text === "about:blank") return text;
  if (/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(text)) return `http://${text}`;
  return `https://${text}`;
}

export function plainJson(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map(plainJson);
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = plainJson(v);
    return out;
  }
  return String(value);
}

/**
 * Bridges agent app_browser commands arriving on /app/v1/events to the Electron Side Browser's
 * WebContentsView tabs, running DOM actions and the colored gliding cursor in an isolated world.
 */
export class PageBridge {
  constructor({ browser, reveal, windowVisible, locale = "en" }) {
    this.browser = browser;
    this.reveal = reveal;
    this.windowVisible = windowVisible;
    this.locale = locale;
    this.clients = new Map();
    this.reportTimer = null;
  }

  connected(client) {
    this.clients.set(client.server, client);
    this.scheduleReport();
  }

  disconnected(server) {
    this.clients.delete(server);
  }

  scheduleReport() {
    clearTimeout(this.reportTimer);
    this.reportTimer = setTimeout(() => this.reportNow(), 200);
  }

  async reportNow() {
    const tabs = this.browser.listTabs().map((tab) => ({
      title: tab.title || "",
      url: tab.url || "",
      shown: tab.shown,
    }));
    const state = { tabs, window: Boolean(this.windowVisible()) };
    await Promise.all([...this.clients.values()].map((client) => client.reportPages(state).catch(() => {})));
  }

  receive(payloadText, client) {
    let parsed;
    try { parsed = JSON.parse(payloadText); } catch { return; }
    if (!parsed || typeof parsed.id !== "string") return;
    const action = String(parsed.action || "");
    const args = parsed.args && typeof parsed.args === "object" ? parsed.args : {};
    const agent = {
      name: String(parsed.agent?.name || "Agent"),
      color: sanitizeAgentColor(parsed.agent?.color),
    };
    this.perform(action, args, agent)
      .then((result) => client.answerPage(parsed.id, { result: plainJson(result) }))
      .catch((error) => client.answerPage(parsed.id, { error: String(error?.message || error) }))
      .catch(() => {});
  }

  async perform(action, args, agent) {
    this.reveal?.();
    if (action === "tabs") {
      return {
        tabs: this.browser.listTabs().map((tab, idx) => ({
          tab: idx + 1,
          title: tab.title || "",
          url: tab.url || "",
          shown: tab.shown,
        })),
      };
    }
    if (action === "open") {
      const rawUrl = String(args.url || "").trim();
      if (!rawUrl) throw new Error("open needs a url");
      const tab = await this.browser.openTab(normalizeBrowserAddress(rawUrl), { waitLoadMs: 25000 });
      this.scheduleReport();
      return this.#describe(tab);
    }

    const tab = this.#pickTab(args);
    this.browser.selectTab(tab.id);

    switch (action) {
      case "read": {
        await this.#showCursor(tab, agent, t("reads", {}, this.locale), null);
        return this.#runIsolated(tab, `${READ_SCRIPT}(20000)`);
      }
      case "click": {
        const point = await this.#target(tab, args);
        await this.#showCursor(tab, agent, t("clicks", {}, this.locale), point);
        await this.#pressCursor(tab);
        const clicked = await this.#runIsolated(tab, `${CLICK_SCRIPT}(${JSON.stringify(point)})`);
        await this.#restCursor(tab);
        await this.browser.waitIdle(tab, 5000);
        this.scheduleReport();
        return { clicked, url: tab.view.webContents.getURL(), title: tab.view.webContents.getTitle() };
      }
      case "type": {
        const hasPoint = args.ref !== undefined || args.x !== undefined;
        const point = hasPoint ? await this.#target(tab, args) : null;
        await this.#showCursor(tab, agent, t("types", {}, this.locale), point);
        const res = await this.#runIsolated(
          tab,
          `${TYPE_SCRIPT}(${JSON.stringify({ x: point ? point.x : -1, y: point ? point.y : -1, text: String(args.text || ""), submit: Boolean(args.submit) })})`,
        );
        await this.#restCursor(tab);
        await this.browser.waitIdle(tab, 5000);
        return res;
      }
      case "key": {
        const key = String(args.key || "");
        if (!key) throw new Error("key needs a key, e.g. Enter");
        await this.#showCursor(tab, agent, key, null);
        const res = await this.#runIsolated(tab, `${KEY_SCRIPT}(${JSON.stringify({ key })})`);
        await this.#restCursor(tab);
        await this.browser.waitIdle(tab, 5000);
        return res;
      }
      case "scroll": {
        await this.#showCursor(tab, agent, t("scrolls", {}, this.locale), null);
        const res = await this.#runIsolated(tab, `${SCROLL_SCRIPT}(${JSON.stringify({ dy: Number(args.dy) || 0 })})`);
        await this.#restCursor(tab);
        return res;
      }
      case "back": {
        if (tab.view.webContents.navigationHistory.canGoBack()) {
          tab.view.webContents.navigationHistory.goBack();
          await this.browser.waitIdle(tab, 12000);
        }
        this.scheduleReport();
        return this.#describe(tab);
      }
      case "reload": {
        tab.view.webContents.reload();
        await this.browser.waitIdle(tab, 15000);
        this.scheduleReport();
        return this.#describe(tab);
      }
      case "eval": {
        const script = String(args.script || "");
        if (!script) throw new Error("eval needs a script");
        await this.#showCursor(tab, agent, t("looksAtPage", {}, this.locale), null);
        try {
          return await tab.view.webContents.executeJavaScript(`(() => (${script}))()`, true);
        } catch {
          return await tab.view.webContents.executeJavaScript(`(async () => { ${script} })()`, true);
        }
      }
      case "snapshot": {
        await this.#showCursor(tab, agent, t("looks", {}, this.locale), null);
        const image = await tab.view.webContents.capturePage();
        const size = image.getSize();
        const scaled = size.width > 1280 ? image.resize({ width: 1280 }) : image;
        const finalSize = scaled.getSize();
        const png = scaled.toPNG().toString("base64");
        return { ...this.#describe(tab), png, width: finalSize.width, height: finalSize.height };
      }
      case "close": {
        const info = this.#describe(tab);
        this.browser.closeTab(tab.id);
        this.scheduleReport();
        return { closed: info };
      }
      default:
        throw new Error(`unknown action ${action}`);
    }
  }

  #pickTab(args) {
    const tabs = this.browser.tabs;
    if (args.tab !== undefined && args.tab !== null) {
      const idx = Number(args.tab);
      if (!Number.isInteger(idx) || idx < 1 || idx > tabs.length) {
        throw new Error(`no tab ${args.tab}: there are ${tabs.length}`);
      }
      return tabs[idx - 1];
    }
    const active = this.browser.activeTab();
    if (!active) throw new Error("no page is open beside the panel: open one with open");
    return active;
  }

  #describe(tab) {
    const idx = this.browser.tabs.findIndex((item) => item.id === tab.id);
    return {
      tab: idx + 1,
      title: tab.view.webContents.getTitle() || "",
      url: tab.view.webContents.getURL() || "",
      failure: tab.failure || "",
    };
  }

  async #runIsolated(tab, code) {
    return tab.view.webContents.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD_ID, [{ code }]);
  }

  async #target(tab, args) {
    const payload = {
      ref: args.ref ?? null,
      text: args.text ?? null,
      x: args.x ?? null,
      y: args.y ?? null,
    };
    const found = await this.#runIsolated(tab, `${TARGET_SCRIPT}(${JSON.stringify(payload)})`);
    if (!found || typeof found.x !== "number" || typeof found.y !== "number") {
      throw new Error("the page did not say where that is");
    }
    return found;
  }

  async #showCursor(tab, agent, toolLabel, point) {
    try {
      await this.#runIsolated(tab, CURSOR_SCRIPT);
      const bounds = tab.view.getBounds();
      const x = point ? point.x : Math.round((bounds.width || 600) * 0.62);
      const y = point ? point.y : Math.round((bounds.height || 500) * 0.4);
      await this.#runIsolated(
        tab,
        `window.__cora && window.__cora.move(${JSON.stringify(x)}, ${JSON.stringify(y)}, ${JSON.stringify(agent.color)}, ${JSON.stringify(agent.name)}, ${JSON.stringify(toolLabel)})`,
      );
      this.browser.setActiveAgentBanner(`${agent.name} · ${toolLabel}`, agent.color);
    } catch {}
  }

  async #pressCursor(tab) {
    try { await this.#runIsolated(tab, `window.__cora && window.__cora.click()`); } catch {}
  }

  async #restCursor(tab) {
    try { await this.#runIsolated(tab, `window.__cora && window.__cora.rest()`); } catch {}
  }
}
