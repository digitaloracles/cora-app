#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(__dirname, "..");
const outDir = join(desktopDir, "server-bundle");

const candidates = [
  process.argv[2],
  process.env.CORA_SERVER_SRC,
  resolve(desktopDir, "..", "cora"),
  resolve(desktopDir, "..", "..", "cora"),
].filter(Boolean);

const srcDir = candidates.find((dir) => existsSync(join(dir, "src", "main.js")) && existsSync(join(dir, "package.json")));
if (!srcDir) {
  console.error(`[stage-server] Could not locate digitaloracles/cora checkout. Checked:\n  ${candidates.join("\n  ")}`);
  process.exit(1);
}

const SKIP = new Set([".git", "test", "tests", ".github", "tmp", "coverage", ".cora", ".DS_Store"]);

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

for (const entry of readdirSync(srcDir)) {
  if (SKIP.has(entry) || entry.startsWith(".cora")) continue;
  cpSync(join(srcDir, entry), join(outDir, entry), {
    recursive: true,
    dereference: true,
    filter: (src) => !src.includes(`${join(srcDir, ".git")}`),
  });
}

if (!existsSync(join(outDir, "node_modules"))) {
  console.log("[stage-server] Installing server production dependencies...");
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  execFileSync(npmCmd, ["ci", "--omit=dev", "--no-audit", "--no-fund"], {
    cwd: outDir,
    stdio: "inherit",
  });
}

let commit = "";
try {
  commit = execFileSync("git", ["-C", srcDir, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
} catch {}

writeFileSync(
  join(outDir, ".cora-bundled-version.json"),
  JSON.stringify({ source: srcDir, commit, stagedAt: new Date().toISOString() }, null, 2) + "\n",
  "utf8",
);

if (!existsSync(join(outDir, "src", "main.js"))) {
  console.error("[stage-server] Staged server missing src/main.js");
  process.exit(1);
}

console.log(`[stage-server] Bundled Cora server (${commit || "local"}) into ${outDir}`);
