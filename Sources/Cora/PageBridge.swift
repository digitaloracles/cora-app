import AppKit
import CoraKit
import WebKit

/// An agent driving the pages beside the panel: commands come down a space's event stream, run on the page with
/// the agent's cursor gliding over it in the agent's color, and the result goes back to that space.
@MainActor
final class PageBridge {
    static let shared = PageBridge()
    weak var browser: PanelBrowser?
    /// Brings the window up when an agent acts with it closed, without taking the focus from what the person is doing.
    var reveal: () -> Void = {}
    /// Scripts run in a world of Cora's own: the page's scripts neither see nor change them.
    private let world = WKContentWorld.world(name: "cora")

    struct Agent { let name: String; let color: String }

    /// The spaces whose agents may drive these pages: each hears what the browser beside the panel shows.
    private var clients: [String: CoraClient] = [:]
    private var reporting: Task<Void, Never>?
    private var windowWatch: [NSObjectProtocol] = []
    var windowVisible: () -> Bool = { false }

    /// A space's stream is up: from now on it hears what is open beside the panel.
    func connected(_ client: CoraClient) {
        clients[client.server.absoluteString] = client
        if windowWatch.isEmpty {
            let center = NotificationCenter.default
            windowWatch = [NSWindow.willCloseNotification, NSWindow.didMiniaturizeNotification, NSWindow.didDeminiaturizeNotification, NSWindow.didBecomeKeyNotification, NSWindow.didChangeOcclusionStateNotification].map { name in
                center.addObserver(forName: name, object: nil, queue: .main) { _ in Task { @MainActor in PageBridge.shared.report() } }
            }
        }
        report()
    }

    /// Tells the spaces, a moment after it changes, which tabs are open beside the panel and whether the window is up.
    func report() {
        reporting?.cancel()
        reporting = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 300_000_000)
            guard let self, !Task.isCancelled else { return }
            let tabs: [[String: Any]] = (self.browser?.pages ?? []).map { page in
                ["title": page.web.title ?? "", "url": page.web.url?.absoluteString ?? "", "shown": page === self.browser?.current]
            }
            guard let body = try? JSONSerialization.data(withJSONObject: ["tabs": tabs, "window": self.windowVisible()] as [String: Any]) else { return }
            for client in self.clients.values { try? await client.reportPages(body) }
        }
    }

    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
        init(_ message: String) { self.message = message }
    }

    func receive(_ payload: String, client: CoraClient) {
        guard let object = try? JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any], let id = object["id"] as? String else { return }
        let action = object["action"] as? String ?? ""
        let args = object["args"] as? [String: Any] ?? [:]
        let agentInfo = object["agent"] as? [String: Any] ?? [:]
        let agent = Agent(name: agentInfo["name"] as? String ?? "Agent", color: PageBridge.color(agentInfo["color"] as? String))
        Task { @MainActor in
            var reply: [String: Any]
            do { reply = ["result": try await self.perform(action, args, agent: agent)] } catch { reply = ["error": error.localizedDescription] }
            let body = (try? JSONSerialization.data(withJSONObject: PageBridge.plain(reply))) ?? Data(#"{"error":"the result could not be sent"}"#.utf8)
            try? await client.answerPage(id, body: body)
        }
    }

    nonisolated static func color(_ value: String?) -> String {
        let text = (value ?? "").trimmingCharacters(in: .whitespaces)
        return text.range(of: "^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$", options: .regularExpression) != nil ? text : "#e8a33d"
    }

    /// What JSON can carry: the values a page returns, made plain.
    nonisolated static func plain(_ value: Any) -> Any {
        switch value {
        case let dictionary as [String: Any]: return dictionary.mapValues(plain)
        case let array as [Any]: return array.map(plain)
        case let string as String: return string
        case let number as NSNumber: return number
        case is NSNull: return NSNull()
        default: return String(describing: value)
        }
    }

    private func perform(_ action: String, _ args: [String: Any], agent: Agent) async throws -> Any {
        guard let browser else { throw Failure("the Cora window is not open on this Mac") }
        reveal()
        switch action {
        case "tabs":
            return ["tabs": browser.pages.enumerated().map { index, page in
                ["tab": index + 1, "title": page.web.title ?? "", "url": page.web.url?.absoluteString ?? "", "shown": page === browser.current] as [String: Any]
            }]
        case "open":
            guard let text = args["url"] as? String, !text.isEmpty else { throw Failure("open needs a url") }
            let url = SideBrowser.address(for: text)
            browser.newTab(url)
            guard let page = browser.current else { throw Failure("the tab did not open") }
            await page.loaded(within: 30)
            return describe(page, in: browser)
        default: break
        }
        let page = try tab(args, in: browser)
        browser.select(page)
        switch action {
        case "read":
            await page.loaded(within: 15)
            await show(page, agent: agent, tool: String(localized: "reads"), at: nil)
            return try await run(page, PageBridge.readScript, ["maxText": 20000])
        case "click":
            let point = try await target(page, args)
            await show(page, agent: agent, tool: String(localized: "clicks"), at: point)
            await press(page)
            let clicked = try await run(page, PageBridge.clickScript, ["x": point.x, "y": point.y])
            await rest(page)
            await page.loaded(within: 10)
            return ["clicked": clicked, "url": page.web.url?.absoluteString ?? "", "title": page.web.title ?? ""]
        case "type":
            let point: CGPoint? = (args["ref"] != nil || args["x"] != nil) ? try await target(page, args) : nil
            await show(page, agent: agent, tool: String(localized: "types"), at: point)
            let typed = try await run(page, PageBridge.typeScript, ["x": point?.x ?? -1, "y": point?.y ?? -1, "text": args["text"] as? String ?? "", "submit": args["submit"] as? Bool ?? false])
            await page.loaded(within: 10)
            return typed
        case "key":
            guard let key = args["key"] as? String, !key.isEmpty else { throw Failure("key needs a key, e.g. Enter") }
            await show(page, agent: agent, tool: key, at: nil)
            let pressed = try await run(page, PageBridge.keyScript, ["key": key])
            await page.loaded(within: 10)
            return pressed
        case "scroll":
            await show(page, agent: agent, tool: String(localized: "scrolls"), at: nil)
            return try await run(page, PageBridge.scrollScript, ["dy": (args["dy"] as? NSNumber)?.doubleValue ?? 0])
        case "back":
            page.back()
            await page.loaded(within: 15)
            return describe(page, in: browser)
        case "reload":
            page.reload()
            await page.loaded(within: 20)
            return describe(page, in: browser)
        case "eval":
            guard let script = args["script"] as? String, !script.isEmpty else { throw Failure("eval needs a script") }
            await show(page, agent: agent, tool: String(localized: "looks at the page"), at: nil)
            return try await evaluate(page, script)
        case "snapshot":
            await page.loaded(within: 15)
            await show(page, agent: agent, tool: String(localized: "looks"), at: nil)
            let configuration = WKSnapshotConfiguration()
            configuration.snapshotWidth = NSNumber(value: Double(min(page.web.bounds.width, 1280)))
            let image = try await page.web.takeSnapshot(configuration: configuration)
            guard let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff), let png = bitmap.representation(using: .png, properties: [:]) else { throw Failure("the page could not be captured") }
            return describe(page, in: browser).merging(["png": png.base64EncodedString(), "width": bitmap.pixelsWide, "height": bitmap.pixelsHigh]) { _, new in new }
        case "close":
            let shown = describe(page, in: browser)
            browser.close(page)
            return ["closed": shown]
        default:
            throw Failure("unknown action \(action)")
        }
    }

    private func describe(_ page: SideBrowser, in browser: PanelBrowser) -> [String: Any] {
        ["tab": (browser.pages.firstIndex { $0 === page } ?? 0) + 1, "title": page.web.title ?? "", "url": page.web.url?.absoluteString ?? "", "failure": page.failure ?? ""]
    }

    private func tab(_ args: [String: Any], in browser: PanelBrowser) throws -> SideBrowser {
        if let number = (args["tab"] as? NSNumber)?.intValue {
            guard number >= 1, number <= browser.pages.count else { throw Failure("no tab \(number): there are \(browser.pages.count)") }
            return browser.pages[number - 1]
        }
        guard let current = browser.current else { throw Failure("no page is open beside the panel: open one with open") }
        return current
    }

    private func run(_ page: SideBrowser, _ body: String, _ arguments: [String: Any]) async throws -> Any {
        do {
            return try await page.web.callAsyncJavaScript(body, arguments: arguments, in: nil, contentWorld: world) ?? NSNull()
        } catch {
            throw Failure(PageBridge.message(error))
        }
    }

    /// A script's value: an expression first, then the script as a function body that returns it.
    private func evaluate(_ page: SideBrowser, _ script: String) async throws -> Any {
        do {
            return try await page.web.callAsyncJavaScript("return (\n\(script)\n)", arguments: [:], in: nil, contentWorld: .page) ?? NSNull()
        } catch {
            do { return try await page.web.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page) ?? NSNull() }
            catch { throw Failure(PageBridge.message(error)) }
        }
    }

    nonisolated static func message(_ error: Error) -> String {
        let info = (error as NSError).userInfo
        return info["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
    }

    private func target(_ page: SideBrowser, _ args: [String: Any]) async throws -> CGPoint {
        let arguments: [String: Any] = ["ref": args["ref"] ?? NSNull(), "text": args["text"] ?? NSNull(), "x": args["x"] ?? NSNull(), "y": args["y"] ?? NSNull()]
        let found = try await run(page, PageBridge.targetScript, arguments)
        guard let point = found as? [String: Any], let x = (point["x"] as? NSNumber)?.doubleValue, let y = (point["y"] as? NSNumber)?.doubleValue else { throw Failure("the page did not say where that is") }
        return CGPoint(x: x, y: y)
    }

    /// The agent's cursor glides to the point (or to the middle of the page) and lands there. It lives on a layer of
    /// its own above the page, so it stays when a click takes the page somewhere else.
    private func show(_ page: SideBrowser, agent: Agent, tool: String, at point: CGPoint?) async {
        let layer = page.cursorLayer()
        await layer.ready()
        let size = page.web.bounds.size
        let spot = point ?? CGPoint(x: size.width * 0.62, y: size.height * 0.4)
        _ = try? await layer.callAsyncJavaScript("return window.__cora.move(x, y, color, name, tool)", arguments: ["x": spot.x, "y": spot.y, "color": agent.color, "name": agent.name, "tool": tool], in: nil, contentWorld: .page)
    }

    /// The click: the arrow presses down and a wave of the agent's color spreads from its tip.
    private func press(_ page: SideBrowser) async {
        _ = try? await page.cursor?.callAsyncJavaScript("return window.__cora && window.__cora.click()", arguments: [:], in: nil, contentWorld: .page)
    }

    private func rest(_ page: SideBrowser) async {
        _ = try? await page.cursor?.callAsyncJavaScript("window.__cora && window.__cora.rest()", arguments: [:], in: nil, contentWorld: .page)
    }

    static let cursorScript = #"""
(() => {
  if (window.__cora) return;
  const TURN = -133, BREATHE = 2600, IDLE = 30000;
  const wrap = (angle) => ((angle + 180) % 360 + 360) % 360 - 180;
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let root = null, arrow = null, press = null, pill = null, ring = 0, frame = 0, hide = 0, running = false, waiters = [], placed = false;
  const at = { x: innerWidth - 24, y: innerHeight * 0.35 }, speed = { x: 0, y: 0 };
  let target = null, angle = 0, lean = 0, travelled = 0;

  const ink = (hex) => {
    const value = String(hex || "").replace("#", "");
    const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value.padEnd(6, "0");
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? "#15130f" : "#ffffff";
  };

  function build(color, name, tool) {
    if (!root) {
      root = document.createElement("div");
      root.setAttribute("aria-hidden", "true");
      root.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;will-change:transform;transition:opacity 280ms ease;opacity:0";
      const style = document.createElement("style");
      style.textContent = "@keyframes cora-land{0%{transform:translate(-50%,-50%) scale(.4);opacity:.85}to{transform:translate(-50%,-50%) scale(2.6);opacity:0}}@keyframes cora-wave{0%{transform:translate(-50%,-50%) scale(.15);opacity:.7}to{transform:translate(-50%,-50%) scale(1);opacity:0}}";
      root.append(style);
      arrow = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      arrow.setAttribute("width", "22"); arrow.setAttribute("height", "22"); arrow.setAttribute("viewBox", "0 0 20 20");
      arrow.style.cssText = "display:block;transform-origin:3px 3px;overflow:visible";
      arrow.innerHTML = '<path d="M3.3 2.6c-.4-.2-.8.2-.7.6l5.1 14.1c.2.4.8.4.9 0l1.9-5.6c.1-.3.3-.5.6-.6l5.6-1.9c.4-.1.4-.7 0-.9L3.3 2.6Z" stroke="#f2efe8" stroke-width="1.3" stroke-linejoin="round"/>';
      pill = document.createElement("div");
      pill.style.cssText = "position:absolute;left:17px;top:18px;display:flex;align-items:center;gap:4px;white-space:nowrap;border-radius:999px;border-top-left-radius:3px;padding:3px 8px;font:600 11px/1 -apple-system,BlinkMacSystemFont,'Helvetica Neue',sans-serif;letter-spacing:0";
      press = document.createElement("span");
      press.style.cssText = "display:block;width:22px;height:22px;transform-origin:3px 3px";
      press.append(arrow);
      root.append(press, pill);
      (document.body || document.documentElement).append(root);
    }
    if (!root.isConnected) (document.body || document.documentElement).append(root);
    arrow.querySelector("path").setAttribute("fill", color);
    pill.style.background = color;
    pill.style.color = ink(color);
    pill.style.boxShadow = `0 4px 14px ${color}59`;
    pill.innerHTML = "";
    const who = document.createElement("span"); who.textContent = name || "Agent";
    const what = document.createElement("span"); what.style.cssText = "font-weight:500;opacity:.75"; what.textContent = tool ? `· ${tool}` : "";
    pill.append(who, what);
    if (!reduced) arrow.animate([{ filter: `drop-shadow(0 0 4px ${color}8c) drop-shadow(0 0 10px ${color}40)` }, { filter: `drop-shadow(0 0 7px ${color}d9) drop-shadow(0 0 18px ${color}66)` }, { filter: `drop-shadow(0 0 4px ${color}8c) drop-shadow(0 0 10px ${color}40)` }], { duration: BREATHE, iterations: Infinity });
    root.dataset.color = color;
  }

  function paint() {
    root.style.transform = `translate3d(${at.x}px, ${at.y}px, 0)`;
    arrow.style.transform = `rotate(${angle}deg)`;
  }

  function land() {
    if (reduced || !root) return;
    const mark = document.createElement("span");
    mark.style.cssText = `position:absolute;left:3px;top:3px;width:28px;height:28px;border-radius:50%;border:2px solid ${root.dataset.color};animation:cora-land .7s cubic-bezier(.2,.7,.1,1) both`;
    root.append(mark);
    setTimeout(() => mark.remove(), 800);
    ring += 1;
  }

  function settle() {
    running = false;
    const done = waiters; waiters = [];
    for (const resolve of done) resolve();
  }

  // The spring of Eärendil's agent cursor: it glides to the target, leans and turns toward where it goes, and lands with a ring.
  function step(now, last) {
    if (!target) return settle();
    const dt = Math.min(0.033, (now - last) / 1000);
    speed.x += (150 * (target.x - at.x) - 17 * speed.x) * dt;
    speed.y += (150 * (target.y - at.y) - 17 * speed.y) * dt;
    at.x += speed.x * dt; at.y += speed.y * dt;
    travelled += Math.hypot(speed.x * dt, speed.y * dt);
    const pace = Math.hypot(speed.x, speed.y);
    const toward = speed.x * (target.x - at.x) + speed.y * (target.y - at.y) > 0;
    let aim = lean;
    if (pace > 60 && toward) {
      let heading = wrap(Math.atan2(speed.y, speed.x) * 180 / Math.PI - TURN);
      if (Math.abs(heading) > 165 && angle !== 0 && Math.sign(heading) !== Math.sign(angle)) heading -= 360 * Math.sign(heading);
      if (pace > 220) lean = clamp(heading * 0.35, -35, 35);
      aim = lean + clamp((pace - 60) / 420, 0, 1) * (heading - lean);
    }
    const turn = wrap(aim - angle) * (1 - Math.exp(-dt * 9));
    angle = wrap(angle + clamp(turn, -720 * dt, 720 * dt));
    paint();
    const still = Math.hypot(target.x - at.x, target.y - at.y) < 0.4 && pace < 6;
    if (still && travelled > 16) land();
    if (still) travelled = 0;
    if (still && Math.abs(wrap(aim - angle)) < 0.3) {
      at.x = target.x; at.y = target.y; speed.x = 0; speed.y = 0; angle = aim; paint();
      return settle();
    }
    frame = requestAnimationFrame((next) => step(next, now));
  }

  window.__cora = {
    /** Moves the agent's cursor to (x, y) in the viewport; resolves when it has landed. */
    move(x, y, color, name, tool) {
      build(color, name, tool);
      if (!placed) { placed = true; at.x = Math.max(24, innerWidth - 24); at.y = innerHeight * 0.35; paint(); }
      clearTimeout(hide);
      root.style.opacity = "1";
      target = { x, y };
      hide = setTimeout(() => { if (root) root.style.opacity = "0"; }, IDLE + 2000);
      return new Promise((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 2500);
        if (reduced) { at.x = x; at.y = y; angle = 0; paint(); return settle(); }
        if (!running) { running = true; cancelAnimationFrame(frame); const now = performance.now(); frame = requestAnimationFrame((next) => step(next, now)); }
      });
    },
    pulse() { land(); },
    /** The click: the arrow presses down and springs back while a full wave of the agent's color spreads from its tip. */
    click() {
      if (!root) return Promise.resolve();
      clearTimeout(hide);
      root.style.opacity = "1";
      if (reduced) return Promise.resolve();
      const color = root.dataset.color;
      press.animate([{ transform: "scale(1)" }, { transform: "scale(.7)", offset: 0.35 }, { transform: "scale(1.12)", offset: 0.7 }, { transform: "scale(1)" }], { duration: 360, easing: "cubic-bezier(.3,.7,.2,1)" });
      const wave = document.createElement("span");
      wave.style.cssText = `position:absolute;left:3px;top:3px;width:84px;height:84px;border-radius:50%;pointer-events:none;background:radial-gradient(circle, ${color}e6 0%, ${color}8c 38%, ${color}33 62%, ${color}00 72%);animation:cora-wave .7s cubic-bezier(.2,.7,.1,1) both`;
      const edge = document.createElement("span");
      edge.style.cssText = `position:absolute;left:3px;top:3px;width:30px;height:30px;border-radius:50%;border:2.5px solid ${color};animation:cora-land .75s cubic-bezier(.2,.7,.1,1) 90ms both`;
      root.insertBefore(edge, press);
      root.insertBefore(wave, edge);
      setTimeout(() => { wave.remove(); edge.remove(); }, 900);
      return new Promise((resolve) => setTimeout(resolve, 150));
    },
    rest() { clearTimeout(hide); hide = setTimeout(() => { if (root) root.style.opacity = "0"; }, IDLE); },
  };
})();

"""#

    static let readScript = #"""
const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false; const s = getComputedStyle(el); return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0; };
const label = (el) => String(el.getAttribute("aria-label") || el.innerText || el.value || el.placeholder || el.title || el.alt || el.getAttribute("name") || "").replace(/\s+/g, " ").trim().slice(0, 80);
for (const el of document.querySelectorAll("[data-cora-ref]")) el.removeAttribute("data-cora-ref");
const controls = [];
for (const el of document.querySelectorAll('a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=option],[contenteditable=""],[contenteditable=true],canvas')) {
  if (controls.length >= 300 || !visible(el)) continue;
  const ref = controls.length + 1;
  el.setAttribute("data-cora-ref", String(ref));
  const r = el.getBoundingClientRect();
  const item = { ref, tag: el.tagName.toLowerCase(), label: label(el) };
  if (el.type && el.tagName !== "BUTTON") item.type = el.type;
  if (el.getAttribute("role")) item.role = el.getAttribute("role");
  if (el.href) item.href = el.href;
  if (el.tagName === "CANVAS") item.box = [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
  if (r.bottom < 0 || r.top > innerHeight) item.offscreen = true;
  controls.push(item);
}
const text = String(document.body ? document.body.innerText : "").replace(/\n{3,}/g, "\n\n").trim();
return { title: document.title, url: location.href, viewport: [innerWidth, innerHeight], scroll: [Math.round(scrollX), Math.round(scrollY), document.documentElement.scrollHeight], text: text.slice(0, maxText), truncated: text.length > maxText, controls };
"""#

    static let targetScript = #"""
const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false; const s = getComputedStyle(el); return s.visibility !== "hidden" && s.display !== "none"; };
const label = (el) => String(el.getAttribute("aria-label") || el.innerText || el.value || el.placeholder || el.title || el.alt || "").replace(/\s+/g, " ").trim();
let el = null;
if (ref !== null && ref !== undefined) {
  el = document.querySelector(`[data-cora-ref="${Number(ref)}"]`);
  if (!el) throw new Error(`no control ${ref}: read the page again, its numbers change`);
} else if (x !== null && x !== undefined && y !== null && y !== undefined) {
  return { x: Number(x), y: Number(y) };
} else if (text) {
  const want = String(text).replace(/\s+/g, " ").trim().toLowerCase();
  const all = [...document.querySelectorAll("a,button,input,textarea,select,summary,label,[role],[onclick],[tabindex],h1,h2,h3,h4,li,td,span,p,div")].filter(visible);
  el = all.find((e) => label(e).toLowerCase() === want) || all.find((e) => e.children.length < 3 && label(e).toLowerCase().includes(want));
  if (!el) throw new Error(`nothing on the page reads "${text}"`);
} else {
  throw new Error("say what to act on: ref, text or x and y");
}
el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
const r = el.getBoundingClientRect();
return { x: Math.round(r.left + Math.min(r.width / 2, Math.max(12, r.width - 12))), y: Math.round(r.top + r.height / 2) };
"""#

    static let clickScript = #"""
const el = document.elementFromPoint(x, y);
if (!el) throw new Error(`nothing at ${x}, ${y}`);
const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, view: window };
el.dispatchEvent(new PointerEvent("pointerover", { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true }));
el.dispatchEvent(new MouseEvent("mouseover", base));
el.dispatchEvent(new MouseEvent("mousemove", base));
el.dispatchEvent(new PointerEvent("pointerdown", { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: 1 }));
el.dispatchEvent(new MouseEvent("mousedown", { ...base, buttons: 1 }));
if (typeof el.focus === "function") el.focus({ preventScroll: true });
el.dispatchEvent(new PointerEvent("pointerup", { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true }));
el.dispatchEvent(new MouseEvent("mouseup", base));
el.dispatchEvent(new MouseEvent("click", { ...base, detail: 1 }));
return String(el.getAttribute("aria-label") || el.innerText || el.value || el.title || el.tagName.toLowerCase()).replace(/\s+/g, " ").trim().slice(0, 80);
"""#

    static let typeScript = #"""
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let el = x >= 0 ? document.elementFromPoint(x, y) : document.activeElement;
if (el && el.tagName === "LABEL" && el.control) el = el.control;
if (!el || el === document.body) throw new Error("no field to write in: give its ref, or click it first");
if (typeof el.focus === "function") el.focus({ preventScroll: true });
const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
const slow = text.length <= 160;
if (field) {
  const setter = Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").set;
  if (slow) {
    for (const character of text) {
      setter.call(el, el.value + character);
      el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: character, inputType: "insertText" }));
      await sleep(22);
    }
  } else {
    setter.call(el, el.value + text);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: text, inputType: "insertText" }));
  }
  el.dispatchEvent(new Event("change", { bubbles: true }));
} else if (el.isContentEditable) {
  document.execCommand("insertText", false, text);
} else {
  for (const character of text) {
    const key = { key: character, bubbles: true, cancelable: true, composed: true };
    el.dispatchEvent(new KeyboardEvent("keydown", key));
    el.dispatchEvent(new KeyboardEvent("keypress", key));
    el.dispatchEvent(new KeyboardEvent("keyup", key));
    if (slow) await sleep(22);
  }
}
if (submit) {
  const enter = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
  const proceed = el.dispatchEvent(new KeyboardEvent("keydown", enter));
  el.dispatchEvent(new KeyboardEvent("keypress", enter));
  el.dispatchEvent(new KeyboardEvent("keyup", enter));
  if (proceed && el.form && el.tagName !== "TEXTAREA") el.form.requestSubmit();
}
return { typed: text.length, into: String(el.getAttribute("aria-label") || el.name || el.placeholder || el.tagName.toLowerCase()).slice(0, 80), submitted: Boolean(submit) };
"""#

    static let keyScript = #"""
const el = document.activeElement || document.body;
const codes = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Space: 32, " ": 32 };
const options = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, keyCode: codes[key] || 0, which: codes[key] || 0, bubbles: true, cancelable: true, composed: true };
const proceed = el.dispatchEvent(new KeyboardEvent("keydown", options));
if (key === "Enter") el.dispatchEvent(new KeyboardEvent("keypress", options));
el.dispatchEvent(new KeyboardEvent("keyup", options));
if (proceed && key === "Enter" && el.form && el.tagName !== "TEXTAREA") el.form.requestSubmit();
if (proceed && key === "Enter" && !el.form && (el.tagName === "A" || el.tagName === "BUTTON")) el.click();
if (proceed && key === "Tab") {
  const order = [...document.querySelectorAll("a[href],button,input,textarea,select,[tabindex]:not([tabindex='-1'])")].filter((e) => !e.disabled && e.getBoundingClientRect().width > 0);
  const next = order[(order.indexOf(el) + 1) % Math.max(1, order.length)];
  if (next) next.focus();
}
return { key, on: String(el.getAttribute("aria-label") || el.name || el.tagName.toLowerCase()).slice(0, 80) };
"""#

    static let scrollScript = #"""
const by = dy || innerHeight * 0.8;
scrollBy({ top: by, behavior: "smooth" });
await new Promise((resolve) => setTimeout(resolve, 450));
return { scroll: [Math.round(scrollX), Math.round(scrollY)], height: document.documentElement.scrollHeight, viewport: [innerWidth, innerHeight] };
"""#
}
