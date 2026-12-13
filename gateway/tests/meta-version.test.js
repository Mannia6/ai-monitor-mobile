"use strict";
// Cílené zneplatnění mezipaměti projektů po změně projects-meta.json.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { startStack } = require("./helpers/app");
const { make } = require("./helpers/fixtures");
const { importProjects, metaFile } = require("../src/projects-meta");
const { META_SCHEMA } = require("../src/server");

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Brána s posuvnými hodinami a živým SSE bez změn zdrojů – tedy přesně stav, kdy se sekce jinak nepřepočítává.
async function stack() {
  let now = Date.parse("2026-12-12T10:00:00Z");
  const fixtures = make(now);
  const cwd = Object.keys(fixtures.sessions.groups).find((d) => d.startsWith("/"));
  const s = await startStack({ fixtures, clock: () => now });
  const projects = async () => (await s.request("/v1/snapshot?sections=projects")).json.sections.projects;
  const settle = async () => { for (let i = 0; i < 100 && s.app.manager.entries.get("projects").inflight; i += 1) await pause(20); };
  const step = async (ms = 61_000) => { now += ms; s.fake.emitHeartbeat(); await pause(100); await projects(); await settle(); return projects(); };
  const write = (status) => importProjects({ dataDir: s.dir, schema: META_SCHEMA, apply: true, mode: "replace", now,
    text: JSON.stringify({ app: "ai-monitor", settings: { "ai-monitor.projects": JSON.stringify({ [`dir:${cwd}`]: { status } }) } }) });
  const statuses = (section) => section.data.items.filter((i) => i.status).map((i) => i.status);
  await projects(); await settle(); await step(1000);
  return { s, step, write, statuses, projects, settle, calls: () => s.fake.calls.sessions, advance: (ms) => { now += ms; s.fake.emitHeartbeat(); } };
}

test("změna a atomická výměna metadat vyvolá jeden přepočet; beze změny žádný", async () => {
  const t = await stack();
  try {
    const start = t.calls();
    for (let i = 0; i < 3; i += 1) await t.step();
    assert.equal(t.calls(), start, "nezměněný (neexistující) soubor nevyvolá přepočet");
    t.write("development");
    assert.deepEqual(t.statuses(await t.step()), ["development"]);
    assert.equal(t.calls(), start + 1);
    for (let i = 0; i < 3; i += 1) await t.step();
    assert.equal(t.calls(), start + 1, "nezměněný soubor nevyvolá přepočet");
    t.write("testing");
    assert.deepEqual(t.statuses(await t.step()), ["testing"]);
    assert.equal(t.calls(), start + 2);
  } finally { await t.s.stop(); }
});

test("stat se provede nejvýše jednou za 60 s, i když se odložený přepočet zkouší po 5 s", async () => {
  const t = await stack();
  const real = fs.statSync; let stats = 0;
  try {
    t.write("development");
    t.s.fake.state.diagnostics = { queued: 2, active: { id: 1 }, combinedRss: 1, budget: 100, codexStateMetadata: "enabled" };
    await t.step();
    const deferred = t.s.app.manager.stats.deferred;
    fs.statSync = (file, ...rest) => { if (String(file) === metaFile(t.s.dir)) stats += 1; return real(file, ...rest); };
    for (let i = 0; i < 24; i += 1) { t.advance(5000); await pause(20); await t.projects(); await t.settle(); }
    assert.ok(t.s.app.manager.stats.deferred - deferred >= 3, "přepočet se během dvou minut zkoušel opakovaně");
    assert.ok(stats >= 1 && stats <= 2, `stat ${stats}× za 120 s`);
  } finally { fs.statSync = real; await t.s.stop(); }
});

test("odstranění souboru se pozná a stavy zmizí", async () => {
  const t = await stack();
  try {
    t.write("development");
    assert.deepEqual(t.statuses(await t.step()), ["development"]);
    fs.unlinkSync(metaFile(t.s.dir));
    const after = await t.step();
    assert.deepEqual(t.statuses(after), []);
    assert.equal(after.data.metaImportedAt, null);
    assert.equal(after.status, "ok");
  } finally { await t.s.stop(); }
});

test("vytížený Monitor změnu neztratí: přepočet se odloží a po uvolnění proběhne", async () => {
  const t = await stack();
  try {
    const start = t.calls();
    t.write("development");
    t.s.fake.state.diagnostics = { queued: 2, active: { id: 1 }, combinedRss: 1, budget: 100, codexStateMetadata: "enabled" };
    for (let i = 0; i < 3; i += 1) assert.deepEqual(t.statuses(await t.step()), []);
    assert.equal(t.calls(), start, "zaneprázdněný Monitor se nezatěžuje");
    t.s.fake.state.diagnostics = null;
    assert.deepEqual(t.statuses(await t.step()), ["development"]);
    assert.equal(t.calls(), start + 1);
  } finally { await t.s.stop(); }
});

test("neúspěšný přepočet a nečitelný soubor ponechají poslední data a zkusí se znovu", async () => {
  const t = await stack();
  try {
    t.write("development");
    await t.step();
    t.write("testing");
    t.s.fake.state.failing.add("sessions");
    let section = await t.step();
    assert.deepEqual([t.statuses(section), section.status], [["development"], "stale"]);
    t.s.fake.state.failing.clear();
    assert.deepEqual(t.statuses(await t.step()), ["testing"], "verze se neuložila při chybě");

    const good = fs.readFileSync(metaFile(t.s.dir));
    fs.writeFileSync(metaFile(t.s.dir), "{ poškozeno");
    section = await t.step();
    assert.deepEqual([t.statuses(section), section.status, section.reason], [["testing"], "stale", "collector_error"]);
    fs.writeFileSync(metaFile(t.s.dir), good);
    section = await t.step();
    assert.deepEqual([t.statuses(section), section.status], [["testing"], "ok"]);
  } finally { await t.s.stop(); }
});

test("souběžné požadavky po změně vyvolají jediný přepočet", async () => {
  const t = await stack();
  try {
    const start = t.calls();
    t.write("development");
    t.advance(61_000); await pause(100);
    await Promise.all(Array.from({ length: 8 }, () => t.projects()));
    await t.settle();
    assert.equal(t.calls(), start + 1);
    assert.deepEqual(t.statuses(await t.projects()), ["development"]);
  } finally { await t.s.stop(); }
});
