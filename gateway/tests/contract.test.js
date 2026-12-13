"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startStack } = require("./helpers/app");
const { make, CANARY } = require("./helpers/fixtures");
const { validate } = require("../src/validate");
const { SNAPSHOT_SCHEMA } = require("../src/server");

const FORBIDDEN = Object.values(CANARY);

test("T-C1: celá odpověď odpovídá schématu snapshot.v1 a obsahuje všech 7 sekcí", async () => {
  const s = await startStack();
  try {
    const r = await s.request("/v1/snapshot");
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json.sections), ["limits", "agents", "activity", "usage", "work", "projects", "system"]);
    assert.deepEqual(validate(SNAPSHOT_SCHEMA, null, r.json), []);
    assert.equal(r.headers["x-api-schema"], "1");
    assert.ok(!("access-control-allow-origin" in r.headers), "žádné CORS");
    assert.ok(r.text.length < 16 * 1024, "velikost < 16 KB");
  } finally { await s.stop(); }
});

test("T-C2/C3: kanárky z upstreamu (prompty, cesty, názvy, soubory, modely, ID relací) se v odpovědi nikdy neobjeví", async () => {
  const s = await startStack();
  try {
    await s.request("/v1/snapshot");
    const r = await s.request("/v1/snapshot");
    for (const canary of FORBIDDEN) assert.ok(!r.text.includes(canary), `únik: ${canary}`);
    assert.ok(!/\/home\/|\/mnt\/|\/work\//.test(r.text), "žádná absolutní cesta");
    // ani last-good.json (disk) nesmí obsahovat zakázané údaje
    s.app.manager.persistNow();
    const disk = fs.readFileSync(path.join(s.dir, "last-good.json"), "utf8");
    for (const canary of FORBIDDEN) assert.ok(!disk.includes(canary), `únik na disk: ${canary}`);
  } finally { await s.stop(); }
});

test("T-C2: nové neznámé pole v upstreamu se nepřenese (whitelist)", async () => {
  const f = make(); f.limits.surpriseField = "CANARY_NEW"; f.liveSpeed.sources[0].extra = "CANARY_NEW"; f.obsLive.summary.usageStats.today.secret = "CANARY_NEW";
  const s = await startStack({ fixtures: f });
  try { await s.request("/v1/snapshot"); const r = await s.request("/v1/snapshot"); assert.ok(!r.text.includes("CANARY_NEW")); } finally { await s.stop(); }
});

test("T-C4: USD bez úplného ocenění je null, nikdy 0", async () => {
  const s = await startStack();
  try {
    const r = await s.request("/v1/snapshot");
    const u = r.json.sections.usage.data;
    assert.equal(u.today.estimatedUsd, null); assert.equal(u.week.estimatedUsd, null); assert.equal(u.month.estimatedUsd, null);
    for (const p of r.json.sections.projects.data.items) assert.equal(p.estimatedUsd, null);
  } finally { await s.stop(); }
});

test("T-C4b: USD se ukáže, když je oceněno vše", async () => {
  const f = make(); const d = f.obsLive.summary.tokens.windows.day; d.knownTokenTotal = d.inputTotal + d.output; d.estimatedUsd = 12.3456;
  const s = await startStack({ fixtures: f });
  try { const r = await s.request("/v1/snapshot"); assert.equal(r.json.sections.usage.data.today.estimatedUsd, 12.35); } finally { await s.stop(); }
});

test("T-C5: limity mimo 0–100, NaN a nesmyslná data → okno null", async () => {
  const f = make(); f.limits.codex.fiveHour.usedPercent = 140; f.limits.codex.week.usedPercent = "NaN"; f.limits.claude.fiveHour.resetsAt = "není datum";
  const s = await startStack({ fixtures: f });
  try {
    const r = await s.request("/v1/snapshot"); const l = r.json.sections.limits.data;
    assert.equal(l.codex.fiveHour, null); assert.equal(l.codex.week, null); assert.equal(l.claude.fiveHour, null);
    assert.deepEqual(validate(SNAPSHOT_SCHEMA, null, r.json), []);
  } finally { await s.stop(); }
});

test("T-C6: nesmyslný čas pořízení (1970, 2999) → okno null, starší věrohodný údaj projde", async () => {
  const f = make(); const old = new Date(Date.parse(f.limits.codex.week.capturedAt) - 3 * 86400e3).toISOString();
  f.limits.codex.fiveHour.capturedAt = "1970-01-01T00:00:00Z"; f.limits.claude.fiveHour.capturedAt = "2999-01-01T00:00:00Z"; f.limits.codex.week.capturedAt = old;
  const s = await startStack({ fixtures: f });
  try {
    const r = await s.request("/v1/snapshot"); const l = r.json.sections.limits.data;
    assert.equal(l.codex.fiveHour, null); assert.equal(l.claude.fiveHour, null);
    assert.equal(Date.parse(l.codex.week.capturedAt), Date.parse(old));
    assert.deepEqual(validate(SNAPSHOT_SCHEMA, null, r.json), []);
  } finally { await s.stop(); }
});

test("sections= vybere sekce; neznámá/duplicitní/neznámý parametr → 400", async () => {
  const s = await startStack();
  try {
    const r = await s.request("/v1/snapshot?sections=limits,agents");
    assert.deepEqual(Object.keys(r.json.sections), ["limits", "agents"]);
    for (const bad of ["?sections=nic", "?sections=limits,limits", "?sections=", "?foo=1", "?sections=limits&x=2"]) assert.equal((await s.request(`/v1/snapshot${bad}`)).status, 400, bad);
  } finally { await s.stop(); }
});

test("ETag / If-None-Match → 304 bez těla", async () => {
  const s = await startStack();
  try {
    const a = await s.request("/v1/snapshot?sections=limits");
    const b = await s.request("/v1/snapshot?sections=limits", { headers: { "If-None-Match": a.headers.etag } });
    assert.equal(b.status, 304); assert.equal(b.text, "");
  } finally { await s.stop(); }
});

test("pracovní čas a projekty odpovídají fixture (součty bez ID/cest; vlastní název složky)", async () => {
  const s = await startStack({ overrides: { projectNames: "basename" } });
  try {
    const r = await s.request("/v1/snapshot");
    const names = r.json.sections.projects.data.items.map((p) => p.name).sort();
    assert.deepEqual(names, ["CANARY_SECRET_PROJECT", "Jablicka"].sort()); // jen název složky, ne cesta
    const jablicka = r.json.sections.projects.data.items.find((p) => p.name === "Jablicka");
    assert.equal(jablicka.sessions, 1); assert.equal(jablicka.mapped, false); assert.match(jablicka.id, /^dir:[0-9a-f]{16}$/);
  } finally { await s.stop(); }
});

test("schémata v gateway/ jsou shodná s dokumentací G1", () => {
  for (const f of ["snapshot.v1.schema.json", "projects-meta.v1.schema.json"]) {
    const a = fs.readFileSync(path.join(__dirname, "..", "schemas", f), "utf8");
    const docs = path.join(__dirname, "..", "..", "docs", "G1", "schemas", f);
    if (fs.existsSync(docs)) assert.equal(a, fs.readFileSync(docs, "utf8"), `${f} se liší od docs/G1/schemas`);
  }
});

test("příklad z dokumentace prochází schématem, nepovolené pole/výčet/rozsah ne", () => {
  const ex = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "docs", "G1", "schemas", "examples", "snapshot.example.json"), "utf8"));
  assert.deepEqual(validate(SNAPSHOT_SCHEMA, null, ex), []);
  const bad1 = structuredClone(ex); bad1.sections.projects.data.items[0].firstUserMessage = "x";
  const bad2 = structuredClone(ex); bad2.sections.agents.data.bySource.codex.state = "runing";
  const bad3 = structuredClone(ex); bad3.sections.limits.data.codex.fiveHour.usedPercent = 140;
  for (const b of [bad1, bad2, bad3]) assert.ok(validate(SNAPSHOT_SCHEMA, null, b).length > 0);
});
