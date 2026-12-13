#!/usr/bin/env node
"use strict";
// Měření skutečné režie brány proti ŽIVÉMU AI MONITORU (jen GET). Spouští bránu jako samostatný proces
// na 127.0.0.1:8799 s dočasným datovým adresářem a žádným jiným zásahem. Výstup: JSON na stdout.
//   node scripts/measure.js [--idle 60] [--poll 90] [--phases 2]
const { spawn } = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { addToken } = require("../src/auth");

const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const IDLE_S = arg("--idle", 60), POLL_S = arg("--poll", 90), PHASES = arg("--phases", 2);
const MON = { host: "127.0.0.1", port: 8788 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ticks = (pid) => { try { const f = fs.readFileSync(`/proc/${pid}/stat`, "utf8"); const x = f.slice(f.lastIndexOf(")") + 2).split(" "); return Number(x[11]) + Number(x[12]); } catch { return null; } };
const rssKb = (pid) => { try { return Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))[1]); } catch { return null; } };
const writeBytes = (pid) => { try { return Number(/write_bytes: (\d+)/.exec(fs.readFileSync(`/proc/${pid}/io`, "utf8"))[1]); } catch { return null; } };
const fds = (pid) => { try { return fs.readdirSync(`/proc/${pid}/fd`).length; } catch { return null; } };
const CLK = 100;
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };

function get(host, port, p, headers = {}) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const req = http.request({ host, port, path: p, headers, agent: false }, (res) => { let n = 0; res.on("data", (c) => { n += c.length; }); res.on("end", () => resolve({ status: res.statusCode, ms: Number(process.hrtime.bigint() - t0) / 1e6, bytes: n })); });
    req.on("error", () => resolve({ status: 0, ms: Number(process.hrtime.bigint() - t0) / 1e6, bytes: 0 })); req.setTimeout(60000, () => req.destroy()); req.end();
  });
}
async function monitorPids() { // hlavní proces a worker AI MONITORU z jeho diagnostiky + portu
  const d = await new Promise((resolve) => { http.get({ host: MON.host, port: MON.port, path: "/api/diagnostics", agent: false }, (r) => { let t = ""; r.on("data", (c) => { t += c; }); r.on("end", () => { try { resolve(JSON.parse(t)); } catch { resolve({}); } }); }).on("error", () => resolve({})); });
  const main = Number((require("node:child_process").spawnSync("sh", ["-c", "ss -ltnp 2>/dev/null | grep ':8788 ' | sed -n 's/.*pid=\\([0-9]*\\).*/\\1/p' | head -1"], { encoding: "utf8" }).stdout || "").trim()) || null;
  return { main, worker: d.workerPid || null };
}
const desktopProbe = async () => { const out = { sessions: [], limits: [] }; out.sessions.push((await get(MON.host, MON.port, "/api/sessions")).ms); for (let i = 0; i < 3; i += 1) out.limits.push((await get(MON.host, MON.port, "/api/limits")).ms); return out; };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amm-measure-"));
  const { token } = addToken(dir, "measure");
  fs.writeFileSync(path.join(dir, "config.json"), "{}\n"); // vědomě jen s tokenem
  const pool = Array.from({ length: 20 }, (_, i) => addToken(dir, `zatez${i}`).token); // 20 tokenů: rate-limit 60/min platí na token, zátěžový test ho nesmí zkreslit
  const flags = (process.env.AMM_NODE_FLAGS || "").split(" ").filter(Boolean);
  const child = spawn(process.execPath, [...flags, path.join(__dirname, "..", "bin", "amm.js"), "serve"], { env: { ...process.env, AMM_DATA_DIR: dir, AMM_PORT: "8799", AMM_UPSTREAM: "http://127.0.0.1:8788", AMM_DEBUG_STATS: "1" }, stdio: ["ignore", "ignore", "pipe"] });
  let lastStats = null; child.stderr.on("data", (c) => { for (const l of String(c).split("\n")) if (l.startsWith("{")) { try { lastStats = JSON.parse(l); } catch { /* neúplný řádek */ } } });
  await sleep(1500);
  const pid = child.pid; const report = { flags, startedAt: new Date().toISOString(), node: process.version, gatewayPid: pid, phases: [] };
  const auth = { Authorization: `Bearer ${token}` };
  const snap = (q = "") => get("127.0.0.1", 8799, `/v1/snapshot${q}`, auth);
  const snapshotCpu = async (label, seconds, driver) => {
    const mp = await monitorPids();
    const before = { gw: ticks(pid), gwIo: writeBytes(pid), mon: ticks(mp.main), wk: ticks(mp.worker), load: os.loadavg()[0] };
    const lat = { desktop: { sessions: [], limits: [] }, gateway: [] };
    const t0 = Date.now(); let n = 0;
    const probes = (async () => { while (Date.now() - t0 < seconds * 1000) { const p = await desktopProbe(); lat.desktop.sessions.push(...p.sessions); lat.desktop.limits.push(...p.limits); await sleep(4000); } })();
    const drive = driver ? (async () => { while (Date.now() - t0 < seconds * 1000) { const r = await driver(); lat.gateway.push(r.ms); n += 1; await sleep(r.pause ?? 200); } })() : null;
    await Promise.all([probes, drive].filter(Boolean)); await sleep(1);
    const mp2 = await monitorPids(); const el = (Date.now() - t0) / 1000;
    const dt = (a, b) => (a == null || b == null ? null : (b - a) / CLK);
    return { label, seconds: Math.round(el), requests: n,
      gatewayCpuSec: dt(before.gw, ticks(pid)), gatewayCpuPct: dt(before.gw, ticks(pid)) / el * 100, gatewayRssMb: rssKb(pid) / 1024, gatewayWriteBytes: writeBytes(pid) - before.gwIo, gatewayFds: fds(pid),
      monitorMainCpuSec: mp.main === mp2.main ? dt(before.mon, ticks(mp2.main)) : null, monitorWorkerCpuSec: mp.worker && mp.worker === mp2.worker ? dt(before.wk, ticks(mp2.worker)) : null,
      desktopSessionsMs: { n: lat.desktop.sessions.length, p50: pct(lat.desktop.sessions, 0.5), p95: pct(lat.desktop.sessions, 0.95), max: Math.max(...lat.desktop.sessions) },
      desktopLimitsMs: { n: lat.desktop.limits.length, p50: pct(lat.desktop.limits, 0.5), p95: pct(lat.desktop.limits, 0.95), max: Math.max(...lat.desktop.limits) },
      gatewayMs: lat.gateway.length ? { p50: pct(lat.gateway, 0.5), p95: pct(lat.gateway, 0.95), max: Math.max(...lat.gateway) } : null, loadavg1: os.loadavg()[0] };
  };

  // 0) klid: žádný požadavek, brána jen běží
  report.rssAtStartMb = rssKb(pid) / 1024;
  report.idle = await snapshotCpu("klid (bez požadavků)", IDLE_S, null);
  // 1) studený snapshot
  const cold = await snap(); report.coldSnapshot = { status: cold.status, ms: cold.ms, bytes: cold.bytes };
  await sleep(3000); const warm = await snap(); report.firstWarmSnapshot = { status: warm.status, ms: warm.ms, bytes: warm.bytes };
  // 2) střídání: bez telefonu / s telefonem (polling snapshotu každé 2 s – hustší než reálných 30–60 s)
  for (let i = 0; i < PHASES; i += 1) {
    report.phases.push(await snapshotCpu(`bez brány #${i + 1} (bez dotazů na bránu)`, POLL_S, null));
    report.phases.push(await snapshotCpu(`polling po 2 s #${i + 1}`, POLL_S, async () => ({ ...(await snap()), pause: 2000 })));
  }
  // 3) dávka: 100 souběžných a 1000 rychlých po sobě
  const t0 = Date.now(); let rr = 0; const snapPool = () => get("127.0.0.1", 8799, "/v1/snapshot", { Authorization: `Bearer ${pool[rr++ % pool.length]}` });
  const burst = await Promise.all(Array.from({ length: 100 }, () => snapPool())); report.burst100 = { ms: Date.now() - t0, p95: pct(burst.map((r) => r.ms), 0.95), statuses: burst.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] || 0) + 1 }), {}) };
  const before = ticks(pid); const t1 = Date.now(); const seq = [], seqStatus = {}; for (let i = 0; i < 1000; i += 1) { const r = await snapPool(); seq.push(r.ms); seqStatus[r.status] = (seqStatus[r.status] || 0) + 1; }
  report.sequential1000 = { statuses: seqStatus, totalMs: Date.now() - t1, p50: pct(seq, 0.5), p95: pct(seq, 0.95), gatewayCpuSec: (ticks(pid) - before) / CLK };
  report.finalRssMb = rssKb(pid) / 1024; report.upstreamCalls = lastStats;
  await sleep(11000); report.upstreamCallsFinal = lastStats;
  child.kill("SIGTERM"); await sleep(500); fs.rmSync(dir, { recursive: true, force: true });
  console.log(JSON.stringify(report, null, 2));
})().catch((e) => { console.error(e); process.exit(1); });
