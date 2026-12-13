"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { listProcesses, decide, create } = require("../src/collectors/agents");

const NOW = Date.parse("2026-12-12T12:00:00Z");
function fakeProc(procs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "amm-proc-"));
  fs.writeFileSync(path.join(root, "uptime"), "10000.50 20000.00\n");
  for (const p of procs) {
    const d = path.join(root, String(p.pid)); fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, "comm"), `${p.comm}\n`);
    // pole 22 (starttime) = 1000 s po startu systému; nad ním 19 polí
    fs.writeFileSync(path.join(d, "stat"), `${p.pid} (${p.comm}) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${p.start ?? 100000} 0 0\n`);
    if (p.cwd) { fs.mkdirSync(p.cwd, { recursive: true }); fs.symlinkSync(p.cwd, path.join(d, "cwd")); }
    fs.writeFileSync(path.join(d, "cmdline"), "claude\0--prompt\0TAJNÉ_HESLO_V_PROMPTU");
  }
  fs.mkdirSync(path.join(root, "self")); fs.writeFileSync(path.join(root, "version"), "x");
  return root;
}

test("listProcesses: relace na pozadí se pozná podle programu; cizí program a nečinný spare ne", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "amm-cwd-"));
  const root = fakeProc([
    { pid: 41, comm: "2.1.346", cwd }, { pid: 42, comm: "2.1.346", cwd }, { pid: 43, comm: "2.1.346", cwd: "/tmp/cc-daemon-1000/abc/spare" },
  ]);
  const exe = (pid, target) => fs.symlinkSync(target, path.join(root, String(pid), "exe"));
  exe(41, "/home/u/.local/share/claude/versions/2.1.346");
  exe(42, "/usr/bin/jiny-program");
  exe(43, "/home/u/.local/share/claude/versions/2.1.346");
  assert.deepEqual(listProcesses(root).map((p) => [p.source, p.cwd]), [["claude", cwd]]);
});

test("listProcesses: jen přesné comm claude/codex, uptime procesu z /proc, cwd; pomocné procesy vynechány", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "amm-cwd-"));
  const root = fakeProc([{ pid: 11, comm: "claude", cwd }, { pid: 12, comm: "codex", cwd }, { pid: 13, comm: "codex-linux-san", cwd }, { pid: 14, comm: "node", cwd }, { pid: 15, comm: "claude-helper" }]);
  const list = listProcesses(root);
  assert.deepEqual(list.map((p) => p.source).sort(), ["claude", "codex"]);
  assert.equal(list[0].uptimeSeconds, 9000); // 10000,5 − 100000/100
  assert.ok(list.every((p) => p.cwd === cwd));
});

test("rozhodovací tabulka stavů (L>0 bez věku = running)", () => {
  const T = (x) => decide(x).state;
  assert.equal(T({ present: true, liveCount: 1, ageMs: null }), "running");
  assert.equal(T({ present: true, liveCount: 0, ageMs: 89_000 }), "running");
  assert.equal(T({ present: true, liveCount: 0, ageMs: 91_000 }), "waiting");
  assert.equal(T({ present: true, liveCount: 1, ageMs: 5 * 60_000 }), "waiting", "aktivita jiného procesu nedělá z tohoto running");
  assert.equal(T({ present: true, liveCount: 0, ageMs: null }), "waiting");
  assert.equal(T({ present: false, liveCount: 0, ageMs: 29 * 60_000 }), "recent");
  assert.equal(T({ present: false, liveCount: 0, ageMs: 31 * 60_000 }), "inactive");
  assert.equal(T({ present: false, liveCount: 0, ageMs: null, known: true }), "inactive");
  assert.equal(T({ present: false, liveCount: 0, ageMs: null, known: false }), "unknown");
  const ev = decide({ present: true, liveCount: 1, ageMs: 10_000 }).evidence; assert.ok(ev.has("process") && ev.has("live_speed"));
});

function build(root, { activity, latest, claudeDir } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amm-ag-"));
  const config = { procRoot: root, dataDir: dir, codexSessionsDir: path.join(dir, "codex"), claudeProjectsDir: claudeDir || path.join(dir, "cp"), ttlSeconds: { agents: 15 } };
  const shared = { latestBySourceCwd: latest, meta: null };
  return create({ config, schema: {}, salt: "0".repeat(64), shared, getSection: (n) => (n === "activity" ? { data: activity } : null), clock: () => NOW });
}

test("kolektor: běžící/čekající proces, bez cmdline a bez cest ve výstupu", async () => {
  const cwdA = fs.mkdtempSync(path.join(os.tmpdir(), "amm-a-")), cwdB = fs.mkdtempSync(path.join(os.tmpdir(), "amm-b-"));
  const root = fakeProc([{ pid: 21, comm: "claude", cwd: cwdA }, { pid: 22, comm: "claude", cwd: cwdB }, { pid: 23, comm: "codex", cwd: cwdA }]);
  const latest = new Map([[`claude|${cwdA}`, NOW - 20_000], [`claude|${cwdB}`, NOW - 50 * 60_000], [`codex|${cwdA}`, NOW - 10 * 60_000]]);
  const activity = { bySource: [{ source: "claude", generating: 1, tools: 0 }, { source: "codex", generating: 0, tools: 0 }] };
  const out = (await build(root, { activity, latest }).collect()).data;
  const byCwd = (src) => out.processes.filter((p) => p.source === src).map((p) => p.state).sort();
  assert.deepEqual(byCwd("claude"), ["running", "waiting"]); assert.deepEqual(byCwd("codex"), ["waiting"]);
  assert.equal(out.bySource.claude.state, "running"); assert.equal(out.bySource.claude.running, 1); assert.equal(out.bySource.claude.waiting, 1);
  assert.equal(out.bySource.codex.state, "waiting");
  const text = JSON.stringify(out);
  assert.ok(!text.includes("TAJNÉ") && !text.includes(cwdA) && !text.includes(cwdB), "žádná cesta ani cmdline");
  assert.ok(out.processes.every((p) => /^dir:[0-9a-f]{16}$/.test(p.projectId)));
});

test("kolektor: bez procesů → recent/inactive/unknown podle posledního důkazu", async () => {
  const root = fakeProc([]);
  const recent = (await build(root, { latest: new Map([[`claude|/x`, NOW - 5 * 60_000]]) }).collect()).data;
  assert.equal(recent.bySource.claude.state, "recent"); assert.ok(recent.bySource.claude.evidence.includes("monitor_latest"));
  const old = (await build(root, { latest: new Map() }).collect()).data;
  assert.equal(old.bySource.claude.state, "inactive");
  const none = (await build(root, { latest: undefined }).collect()).data;
  assert.equal(none.bySource.claude.state, "unknown", "bez AI MONITORU a bez logů nelze říct nic jistého");
});

test("kolektor: bez AI MONITORU se věk bere z mtime logů Claude pro adresář procesu", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "amm-c-"));
  const cp = fs.mkdtempSync(path.join(os.tmpdir(), "amm-cp-"));
  const logDir = path.join(cp, cwd.replace(/[^A-Za-z0-9]/g, "-")); fs.mkdirSync(logDir);
  const f = path.join(logDir, "s.jsonl"); fs.writeFileSync(f, "{}\n"); const t = new Date(NOW - 30_000); fs.utimesSync(f, t, t);
  const out = (await build(fakeProc([{ pid: 31, comm: "claude", cwd }]), { claudeDir: cp, latest: undefined }).collect()).data;
  assert.equal(out.processes[0].state, "running"); assert.deepEqual(out.bySource.claude.evidence.filter((e) => e !== "process"), ["log_mtime"]);
});
