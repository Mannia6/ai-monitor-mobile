"use strict";
// Metadata projektů (stav, oblíbené, mapování adresářů). Import z exportu existujícího prohlížeče
// (windows/browser-settings-export.js AI MONITORU) – jen z instance 127.0.0.1:8788 (rozhodnutí O7).
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { writeFileAtomic, readJsonFile, cleanText, ensureDir } = require("./util");
const { validate } = require("./validate");

const ALLOWED_KEYS = new Set(["ai-dilna-projects-v1", "ai-monitor.projects", "ai-monitor.favorite-projects"]);
const STATUSES = ["idea", "planning", "development", "testing", "done", "paused", "archived"];
const UUID = /^[0-9a-fA-F-]{36}$/;
const REQUIRED_ORIGIN = "127.0.0.1:8788";
const MAX_INPUT = 1024 * 1024;
const MAX_PROJECTS = 200, MAX_DIRS = 50, MAX_UNMAPPED = 500, MAX_BACKUPS = 5;

const metaFile = (dataDir) => path.join(dataDir, "projects-meta.json");

function normDir(value) {
  if (typeof value !== "string" || value.length > 1024 || !value.startsWith("/") || value.includes("\0")) return null;
  if (value.split("/").includes("..")) return null;
  const clean = value.length > 1 ? value.replace(/\/+$/, "") : value;
  return /[\u0000-\u001f\u007f]/.test(clean) ? null : clean;
}
const normStatus = (v) => (STATUSES.includes(v) ? v : null);

function safeParse(value) {
  if (typeof value !== "string" || value.length > MAX_INPUT) return undefined;
  try { return JSON.parse(value); } catch { return undefined; }
}

// Převede obsah exportu na normalizovaná metadata. Nevrací názvy ani cesty v hlášení.
function parseExport(text, { now = Date.now() } = {}) {
  const report = { skippedKeys: 0, projects: 0, directories: 0, unmapped: 0, warnings: [], orphanSettings: 0 };
  if (typeof text !== "string" || text.length > MAX_INPUT) throw new Error("Soubor je příliš velký nebo prázdný (limit 1 MiB)");
  let backup;
  try { backup = JSON.parse(text); } catch { throw new Error("Soubor není platný JSON"); }
  if (!backup || typeof backup !== "object" || Array.isArray(backup) || backup.app !== "ai-monitor" || !backup.settings || typeof backup.settings !== "object" || Array.isArray(backup.settings)) {
    throw new Error("Toto není záloha nastavení AI MONITORU (očekává se {app:\"ai-monitor\", settings:{…}})");
  }
  const settings = Object.create(null);
  for (const [key, value] of Object.entries(backup.settings)) { if (ALLOWED_KEYS.has(key) && typeof value === "string") settings[key] = value; else report.skippedKeys += 1; }

  const rawProjects = safeParse(settings["ai-dilna-projects-v1"]);
  const rawState = safeParse(settings["ai-monitor.projects"]);
  const rawFavorites = safeParse(settings["ai-monitor.favorite-projects"]);
  // Stejně jako desktop: starší seznam oblíbených platí, jen dokud neexistuje nový klíč „ai-monitor.projects“.
  const legacy = Object.fromEntries((Array.isArray(rawFavorites) ? rawFavorites : []).filter((x) => typeof x === "string")
    .map((id) => [/^(project|dir):/.test(id) ? id : `project:${id}`, { favorite: true }]));
  const source = "ai-monitor.projects" in settings ? rawState : legacy;
  const state = source && typeof source === "object" && !Array.isArray(source) ? source : {};

  const seenDirs = new Set();
  const projects = [];
  const knownIds = new Set();
  for (const item of Array.isArray(rawProjects) ? rawProjects.slice(0, MAX_PROJECTS) : []) {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !UUID.test(item.id) || typeof item.name !== "string" || !Array.isArray(item.directories)) { report.warnings.push("přeskočen neplatný projekt"); continue; }
    const name = cleanText(item.name, 120);
    if (!name) { report.warnings.push("přeskočen projekt bez názvu"); continue; }
    const directories = [];
    for (const dir of item.directories.slice(0, MAX_DIRS)) {
      const ok = normDir(dir);
      if (!ok) { report.warnings.push("přeskočen neplatný adresář"); continue; }
      if (seenDirs.has(ok)) { report.warnings.push("adresář patří již dřívějšímu projektu (první vyhrává)"); continue; }
      seenDirs.add(ok); directories.push(ok);
    }
    const setting = state[`project:${item.id}`] || {};
    knownIds.add(item.id);
    projects.push({ id: item.id, name, directories, status: normStatus(setting.status), favorite: setting.favorite === true, hidden: false });
  }
  const unmapped = [];
  for (const [key, setting] of Object.entries(state)) {
    if (!setting || typeof setting !== "object") continue;
    if (key.startsWith("dir:")) {
      const directory = normDir(key.slice(4));
      if (!directory) { report.warnings.push("přeskočeno neplatné nastavení adresáře"); continue; }
      if (seenDirs.has(directory)) continue; // adresář je už v projektu
      if (unmapped.length >= MAX_UNMAPPED) break;
      unmapped.push({ directory, status: normStatus(setting.status), favorite: setting.favorite === true, hidden: false });
    } else if (key.startsWith("project:") && !knownIds.has(key.slice(8))) report.orphanSettings += 1;
  }
  if (!projects.length) {
    report.warnings.push(unmapped.length
      ? "v exportu nejsou vlastní projekty (desktop: Relace → Vlastní projekty); stavy a oblíbené adresářů se převezmou jako nezařazené"
      : "v exportu nejsou žádná metadata projektů; zkontrolujte, že export vznikl na http://127.0.0.1:8788");
  }
  report.projects = projects.length; report.directories = projects.reduce((s, p) => s + p.directories.length, 0); report.unmapped = unmapped.length;
  return { projects, unmapped, report };
}

function mergeInto(existing, incoming, mode) {
  if (mode === "replace" || !existing) return { projects: incoming.projects, unmapped: incoming.unmapped, kept: 0 };
  const byId = new Map(existing.projects.map((p) => [p.id, p]));
  const merged = incoming.projects.map((p) => ({ ...p, hidden: byId.get(p.id)?.hidden === true }));
  const incomingIds = new Set(incoming.projects.map((p) => p.id));
  const taken = new Set(merged.flatMap((p) => p.directories));
  let kept = 0;
  for (const old of existing.projects) if (!incomingIds.has(old.id)) { // v exportu chybí → ponechat beze změny
    kept += 1; merged.push({ ...old, directories: old.directories.filter((d) => !taken.has(d)) });
  }
  const oldUn = new Map((existing.unmapped || []).map((u) => [u.directory, u]));
  const unmapped = incoming.unmapped.map((u) => ({ ...u, ...(oldUn.get(u.directory)?.name ? { name: oldUn.get(u.directory).name } : {}), hidden: oldUn.get(u.directory)?.hidden === true }));
  const seen = new Set(unmapped.map((u) => u.directory));
  for (const old of existing.unmapped || []) if (!seen.has(old.directory) && !taken.has(old.directory) && (old.name || old.hidden)) unmapped.push(old); // vlastní názvy se neztratí
  return { projects: merged, unmapped, kept };
}

const comparable = (doc) => JSON.stringify({ p: doc.projects, u: doc.unmapped });

function importProjects({ dataDir, text, origin = REQUIRED_ORIGIN, apply = false, mode, schema, now = Date.now() }) {
  if (origin !== REQUIRED_ORIGIN) throw new Error(`Import je povolen jen z instance ${REQUIRED_ORIGIN} (rozhodnutí O7)`);
  const parsed = parseExport(text, { now });
  const existing = loadMeta(dataDir, schema);
  const effective = mode || (existing ? "merge" : "replace");
  const merged = mergeInto(existing, parsed, effective);
  const doc = {
    schema: 1, importedAt: new Date(now).toISOString(),
    origin: { kind: "ai-monitor-browser-export", exportFileSha256: crypto.createHash("sha256").update(text).digest("hex"), browserOrigin: origin },
    revision: (existing?.revision || 0) + 1,
    projects: merged.projects, unmapped: merged.unmapped,
  };
  const errors = validate(schema, null, doc);
  if (errors.length) throw new Error(`Výsledek neodpovídá schématu: ${errors[0]}`);
  const unchanged = existing && comparable(existing) === comparable(doc);
  const result = { mode: effective, applied: false, unchanged: Boolean(unchanged), report: { ...parsed.report, keptFromPrevious: merged.kept } };
  if (!apply || unchanged) return result;
  const file = metaFile(dataDir);
  ensureDir(dataDir);
  if (existing) {
    fs.copyFileSync(file, `${file}.bak-${new Date(now).toISOString().replace(/[:.]/g, "")}`);
    const backups = fs.readdirSync(dataDir).filter((n) => n.startsWith("projects-meta.json.bak-")).sort();
    for (const old of backups.slice(0, Math.max(0, backups.length - MAX_BACKUPS))) fs.unlinkSync(path.join(dataDir, old));
  }
  writeFileAtomic(file, `${JSON.stringify(doc, null, 2)}\n`);
  result.applied = true;
  return result;
}

// Vlastní pojmenování nezařazeného adresáře (O1).
function setUnmappedName({ dataDir, directory, name, schema, now = Date.now() }) {
  const dir = normDir(directory);
  if (!dir) throw new Error("Neplatný adresář");
  const clean = cleanText(name, 120);
  const existing = loadMeta(dataDir, schema) || { schema: 1, importedAt: new Date(now).toISOString(), origin: { kind: "manual" }, revision: 0, projects: [], unmapped: [] };
  const unmapped = existing.unmapped.filter((u) => u.directory !== dir);
  const previous = existing.unmapped.find((u) => u.directory === dir) || { directory: dir };
  const next = { ...previous, ...(clean ? { name: clean } : {}) };
  if (!clean) delete next.name;
  unmapped.push(next);
  const doc = { ...existing, revision: existing.revision + 1, unmapped };
  const errors = validate(schema, null, doc);
  if (errors.length) throw new Error(`Neplatná data: ${errors[0]}`);
  writeFileAtomic(metaFile(dataDir), `${JSON.stringify(doc, null, 2)}\n`);
  return { revision: doc.revision, named: Boolean(clean) };
}

// Verze souboru pro zneplatnění mezipaměti; atomická výměna mění i inode. null = soubor neexistuje, jiná chyba se vyhodí.
function metaStamp(dataDir) {
  try { const s = fs.statSync(metaFile(dataDir)); return `${s.ino}:${s.mtimeMs}:${s.size}`; }
  catch (err) { if (err.code === "ENOENT") return null; throw err; }
}

function loadMeta(dataDir, schema) {
  const doc = readJsonFile(metaFile(dataDir), 2 * 1024 * 1024);
  if (!doc || validate(schema, null, doc).length) return null; // poškozený/neplatný soubor se ignoruje
  return doc;
}

module.exports = { importProjects, parseExport, loadMeta, metaStamp, setUnmappedName, metaFile, normDir, REQUIRED_ORIGIN };
