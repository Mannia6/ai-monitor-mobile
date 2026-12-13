"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const mine = require("../src/work-time");
const { compute } = require("../src/collectors/work");

const UI = path.join(process.env.AI_MONITOR_DIR || path.join(__dirname, "..", "..", "..", "desktop"), "src", "lib", "work-report.js");

// deterministická náhoda
let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
function sessions(n, base) {
  return Array.from({ length: n }, (_, i) => {
    let t = base - Math.floor(rnd() * 20 * 86400e3); const segs = [];
    for (let k = 0; k < 2 + Math.floor(rnd() * 12); k += 1) { const from = t; const to = from + Math.floor(rnd() * 20 * 60e3); segs.push([from, to, Math.floor(rnd() * 5000), rnd() < 0.3 ? 1 : 0]); t = to + Math.floor(rnd() * 40 * 60e3); }
    return { sessionId: `s${i}`, source: rnd() < 0.5 ? "codex" : "claude", cwd: `/p/${i % 3}`, isSubagent: false, segments: segs };
  });
}

test("golden: buildWorkReport je shodný s originálním modulem UI (src/lib/work-report.js) na 200 náhodných relacích", { skip: !fs.existsSync(UI) && "originál není k dispozici" }, async () => {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "amm-wt-")), "work-report.mjs");
  fs.copyFileSync(UI, tmp); // jen čtení originálu; import z dočasné kopie (.mjs)
  const original = await import(pathToFileURL(tmp).href);
  const base = Date.parse("2026-12-12T20:00:00Z"); const data = sessions(200, base);
  for (const idle of [1, 5, 10, 30]) {
    const args = { from: "2026-11-25", to: "2026-12-12", idleMinutes: idle, projectOf: (cwd) => ({ id: cwd, name: cwd }) };
    const a = original.buildWorkReport(data, args), b = mine.buildWorkReport(data, args);
    assert.deepEqual(JSON.parse(JSON.stringify(b)), JSON.parse(JSON.stringify(a)), `idle ${idle}`);
  }
  for (const preset of ["today", "yesterday", "week", "month"]) assert.deepEqual(mine.periodRange(preset, "2026-12-12", null, base), original.periodRange(preset, "2026-12-12", null, base));
  fs.rmSync(path.dirname(tmp), { recursive: true });
});

test("compute(): součty dnes/týden = unie intervalů; souběžné relace se nesčítají; bez ID a cest", () => {
  const now = Date.parse("2026-12-12T10:00:00Z"); // sobota (týden po–ne: 7.–13. 12.)
  const m = 60e3;
  const data = [
    { source: "claude", isSubagent: false, cwd: "", sessionId: "", segments: [[now - 60 * m, now - 30 * m, 10, 1]] },
    { source: "codex", isSubagent: false, cwd: "", sessionId: "", segments: [[now - 50 * m, now - 20 * m, 10, 1]] },
  ];
  const r = compute(data, { now, idleMinutes: 10 });
  assert.equal(r.today.ms, 40 * m, "unie 60–20 min před"); assert.equal(r.today.byAgent.claude, 30 * m); assert.equal(r.today.byAgent.codex, 30 * m);
  assert.equal(r.week.ms, r.today.ms); assert.equal(r.days.length, 14); assert.equal(r.days.at(-1).date, "2026-12-12"); assert.equal(r.days.at(-1).ms, 40 * m);
  assert.ok(!JSON.stringify(r).includes("/p/"));
});

test("compute(): práce přes půlnoc (Europe/Prague) se rozdělí mezi dny", () => {
  const now = Date.parse("2026-12-12T09:00:00Z"); const m = 60e3;
  const midnight = Date.parse("2026-12-11T23:00:00Z"); // 00:00 CET 12. 12.
  const r = compute([{ source: "claude", isSubagent: false, cwd: "", sessionId: "", segments: [[midnight - 20 * m, midnight + 20 * m, 0, 1]] }], { now, idleMinutes: 10 });
  assert.equal(r.days.at(-2).ms, 20 * m); assert.equal(r.days.at(-1).ms, 20 * m);
});
