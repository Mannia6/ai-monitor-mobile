"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { startStack } = require("./helpers/app");
const { setAllowedLogin, clearAllowedLogins, describeConfig } = require("../src/settings");
const { loadConfig } = require("../src/config");

const root = path.join(__dirname, "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "amm-life-"));
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const waitFor = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
const listening = (port) => new Promise((r) => { const c = net.connect(port, "127.0.0.1"); c.on("connect", () => { c.destroy(); r(true); }); c.on("error", () => r(false)); });

test("po „probuzení“ (skok času 2 h) dostane první požadavek čerstvá data, ne stará jako ok", async () => {
  const clock = { t: Date.parse("2026-12-12T10:00:00Z") };
  const s = await startStack({ clock: () => clock.t });
  try {
    await s.request("/v1/snapshot"); clock.t += 2 * 3600_000;
    const r = await s.request("/v1/snapshot");
    for (const [name, sec] of Object.entries(r.json.sections)) if (sec.status === "ok") assert.equal(sec.asOf, new Date(clock.t).toISOString(), name);
    assert.equal(r.json.sections.limits.status, "ok"); assert.equal(r.json.sections.projects.status, "ok");
  } finally { await s.stop(); }
});

test("po probuzení s vypnutým zdrojem jsou stará data označena stale (nikdy ok)", async () => {
  const clock = { t: Date.parse("2026-12-12T10:00:00Z") };
  const s = await startStack({ clock: () => clock.t });
  try {
    await s.request("/v1/snapshot"); s.fake.state.failing.add("liveSpeed"); clock.t += 2 * 3600_000;
    const r = await s.request("/v1/snapshot?sections=activity");
    assert.equal(r.json.sections.activity.status, "stale");
  } finally { await s.stop(); }
});

test("tiché SSE spojení (mrtvé po uspání) se rozpojí a obnoví", async () => {
  const s = await startStack({ manager: { sseIdleMs: 150 } });
  try {
    await s.request("/v1/snapshot");
    assert.ok(await waitFor(() => s.app.manager.events.attempt >= 1, 3000), "ticho → nové připojení");
    assert.ok(await waitFor(() => s.app.manager.events.connected, 8000), "spojení obnoveno");
  } finally { await s.stop(); }
});

test("druhá instance na stejném portu skončí kódem 3 a nic nezapíše", async () => {
  const port = await freePort(), dir = tmp();
  fs.writeFileSync(path.join(dir, "config.json"), "{}\n"); // vědomě jen s tokenem
  const env = { ...process.env, AMM_DATA_DIR: dir, AMM_PORT: String(port), AMM_UPSTREAM: "http://127.0.0.1:1" };
  const first = spawn(process.execPath, [path.join(root, "bin", "amm.js"), "serve"], { env, stdio: "ignore" });
  try {
    assert.ok(await waitFor(() => listening(port)));
    const before = fs.readdirSync(dir).sort();
    const second = spawnSync(process.execPath, [path.join(root, "bin", "amm.js"), "serve"], { env, encoding: "utf8", timeout: 8000 });
    assert.equal(second.status, 3); assert.match(second.stderr, /už běží/);
    assert.deepEqual(fs.readdirSync(dir).sort(), before);
  } finally { first.kill("SIGTERM"); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("keepalive: spustí bránu, druhé spuštění hned skončí, pád se obnoví, SIGTERM vše ukončí", async () => {
  const port = await freePort(), dir = tmp();
  fs.writeFileSync(path.join(dir, "config.json"), "{}\n"); // vědomě jen s tokenem
  const env = { ...process.env, AMM_DATA_DIR: dir, AMM_PORT: String(port), AMM_UPSTREAM: "http://127.0.0.1:1" };
  const script = path.join(root, "windows", "gateway-keepalive.sh");
  const keep = spawn("bash", [script], { env, stdio: "ignore" });
  const exited = new Promise((r) => keep.on("exit", r));
  const childPid = () => Number(spawnSync("pgrep", ["-P", String(keep.pid), "node"], { encoding: "utf8" }).stdout.trim().split("\n")[0]) || 0;
  try {
    assert.ok(await waitFor(() => listening(port)), "brána naslouchá");
    const second = spawnSync("bash", [script], { env, timeout: 5000 });
    assert.equal(second.status, 0, "druhý keepalive skončí okamžitě");
    const pid = childPid(); assert.ok(pid > 0);
    process.kill(pid, "SIGKILL");
    assert.ok(await waitFor(() => { const p = childPid(); return p > 0 && p !== pid; }), "po pádu nový proces");
    assert.ok(await waitFor(() => listening(port)));
    keep.kill("SIGTERM"); await exited;
    assert.ok(await waitFor(async () => !(await listening(port))), "po zastavení port volný");
    assert.ok(!fs.existsSync(path.join(dir, "keepalive.pid")));
  } finally { keep.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("povolený login: uloží se do 0600 konfigurace, popis nastavení ho neobsahuje", async () => {
  const dir = tmp(); const cfg = () => loadConfig({ AMM_DATA_DIR: dir });
  await setAllowedLogin(cfg(), null, async () => "someone@example.test");
  assert.deepEqual(cfg().allowedLogins, ["someone@example.test"]);
  assert.equal(fs.statSync(path.join(dir, "config.json")).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(describeConfig(cfg())).includes("example.test"));
  await assert.rejects(setAllowedLogin(cfg(), "dvě slova"));
  clearAllowedLogins(cfg()); assert.deepEqual(cfg().allowedLogins, []);
  fs.rmSync(dir, { recursive: true, force: true });
});
