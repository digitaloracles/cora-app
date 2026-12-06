#!/usr/bin/env node
// A test space for the iOS update checks: a real Cora server from a checkout on 127.0.0.1:<port>, a pairing link that also
// authorizes the panel (as the panel's «Authorize this iPhone» does), and a log of every request the simulator makes.
// Signals: HUP makes the pairing link, USR1 changes the panel build (as a deploy does), USR2 raises the oldest app the space accepts to CORA_RAISED_MIN_APP.
// Usage: node ios/e2e/space.mjs <cora checkout> <out dir>
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [coraPath, outPath] = process.argv.slice(2).map((value) => resolve(value));
if (!coraPath || !outPath) { console.error("usage: space.mjs <cora checkout> <out dir>"); process.exit(2); }
mkdirSync(outPath, { recursive: true });
const port = Number(process.env.SPACE_PORT || 4580);
const log = join(outPath, "requests.log");
writeFileSync(log, "");
const note = (line) => { appendFileSync(log, `${new Date().toISOString()} ${line}\n`); };

const { knowledgeWorld } = await import(pathToFileURL(join(coraPath, "test/knowledge-fixtures.js")).href);
const f = await knowledgeWorld({ port });
f.app.server.on("request", (req, res) => {
  res.on("finish", () => note(`${req.method} ${req.url.replace(/code=[^&]+/, "code=…")} ${res.statusCode} ${req.headers["x-cora-app-version"] ? "app " + req.headers["x-cora-app-version"] : ""}`.trim()));
});
const base = `http://127.0.0.1:${port}`;
if (f.base !== base) throw new Error(`the space listens on ${f.base}, not ${base}`);

const build = async () => (await f.request(f.alice, "/api/state")).data.build;
note(`MARK space ready, build ${await build()}, oldest app ${process.env.CORA_MIN_APP_VERSION || "default"}`);
writeFileSync(join(outPath, "ready.txt"), base);

// The pairing code lives two minutes: it is made on SIGHUP, once the app is installed and about to launch.
process.on("SIGHUP", async () => {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const pairing = await f.request(f.alice, "/api/app/pairings", { method: "POST", body: { state: randomBytes(16).toString("base64url"), panelChallenge: challenge } });
  if (pairing.status !== 201) { note(`MARK pairing failed ${pairing.status}`); return; }
  writeFileSync(join(outPath, "link.txt"), pairing.data.link);
  writeFileSync(join(outPath, "verifier.txt"), verifier);
  note("MARK pairing link ready");
});

process.on("SIGUSR1", async () => {
  appendFileSync(join(coraPath, "web/app.js"), `\n// deploy ${Date.now()}\n`);
  note(`MARK new panel build, build ${await build()}`);
});
process.on("SIGUSR2", () => {
  process.env.CORA_MIN_APP_VERSION = process.env.CORA_RAISED_MIN_APP || "99.0.0";
  note(`MARK oldest app raised to ${process.env.CORA_MIN_APP_VERSION}`);
});
process.on("SIGTERM", async () => { await f.close(); process.exit(0); });
console.log(`space on ${base}`);
