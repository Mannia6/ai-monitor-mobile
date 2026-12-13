"use strict";
// Využití tokenů: jen hotové agregáty AI MONITORU (žádný přepočet historie).
const { count, countOrNull, finite, clampPct } = require("../util");
const { pragueDate, addDays } = require("../work-time");

const SUB_TTL_MS = 5 * 60_000; // měsíc, kvalita a denní řada se berou nejvýše jednou za 5 min

function breakdown(w) {
  const out = { counted: count(w?.effectiveTotal) };
  const set = (k, v) => { if (finite(v) && v >= 0) out[k] = Math.floor(v); };
  set("input", w?.input); set("cacheRead", w?.cacheReadInput); set("cacheCreation", w?.cacheCreationInput); set("output", w?.output); set("reasoning", w?.reasoningOutput);
  return out;
}
const bySource = (platforms) => {
  const out = {};
  for (const p of Array.isArray(platforms) ? platforms : []) if ((p?.key === "codex" || p?.key === "claude") && finite(p.total) && p.total >= 0) out[p.key] = Math.floor(p.total);
  return out;
};
// Odhad USD jen když jsou oceněny všechny tokeny (jako project-stats.js v AI MONITORU); jinak null.
function usd(w) {
  const billable = Number(w?.inputTotal) + Number(w?.output);
  return finite(billable) && billable > 0 && Number(w?.knownTokenTotal) >= billable && finite(w?.estimatedUsd) && w.estimatedUsd > 0 ? Math.round(w.estimatedUsd * 100) / 100 : null;
}

function create({ config, upstream, clock = Date.now }) {
  let sub = { at: 0, month: null, daily: null, quality: null };
  async function refreshSub() {
    const [tokens, history] = await Promise.all([
      upstream.get("obsTokens"),
      upstream.get("usageHistory", { from: addDays(pragueDate(clock()), -30), to: pragueDate(clock()) }).catch(() => null),
    ]);
    const s = tokens.summary || {};
    const rate = new Map((history?.days || []).filter((d) => finite(d?.outputTokS)).map((d) => [d.day, Math.round(d.outputTokS * 10) / 10]));
    const m = s.tokenRanges?.month;
    const monthTokens = m?.tokens || {};
    const cov = clampPct(Number(s.dataQuality?.costCoverage));
    sub = {
      at: clock(),
      month: { ...(m?.startAt ? { from: new Date(m.startAt).toISOString() } : {}), tokens: breakdown(monthTokens), bySource: bySource(monthTokens.platforms), estimatedUsd: usd({ ...monthTokens, ...(monthTokens.cost || {}) }) },
      daily: (Array.isArray(s.charts?.daily) ? s.charts.daily : []).slice(-31).map((d) => {
        const date = pragueDate(Date.parse(d.time));
        return { date, tokens: count(d.tokens), outputTokPerSec: rate.get(date) ?? null };
      }),
      quality: { costCoveragePercent: cov ?? 0, unknownModels: Array.isArray(s.dataQuality?.unknownModels) ? s.dataQuality.unknownModels.length : 0, partial: (cov ?? 0) < 100 },
    };
  }
  return {
    name: "usage", def: "usage", needs: "monitor", heavy: true, ttlMs: config.ttlSeconds.usage * 1000,
    async collect() {
      const live = (await upstream.get("obsLive")).summary || {};
      if (clock() - sub.at >= SUB_TTL_MS) { try { await refreshSub(); } catch (e) { if (!sub.month) throw e; } }
      const day = live.tokens?.windows?.day, week = live.tokens?.windows?.week, today = live.usageStats?.today || {};
      const data = {
        today: { tokens: { ...breakdown(day), counted: count(today.tokens ?? day?.effectiveTotal) }, bySource: bySource(day?.platforms), sessions: count(today.sessions), prompts: count(today.prompts), toolCalls: count(today.toolCalls), estimatedUsd: usd(day) },
        week: { tokens: breakdown(week), bySource: bySource(week?.platforms), estimatedUsd: usd(week) },
        daily: sub.daily || [],
        quality: sub.quality || { costCoveragePercent: 0, unknownModels: 0, partial: true },
      };
      if (sub.month) data.month = sub.month;
      return { data };
    },
  };
}
module.exports = { create, breakdown, usd };
