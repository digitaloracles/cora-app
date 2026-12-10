import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const OMARCHY_PLUGIN_ID = "cora.bar";

export function barStatePath({ env = process.env, homeDir = homedir() } = {}) {
  const runtimeDir = String(env?.XDG_RUNTIME_DIR || "").trim();
  if (runtimeDir && existsSync(runtimeDir)) {
    return join(runtimeDir, "cora", "bar-state.json");
  }
  const cacheHome = String(env?.XDG_CACHE_HOME || "").trim() || join(homeDir, ".cache");
  return join(cacheHome, "cora", "bar-state.json");
}

export function writeBarState(snapshot, opts = {}) {
  const target = opts.path || barStatePath(opts);
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch {}
  const tmp = `${target}.${process.pid}.tmp`;
  const payload = JSON.stringify(snapshot, null, 2) + "\n";
  writeFileSync(tmp, payload, { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch {}
  renameSync(tmp, target);
  return target;
}

export function resolveBundledOmarchyPluginDir({ rootDir, resourcesPath = "" } = {}) {
  const candidates = [
    resourcesPath ? join(resourcesPath, "omarchy-plugin", OMARCHY_PLUGIN_ID) : "",
    rootDir ? join(rootDir, "omarchy-plugin", OMARCHY_PLUGIN_ID) : "",
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, "manifest.json"))) return dir;
  }
  return null;
}

export function isOmarchyEnvironment({ homeDir = homedir(), env = process.env } = {}) {
  const configHome = String(env?.XDG_CONFIG_HOME || "").trim() || join(homeDir, ".config");
  const omarchyDir = join(configHome, "omarchy");
  return existsSync(join(omarchyDir, "shell.json")) || existsSync(join(omarchyDir, "plugins"));
}

function listFilesRecursive(baseDir, rel = "") {
  const out = [];
  const full = rel ? join(baseDir, rel) : baseDir;
  for (const entry of readdirSync(full).sort()) {
    const childRel = rel ? join(rel, entry) : entry;
    const childFull = join(baseDir, childRel);
    const st = statSync(childFull);
    if (st.isDirectory()) out.push(...listFilesRecursive(baseDir, childRel));
    else if (st.isFile()) out.push(childRel);
  }
  return out;
}

function copyTreeIfChanged(sourceDir, destDir) {
  const files = listFilesRecursive(sourceDir);
  let changed = false;
  mkdirSync(destDir, { recursive: true });
  for (const rel of files) {
    const src = join(sourceDir, rel);
    const dst = join(destDir, rel);
    const content = readFileSync(src);
    let same = false;
    if (existsSync(dst)) {
      try {
        same = Buffer.compare(readFileSync(dst), content) === 0;
      } catch {
        same = false;
      }
    }
    if (!same) {
      mkdirSync(dirname(dst), { recursive: true });
      writeFileSync(dst, content);
      changed = true;
    }
  }
  return { changed, fileCount: files.length };
}

function shellJsonHasWidget(shellJsonPath, pluginId) {
  if (!existsSync(shellJsonPath)) return { present: false, hasTray: false };
  try {
    const parsed = JSON.parse(readFileSync(shellJsonPath, "utf8"));
    const layout = parsed?.bar?.layout || {};
    let present = false;
    let hasTray = false;
    for (const entries of Object.values(layout)) {
      if (!Array.isArray(entries)) continue;
      for (const item of entries) {
        if (item?.id === pluginId) present = true;
        if (item?.id === "omarchy.tray") hasTray = true;
      }
    }
    return { present, hasTray };
  } catch {
    return { present: false, hasTray: false };
  }
}

async function defaultExec(cmd, args, env) {
  const childEnv = { ...env };
  if (!childEnv.OMARCHY_PATH && existsSync("/usr/share/omarchy")) {
    childEnv.OMARCHY_PATH = "/usr/share/omarchy";
  }
  return execFileAsync(cmd, args, { env: childEnv, timeout: 15000 });
}

/**
 * Installs/updates Cora's bundled Omarchy bar widget into ~/.config/omarchy/plugins/cora.bar
 * and enables it once on first detection without overriding subsequent user removal/layout choices.
 */
export async function syncOmarchyPlugin({
  homeDir = homedir(),
  env = process.env,
  stateDir,
  sourceDir,
  appVersion = "",
  exec = defaultExec,
} = {}) {
  if (!sourceDir || !existsSync(join(sourceDir, "manifest.json"))) {
    return { installed: false, reason: "plugin-source-missing" };
  }
  if (!isOmarchyEnvironment({ homeDir, env })) {
    return { installed: false, reason: "not-omarchy" };
  }

  const configHome = String(env?.XDG_CONFIG_HOME || "").trim() || join(homeDir, ".config");
  const omarchyDir = join(configHome, "omarchy");
  const destDir = join(omarchyDir, "plugins", OMARCHY_PLUGIN_ID);
  const { changed } = copyTreeIfChanged(sourceDir, destDir);

  const markerFile = stateDir ? join(stateDir, "omarchy-plugin.json") : null;
  let marker = {};
  if (markerFile && existsSync(markerFile)) {
    try { marker = JSON.parse(readFileSync(markerFile, "utf8")) || {}; } catch { marker = {}; }
  }

  if (changed) {
    try { await exec("omarchy-shell", ["shell", "rescanPlugins"], env); } catch {}
  }

  const shellJsonPath = join(omarchyDir, "shell.json");
  const { present, hasTray } = shellJsonHasWidget(shellJsonPath, OMARCHY_PLUGIN_ID);
  let enabledNow = false;
  if (!marker.enabledOnce && !present) {
    try {
      const args = hasTray
        ? ["plugin", "enable", OMARCHY_PLUGIN_ID, "--before", "omarchy.tray"]
        : ["plugin", "enable", OMARCHY_PLUGIN_ID];
      await exec("omarchy", args, env);
      enabledNow = true;
    } catch {
      try {
        await exec("omarchy", ["plugin", "enable", OMARCHY_PLUGIN_ID], env);
        enabledNow = true;
      } catch {}
    }
  }

  if (markerFile) {
    mkdirSync(dirname(markerFile), { recursive: true, mode: 0o700 });
    const nextMarker = {
      pluginId: OMARCHY_PLUGIN_ID,
      installedVersion: appVersion || marker.installedVersion || "",
      destDir,
      enabledOnce: Boolean(marker.enabledOnce || present || enabledNow),
      updatedAt: new Date().toISOString(),
    };
    writeFileSync(markerFile, JSON.stringify(nextMarker, null, 2) + "\n", { mode: 0o600 });
  }

  return { installed: true, changed, enabledNow, alreadyPresent: present, destDir };
}
