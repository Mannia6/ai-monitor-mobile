"use strict";
// Cache po sekcích s odděleným TTL, ochranou proti duplicitním souběžným výpočtům (single-flight),
// „šetrným“ obnovováním těžkých sekcí (jen při změně zdrojů, jen když je AI MONITOR volný),
// zachováním posledních známých hodnot a jejich uložením na disk (last-good.json).
const http = require("node:http");
const crypto = require("node:crypto");
const path = require("node:path");
const { writeFileAtomic, readJsonFile } = require("./util");
const { validate } = require("./validate");

const MAX_VERIFY_AGE_MS = 30 * 60 * 1000; // i bez změn se těžká sekce po 30 min znovu ověří
const DIAG_TTL_MS = 5000;
const PROBE_TTL_MS = 15000;
const PERSIST_DEBOUNCE_MS = 60_000;
const PERSIST_REFRESH_MS = 10 * 60_000;
const backoff = (n, base = 2000, cap = 60000) => Math.min(cap, base * 2 ** Math.max(0, n - 1));

function createManager({ upstream, sections, schema, clock = Date.now, dataDir, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), firstWaitMs = 3000, sse = true, heavyGapMs = 300, sseIdleMs = 90_000, namePolicy = "basename" }) {
  const entries = new Map();
  const byName = new Map(sections.map((s) => [s.name, s]));
  const monitor = { reachable: null, checkedAt: 0, safeMode: null, diag: null, diagAt: 0, probing: null };
  const stats = { refreshes: {}, deferred: 0, skippedClean: 0, failures: 0 };
  const events = { healthy: false, lastAt: 0, connected: false, req: null, timer: null, attempt: 0, started: false, closed: false };
  let heavyChain = Promise.resolve();
  let persistTimer = null, lastWriteAt = 0, lastDataHash = "";
  const file = dataDir ? path.join(dataDir, "last-good.json") : null;

  for (const s of sections) entries.set(s.name, { data: null, asOf: null, checkedAt: 0, failed: false, reason: null, restored: false, nextAttemptAt: 0, failures: 0, busy: 0, inflight: null, dirty: true });

  // ---- poslední známé hodnoty z disku (nedůvěryhodný vstup → validace) ----
  function restore() {
    const stored = file ? readJsonFile(file) : null;
    if (!stored || stored.version !== 1 || typeof stored.sections !== "object") return;
    for (const [name, saved] of Object.entries(stored.sections)) {
      const sec = byName.get(name), e = entries.get(name);
      if (!sec || !e || !saved || !Number.isFinite(saved.asOf)) continue;
      if (validate(schema, `#/$defs/${sec.def}`, saved.data).length) continue;
      // Projekty uložené za jiného pravidla pro jména se znovu nepředávají.
      if (name === "projects" && stored.namePolicy !== namePolicy) continue;
      // Totéž po přejmenování: jiná verze metadat = uložená jména už neplatí.
      if (sec.version && saved.version !== sec.version()) continue;
      Object.assign(e, { data: saved.data, asOf: saved.asOf, version: saved.version, restored: true });
    }
  }
  restore();

  function dataHash() {
    const o = {}; for (const [n, e] of entries) if (e.data) o[n] = e.data;
    return crypto.createHash("sha1").update(JSON.stringify(o)).digest("hex");
  }
  function persistNow() {
    if (!file) return;
    persistTimer = null;
    const hash = dataHash();
    const now = clock();
    if (hash === lastDataHash && now - lastWriteAt < PERSIST_REFRESH_MS) return;
    const out = {}; for (const [n, e] of entries) if (e.data) out[n] = { data: e.data, asOf: e.asOf, version: e.version };
    try { writeFileAtomic(file, JSON.stringify({ version: 1, namePolicy, savedAt: now, sections: out })); lastDataHash = hash; lastWriteAt = now; }
    catch (err) { log(`persist selhal: ${err.code || err.message}`); }
  }
  function schedulePersist() { if (file && !persistTimer) { persistTimer = setTimeout(persistNow, PERSIST_DEBOUNCE_MS); persistTimer.unref?.(); } }

  // ---- stav AI MONITORU ----
  function probeMonitor(force = false) {
    const now = clock();
    if (monitor.probing) return monitor.probing;
    if (!force && monitor.reachable !== null && now - monitor.checkedAt < (monitor.reachable ? DIAG_TTL_MS : PROBE_TTL_MS)) return Promise.resolve(monitor.reachable);
    monitor.probing = upstream.get("diagnostics").then((d) => {
      Object.assign(monitor, { reachable: true, checkedAt: clock(), diagAt: clock(), diag: { queued: Number(d.queued) || 0, active: d.active ?? null, combinedRss: Number(d.combinedRss) || 0, budget: Number(d.budget) || 0 }, safeMode: d.codexStateMetadata === "disabled" ? true : d.codexStateMetadata === "enabled" ? false : null });
      return true;
    }).catch(() => { Object.assign(monitor, { reachable: false, checkedAt: clock(), diag: null }); return false; })
      .finally(() => { monitor.probing = null; });
    return monitor.probing;
  }

  // ---- SSE `source-changed` jako signál „něco se změnilo“ ----
  function markAllDirty() { for (const [n, e] of entries) if (byName.get(n).heavy) e.dirty = true; }
  function connectEvents() {
    if (!sse || events.closed || events.req) return;
    const req = http.request({ host: upstream.host, port: upstream.port, method: "GET", path: "/api/source-events", headers: { Accept: "text/event-stream" }, agent: false }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return scheduleReconnect(); }
      events.connected = true; events.attempt = 0; events.lastAt = clock(); let buf = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        buf += chunk; if (buf.length > 65536) buf = buf.slice(-4096);
        let i; while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          events.lastAt = clock();
          if (/^event: source-changed$/m.test(block)) markAllDirty();
        }
      });
      res.on("end", scheduleReconnect); res.on("error", scheduleReconnect);
    });
    events.req = req;
    // Heartbeat AI MONITORU chodí po 25 s; ticho = mrtvé spojení (typicky po uspání notebooku).
    req.setTimeout(sseIdleMs, scheduleReconnect);
    req.on("error", scheduleReconnect);
    req.end();
  }
  function scheduleReconnect() {
    events.connected = false; events.healthy = false;
    try { events.req?.destroy(); } catch { /* už zavřeno */ }
    events.req = null;
    if (events.closed || events.timer) return;
    events.attempt += 1; markAllDirty(); // po výpadku nevíme, co se změnilo
    events.timer = setTimeout(() => { events.timer = null; connectEvents(); }, backoff(events.attempt, 3000, 60000));
    events.timer.unref?.();
  }
  const sseHealthy = () => events.connected && clock() - events.lastAt < 60_000;

  // Zámek pro těžké dotazy: nejvýše jeden najednou, s odstupem (AI MONITOR má jediný worker).
  function locked(fn) {
    const previous = heavyChain; let release;
    heavyChain = new Promise((r) => { release = r; });
    return previous.then(() => sleep(heavyGapMs)).then(fn).finally(release);
  }

  // ---- obnova jedné sekce ----
  function fail(sec, e, reason, err) {
    e.failed = true; e.reason = reason; e.failures += 1; stats.failures += 1;
    e.nextAttemptAt = clock() + backoff(e.failures);
    if (err) log(`sekce ${sec.name}: ${reason} (${err.code || err.message})`);
  }
  async function run(sec, e) {
    if (sec.needs === "monitor") {
      await probeMonitor();
      if (!monitor.reachable) { fail(sec, e, "monitor_down"); e.nextAttemptAt = monitor.checkedAt + PROBE_TTL_MS; return; }
    }
    let version;
    if (sec.heavy) {
      const now0 = clock();
      version = sec.version?.(); // vstup mimo AI MONITOR (metadata projektů)
      if (e.data && !e.dirty && !e.failed && version === e.version && sseHealthy() && now0 - (e.collectedAt || 0) < MAX_VERIFY_AGE_MS) {
        stats.skippedClean += 1; e.checkedAt = now0; e.asOf = now0; e.restored = false; return; // zdroje se nezměnily → ověřeno bez výpočtu
      }
      await probeMonitor(true);
      const d = monitor.diag;
      if (!monitor.reachable) { fail(sec, e, "monitor_down"); return; }
      if (d && (d.queued > 0 || d.active != null || (d.budget && d.combinedRss > 0.85 * d.budget))) { // desktop má přednost
        e.busy += 1; stats.deferred += 1; e.nextAttemptAt = clock() + backoff(e.busy, 5000, 60000); return;
      }
      e.busy = 0;
      e.dirty = false;
    }
    stats.refreshes[sec.name] = (stats.refreshes[sec.name] || 0) + 1;
    let out;
    try { out = sec.heavy ? await locked(() => sec.collect()) : await sec.collect(); }
    catch (err) { if (sec.heavy) e.dirty = true; return fail(sec, e, err.code === "ETIMEDOUT" ? "upstream_timeout" : sec.needs === "monitor" && /^Upstream|^Neplatný|ECONN/.test(`${err.message}${err.code}`) ? "upstream_error" : "collector_error", err); }
    const errors = validate(schema, `#/$defs/${sec.def}`, out.data);
    if (errors.length) { if (sec.heavy) e.dirty = true; return fail(sec, e, "collector_error", new Error(`schéma: ${errors[0]}`)); }
    const now = clock();
    Object.assign(e, { data: out.data, asOf: Number.isFinite(out.asOf) ? out.asOf : now, checkedAt: now, collectedAt: now, version, failed: false, reason: null, restored: false, failures: 0 });
    schedulePersist();
  }
  function refresh(sec) {
    const e = entries.get(sec.name), now = clock();
    if (e.inflight) return e.inflight;                       // single-flight
    if (now < e.checkedAt + sec.ttlMs || now < e.nextAttemptAt) return null;
    e.inflight = run(sec, e).catch((err) => log(`sekce ${sec.name}: ${err.message}`)).finally(() => { e.inflight = null; });
    return e.inflight;
  }

  // ---- sestavení snapshotu ----
  // Data starší než 3×TTL (min. 90 s) nejsou aktuální – typicky po uspání PC.
  const expired = (sec, e, now) => now - e.asOf > Math.max(3 * sec.ttlMs, 90_000);
  function view(sec) {
    const e = entries.get(sec.name);
    let status, reason;
    if (!e.data) { status = "unavailable"; reason = e.reason || "not_collected_yet"; }
    else if (sec.needs === "monitor" && monitor.reachable === false) { status = "stale"; reason = "monitor_down"; }
    else if (e.failed) { status = "stale"; reason = e.reason; }
    else if (e.restored) { status = "stale"; reason = "not_collected_yet"; }
    else if (expired(sec, e, clock())) { status = "stale"; }
    else { status = "ok"; }
    const out = { status, asOf: e.asOf ? new Date(e.asOf).toISOString() : null, ttlSeconds: Math.round(sec.ttlMs / 1000) };
    if (reason) out.reason = reason;
    out.data = e.data;
    return out;
  }

  async function snapshot(names, now = clock()) {
    connectEvents();
    const wanted = names.map((n) => byName.get(n));
    if (wanted.some((s) => s.needs !== "none") && (monitor.reachable === null || now - monitor.checkedAt >= (monitor.reachable ? DIAG_TTL_MS * 3 : PROBE_TTL_MS))) await Promise.race([probeMonitor(), sleep(firstWaitMs)]);
    const pending = wanted.map((s) => ({ s, p: refresh(s) }));
    const waitFor = pending.filter(({ s, p }) => { const e = entries.get(s.name); return p && (!e.data || expired(s, e, now)); }).map(({ p }) => p);
    if (waitFor.length) await Promise.race([Promise.allSettled(waitFor), sleep(firstWaitMs)]); // jen prázdné nebo prošlé sekce, max. 3 s
    const out = {};
    for (const s of wanted) out[s.name] = view(s);
    return out;
  }

  function close() {
    events.closed = true; clearTimeout(events.timer); try { events.req?.destroy(); } catch { /* nic */ }
    if (persistTimer) { clearTimeout(persistTimer); }
    persistNow();
  }

  return { snapshot, monitor, stats, entries, markAllDirty, probeMonitor, close, persistNow, sseHealthy, events };
}

module.exports = { createManager };
