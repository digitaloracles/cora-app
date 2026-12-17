import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isOmarchyEnvironment } from "./omarchy.mjs";

export const AUTOSTART_FLAG = "--autostart";
export const HYPRLAND_AUTOSTART_MARKER = "# cora-autostart";

export function xdgConfigHome({ homeDir = homedir(), env = process.env } = {}) {
  const raw = String(env?.XDG_CONFIG_HOME || "").trim();
  return raw || join(homeDir, ".config");
}

export function xdgAutostartFile(opts = {}) {
  return join(xdgConfigHome(opts), "autostart", "cora.desktop");
}

export function hyprlandAutostartFile(opts = {}) {
  return join(xdgConfigHome(opts), "hypr", "autostart.conf");
}

export function isHyprlandEnvironment({ homeDir = homedir(), env = process.env } = {}) {
  if (String(env?.HYPRLAND_INSTANCE_SIGNATURE || "").trim()) return true;
  if (isOmarchyEnvironment({ homeDir, env })) return true;
  const hyprDir = join(xdgConfigHome({ homeDir, env }), "hypr");
  return existsSync(join(hyprDir, "autostart.conf")) || existsSync(join(hyprDir, "hyprland.conf"));
}

/**
 * Escapes a single argument for FreeDesktop Desktop Entry `Exec=` values.
 * Per spec, arguments with spaces or reserved chars are wrapped in double quotes
 * with `"`, `\`, `` ` ``, `$` backslash-escaped and `%` doubled.
 */
export function escapeDesktopExecArg(value) {
  const str = String(value ?? "").replace(/%/g, "%%");
  if (!str) return '""';
  if (/[\s"'`\\$<>~|&;()*?#]/.test(str)) {
    const escaped = str.replace(/([\\"`$])/g, "\\$1");
    return `"${escaped}"`;
  }
  return str;
}

/**
 * Escapes a single argument for POSIX `sh -c` (used by Hyprland `exec-once`).
 */
export function formatWindowsLoginArg(value) {
  const str = String(value ?? "");
  if (!str) return '""';
  if (/\s/.test(str) && !(str.startsWith('"') && str.endsWith('"'))) {
    return `"${str}"`;
  }
  return str;
}

export function escapePosixShellArg(value) {
  const str = String(value ?? "");
  if (!str) return "''";
  if (/^[A-Za-z0-9._/@:+-]+$/.test(str)) return str;
  return `'${str.replace(/'/g, `'\\''`)}'`;
}

export function buildDesktopEntry({ command, args = [AUTOSTART_FLAG], excludeHyprland = false } = {}) {
  const execParts = [command, ...(Array.isArray(args) ? args : [])].filter(Boolean).map(escapeDesktopExecArg);
  const lines = [
    "[Desktop Entry]",
    "Type=Application",
    "Version=1.0",
    "Name=Cora",
    "Comment=Cora desktop client",
    `Exec=${execParts.join(" ")}`,
    "Icon=cora",
    "Terminal=false",
    "StartupNotify=false",
    "X-GNOME-Autostart-enabled=true",
    "X-KDE-autostart-after=panel",
  ];
  if (excludeHyprland) {
    lines.push("NotShowIn=Hyprland;");
  }
  return lines.join("\n") + "\n";
}

export function parseDesktopEntryEnabled(content) {
  if (typeof content !== "string" || !content.trim()) return false;
  const lines = content.split(/\r?\n/);
  let hasExec = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().toLowerCase();
    if (key === "Exec" && val.length > 0) hasExec = true;
    if (key === "Hidden" && val === "true") return false;
    if (key === "X-GNOME-Autostart-enabled" && val === "false") return false;
  }
  return hasExec;
}

export function readHyprlandAutostartEnabled(filePath) {
  if (!filePath || !existsSync(filePath)) return false;
  try {
    const raw = readFileSync(filePath, "utf8");
    return raw.split(/\r?\n/).some((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return false;
      return /^exec-once\s*=/.test(trimmed) && trimmed.endsWith(HYPRLAND_AUTOSTART_MARKER);
    });
  } catch {
    return false;
  }
}

export function upsertHyprlandAutostartLine(filePath, { command, args = [AUTOSTART_FLAG] } = {}) {
  const cmdParts = [command, ...(Array.isArray(args) ? args : [])].filter(Boolean).map(escapePosixShellArg);
  const managedLine = `exec-once = ${cmdParts.join(" ")} ${HYPRLAND_AUTOSTART_MARKER}`;
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o755 });
  const existing = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
  const kept = existing
    .split(/\r?\n/)
    .filter((line) => !line.trim().endsWith(HYPRLAND_AUTOSTART_MARKER));
  while (kept.length > 0 && kept[kept.length - 1] === "") kept.pop();
  const next = [...kept, managedLine].join("\n") + "\n";
  writeFileSync(filePath, next, { mode: 0o644 });
  return managedLine;
}

export function removeHyprlandAutostartLine(filePath) {
  if (!filePath || !existsSync(filePath)) return false;
  const existing = readFileSync(filePath, "utf8");
  const lines = existing.split(/\r?\n/);
  const filtered = lines.filter((line) => !line.trim().endsWith(HYPRLAND_AUTOSTART_MARKER));
  if (filtered.length === lines.length) return false;
  while (filtered.length > 0 && filtered[filtered.length - 1] === "") filtered.pop();
  const next = filtered.length > 0 ? filtered.join("\n") + "\n" : "";
  writeFileSync(filePath, next, { mode: 0o644 });
  return true;
}

export class AutostartManager {
  constructor({
    platform = process.platform,
    homeDir = homedir(),
    env = process.env,
    resolveCommand = () => process.execPath,
    loginItemArgs = [AUTOSTART_FLAG],
    windowsRegistryName = "Cora",
    electronApp = null,
  } = {}) {
    this.platform = platform;
    this.homeDir = homeDir;
    this.env = env;
    this.resolveCommand = resolveCommand;
    this.loginItemArgs = Array.isArray(loginItemArgs) ? loginItemArgs : [AUTOSTART_FLAG];
    this.windowsRegistryName = windowsRegistryName || "Cora";
    this.electronApp = electronApp;
  }

  #winArgs() {
    return this.loginItemArgs.map(formatWindowsLoginArg);
  }

  getStatus() {
    try {
      if (this.platform === "linux") {
        const desktopFile = xdgAutostartFile({ homeDir: this.homeDir, env: this.env });
        const hyprPresent = isHyprlandEnvironment({ homeDir: this.homeDir, env: this.env });
        const hyprFile = hyprlandAutostartFile({ homeDir: this.homeDir, env: this.env });
        const xdgEnabled = existsSync(desktopFile) && parseDesktopEntryEnabled(readFileSync(desktopFile, "utf8"));
        const hyprEnabled = hyprPresent && readHyprlandAutostartEnabled(hyprFile);
        const enabled = xdgEnabled || hyprEnabled;
        return {
          supported: true,
          enabled,
          registered: enabled,
          requiresApproval: false,
          status: enabled ? "enabled" : "disabled",
          method: hyprPresent ? "xdg+hyprland" : "xdg-autostart",
          targetPath: desktopFile,
          hyprlandPath: hyprPresent ? hyprFile : "",
          error: "",
        };
      }

      if (this.platform === "win32" && this.electronApp?.getLoginItemSettings) {
        const cmd = this.resolveCommand();
        const info = this.electronApp.getLoginItemSettings({ path: cmd, args: this.#winArgs() }) || {};
        const registered = Boolean(info.openAtLogin);
        const willLaunch = info.executableWillLaunchAtLogin === undefined
          ? registered
          : Boolean(info.executableWillLaunchAtLogin);
        const disabledByOs = registered && !willLaunch;
        return {
          supported: true,
          enabled: registered && willLaunch,
          registered,
          requiresApproval: disabledByOs,
          status: disabledByOs ? "disabled-by-os" : (registered ? "enabled" : "disabled"),
          method: "windows-login-item",
          targetPath: cmd,
          hyprlandPath: "",
          error: "",
        };
      }

      if (this.platform === "darwin" && this.electronApp?.getLoginItemSettings) {
        const info = this.electronApp.getLoginItemSettings() || {};
        const enabled = Boolean(info.openAtLogin);
        return {
          supported: true,
          enabled,
          registered: enabled,
          requiresApproval: false,
          status: enabled ? "enabled" : "disabled",
          method: "macos-login-item",
          targetPath: this.resolveCommand(),
          hyprlandPath: "",
          error: "",
        };
      }

      return {
        supported: false,
        enabled: false,
        registered: false,
        requiresApproval: false,
        status: "unsupported",
        method: "unsupported",
        targetPath: "",
        hyprlandPath: "",
        error: "",
      };
    } catch (error) {
      return {
        supported: true,
        enabled: false,
        registered: false,
        requiresApproval: false,
        status: "error",
        method: this.platform === "linux" ? "xdg-autostart" : `${this.platform}-login-item`,
        targetPath: "",
        hyprlandPath: "",
        error: error?.message || String(error),
      };
    }
  }

  setEnabled(wantEnabled) {
    const enabled = Boolean(wantEnabled);
    try {
      if (this.platform === "linux") {
        const desktopFile = xdgAutostartFile({ homeDir: this.homeDir, env: this.env });
        const hyprPresent = isHyprlandEnvironment({ homeDir: this.homeDir, env: this.env });
        const hyprFile = hyprlandAutostartFile({ homeDir: this.homeDir, env: this.env });
        if (enabled) {
          const command = this.resolveCommand();
          if (!command) throw new Error("Could not resolve Cora executable path");
          mkdirSync(dirname(desktopFile), { recursive: true, mode: 0o755 });
          writeFileSync(
            desktopFile,
            buildDesktopEntry({ command, args: this.loginItemArgs, excludeHyprland: hyprPresent }),
            { mode: 0o644 },
          );
          if (hyprPresent) {
            upsertHyprlandAutostartLine(hyprFile, { command, args: this.loginItemArgs });
          }
        } else {
          if (existsSync(desktopFile)) rmSync(desktopFile, { force: true });
          if (existsSync(hyprFile)) removeHyprlandAutostartLine(hyprFile);
        }
        return this.getStatus();
      }

      if (this.platform === "win32" && this.electronApp?.setLoginItemSettings) {
        const cmd = this.resolveCommand();
        this.electronApp.setLoginItemSettings({
          openAtLogin: enabled,
          enabled: true,
          name: this.windowsRegistryName,
          path: cmd,
          args: this.#winArgs(),
        });
        return this.getStatus();
      }

      if (this.platform === "darwin" && this.electronApp?.setLoginItemSettings) {
        this.electronApp.setLoginItemSettings({
          openAtLogin: enabled,
          openAsHidden: true,
        });
        return this.getStatus();
      }

      return this.getStatus();
    } catch (error) {
      const current = this.getStatus();
      return {
        ...current,
        error: error?.message || String(error),
      };
    }
  }

  reconcile() {
    const current = this.getStatus();
    if (!current.supported || !current.enabled) return current;
    return this.setEnabled(true);
  }
}
