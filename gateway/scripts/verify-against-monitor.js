#!/usr/bin/env node
"use strict";
// Ověření shody statistik brány se zdrojovou aplikací (živý AI MONITOR na 8788, jen GET).
// Brána běží v tomto procesu (dočasný datový adresář, port 18998). Živá data se mění (běží relace), proto:
//   u0 = dotaz na AI MONITOR PŘED studeným startem brány, u1 = PO jejím plném naběhnutí;
//   limity: hodnota brány == u0 nebo u1; čítače (tokeny, relace) jsou monotónní → u0 ≤ brána ≤ u1.
// Porovnává se též s ORIGINÁLNÍMI moduly AI MONITORU (jen čtení): shared/observer-core.js, src/lib/work-report.js.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { createApp } = require("../src/server");
const { addToken } = require("../src/auth");
const { loadConfig } = require("../src/config");
const { createLimitsReader } = require("../src/limits-reader");

const MON = process.env.AI_MONITOR_DIR || path.join(__dirname, "..", "..", "..", "desktop");
const get = (port, p, headers = {}) => new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port, path: p, headers, agent: false }, (r) => { let t = ""; r.on("data", (c) => { t += c; }); r.on("end", () => resolve(JSON.parse(t))); }).on("error", reject));
const mon = (p, h) => get(8788, p, h);
const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const between = (x, lo, hi) => x >= lo && x <= hi;
const L = (x) => ({ codex: x.codex, claude: x.claude });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function upstreamSet() {
  return { at: Date.now(), limits: await mon("/api/limits"), live: (await mon("/api/observability", { "X-Observer-View": "live" })).summary, tokens: (await mon("/api/observability", { "X-Observer-View": "tokens" })).summary, sessions: await mon("/api/sessions"), work: await mon("/api/work-report") };
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amm-verify-"));
  const ObserverCore = require(path.join(MON, "shared", "observer-core.js"));
  const tmpUi = path.join(dir, "work-report.mjs"); fs.copyFileSync(path.join(MON, "src", "lib", "work-report.js"), tmpUi);
  const uiWork = await import(pathToFileURL(tmpUi).href);
  const { token } = addToken(dir, "verify");
  const config = loadConfig({ AMM_DATA_DIR: dir, AMM_PORT: "18998", AMM_UPSTREAM: "http://127.0.0.1:8788" });

  const u0 = await upstreamSet();
  const app = createApp({ config, log: () => {} });
  await app.listen();
  const snap = async () => (await get(18998, "/v1/snapshot", { Authorization: `Bearer ${token}` }));
  let s = (await snap()).sections;
  for (let i = 0; i < 60 && !Object.values(s).every((v) => v.status === "ok"); i += 1) { await sleep(1000); s = (await snap()).sections; }
  const u1 = await upstreamSet();
  s = (await snap()).sections;

  // 1) limity
  // Okno: čas záznamu i využití leží mezi hodnotami před a po (statusLine/Codex zapisují průběžně), reset je shodný s jednou z nich.
  const win = (g, a, b) => (g == null && a == null && b == null) || (g && a && b && [a.resetsAt, b.resetsAt].includes(g.resetsAt)
    && between(Date.parse(g.capturedAt), Math.min(Date.parse(a.capturedAt), Date.parse(b.capturedAt)), Math.max(Date.parse(a.capturedAt), Date.parse(b.capturedAt)))
    && between(g.usedPercent, Math.min(a.usedPercent, b.usedPercent), Math.max(a.usedPercent, b.usedPercent)));
  const limOk = ["codex", "claude"].every((k) => ["fiveHour", "week"].every((w) => win(s.limits.data[k][w], u0.limits[k][w], u1.limits[k][w])));
  check("limity: každé okno brány leží mezi odpovědí /api/limits před a po", limOk, { gateway: L(s.limits.data), before: L(u0.limits), after: L(u1.limits) });
  const fb = createLimitsReader({ sessionsDir: config.codexSessionsDir, claudeFile: config.claudeLimitsFile })();
  const rd = await mon("/api/limits");
  check("limity: vlastní čtečka (záloha) == /api/limits", same(L(fb), L(rd)), { fallback: L(fb), upstream: L(rd) });
  // 2) využití
  const W0 = u0.live.tokens.windows, W1 = u1.live.tokens.windows, t0 = u0.live.usageStats.today, t1 = u1.live.usageStats.today, g = s.usage.data.today;
  check("usage.today.counted: před ≤ brána ≤ po (usageStats.today.tokens)", between(g.tokens.counted, t0.tokens, t1.tokens), { before: t0.tokens, gateway: g.tokens.counted, after: t1.tokens });
  check("usage.today.counted ve shodě s windows.day.effectiveTotal", between(g.tokens.counted, W0.day.effectiveTotal, W1.day.effectiveTotal), { before: W0.day.effectiveTotal, gateway: g.tokens.counted, after: W1.day.effectiveTotal });
  check("usage.week.counted: před ≤ brána ≤ po", between(s.usage.data.week.tokens.counted, W0.week.effectiveTotal, W1.week.effectiveTotal), { before: W0.week.effectiveTotal, gateway: s.usage.data.week.tokens.counted, after: W1.week.effectiveTotal });
  check("usage.today: sessions/prompts/toolCalls v intervalu před–po", between(g.sessions, t0.sessions, t1.sessions) && between(g.prompts, t0.prompts, t1.prompts) && between(g.toolCalls, t0.toolCalls, t1.toolCalls), { gateway: [g.sessions, g.prompts, g.toolCalls], before: [t0.sessions, t0.prompts, t0.toolCalls], after: [t1.sessions, t1.prompts, t1.toolCalls] });
  const m0 = u0.tokens.tokenRanges.month.tokens.effectiveTotal, m1 = u1.tokens.tokenRanges.month.tokens.effectiveTotal;
  check("usage.month.counted: před ≤ brána ≤ po", between(s.usage.data.month.tokens.counted, m0, m1), { before: m0, gateway: s.usage.data.month.tokens.counted, after: m1 });
  const d0 = u0.tokens.charts.daily.slice(-3).map((d) => d.tokens), d1 = u1.tokens.charts.daily.slice(-3).map((d) => d.tokens), dg = s.usage.data.daily.slice(-3).map((d) => d.tokens);
  check("usage.daily (poslední 3 dny): dřívější dny shodné, dnešek před ≤ brána ≤ po", dg[0] === d1[0] && dg[1] === d1[1] && between(dg[2], d0[2], d1[2]), { gateway: dg, before: d0, after: d1 });
  check("usage: USD nelze úplně ocenit → null (pokrytí 0 %)", s.usage.data.today.estimatedUsd === null && s.usage.data.week.estimatedUsd === null, { costCoverage: s.usage.data.quality.costCoveragePercent });

  // 3) projekty – nezávislý přepočet ze /api/sessions originálním pravidlem AI MONITORU (tokenCountedTotal)
  const agg = (sess) => { const seen = new Set(); const o = { main: 0, subs: 0, codex: 0, claude: 0, dirs: new Set() };
    for (const [cwd, list] of Object.entries(sess.groups)) for (const x of list) { if (!x.sessionId || seen.has(x.sessionId)) continue; seen.add(x.sessionId); o.dirs.add(cwd); x.isSubagent ? o.subs++ : o.main++;
      if (ObserverCore.hasTokenUsageData(x.aggregateToken) && (x.sourceType === "codex" || x.sourceType === "claude")) o[x.sourceType] += ObserverCore.tokenCountedTotal(x.aggregateToken, x.sourceType); }
    return o; };
  const a0 = agg(u0.sessions), a1 = agg(u1.sessions); const items = s.projects.data.items; const sum = (f) => items.reduce((a, p) => a + (f(p) || 0), 0);
  check("projects: počet položek = počet pracovních adresářů (max 60)", items.length === Math.min(60, a1.dirs.size), { gateway: items.length, upstream: a1.dirs.size });
  if (!s.projects.data.truncated) {
    check("projects: Σ hlavních relací v intervalu před–po", between(sum((p) => p.sessions), a0.main, a1.main), { gateway: sum((p) => p.sessions), before: a0.main, after: a1.main });
    check("projects: Σ podřízených relací v intervalu před–po", between(sum((p) => p.subagents), a0.subs, a1.subs), { gateway: sum((p) => p.subagents), before: a0.subs, after: a1.subs });
    check("projects: Σ tokenů Codex/Claude v intervalu před–po (ObserverCore.tokenCountedTotal)", between(sum((p) => p.tokens.codex), a0.codex, a1.codex) && between(sum((p) => p.tokens.claude), a0.claude, a1.claude), { gateway: [sum((p) => p.tokens.codex), sum((p) => p.tokens.claude)], before: [a0.codex, a0.claude], after: [a1.codex, a1.claude] });
  } else check("projects: zkráceno na 60 – součty se neporovnávají", true, { total: s.projects.data.total });
  const raw = JSON.stringify(s.projects.data); check("projects: žádná absolutní cesta v odpovědi", !/"\/(home|mnt|tmp|work|var|usr)/.test(raw) && !raw.includes("/home/"), null);

  // 4) pracovní čas – originální modul UI na týchž segmentech
  const idle = config.idleMinutes, now = Date.now(), today = uiWork.pragueDate(now), wk = uiWork.periodRange("week", today, null, now);
  const ui = uiWork.buildWorkReport(u1.work.sessions, { from: today, to: today, idleMinutes: idle, projectOf: () => ({ id: "x", name: "x" }) });
  const uiAgents = Object.fromEntries(ui.agents.map((a) => [a.key, a.elapsed]));
  const uiWeek = uiWork.buildWorkReport(u1.work.sessions, { from: wk.from, to: today, idleMinutes: idle, projectOf: () => ({ id: "x", name: "x" }) });
  const tol = (a, b) => Math.abs(a - b) <= Math.max(120000, b * 0.03); // práce přibývá mezi sběrem a porovnáním
  check("work.today.ms ≈ UI `elapsed` dnes (tolerance 3 % / 2 min)", tol(s.work.data.today.ms, ui.elapsed), { gateway: s.work.data.today.ms, ui: ui.elapsed });
  check("work.today.byAgent ≈ UI agents[].elapsed", ["codex", "claude"].every((k) => tol(s.work.data.today.byAgent[k] || 0, uiAgents[k] || 0)), { gateway: s.work.data.today.byAgent, ui: uiAgents });
  check("work.week.ms ≈ UI týdenní `elapsed`", tol(s.work.data.week.ms, uiWeek.elapsed), { gateway: s.work.data.week.ms, ui: uiWeek.elapsed });
  // 5) procesy a systém
  const pg = Number(spawnSync("sh", ["-c", "pgrep -x -u $(id -u) 'claude|codex' | wc -l"], { encoding: "utf8" }).stdout.trim());
  check("agents: počet procesů == pgrep -x claude|codex", s.agents.data.processes.length === pg, { gateway: s.agents.data.processes.length, pgrep: pg });
  const h = s.system.data?.host; check("system: hodnoty hostitele přítomny a v rozsahu", h && h.ramTotalMb > 1000 && h.cpuPercent >= 0 && h.cpuPercent <= 100 && h.diskTotalGb > 10, h);
  check("snapshot: všechny sekce ok", Object.values(s).every((v) => v.status === "ok"), Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.status + (v.reason ? `/${v.reason}` : "")])));

  await app.close(); fs.rmSync(dir, { recursive: true, force: true });
  const failed = checks.filter((c) => !c.ok);
  console.log(JSON.stringify({ at: new Date().toISOString(), upstreamWindowMs: u1.at - u0.at, passed: checks.length - failed.length, failed: failed.length, checks }, null, 2));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
