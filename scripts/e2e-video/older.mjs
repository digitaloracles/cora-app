// A space made by an older app (0.3.7 and before: no brain's database, no key for the web notifications) gets both
// when this app starts, and its server restarts on them. Run by the e2e workflow with the app quit, with the app's own Node.
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const root = `${process.env.HOME}/Library/Application Support/Cora/Local`;
const app = "/Applications/Cora.app";
const base = "http://127.0.0.1:4370";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (line) => console.log(`[older] ${line}`);
const fail = (line) => { console.log(`[older] FAIL ${line}`); console.log(sh("/usr/bin/tail", ["-n", "30", `${root}/wizard.log`])); process.exit(1); };
const sh = (cmd, args, env) => { try { return execFileSync(cmd, args, { encoding: "utf8", env: env ? { ...process.env, ...env } : process.env, stdio: ["ignore", "pipe", "pipe"] }).trim(); } catch (e) { return `${e.stdout || ""}${e.stderr || ""}`.trim(); } };

const readEnv = () => Object.fromEntries(readFileSync(`${root}/env`, "utf8").split("\n").map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l)).filter(Boolean)
  .map(([, k, v]) => [k, v.replace(/^'(.*)'$/s, "$1").replace(/'\\''/g, "'")]));
const writeEnv = (values) => writeFileSync(`${root}/env`, Object.keys(values).sort().map((k) => `${k}='${values[k].replace(/'/g, "'\\''")}'`).join("\n") + "\n", { mode: 0o600 });
const docker = (...args) => sh(`${app}/Contents/Resources/cora-vm/bin/docker`, args, { DOCKER_HOST: readEnv().DOCKER_HOST, DOCKER_CONFIG: `${process.env.HOME}/.cora-local/docker` });
const signIn = async () => {
  const response = await fetch(`${base}/api/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Cora": "1" }, body: JSON.stringify({ password: readEnv().CORA_ADMIN_PASSWORD }) });
  return response.status === 200 ? (response.headers.get("set-cookie") || "").split(";")[0] : "";
};
const state = async () => {
  try {
    const cookie = await signIn();
    if (!cookie) return null;
    const headers = { "X-Cora": "1", Cookie: cookie };
    const [brain, push] = await Promise.all([fetch(`${base}/api/brain`, { headers }).then((r) => r.json()), fetch(`${base}/api/push`, { headers }).then((r) => r.json())]);
    return { brain: brain.enabled, push: push.enabled, cookie };
  } catch { return null; }
};

if (sh("/usr/bin/pgrep", ["-x", "Cora"])) fail("the app is still running");

// 1. The space as the 0.3.7 app left it: settings without the two, no brain container, the server restarted on them.
const before = readEnv();
delete before.BRAIN_DATABASE_URL;
delete before.VAPID_KEY;
writeEnv(before);
log(`settings without BRAIN_DATABASE_URL and VAPID_KEY: ${Object.keys(before).sort().join(", ")}`);
log(`brain container removed: ${docker("rm", "-f", "cora-brain-db")} | volume: ${docker("volume", "rm", "cora-brain-db")}`);
sh("/bin/launchctl", ["kickstart", "-k", `gui/${process.getuid()}/space.usecora.local`]);
let old = null;
for (let i = 0; i < 60 && !old; i++) { await sleep(2000); old = await state(); }
if (!old) fail("the server did not come back on the old settings");
log(`server on the old settings: brain ${old.brain}, web notifications ${old.push}`);
if (old.brain || old.push) fail("the old space should start without brain and notifications");

// 2. This app starts, as a person opens it after the update.
const lines = readFileSync(`${root}/wizard.log`, "utf8").split("\n").length;
sh("/usr/bin/open", ["-a", app]);
log("app opened");
let now = null;
const deadline = Date.now() + 6 * 60 * 1000;
while (Date.now() < deadline) {
  await sleep(3000);
  const values = readEnv();
  if (!values.BRAIN_DATABASE_URL || !values.VAPID_KEY) continue;
  now = await state();
  if (now?.brain && now?.push) break;
}
const added = readFileSync(`${root}/wizard.log`, "utf8").split("\n").slice(lines - 1).filter(Boolean);
log(`wizard.log since the launch:\n${added.join("\n")}`);
if (!now?.brain) fail("the brain is not connected after the app started");
if (!now?.push) fail("the web notifications have no key after the app started");
log(`after the launch: brain ${now.brain}, web notifications ${now.push}, container ${docker("inspect", "--format", "{{.State.Running}} {{.Config.Image}}", "cora-brain-db")} on ${docker("port", "cora-brain-db", "5432")}`);
const after = readEnv();
for (const key of Object.keys(before)) if (after[key] !== before[key]) fail(`${key} changed: the space must keep what it had`);
log("every earlier setting is unchanged (the panel password and the session key included)");

// 3. The brain works: a page written and found again.
const headers = { "Content-Type": "application/json", "X-Cora": "1", Cookie: now.cookie };
const word = `olderbrain${Date.now().toString(36)}`;
const written = await fetch(`${base}/api/brain/pages`, { method: "POST", headers, body: JSON.stringify({ kind: "topic", title: `Brain arrivato con l'aggiornamento ${word}`, body: `Uno space creato da un'app vecchia ora ha il suo brain: ${word}.` }) });
if (written.status !== 201) fail(`brain page ${written.status}: ${await written.text()}`);
const found = await (await fetch(`${base}/api/brain/pages?q=${word}`, { headers })).json();
if (!found.pages?.length) fail("the brain does not find its page");
log(`brain page written and found: ${found.pages.map((p) => p.slug).join(", ")}`);
sh("/usr/bin/osascript", ["-e", 'quit app "Cora"']);
log("done");
