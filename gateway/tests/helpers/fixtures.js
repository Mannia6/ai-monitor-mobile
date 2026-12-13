"use strict";
// Syntetické odpovědi AI MONITORU. Zakázaná pole obsahují „kanárky“ – nesmí se objevit v odpovědi brány.
const CANARY = { prompt: "CANARY_PROMPT_7f3a", message: "CANARY_MESSAGE_91bc", path: "/home/CANARY_USER/CANARY_SECRET_PROJECT", title: "CANARY_TITLE_55de", file: "CANARY_FILE_a1b2.js", model: "CANARY_MODEL_x9", session: "CANARY-SESSION-0001" };
const iso = (ms) => new Date(ms).toISOString();

function make(now = Date.parse("2026-12-12T10:00:00Z")) {
  const tok = (n) => ({ input: n, output: n / 10, total: n * 1.1, cachedInput: n * 5, cacheReadInput: n * 4, cacheCreationInput: n, reasoningOutput: 5 });
  const session = (id, cwd, source, minsAgo, extra = {}) => ({
    sessionId: id, parentSessionId: "", isSubagent: false, agentId: "", sourceType: source, sessionTitle: CANARY.title, displayTitle: CANARY.title, fallbackTitle: CANARY.title, cwd,
    startedAt: iso(now - (minsAgo + 60) * 60000), latest: iso(now - minsAgo * 60000), aggregateToken: tok(1000), estimatedUsd: 0, knownTokenTotal: 0,
    prompt: 3, agent: 4, firstUserMessage: CANARY.prompt, latestUserMessage: CANARY.prompt, latestAgentMessage: CANARY.message, currentTopic: CANARY.message,
    editedFiles: [CANARY.file], sourceFiles: [`${CANARY.path}/x.jsonl`], models: [CANARY.model], topTools: [{ name: "Bash", calls: 2 }], ...extra,
  });
  const win = (n) => ({ input: n, inputTotal: n * 10, output: n / 10, total: n * 11, cachedInput: n * 9, cacheReadInput: n * 8, cacheCreationInput: n, reasoningOutput: 7, effectiveTotal: n * 11, estimatedUsd: 0, knownTokenTotal: 0, platforms: [{ key: "claude", total: n * 6 }, { key: "codex", total: n * 5 }] });
  return {
    limits: { generatedAt: iso(now), codex: { fiveHour: { usedPercent: 97, resetsAt: iso(now + 3600e3), capturedAt: iso(now - 60e3) }, week: { usedPercent: 35, resetsAt: iso(now + 5 * 86400e3), capturedAt: iso(now - 60e3) } }, claude: { fiveHour: { usedPercent: 30, resetsAt: iso(now + 1800e3), capturedAt: iso(now - 30e3) }, week: null } },
    liveSpeed: { generatedAt: now, windowMs: 3000, measured: 0, estimated: 263.234, rates: {}, sources: [{ sourceType: "codex", generating: 0, tools: 1, estimated: 0 }, { sourceType: "claude", generating: 1, tools: 0, estimated: 263.234 }, { sourceType: "qwen", generating: 0, tools: 0, estimated: 0 }] },
    diagnostics: { queued: 0, active: null, combinedRss: 100e6, budget: 293e6, codexStateMetadata: "disabled", history: [{ operation: CANARY.prompt }], allowSourceMutations: false },
    obsLive: { summary: { tokens: { windows: { day: win(1000), week: win(5000) } }, usageStats: { today: { sessions: 3, prompts: 4, toolCalls: 12, events: 99, tokens: 11000, estimatedUsd: 0 } }, sessions: { groups: [{ displayTitle: CANARY.title, cwd: CANARY.path }] } } },
    obsTokens: { summary: { tokenRanges: { month: { startAt: iso(now - 30 * 86400e3), tokens: { ...win(20000), cost: { estimatedUsd: 0, knownTokenTotal: 0 } } } }, dataQuality: { costCoverage: 0, unknownModels: [CANARY.model, "m2"] }, charts: { daily: [{ time: iso(now - 86400e3), tokens: 500, label: "x" }, { time: iso(now), tokens: 700, label: "y" }] } } },
    usageHistory: { days: [{ day: "2026-12-12", outputTokS: 88.84 }] },
    workReport: { generatedAt: iso(now), sessions: [
      { sessionId: CANARY.session, source: "claude", cwd: CANARY.path, isSubagent: false, segments: [[now - 3600e3, now - 3000e3, 100, 1], [now - 2900e3, now - 2000e3, 200, 0]] },
      { sessionId: "other", source: "codex", cwd: CANARY.path, isSubagent: false, segments: [[now - 1800e3, now - 900e3, 50, 1]] } ] },
    sessions: { generatedAt: iso(now), total: 3, groups: {
      [CANARY.path]: [session("s1", CANARY.path, "claude", 2), session("s2", CANARY.path, "codex", 50), { ...session("s3", CANARY.path, "claude", 70), isSubagent: true, parentSessionId: "s1" }],
      "/work/Jablicka": [session("s4", "/work/Jablicka", "codex", 400)],
    } },
  };
}
module.exports = { make, CANARY };
