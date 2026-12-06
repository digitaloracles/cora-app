export const CURSOR_SCRIPT = `(() => {
  if (window.__cora) return;
  const TURN = -133, BREATHE = 2600, IDLE = 30000;
  const wrap = (angle) => ((angle + 180) % 360 + 360) % 360 - 180;
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let root = null, arrow = null, press = null, pill = null, frame = 0, hide = 0, running = false, waiters = [], placed = false;
  const at = { x: innerWidth - 24, y: innerHeight * 0.35 }, speed = { x: 0, y: 0 };
  let target = null, angle = 0, lean = 0, travelled = 0;

  const ink = (hex) => {
    const value = String(hex || "").replace("#", "");
    const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value.padEnd(6, "0");
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.722 * b > 0.45 ? "#15130f" : "#ffffff";
  };

  function build(color, name, tool) {
    if (!root) {
      root = document.createElement("div");
      root.id = "__cora_agent_cursor";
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
      pill.style.cssText = "position:absolute;left:17px;top:18px;display:flex;align-items:center;gap:4px;white-space:nowrap;border-radius:999px;border-top-left-radius:3px;padding:3px 8px;font:600 11px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;letter-spacing:0";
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
    pill.style.boxShadow = "0 4px 14px " + color + "59";
    pill.innerHTML = "";
    const who = document.createElement("span"); who.textContent = name || "Agent";
    const what = document.createElement("span"); what.style.cssText = "font-weight:500;opacity:.75"; what.textContent = tool ? "· " + tool : "";
    pill.append(who, what);
    root.dataset.color = color;
    root.dataset.agent = name || "Agent";
  }

  function paint() {
    root.style.transform = "translate3d(" + at.x + "px, " + at.y + "px, 0)";
    arrow.style.transform = "rotate(" + angle + "deg)";
  }

  function land() {
    if (reduced || !root) return;
    const mark = document.createElement("span");
    mark.style.cssText = "position:absolute;left:3px;top:3px;width:28px;height:28px;border-radius:50%;border:2px solid " + root.dataset.color + ";animation:cora-land .7s cubic-bezier(.2,.7,.1,1) both";
    root.append(mark);
    setTimeout(() => mark.remove(), 800);
  }

  function settle() {
    running = false;
    const done = waiters; waiters = [];
    for (const resolve of done) resolve();
  }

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
    move(x, y, color, name, tool) {
      build(color, name, tool);
      if (!placed) { placed = true; at.x = Math.max(24, innerWidth - 24); at.y = innerHeight * 0.35; paint(); }
      clearTimeout(hide);
      root.style.opacity = "1";
      target = { x, y };
      hide = setTimeout(() => { if (root) root.style.opacity = "0"; }, IDLE + 2000);
      return new Promise((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 900);
        if (reduced) { at.x = x; at.y = y; angle = 0; paint(); return settle(); }
        if (!running) { running = true; cancelAnimationFrame(frame); const now = performance.now(); frame = requestAnimationFrame((next) => step(next, now)); }
      });
    },
    click() {
      if (!root) return Promise.resolve();
      clearTimeout(hide);
      root.style.opacity = "1";
      if (reduced) return Promise.resolve();
      const color = root.dataset.color;
      press.animate([{ transform: "scale(1)" }, { transform: "scale(.7)", offset: 0.35 }, { transform: "scale(1.12)", offset: 0.7 }, { transform: "scale(1)" }], { duration: 360, easing: "cubic-bezier(.3,.7,.2,1)" });
      const wave = document.createElement("span");
      wave.style.cssText = "position:absolute;left:3px;top:3px;width:84px;height:84px;border-radius:50%;pointer-events:none;background:radial-gradient(circle, " + color + "e6 0%, " + color + "8c 38%, " + color + "33 62%, " + color + "00 72%);animation:cora-wave .7s cubic-bezier(.2,.7,.1,1) both";
      root.insertBefore(wave, press);
      setTimeout(() => wave.remove(), 900);
      return new Promise((resolve) => setTimeout(resolve, 150));
    },
    rest() { clearTimeout(hide); hide = setTimeout(() => { if (root) root.style.opacity = "0"; }, IDLE); },
  };
})();`;

export const READ_SCRIPT = `((maxText) => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0;
  };
  const label = (el) => String(el.getAttribute("aria-label") || el.innerText || el.value || el.placeholder || el.title || el.alt || el.getAttribute("name") || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  for (const el of document.querySelectorAll("[data-cora-ref]")) el.removeAttribute("data-cora-ref");
  const controls = [];
  const candidates = document.querySelectorAll("a[href],button,input,textarea,select,summary,canvas,[role='button'],[role='link'],[role='tab'],[role='menuitem'],[role='checkbox'],[role='switch'],[onclick],[contenteditable='true']");
  for (const el of candidates) {
    if (controls.length >= 160) break;
    if (!visible(el) || el.closest("#__cora_agent_cursor")) continue;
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
  const text = String(document.body ? document.body.innerText : "").replace(/\\n{3,}/g, "\\n\\n").trim();
  return { title: document.title, url: location.href, viewport: [innerWidth, innerHeight], scroll: [Math.round(scrollX), Math.round(scrollY), document.documentElement.scrollHeight], text: text.slice(0, maxText), truncated: text.length > maxText, controls };
})`;

export const TARGET_SCRIPT = `((args) => {
  const { ref, text, x, y } = args;
  const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false; const s = getComputedStyle(el); return s.visibility !== "hidden" && s.display !== "none"; };
  const label = (el) => String(el.getAttribute("aria-label") || el.innerText || el.value || el.placeholder || el.title || el.alt || "").replace(/\\s+/g, " ").trim();
  let el = null;
  if (ref !== null && ref !== undefined) {
    el = document.querySelector('[data-cora-ref="' + Number(ref) + '"]');
    if (!el) throw new Error("no control " + ref + ": read the page again, its numbers change");
  } else if (x !== null && x !== undefined && y !== null && y !== undefined) {
    return { x: Number(x), y: Number(y) };
  } else if (text) {
    const want = String(text).replace(/\\s+/g, " ").trim().toLowerCase();
    const all = [...document.querySelectorAll("a,button,input,textarea,select,summary,label,[role],[onclick],[tabindex],h1,h2,h3,h4,li,td,span,p,div")].filter((e) => visible(e) && !e.closest("#__cora_agent_cursor"));
    el = all.find((e) => label(e).toLowerCase() === want) || all.find((e) => e.children.length < 3 && label(e).toLowerCase().includes(want));
    if (!el) throw new Error('nothing on the page reads "' + text + '"');
  } else {
    throw new Error("say what to act on: ref, text or x and y");
  }
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + Math.min(r.width / 2, Math.max(12, r.width - 12))), y: Math.round(r.top + r.height / 2) };
})`;

export const CLICK_SCRIPT = `((args) => {
  const { x, y } = args;
  const el = document.elementFromPoint(x, y);
  if (!el) throw new Error("nothing at " + x + ", " + y);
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
  return String(el.getAttribute("aria-label") || el.innerText || el.value || el.title || el.tagName.toLowerCase()).replace(/\\s+/g, " ").trim().slice(0, 80);
})`;

export const TYPE_SCRIPT = `(async (args) => {
  const { x, y, text, submit } = args;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let el = x >= 0 ? document.elementFromPoint(x, y) : document.activeElement;
  if (el && el.tagName === "LABEL" && el.control) el = el.control;
  if (!el || el === document.body) throw new Error("no field to write in: give its ref, or click it first");
  if (typeof el.focus === "function") el.focus({ preventScroll: true });
  const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  const slow = text.length <= 80;
  if (field) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    if (slow) {
      for (const ch of text) {
        setter.call(el, el.value + ch);
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: ch, inputType: "insertText" }));
        await sleep(14);
      }
    } else {
      setter.call(el, el.value + text);
      el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: text, inputType: "insertText" }));
    }
    el.dispatchEvent(new Event("change", { bubbles: true }));
  } else if (el.isContentEditable) {
    document.execCommand("insertText", false, text);
  } else {
    for (const ch of text) {
      const ev = { key: ch, bubbles: true, cancelable: true, composed: true };
      el.dispatchEvent(new KeyboardEvent("keydown", ev));
      el.dispatchEvent(new KeyboardEvent("keypress", ev));
      el.dispatchEvent(new KeyboardEvent("keyup", ev));
      if (slow) await sleep(14);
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
})`;

export const KEY_SCRIPT = `((args) => {
  const { key } = args;
  const el = document.activeElement || document.body;
  const codes = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Space: 32, " ": 32 };
  const options = { key, code: key.length === 1 ? "Key" + key.toUpperCase() : key, keyCode: codes[key] || 0, which: codes[key] || 0, bubbles: true, cancelable: true, composed: true };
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
})`;

export const SCROLL_SCRIPT = `(async (args) => {
  const by = args.dy || innerHeight * 0.8;
  scrollBy({ top: by, behavior: "smooth" });
  await new Promise((resolve) => setTimeout(resolve, 300));
  return { scroll: [Math.round(scrollX), Math.round(scrollY)], height: document.documentElement.scrollHeight, viewport: [innerWidth, innerHeight] };
})`;
