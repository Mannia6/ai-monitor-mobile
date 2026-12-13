"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { importProjects, parseExport, loadMeta, setUnmappedName, metaFile } = require("../src/projects-meta");
const { META_SCHEMA } = require("../src/server");

const U1 = "123e4567-e89b-12d3-a456-426614174000", U2 = "223e4567-e89b-12d3-a456-426614174001";
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "amm-imp-"));
const exportFile = (over = {}) => JSON.stringify({ app: "ai-monitor", settings: {
  "ai-dilna-projects-v1": JSON.stringify([{ id: U1, name: "Deset jablíček", directories: ["/home/u/jablicka", "/home/u/jablicka-assets"] }, { id: U2, name: "Druhý", directories: ["/home/u/jablicka", "/home/u/druhy"] }]),
  "ai-monitor.projects": JSON.stringify({ [`project:${U1}`]: { favorite: true, status: "development" }, [`project:${U2}`]: { status: "nesmysl" }, "dir:/home/u/volne": { favorite: true, status: "idea" }, "project:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa": { status: "done" } }),
  "ai-monitor.favorite-projects": JSON.stringify([U2]),
  "observer-theme-mode": "dark", "ai-monitor.session-layout": "{}", ...over } });
const imp = (d, text, o = {}) => importProjects({ dataDir: d, text, schema: META_SCHEMA, ...o });

test("T-I1: platný export (project:/dir: klíče, vnořený JSON, legacy favorites) → správné mapování; dry-run nic nezapíše", () => {
  const d = dir(); const r = imp(d, exportFile());
  assert.equal(r.applied, false); assert.ok(!fs.existsSync(metaFile(d)), "dry-run nic nezapsal");
  assert.equal(r.report.projects, 2); assert.equal(r.report.directories, 3); assert.equal(r.report.unmapped, 1); assert.equal(r.report.skippedKeys, 2); assert.equal(r.report.orphanSettings, 1);
  const p = parseExport(exportFile());
  const a = p.projects.find((x) => x.id === U1), b = p.projects.find((x) => x.id === U2);
  assert.equal(a.status, "development"); assert.equal(a.favorite, true); assert.deepEqual(b.directories, ["/home/u/druhy"], "duplicitní adresář: první vyhrává");
  assert.equal(b.status, null); assert.equal(b.favorite, false, "po přechodu na nový klíč se starší oblíbené ignorují (jako desktop)"); assert.deepEqual(p.unmapped, [{ directory: "/home/u/volne", status: "idea", favorite: true, hidden: false }]);
  fs.rmSync(d, { recursive: true });
});

test("jen starší oblíbené (bez ai-monitor.projects): převezmou se projekty i adresáře, neznámý projekt je sirotek", () => {
  const p = parseExport(exportFile({ "ai-monitor.projects": undefined, "ai-monitor.favorite-projects": JSON.stringify([`project:${U1}`, "dir:/home/u/volne", "project:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", 5]) }));
  assert.deepEqual(p.projects.map((x) => x.favorite), [true, false]);
  assert.deepEqual(p.unmapped, [{ directory: "/home/u/volne", status: null, favorite: true, hidden: false }]);
  assert.equal(p.report.orphanSettings, 1); assert.deepEqual(p.report.warnings.filter((w) => /vlastní projekty/.test(w)), []);
});

test("export bez vlastních projektů (skutečný tvar z 12. 12.): stavy adresářů se převezmou a hlášení to vysvětlí", () => {
  const text = exportFile({ "ai-dilna-projects-v1": undefined, "ai-monitor.favorite-projects": undefined, "ai-monitor.projects": JSON.stringify({ "dir:/home/u/a": { status: "development" }, "dir:/mnt/c/b": { status: "development" } }) });
  const d = dir(); const r = imp(d, text);
  assert.equal(r.report.projects, 0); assert.equal(r.report.unmapped, 2);
  assert.equal(r.report.warnings.length, 1); assert.match(r.report.warnings[0], /nezařazené/); assert.ok(!/\/home|\/mnt/.test(JSON.stringify(r)));
  const empty = parseExport(exportFile({ "ai-dilna-projects-v1": undefined, "ai-monitor.favorite-projects": undefined, "ai-monitor.projects": undefined }));
  assert.match(empty.report.warnings[0], /žádná metadata/);
  fs.rmSync(d, { recursive: true });
});

test("--apply zapíše soubor 0600 podle schématu; log/hlášení neobsahuje názvy ani cesty", () => {
  const d = dir(); const r = imp(d, exportFile(), { apply: true, now: Date.parse("2026-12-12T10:00:00Z") });
  assert.equal(r.applied, true); assert.equal(fs.statSync(metaFile(d)).mode & 0o777, 0o600);
  const doc = loadMeta(d, META_SCHEMA); assert.equal(doc.revision, 1); assert.equal(doc.origin.browserOrigin, "127.0.0.1:8788"); assert.match(doc.origin.exportFileSha256, /^[0-9a-f]{64}$/);
  const report = JSON.stringify(r); assert.ok(!/jablíček|jablicka|druhy|\/home/.test(report), "hlášení bez názvů a cest");
  assert.ok(!doc.projects.some((p) => "session-layout" in p)); assert.ok(!JSON.stringify(doc).includes("dark"), "nepovolené klíče se neimportují");
  fs.rmSync(d, { recursive: true });
});

test("T-I3: opakovaný import téhož souboru je idempotentní (revize neroste, žádný nový zápis)", () => {
  const d = dir(); imp(d, exportFile(), { apply: true });
  const before = fs.readFileSync(metaFile(d), "utf8");
  const again = imp(d, exportFile(), { apply: true });
  assert.equal(again.unchanged, true); assert.equal(again.applied, false); assert.equal(fs.readFileSync(metaFile(d), "utf8"), before);
  assert.deepEqual(fs.readdirSync(d).filter((n) => n.includes(".bak-") || n.endsWith(".tmp")), []);
  fs.rmSync(d, { recursive: true });
});

test("merge: zachová vlastní názvy a hidden, projekt chybějící v exportu ponechá; replace ho zahodí; záloha .bak (max 5)", () => {
  const d = dir(); imp(d, exportFile(), { apply: true });
  setUnmappedName({ dataDir: d, directory: "/home/u/volne", name: "Moje volné", schema: META_SCHEMA });
  const doc = JSON.parse(fs.readFileSync(metaFile(d), "utf8")); doc.projects[0].hidden = true; fs.writeFileSync(metaFile(d), JSON.stringify(doc));
  const smaller = exportFile({ "ai-dilna-projects-v1": JSON.stringify([{ id: U1, name: "Přejmenovaný", directories: ["/home/u/jablicka"] }]) });
  const m = imp(d, smaller, { apply: true, mode: "merge" });
  assert.equal(m.applied, true); assert.equal(m.report.keptFromPrevious, 1);
  const out = loadMeta(d, META_SCHEMA);
  assert.equal(out.projects.find((p) => p.id === U1).name, "Přejmenovaný"); assert.equal(out.projects.find((p) => p.id === U1).hidden, true);
  assert.ok(out.projects.some((p) => p.id === U2)); assert.equal(out.unmapped.find((u) => u.directory === "/home/u/volne").name, "Moje volné");
  imp(d, smaller, { apply: true, mode: "replace" }); assert.equal(loadMeta(d, META_SCHEMA).projects.length, 1);
  assert.ok(fs.readdirSync(d).some((n) => n.startsWith("projects-meta.json.bak-")));
  for (let i = 0; i < 8; i += 1) imp(d, exportFile({ "ai-monitor.favorite-projects": JSON.stringify([`x${i}`]) }), { apply: true, mode: "replace", now: Date.parse("2026-12-12T10:00:00Z") + i * 1000 });
  assert.ok(fs.readdirSync(d).filter((n) => n.includes(".bak-")).length <= 5);
  fs.rmSync(d, { recursive: true });
});

test("O7: import jen z instance 127.0.0.1:8788", () => {
  const d = dir();
  for (const origin of ["127.0.0.1:8787", "localhost:8788", "evil:8788", ""]) assert.throws(() => imp(d, exportFile(), { origin }), /8788/);
  assert.doesNotThrow(() => imp(d, exportFile(), { origin: "127.0.0.1:8788" })); fs.rmSync(d, { recursive: true });
});

test("T-I2: hostilní vstupy (špatná obálka, __proto__, hluboké zanoření, 10 MB, binární data, ../ v cestách, řídicí znaky v názvu) – bez pádu, bez průniku", () => {
  const d = dir();
  for (const bad of ["", "nejson", "[]", "{}", JSON.stringify({ app: "jiny", settings: {} }), JSON.stringify({ app: "ai-monitor", settings: [] }), "x".repeat(10 * 1024 * 1024), "\u0000\u0001binární"]) assert.throws(() => imp(d, bad), /Chyba|není|JSON|velký|AI MONITORU|záloha/i, String(bad).slice(0, 20));
  const proto = JSON.stringify({ app: "ai-monitor", settings: { "ai-monitor.projects": "{\"__proto__\":{\"polluted\":1},\"project:" + U1 + "\":{\"favorite\":true}}", "ai-dilna-projects-v1": JSON.stringify([{ id: U1, name: "x", directories: ["/a"] }]) } });
  imp(d, proto); assert.equal({}.polluted, undefined);
  const deep = JSON.stringify({ app: "ai-monitor", settings: { "ai-dilna-projects-v1": "[".repeat(100000) } });
  assert.doesNotThrow(() => imp(d, deep));
  const nasty = JSON.stringify({ app: "ai-monitor", settings: { "ai-dilna-projects-v1": JSON.stringify([{ id: U1, name: "N\u0007ázev\n‮", directories: ["/ok", "/a/../b", "relativni", "/s\0x", "/" + "x".repeat(2000), 5, null] }, { id: "ne-uuid", name: "x", directories: [] }, null, "x"]) } });
  const p = parseExport(nasty);
  assert.deepEqual(p.projects.map((x) => x.directories), [["/ok"]]); assert.ok(!/[\u0000-\u001f]/.test(p.projects[0].name)); assert.equal(p.projects.length, 1);
  fs.rmSync(d, { recursive: true });
});

test("T-I4: neplatný výsledek/přerušený zápis nepoškodí původní soubor; žádné .tmp", () => {
  const d = dir(); imp(d, exportFile(), { apply: true }); const before = fs.readFileSync(metaFile(d), "utf8");
  const brokenSchema = { ...META_SCHEMA, required: ["neexistujici"] };
  assert.throws(() => importProjects({ dataDir: d, text: exportFile({ "ai-monitor.favorite-projects": "[\"q\"]" }), schema: brokenSchema, apply: true }));
  assert.equal(fs.readFileSync(metaFile(d), "utf8"), before); assert.deepEqual(fs.readdirSync(d).filter((n) => n.endsWith(".tmp")), []);
  fs.writeFileSync(metaFile(d), "{ poškozeno"); assert.equal(loadMeta(d, META_SCHEMA), null, "poškozený soubor se ignoruje");
  fs.rmSync(d, { recursive: true });
});

test("CLI: symlink a příliš velký soubor se odmítnou; dry-run je výchozí", () => {
  const d = dir(); const real = path.join(d, "export.json"); fs.writeFileSync(real, exportFile()); fs.symlinkSync(real, path.join(d, "link.json")); fs.writeFileSync(path.join(d, "big.json"), "x".repeat(1024 * 1024 + 1));
  const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, "..", "bin", "amm.js"), "projects", "import", ...args], { env: { ...process.env, AMM_DATA_DIR: path.join(d, "data") }, encoding: "utf8" });
  assert.notEqual(run(path.join(d, "link.json")).status, 0); assert.notEqual(run(path.join(d, "big.json")).status, 0);
  const ok = run(real); assert.equal(ok.status, 0); assert.match(ok.stdout, /DRY-RUN/); assert.ok(!fs.existsSync(path.join(d, "data", "projects-meta.json")));
  assert.equal(run(real, "--apply").status, 0); assert.ok(fs.existsSync(path.join(d, "data", "projects-meta.json")));
  fs.rmSync(d, { recursive: true });
});

test("setUnmappedName: nastaví a zruší vlastní název; odmítne ne-absolutní cestu", () => {
  const d = dir();
  setUnmappedName({ dataDir: d, directory: "/work/x", name: "  Hezký  název ", schema: META_SCHEMA }); assert.equal(loadMeta(d, META_SCHEMA).unmapped[0].name, "Hezký název");
  setUnmappedName({ dataDir: d, directory: "/work/x", name: "", schema: META_SCHEMA }); assert.equal(loadMeta(d, META_SCHEMA).unmapped[0].name, undefined);
  assert.throws(() => setUnmappedName({ dataDir: d, directory: "relativni", name: "x", schema: META_SCHEMA })); fs.rmSync(d, { recursive: true });
});
