"use strict";
const { finite } = require("../util");

function create({ config, upstream }) {
  return {
    name: "activity", def: "activity", needs: "monitor", heavy: false, ttlMs: config.ttlSeconds.activity * 1000,
    async collect() {
      const raw = await upstream.get("liveSpeed");
      const rate = (v) => (finite(v) && v >= 0 ? Math.round(v * 10) / 10 : null);
      const sources = Array.isArray(raw.sources) ? raw.sources : [];
      const bySource = ["codex", "claude"].map((key) => {
        const s = sources.find((x) => x?.sourceType === key) || {};
        return { source: key, generating: Math.max(0, Math.floor(Number(s.generating) || 0)), tools: Math.max(0, Math.floor(Number(s.tools) || 0)), tokPerSec: rate(s.estimated) };
      });
      return { data: { windowSeconds: finite(raw.windowMs) ? raw.windowMs / 1000 : 0, totalTokPerSec: rate(raw.estimated), bySource } };
    },
  };
}
module.exports = { create };
