"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createLimitsReader, listJsonl } = require("../src/limits-reader");

const ORIGINAL = path.join(process.env.AI_MONITOR_DIR || path.join(__dirname, "..", "..", "..", "desktop"), "server", "limits.js");
const NOW = Date.parse("2026-12-12T12:00:00Z");
const rec = (offsetMs, used5, reset5, usedW, resetW, id = "codex") => JSON.stringify({ timestamp: new Date(NOW - offsetMs).toISOString(), payload: { rate_limits: { limit_id: id, primary: { window_minutes: 300, used_percent: used5, resets_at: reset5 }, secondary: { window_minutes: 10080, used_percent: usedW, resets_at: resetW } } } });

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amm-lim-"));
  const day = path.join(dir, "codex", "2026", "12", "12"); fs.mkdirSync(day, { recursive: true });
  const r5 = Math.floor(NOW / 1000) + 7000, rw = Math.floor(NOW / 1000) + 300000;
  const w = (name, lines, ageMs = 1000) => { const f = path.join(day, name); fs.writeFileSync(f, `${lines.join("\n")}\n`); const t = new Date(NOW - ageMs); fs.utimesSync(f, t, t); return f; };
  w("a.jsonl", [rec(5000, 40, r5, 20, rw), "nesmysl{", rec(4000, 60, r5 + 100, 25, rw + 100)], 4000);          // stejné okno (±600 s): bere se nejvyšší využití
  w("b.jsonl", [rec(3000, 10, r5 + 5000, 22, rw), rec(2500, 5, r5 + 5000, 22, rw, "premium")], 2500);          // jiné limit_id se ignoruje; nové okno 5 h
  w("c.jsonl", [rec(1000, 15, r5 + 5000, 26, rw)], 1000);                                                      // nejnovější záznam
  w("old.jsonl", [rec(40 * 86400e3, 99, r5 - 999999, 99, rw - 999999)], 40 * 86400e3);                         // starší než 8 dní
  fs.writeFileSync(path.join(day, "x.jsonl.zst"), "zstd");
  fs.writeFileSync(path.join(dir, "claude.json"), JSON.stringify({ five_hour: { used_percentage: 31, resets_at: r5, captured_at: Math.floor(NOW / 1000) - 3 }, seven_day: { used_percentage: 32, resets_at: rw, captured_at: Math.floor(NOW / 1000) - 3 } }));
  return { dir, sessions: path.join(dir, "codex"), claude: path.join(dir, "claude.json") };
}

test("čtečka: metodika (nejnovější okno, max využití ve stejném okně, jiné limit_id a staré soubory ignorovány)", () => {
  const f = fixture();
  const out = createLimitsReader({ sessionsDir: f.sessions, claudeFile: f.claude, clock: () => NOW })();
  assert.equal(out.codex.fiveHour.usedPercent, 15); assert.equal(out.codex.week.usedPercent, 26);
  assert.equal(out.claude.fiveHour.usedPercent, 31); assert.equal(out.claude.week.usedPercent, 32);
  fs.rmSync(f.dir, { recursive: true });
});

test("čtečka: nic nezaznamenáno → null; poškozený/obří/symlink Claude soubor → null", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amm-lim-"));
  fs.mkdirSync(path.join(dir, "c")); fs.writeFileSync(path.join(dir, "big.json"), "x".repeat(5000)); fs.symlinkSync(path.join(dir, "big.json"), path.join(dir, "link.json"));
  for (const claudeFile of [path.join(dir, "nic.json"), path.join(dir, "big.json"), path.join(dir, "link.json")]) {
    const o = createLimitsReader({ sessionsDir: path.join(dir, "c"), claudeFile, clock: () => NOW })();
    assert.deepEqual(o.codex, { fiveHour: null, week: null }); assert.deepEqual(o.claude, { fiveHour: null, week: null });
  }
  fs.rmSync(dir, { recursive: true });
});

test("T-C7: shoda s originálním modulem AI MONITORU (server/limits.js) na stejných datech", { skip: !fs.existsSync(ORIGINAL) && "originální modul není k dispozici" }, () => {
  const { createLimitsReader: original } = require(ORIGINAL);
  const f = fixture();
  const records = () => listJsonl(f.sessions).map((r) => ({ ...r, sourceType: "codex", format: "jsonl" }));
  const mine = createLimitsReader({ sessionsDir: f.sessions, claudeFile: f.claude, clock: () => NOW })();
  const theirs = original({ listFiles: records, claudeFile: f.claude, clock: () => NOW })();
  assert.deepEqual(mine, theirs);
  fs.rmSync(f.dir, { recursive: true });
});

test("čtečka cachuje podle podpisu souboru (druhé čtení nečte disk)", () => {
  const f = fixture(); let reads = 0;
  const realOpen = fs.openSync; fs.openSync = (...a) => { if (String(a[0]).endsWith(".jsonl")) reads += 1; return realOpen(...a); };
  try {
    const read = createLimitsReader({ sessionsDir: f.sessions, claudeFile: f.claude, clock: () => NOW });
    read(); const first = reads; read(); assert.ok(first >= 3); assert.equal(reads, first, "bez změny souborů se nic nečte");
  } finally { fs.openSync = realOpen; fs.rmSync(f.dir, { recursive: true }); }
});
