"use strict";
const { createLimitsReader } = require("../limits-reader");
const { isoOrNull, finite } = require("../util");

// Čas pořízení mimo tyto meze není skutečné měření (T-C6). Starší věrohodný údaj projde: zastarání hodnotí klient.
const OLDEST_CAPTURE = Date.parse("2020-01-01T00:00:00Z");
const CLOCK_SKEW_MS = 5 * 60_000;

// Whitelist okna limitu; cokoli nesmyslného → null (nikdy nehádat).
function windowOf(w, now) {
  if (!w || typeof w !== "object") return null;
  const used = w.usedPercent, reset = Date.parse(w.resetsAt), cap = Date.parse(w.capturedAt);
  if (!finite(used) || used < 0 || used > 100 || !Number.isFinite(reset) || !Number.isFinite(cap) || cap < OLDEST_CAPTURE || cap > now + CLOCK_SKEW_MS) return null;
  return { usedPercent: used, resetsAt: isoOrNull(reset), capturedAt: isoOrNull(cap) };
}
const pair = (p, now) => ({ fiveHour: windowOf(p?.fiveHour, now), week: windowOf(p?.week, now) });
const project = (raw, origin, now = Date.now()) => ({ codex: pair(raw?.codex, now), claude: pair(raw?.claude, now), origin });

function create(ctx) {
  const { config, upstream, clock = Date.now } = ctx;
  const reader = createLimitsReader({ sessionsDir: config.codexSessionsDir, claudeFile: config.claudeLimitsFile, clock });
  return {
    name: "limits", def: "limits", needs: "optional", heavy: false, ttlMs: config.ttlSeconds.limits * 1000,
    async collect() {
      // Primárně hotový výsledek AI MONITORU (nulová cena); jinak vlastní čtečka se shodnou metodikou.
      if (ctx.manager.monitor.reachable !== false) {
        try { const raw = await upstream.get("limits"); return { data: project(raw, "monitor", clock()), asOf: clock() }; } catch { /* záloha níže */ }
      }
      return { data: project(reader(), "fallback", clock()), asOf: clock() };
    },
  };
}
module.exports = { create, project, windowOf };
