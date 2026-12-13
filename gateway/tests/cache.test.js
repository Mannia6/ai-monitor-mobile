"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startStack } = require("./helpers/app");
const { make } = require("./helpers/fixtures");
const { validate } = require("../src/validate");
const { SNAPSHOT_SCHEMA } = require("../src/server");

const virtual = (start = Date.parse("2026-12-12T10:00:00Z")) => { const c = { t: start, now: () => c.t, advance: (ms) => { c.t += ms; } }; return c; };
const heavyCalls = (calls) => ["obsLive", "obsTokens", "usageHistory", "workReport", "sessions"].map((k) => calls[k] || 0);
const waitFor = async (fn, ms = 2000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 10)); } return false; };

test("T-R1: 50 souběžných požadavků na studenou cache → každý upstream dotaz proběhne právě jednou (single-flight)", async () => {
  const s = await startStack({ delayMs: { sessions: 80, workReport: 80, obsLive: 80 } });
  try {
    const rs = await Promise.all(Array.from({ length: 50 }, () => s.request("/v1/snapshot")));
    assert.ok(rs.every((r) => r.status === 200));
    for (const key of ["limits", "liveSpeed", "sessions", "workReport", "obsLive", "obsTokens", "usageHistory"]) assert.equal(s.fake.calls[key], 1, `${key} ×${s.fake.calls[key]}`);
    assert.equal(s.fake.peak.heavy, 1, "těžké dotazy do AI MONITORU nikdy souběžně");
  } finally { await s.stop(); }
});

test("1000 rychlých požadavků nevyvolá nové upstream dotazy v rámci TTL", async () => {
  const clock = virtual(); const s = await startStack({ clock: clock.now });
  try {
    await s.request("/v1/snapshot"); const before = JSON.stringify(s.fake.calls);
    await Promise.all(Array.from({ length: 1000 }, () => s.request("/v1/snapshot?sections=limits,usage,projects")));
    assert.equal(JSON.stringify(s.fake.calls), before);
  } finally { await s.stop(); }
});

test("oddělená platnost sekcí: po 20 s se obnoví jen limity/aktivita (TTL 15 s), ne projekty/usage/work", async () => {
  const clock = virtual(); const s = await startStack({ clock: clock.now });
  try {
    await s.request("/v1/snapshot"); const c0 = { ...s.fake.calls };
    clock.advance(20_000); await s.request("/v1/snapshot"); await new Promise((r) => setTimeout(r, 100));
    assert.equal(s.fake.calls.limits, c0.limits + 1); assert.equal(s.fake.calls.liveSpeed, c0.liveSpeed + 1);
    assert.deepEqual(heavyCalls(s.fake.calls), heavyCalls(c0));
  } finally { await s.stop(); }
});

test("stale-while-revalidate: odpověď po vypršení TTL nečeká na upstream", async () => {
  const clock = virtual(); const s = await startStack({ clock: clock.now, delayMs: { limits: 400 } });
  try {
    await s.request("/v1/snapshot"); clock.advance(20_000);
    const t0 = Date.now(); const r = await s.request("/v1/snapshot?sections=limits"); const ms = Date.now() - t0;
    assert.ok(ms < 200, `odpověď trvala ${ms} ms`); assert.equal(r.json.sections.limits.status, "ok");
  } finally { await s.stop(); }
});

test("těžké sekce se bez změny zdrojů nepřepočítávají (SSE signál), po source-changed ano", async () => {
  const clock = virtual(); const s = await startStack({ clock: clock.now });
  try {
    await s.request("/v1/snapshot"); assert.ok(await waitFor(() => s.fake.sseClients() === 1 && s.app.manager.sseHealthy()));
    const c0 = { ...s.fake.calls };
    clock.advance(10 * 60_000); s.fake.emitHeartbeat(); await new Promise((r) => setTimeout(r, 50)); await s.request("/v1/snapshot"); await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(heavyCalls(s.fake.calls), heavyCalls(c0), "žádný těžký dotaz bez změny");
    assert.ok(s.app.manager.stats.skippedClean >= 3);
    const r = await s.request("/v1/snapshot?sections=work"); assert.equal(r.json.sections.work.asOf, new Date(clock.t).toISOString(), "ověřeno = čerstvé asOf");
    s.fake.emitChange(); await new Promise((r2) => setTimeout(r2, 50));
    clock.advance(10 * 60_000); s.fake.emitHeartbeat(); await new Promise((r2) => setTimeout(r2, 50)); await s.request("/v1/snapshot"); await new Promise((r2) => setTimeout(r2, 200));
    assert.ok(s.fake.calls.sessions > c0.sessions && s.fake.calls.workReport > c0.workReport);
  } finally { await s.stop(); }
});

test("politeness: když je worker AI MONITORU zaneprázdněn (queued>0), těžké dotazy se odloží", async () => {
  const clock = virtual(); const s = await startStack({ clock: clock.now });
  try {
    s.fake.state.diagnostics = { queued: 2, active: { id: 1 }, combinedRss: 1, budget: 100, codexStateMetadata: "enabled" };
    const r = await s.request("/v1/snapshot");
    assert.deepEqual(heavyCalls(s.fake.calls), [0, 0, 0, 0, 0], "žádný těžký dotaz při busy");
    assert.equal(r.json.sections.projects.status, "unavailable"); assert.ok(s.app.manager.stats.deferred >= 3);
    assert.equal(r.json.sections.limits.status, "ok", "lehké sekce nejsou zdrženy");
    s.fake.state.diagnostics = null; clock.advance(70_000);
    await s.request("/v1/snapshot"); await new Promise((r2) => setTimeout(r2, 300));
    const r2 = await s.request("/v1/snapshot"); assert.equal(r2.json.sections.projects.status, "ok");
  } finally { await s.stop(); }
});

test("politeness: vysoká paměť (RSS > 85 % rozpočtu) odloží těžké dotazy", async () => {
  const s = await startStack(); s.fake.state.diagnostics = { queued: 0, active: null, combinedRss: 90, budget: 100, codexStateMetadata: "enabled" };
  try { await s.request("/v1/snapshot"); assert.deepEqual(heavyCalls(s.fake.calls), [0, 0, 0, 0, 0]); } finally { await s.stop(); }
});

test("T-R3: AI MONITOR nedostupný od začátku → brána běží; agents+limity(záloha) ok, ostatní unavailable/monitor_down; schéma platí", async () => {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "amm-down-"));
  const now = Date.now();
  fs.writeFileSync(path.join(dir, "claude-limits.json"), JSON.stringify({ five_hour: { used_percentage: 12, resets_at: Math.floor(now / 1000) + 3600, captured_at: Math.floor(now / 1000) - 5 }, seven_day: { used_percentage: 40, resets_at: Math.floor(now / 1000) + 86400, captured_at: Math.floor(now / 1000) - 5 } }));
  const codexDir = path.join(dir, "codex", "2026", "12", "12"); fs.mkdirSync(codexDir, { recursive: true });
  fs.writeFileSync(path.join(codexDir, "rollout-x.jsonl"), `${JSON.stringify({ timestamp: new Date(now - 1000).toISOString(), payload: { rate_limits: { limit_id: "codex", primary: { window_minutes: 300, used_percent: 55, resets_at: Math.floor(now / 1000) + 7200 }, secondary: { window_minutes: 10080, used_percent: 21, resets_at: Math.floor(now / 1000) + 400000 } } } })}\n`);
  const s = await startStack({ monitor: false, dir });
  try {
    const r = await s.request("/v1/snapshot");
    assert.equal(r.status, 200); assert.equal(r.json.gateway.monitor.reachable, false);
    const sec = r.json.sections;
    assert.equal(sec.limits.status, "ok"); assert.equal(sec.limits.data.origin, "fallback");
    assert.equal(sec.limits.data.codex.fiveHour.usedPercent, 55); assert.equal(sec.limits.data.claude.week.usedPercent, 40);
    assert.equal(sec.agents.status, "ok");
    for (const n of ["activity", "usage", "work", "projects"]) { assert.equal(sec[n].status, "unavailable", n); assert.equal(sec[n].reason, "monitor_down", n); assert.equal(sec[n].data, null); }
    assert.deepEqual(validate(SNAPSHOT_SCHEMA, null, r.json), []);
  } finally { await s.stop(); }
});

test("výpadek AI MONITORU za běhu: poslední hodnoty zůstanou, status stale/monitor_down, asOf se nemění", async () => {
  const clock = virtual(); const s = await startStack({ clock: clock.now });
  try {
    const first = await s.request("/v1/snapshot"); const asOf = first.json.sections.projects.asOf;
    await s.fake.stop(); clock.advance(120_000);
    await s.request("/v1/snapshot"); await new Promise((r) => setTimeout(r, 300));
    const r = await s.request("/v1/snapshot");
    for (const n of ["activity", "usage", "work", "projects"]) { assert.equal(r.json.sections[n].status, "stale", n); assert.equal(r.json.sections[n].reason, "monitor_down"); assert.ok(r.json.sections[n].data, n); }
    assert.equal(r.json.sections.projects.asOf, asOf); assert.equal(r.json.gateway.monitor.reachable, false);
    assert.deepEqual(validate(SNAPSHOT_SCHEMA, null, r.json), []);
    s.fake.stop = async () => {}; // už zastaveno
  } finally { await s.app.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test("T-R7: restart brány při vypnutém AI MONITORU → poslední známé hodnoty z last-good.json (stale), poškozený soubor se ignoruje", async () => {
  const a = await startStack(); let dir = a.dir, token = a.token;
  await a.request("/v1/snapshot"); a.app.manager.persistNow();
  const before = (await a.request("/v1/snapshot")).json.sections.usage.data;
  await a.stop({ keep: true });
  const b = await startStack({ monitor: false, dir, token });
  try {
    const r = await b.request("/v1/snapshot");
    assert.equal(r.json.sections.usage.status, "stale"); assert.deepEqual(r.json.sections.usage.data, before);
    assert.ok(r.json.sections.usage.asOf); assert.deepEqual(validate(SNAPSHOT_SCHEMA, null, r.json), []);
    assert.equal(fs.statSync(path.join(dir, "last-good.json")).mode & 0o777, 0o600);
  } finally { await b.stop({ keep: true }); }
  fs.writeFileSync(path.join(dir, "last-good.json"), "{ poškozeno");
  const c = await startStack({ monitor: false, dir, token });
  try { const r = await c.request("/v1/snapshot"); assert.equal(r.json.sections.usage.status, "unavailable"); } finally { await c.stop(); }
});

test("T-R8: last-good.json s nevalidním obsahem (kanárek, špatný typ) se nenačte", async () => {
  const a = await startStack(); const dir = a.dir, token = a.token; await a.stop({ keep: true });
  fs.writeFileSync(path.join(dir, "last-good.json"), JSON.stringify({ version: 1, sections: { projects: { asOf: Date.now(), data: { items: [{ id: "x", name: "N", firstUserMessage: "CANARY" }], total: 1, truncated: false } } } }));
  const b = await startStack({ monitor: false, dir, token });
  try { const r = await b.request("/v1/snapshot"); assert.equal(r.json.sections.projects.status, "unavailable"); assert.ok(!r.text.includes("CANARY")); } finally { await b.stop(); }
});

test("chyba upstreamu → stale/upstream_error, backoff brání bombardování, po čase se obnoví", async () => {
  const clock = virtual(); const s = await startStack({ clock: clock.now });
  try {
    await s.request("/v1/snapshot"); s.fake.state.failing.add("liveSpeed"); clock.advance(20_000);
    await s.request("/v1/snapshot?sections=activity"); await new Promise((r) => setTimeout(r, 100));
    const failed = s.fake.calls.liveSpeed; const r = await s.request("/v1/snapshot?sections=activity");
    assert.equal(r.json.sections.activity.status, "stale"); assert.equal(r.json.sections.activity.reason, "upstream_error");
    for (let i = 0; i < 20; i += 1) await s.request("/v1/snapshot?sections=activity");
    assert.equal(s.fake.calls.liveSpeed, failed, "backoff: žádný další pokus bez uplynutí času");
    s.fake.state.failing.clear(); clock.advance(60_000); await s.request("/v1/snapshot?sections=activity"); await new Promise((r2) => setTimeout(r2, 100));
    assert.equal((await s.request("/v1/snapshot?sections=activity")).json.sections.activity.status, "ok");
  } finally { await s.stop(); }
});

test("brána během celého testu volala AI MONITOR výhradně metodou GET a jen na povolené cesty", async () => {
  const s = await startStack();
  try { await s.request("/v1/snapshot"); assert.ok(s.fake.methods.length > 5); assert.ok(s.fake.methods.every((m) => m === "GET")); assert.deepEqual(Object.keys(s.fake.calls).sort(), ["diagnostics", "liveSpeed", "limits", "obsLive", "obsTokens", "sessions", "usageHistory", "workReport"].sort()); } finally { await s.stop(); }
});
