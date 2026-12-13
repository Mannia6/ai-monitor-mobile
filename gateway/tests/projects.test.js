"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { build, createResolver, counted } = require("../src/collectors/projects");
const { validate } = require("../src/validate");
const { SNAPSHOT_SCHEMA } = require("../src/server");
const { make, CANARY } = require("./helpers/fixtures");

const SALT = "ab".repeat(32);
const payload = () => make().sessions;
const meta = (extra = {}) => ({ schema: 1, importedAt: "2026-12-12T00:00:00Z", origin: { kind: "manual" }, revision: 1, projects: [{ id: "123e4567-e89b-12d3-a456-426614174000", name: "Jablíčka", directories: ["/work/Jablicka"], status: "development", favorite: true, hidden: false }], unmapped: [], ...extra });

test("O1: nezařazený adresář = skutečný název složky; úplná cesta se nepřenese", () => {
  const r = build({ sessionsPayload: payload(), meta: null, salt: SALT, projectNames: "basename" });
  assert.deepEqual(r.items.map((i) => i.name).sort(), ["CANARY_SECRET_PROJECT", "Jablicka"]);
  assert.ok(!JSON.stringify(r.items).includes("/home/") && !JSON.stringify(r.items).includes("/work/"));
  assert.ok(r.items.every((i) => /^dir:[0-9a-f]{16}$/.test(i.id)));
});
test("O1: vlastní pojmenování přebije název složky; anonymní režim posílá jen „Nezařazený adresář #n“", () => {
  const m = meta({ projects: [], unmapped: [{ directory: "/work/Jablicka", name: "Deset jablíček", favorite: true }] });
  const r = build({ sessionsPayload: payload(), meta: m, salt: SALT, projectNames: "basename" });
  assert.equal(r.items.find((i) => i.name === "Deset jablíček").favorite, true);
  const anon = build({ sessionsPayload: payload(), meta: null, salt: SALT, projectNames: "anonymous" });
  assert.ok(anon.items.every((i) => /^Nezařazený adresář #\d+$/.test(i.name)));
  const mixed = build({ sessionsPayload: payload(), meta: m, salt: SALT, projectNames: "anonymous" });
  assert.ok(mixed.items.every((i) => /^Nezařazený adresář #\d+$/.test(i.name)), "anonymní režim neposílá ani vlastní názvy");
});
test("importovaný projekt: stav, oblíbené, mapped=true, název z importu; adresář se neobjeví zvlášť", () => {
  const r = build({ sessionsPayload: payload(), meta: meta(), salt: SALT, projectNames: "basename" });
  const p = r.items.find((i) => i.id === "123e4567-e89b-12d3-a456-426614174000");
  assert.equal(p.name, "Jablíčka"); assert.equal(p.status, "development"); assert.equal(p.favorite, true); assert.equal(p.mapped, true); assert.equal(p.sessions, 1);
  assert.equal(r.items.filter((i) => i.sessions > 0 && i.name === "Jablicka").length, 0);
});
test("hidden projekty/adresáře se nepřenášejí; prázdný importovaný projekt zůstává", () => {
  const m = meta({ projects: [{ ...meta().projects[0], hidden: true }], unmapped: [{ directory: CANARY.path, hidden: true }] });
  const r = build({ sessionsPayload: payload(), meta: m, salt: SALT, projectNames: "basename" });
  assert.equal(r.items.length, 0);
  const e = build({ sessionsPayload: { groups: {} }, meta: meta(), salt: SALT });
  assert.equal(e.items.length, 1); assert.equal(e.items[0].sessions, 0);
});
test("počty relací: hlavní × podřízené, každá relace jen jednou; tokeny podle pravidla zdroje", () => {
  const p = payload(); p.groups[CANARY.path].push(structuredClone(p.groups[CANARY.path][0])); // duplicita
  const r = build({ sessionsPayload: p, meta: null, salt: SALT });
  const it = r.items.find((i) => i.name === "CANARY_SECRET_PROJECT");
  assert.equal(it.sessions, 2); assert.equal(it.subagents, 1);
  const u = { input: 1000, output: 100, total: 1100, cacheReadInput: 4000, cacheCreationInput: 1000 };
  assert.equal(counted(u, "claude"), 6100); assert.equal(counted(u, "codex"), 1100); assert.equal(counted(null, "claude"), null);
  assert.equal(it.tokens.claude, 2 * 6100, "Claude: total + cacheRead + cacheCreation, vč. podřízené relace (jako UI)"); assert.equal(it.tokens.codex, 1100); assert.equal(it.tokens.total, 13300);
});
test("řazení podle poslední aktivity, limit 60 + truncated", () => {
  const groups = {}; for (let i = 0; i < 70; i += 1) groups[`/p/p${i}`] = [{ sessionId: `s${i}`, sourceType: "claude", startedAt: new Date(1e12 + i).toISOString(), latest: new Date(1e12 + i * 1000).toISOString(), aggregateToken: null }];
  const r = build({ sessionsPayload: { groups }, meta: null, salt: SALT });
  assert.equal(r.items.length, 60); assert.equal(r.total, 70); assert.equal(r.truncated, true); assert.equal(r.items[0].name, "p69");
  assert.ok(r.items.every((i) => i.tokens.total === null), "bez údajů o tokenech → null, ne 0");
});
test("neplatné skupiny (ne-absolutní cesta, špatný typ) se přeskočí; výstup splňuje schéma", () => {
  const r = build({ sessionsPayload: { groups: { unknown: [{ sessionId: "z" }], "": [], "/ok": "nesmysl", "未分类": [] } }, meta: null, salt: SALT });
  assert.equal(r.items.length, 0);
  const data = { items: build({ sessionsPayload: payload(), meta: meta(), salt: SALT }).items, total: 3, truncated: false, metaImportedAt: null };
  assert.deepEqual(validate(SNAPSHOT_SCHEMA, "#/$defs/projects", data), []);
});
test("resolver: přesná shoda, nejdelší předpona, jinak HMAC; stabilní pro stejnou sůl, jiná sůl → jiné ID", () => {
  const res = createResolver({ meta: meta(), salt: SALT });
  assert.equal(res("/work/Jablicka"), "123e4567-e89b-12d3-a456-426614174000"); assert.equal(res("/work/Jablicka/sub/dir"), "123e4567-e89b-12d3-a456-426614174000");
  assert.notEqual(res("/work/JablickaX"), "123e4567-e89b-12d3-a456-426614174000");
  assert.equal(res("/jine"), createResolver({ meta: null, salt: SALT })("/jine")); assert.notEqual(res("/jine"), createResolver({ meta: null, salt: "cd".repeat(32) })("/jine"));
  assert.equal(res(null), null); assert.equal(res("relativni"), null);
});

test("metadata zapsaná importem se projeví v odpovědi brány (celá cesta od souboru po snapshot)", async () => {
  const fsx = require("node:fs"), os = require("node:os"), path = require("node:path");
  const { startStack } = require("./helpers/app");
  const { make } = require("./helpers/fixtures");
  const { importProjects, loadMeta } = require("../src/projects-meta");
  const { META_SCHEMA } = require("../src/server");
  const fixtures = make();
  const cwd = Object.keys(fixtures.sessions.groups).find((d) => d.startsWith("/"));
  const data = fsx.mkdtempSync(path.join(os.tmpdir(), "amm-meta-"));
  importProjects({ dataDir: data, schema: META_SCHEMA, apply: true, text: JSON.stringify({ app: "ai-monitor", settings: { "ai-monitor.projects": JSON.stringify({ [`dir:${cwd}`]: { status: "development", favorite: true } }) } }) });
  const s = await startStack({ fixtures, dir: data });
  try {
    await s.request("/v1/snapshot");
    const projects = (await s.request("/v1/snapshot")).json.sections.projects.data;
    assert.equal(projects.metaImportedAt, loadMeta(data, META_SCHEMA).importedAt);
    assert.deepEqual(projects.items.filter((i) => i.status).map((i) => [i.status, i.favorite]), [["development", true]]);
  } finally { await s.stop(); }
});
