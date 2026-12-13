"use strict";
// Stav agentů: proces (/proc) + živá aktivita + čas poslední události / mtime logů.
// Čte jen comm, stat, cwd a cíl odkazu exe. NIKDY cmdline ani environ (mohou obsahovat prompty/tajemství).
const fs = require("node:fs");
const path = require("node:path");
const { createResolver } = require("./projects");
const { loadMeta } = require("../projects-meta");
const { count, isoOrNull } = require("../util");

const T_ACTIVE_MS = 90_000;
const T_RECENT_MS = 30 * 60_000;
const RANK = { running: 5, waiting: 4, recent: 3, inactive: 2, unknown: 1 };
const best = (a, b) => (RANK[b] > RANK[a] ? b : a);
const SOURCES = ["codex", "claude"];

// Relace Claude Code na pozadí se spouštějí z …/claude/versions/<verze> a comm je pak číslo verze.
// Nečinné předpřipravené procesy (cc-daemon …/spare) nejsou relace.
function sourceOf(dir, comm) {
  if (SOURCES.includes(comm)) return comm;
  if (!/^\d+\.\d+\.\d+$/.test(comm)) return null;
  try {
    if (!fs.readlinkSync(path.join(dir, "exe")).includes("/claude/versions/")) return null;
    return /\/cc-daemon-[^/]*\/.*\/spare$/.test(fs.readlinkSync(path.join(dir, "cwd"))) ? null : "claude";
  } catch { return null; }
}

function listProcesses(procRoot, { uid = process.getuid?.(), clockTicks = 100, nowMs = Date.now() } = {}) {
  let uptime = null;
  try { uptime = Number(fs.readFileSync(path.join(procRoot, "uptime"), "utf8").split(" ")[0]); } catch { /* bez uptime */ }
  const out = [];
  for (const name of fs.readdirSync(procRoot)) {
    if (!/^\d+$/.test(name)) continue;
    const dir = path.join(procRoot, name);
    let comm;
    try { comm = fs.readFileSync(path.join(dir, "comm"), "utf8").trim(); } catch { continue; }
    const source = sourceOf(dir, comm);
    if (!source) continue;                                       // přesná shoda: pomocné procesy (codex-linux-san …) se vynechají
    try { if (uid != null && fs.statSync(dir).uid !== uid) continue; } catch { continue; }
    let cwd = null, uptimeSeconds = 0;
    try { cwd = fs.readlinkSync(path.join(dir, "cwd")); } catch { /* cwd nečitelné → projectId null */ }
    try {
      const stat = fs.readFileSync(path.join(dir, "stat"), "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" "); // pole 3.. za „(comm)“
      const start = Number(fields[19]);                            // 22. pole = starttime
      if (uptime != null && Number.isFinite(start)) uptimeSeconds = Math.max(0, Math.floor(uptime - start / clockTicks));
    } catch { /* bez uptime procesu */ }
    out.push({ source, cwd, uptimeSeconds });
  }
  return out;
}

// Nejnovější mtime *.jsonl: Claude pro konkrétní cwd, Codex na úrovni zdroje (dnešní a včerejší adresář).
function newestMtime(dir, depth = 0) {
  let newest = 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name.endsWith(".jsonl")) { try { newest = Math.max(newest, fs.lstatSync(full).mtimeMs); } catch { /* zmizel */ } }
    else if (e.isDirectory() && depth < 1) newest = Math.max(newest, newestMtime(full, depth + 1));
  }
  return newest;
}
const claudeDirFor = (root, cwd) => path.join(root, cwd.replace(/[^A-Za-z0-9]/g, "-"));
function codexNewest(sessionsDir, now) {
  let newest = 0;
  for (const offset of [0, 1]) {
    const d = new Date(now - offset * 86400000);
    const dir = path.join(sessionsDir, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
    newest = Math.max(newest, newestMtime(dir, 1));
  }
  return newest;
}

// Rozhodnutí o stavu jedné dvojice (zdroj, adresář).
function decide({ present, liveCount, ageMs, known }) {
  const evidence = new Set();
  if (present) evidence.add("process");
  if (liveCount > 0) evidence.add("live_speed");
  if (present) {
    if ((ageMs != null && ageMs <= T_ACTIVE_MS) || (liveCount > 0 && ageMs == null)) return { state: "running", evidence };
    return { state: "waiting", evidence };
  }
  if (ageMs == null) return { state: known ? "inactive" : "unknown", evidence };
  return { state: ageMs <= T_RECENT_MS ? "recent" : "inactive", evidence };
}

function create({ config, metaSchema, salt, shared, getSection, clock = Date.now }) {
  return {
    name: "agents", def: "agents", needs: "none", heavy: false, ttlMs: config.ttlSeconds.agents * 1000,
    async collect() {
      const now = clock();
      const procs = listProcesses(config.procRoot, { nowMs: now });
      const meta = shared.meta !== undefined ? shared.meta : loadMeta(config.dataDir, metaSchema);
      const resolve = createResolver({ meta, salt });
      const activity = getSection("activity")?.data;
      const live = Object.fromEntries(SOURCES.map((s) => [s, (() => { const x = activity?.bySource?.find((b) => b.source === s); return x ? x.generating + x.tools : 0; })()]));
      const monitorData = shared.latestBySourceCwd; // může chybět (AI MONITOR nedostupný)
      const fileAge = { codex: (() => { const m = codexNewest(config.codexSessionsDir, now); return m ? now - m : null; })() };
      const ageOf = (source, cwd) => {
        const ages = [];
        const m = monitorData?.get(`${source}|${cwd}`); if (m) ages.push({ age: now - m, via: "monitor_latest" });
        if (source === "claude" && cwd) { const mt = newestMtime(claudeDirFor(config.claudeProjectsDir, cwd), 1); if (mt) ages.push({ age: now - mt, via: "log_mtime" }); }
        if (source === "codex" && fileAge.codex != null) ages.push({ age: fileAge.codex, via: "log_mtime", sourceLevel: true });
        if (!ages.length) return null;
        // nejnovější důkaz; u zdrojové úrovně Codexu (bez adresáře) jen pokud chybí přesnější údaj
        const precise = ages.filter((a) => !a.sourceLevel);
        return (precise.length ? precise : ages).reduce((x, y) => (y.age < x.age ? y : x));
      };
      const processes = [], bySource = {};
      for (const s of SOURCES) bySource[s] = { state: null, running: 0, waiting: 0, lastMs: null, evidence: new Set() };
      for (const p of procs.slice(0, 40)) {
        const found = ageOf(p.source, p.cwd);
        const { state, evidence } = decide({ present: true, liveCount: live[p.source], ageMs: found ? found.age : null });
        if (found) evidence.add(found.via);
        const agg = bySource[p.source];
        agg.state = agg.state ? best(agg.state, state) : state;
        agg[state === "running" ? "running" : "waiting"] += 1;
        if (found) agg.lastMs = Math.max(agg.lastMs || 0, now - found.age);
        for (const x of evidence) agg.evidence.add(x);
        processes.push({ source: p.source, state, projectId: resolve(p.cwd), uptimeSeconds: count(p.uptimeSeconds), lastActivityAt: found ? isoOrNull(now - found.age) : null });
      }
      for (const s of SOURCES) {
        const agg = bySource[s];
        if (procs.some((p) => p.source === s)) continue;
        // bez procesu: nejnovější aktivita napříč zdrojem
        const fromMonitor = monitorData ? Math.max(0, ...[...monitorData].filter(([k]) => k.startsWith(`${s}|`)).map(([, v]) => v)) : 0;
        const mt = s === "codex" ? (fileAge.codex != null ? now - fileAge.codex : 0) : newestMtime(config.claudeProjectsDir, 1);
        const lastMs = Math.max(fromMonitor, mt) || null;
        const { state, evidence } = decide({ present: false, liveCount: live[s], ageMs: lastMs ? now - lastMs : null, known: Boolean(monitorData) || mt > 0 });
        if (lastMs) evidence.add(fromMonitor >= mt ? "monitor_latest" : "log_mtime");
        Object.assign(agg, { state, lastMs, evidence });
      }
      const out = {};
      for (const s of SOURCES) { const a = bySource[s]; out[s] = { state: a.state || "unknown", running: a.running, waiting: a.waiting, lastActivityAt: isoOrNull(a.lastMs), evidence: [...a.evidence].sort() }; }
      return { data: { bySource: out, processes } };
    },
  };
}

module.exports = { create, listProcesses, decide, T_ACTIVE_MS, T_RECENT_MS };
