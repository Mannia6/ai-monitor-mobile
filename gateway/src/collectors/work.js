"use strict";
// Pracovní čas = součty z hotových segmentů /api/work-report; logika sdílená s UI (work-time.js).
const { buildWorkReport, periodRange, addDays, pragueDate, unionMs } = require("../work-time");
const { count } = require("../util");

const SOURCES = ["codex", "claude"];

function compute(sessions, { now, idleMinutes }) {
  const today = pragueDate(now);
  const week = periodRange("week", today, null, now);
  const from = [addDays(today, -13), week.from].sort()[0];
  const report = buildWorkReport(sessions, { from, to: today, idleMinutes, projectOf: () => ({ id: "x", name: "x" }) });
  const intervalsOf = (pred) => report.rows.filter(pred).flatMap((r) => r.intervals);
  const period = (inRange) => {
    const out = { ms: count(unionMs(intervalsOf((r) => inRange(r.date)))), byAgent: {} };
    for (const s of SOURCES) out.byAgent[s] = count(unionMs(intervalsOf((r) => inRange(r.date) && r.source === s)));
    return out;
  };
  const days = [];
  for (let i = 13; i >= 0; i -= 1) { const date = addDays(today, -i); days.push({ date, ms: count(unionMs(intervalsOf((r) => r.date === date))) }); }
  return {
    timezone: "Europe/Prague", idleMinutes,
    today: period((d) => d === today),
    week: period((d) => d >= week.from && d <= today),
    days,
  };
}

function create({ config, upstream, clock = Date.now }) {
  return {
    name: "work", def: "work", needs: "monitor", heavy: true, ttlMs: config.ttlSeconds.work * 1000,
    async collect() {
      const raw = await upstream.get("workReport");
      // jen potřebná pole: ani sessionId, ani cwd se dál nepředávají
      const sessions = (Array.isArray(raw.sessions) ? raw.sessions : []).map((s) => ({ source: s.source, isSubagent: Boolean(s.isSubagent), cwd: "", sessionId: "", segments: Array.isArray(s.segments) ? s.segments : [] }));
      return { data: compute(sessions, { now: clock(), idleMinutes: config.idleMinutes }) };
    },
  };
}
module.exports = { create, compute };
