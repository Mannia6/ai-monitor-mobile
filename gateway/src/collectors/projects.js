"use strict";
// Projekty ze /api/sessions + importovaná metadata. Do mobilu jde jen: ID (HMAC), název (jen NÁZEV
// složky nebo vlastní název, nikdy úplná cesta), stav, oblíbené, agregáty.
const path = require("node:path");
const { loadMeta, metaStamp } = require("../projects-meta");
const { dirId } = require("../ids");
const { count, finite, cleanText, isoOrNull } = require("../util");

const MAX_ITEMS = 60;
const STAT_GAP_MS = 60_000;

// Totéž pravidlo jako AI MONITOR `tokenCountedTotal` / `hasTokenUsageData` (shared/observer-core.js).
function hasUsage(u) { return !!u && ["input", "output", "total", "cachedInput", "cacheReadInput", "cacheCreationInput", "reasoningOutput"].some((k) => u[k] != null && Number.isFinite(Number(u[k]))); }
function counted(u, source) {
  if (!hasUsage(u)) return null;
  const total = Number(u.total); let sum = Number.isFinite(total) ? total : 0;
  if (source === "claude") {
    const read = Number.isFinite(Number(u.cacheReadInput)) ? Number(u.cacheReadInput) : (Number.isFinite(Number(u.cachedInput)) ? Number(u.cachedInput) : 0);
    sum += read + (Number.isFinite(Number(u.cacheCreationInput)) ? Number(u.cacheCreationInput) : 0);
  }
  return sum;
}
const isDirectory = (cwd) => typeof cwd === "string" && cwd.startsWith("/");
const baseName = (cwd) => cleanText(path.posix.basename(cwd) || cwd, 120);

function lookup(meta) {
  const byDir = new Map();
  for (const p of meta?.projects || []) for (const d of p.directories) byDir.set(d, p);
  const unmapped = new Map((meta?.unmapped || []).map((u) => [u.directory, u]));
  return { byDir, unmapped };
}

// Mapování cwd → ID projektu (přesná shoda, pro procesy i nejdelší předpona).
function createResolver({ meta, salt }) {
  const { byDir } = lookup(meta);
  const dirs = [...byDir.keys()].sort((a, b) => b.length - a.length);
  return (cwd) => {
    if (!isDirectory(cwd)) return null;
    if (byDir.has(cwd)) return byDir.get(cwd).id;
    const hit = dirs.find((d) => cwd.startsWith(d.endsWith("/") ? d : `${d}/`));
    return hit ? byDir.get(hit).id : dirId(salt, cwd);
  };
}

// Cesta v názvu (i importovaném) se ven neposílá.
const looksLikePath = (name) => /[\\/]/.test(name);

function build({ sessionsPayload, meta, salt, projectNames }) {
  const { byDir, unmapped } = lookup(meta);
  const seen = new Set();
  const rows = new Map();   // id → agregát
  const latestBySourceCwd = new Map();
  let anonymous = 0;
  const groups = sessionsPayload?.groups && typeof sessionsPayload.groups === "object" ? sessionsPayload.groups : {};
  const row = (id, init) => { if (!rows.has(id)) rows.set(id, { id, ...init, firstMs: null, latestMs: null, sessions: 0, subagents: 0, tokens: { codex: null, claude: null }, usdOk: true, priced: 0 }); return rows.get(id); };
  for (const p of meta?.projects || []) if (!p.hidden) row(p.id, { name: p.name, status: p.status ?? null, favorite: p.favorite === true, mapped: true });
  for (const [cwd, list] of Object.entries(groups)) {
    if (!isDirectory(cwd) || !Array.isArray(list)) continue;
    const mapped = byDir.get(cwd);
    if (mapped?.hidden) continue;
    let target;
    if (mapped) target = rows.get(mapped.id);
    else {
      const u = unmapped.get(cwd);
      if (u?.hidden) continue;
      const id = dirId(salt, cwd);
      let name = u?.name;
      if (!name) { anonymous += 1; name = projectNames === "anonymous" ? `Nezařazený adresář #${anonymous}` : baseName(cwd); }
      target = row(id, { name, status: u?.status ?? null, favorite: u?.favorite === true, mapped: false });
    }
    if (!target) continue;
    for (const s of list) {
      if (!s || typeof s !== "object" || !s.sessionId || seen.has(s.sessionId)) continue; // každá relace jen jednou (jako UI)
      seen.add(s.sessionId);
      target[s.isSubagent ? "subagents" : "sessions"] += 1;
      const started = Date.parse(s.startedAt), latest = Date.parse(s.latest);
      if (Number.isFinite(started) && (target.firstMs == null || started < target.firstMs)) target.firstMs = started;
      if (Number.isFinite(latest)) {
        if (target.latestMs == null || latest > target.latestMs) target.latestMs = latest;
        const key = `${s.sourceType}|${cwd}`;
        if ((latestBySourceCwd.get(key) || 0) < latest) latestBySourceCwd.set(key, latest);
      }
      const source = s.sourceType === "codex" || s.sourceType === "claude" ? s.sourceType : null;
      const c = counted(s.aggregateToken, source || s.sourceType);
      if (c != null && source) target.tokens[source] = (target.tokens[source] || 0) + c;
      // cena jen pokud jsou oceněny všechny tokeny (pravidlo AI MONITORU)
      const billable = Number(s.aggregateToken?.input || 0) + Number(s.aggregateToken?.cacheReadInput ?? s.aggregateToken?.cachedInput ?? 0) + Number(s.aggregateToken?.cacheCreationInput || 0) + Number(s.aggregateToken?.output || 0);
      if (billable > 0) { if (Number(s.knownTokenTotal) >= billable) { target.priced += 1; target.usd = (target.usd || 0) + (Number(s.estimatedUsd) || 0); } else target.usdOk = false; }
    }
  }
  // "anonymous": ven jdou jen vygenerovaná jména, bez ohledu na import.
  let hidden = 0;
  for (const r of rows.values()) {
    if (projectNames === "anonymous" || looksLikePath(r.name)) { hidden += 1; r.name = `${r.mapped ? "Projekt" : "Nezařazený adresář"} #${hidden}`; }
  }
  const items = [...rows.values()].map((r) => {
    const total = r.tokens.codex == null && r.tokens.claude == null ? null : (r.tokens.codex || 0) + (r.tokens.claude || 0);
    return {
      id: r.id, name: r.name, status: r.status, favorite: r.favorite, mapped: r.mapped,
      firstAt: isoOrNull(r.firstMs), latestAt: isoOrNull(r.latestMs), sessions: count(r.sessions), subagents: count(r.subagents),
      tokens: { total, codex: r.tokens.codex, claude: r.tokens.claude },
      estimatedUsd: r.usdOk && r.priced > 0 && finite(r.usd) ? Math.round(r.usd * 100) / 100 : null,
    };
  }).sort((a, b) => (Date.parse(b.latestAt) || 0) - (Date.parse(a.latestAt) || 0) || a.name.localeCompare(b.name, "cs"));
  return { items: items.slice(0, MAX_ITEMS), total: items.length, truncated: items.length > MAX_ITEMS, latestBySourceCwd };
}

function create({ config, upstream, metaSchema, salt, shared, getSection, clock = Date.now }) {
  let stattedAt = -Infinity, stamp;
  return {
    name: "projects", def: "projects", needs: "monitor", heavy: true, ttlMs: config.ttlSeconds.projects * 1000,
    // Volá se jen při obnově vyvolané dotazem; na disk sahá nejvýše jednou za minutu.
    version() {
      const now = clock();
      if (now - stattedAt >= STAT_GAP_MS || now < stattedAt) {
        stattedAt = now;
        try { stamp = metaStamp(config.dataDir) ?? "none"; } catch { stamp = "error"; }
      }
      return stamp;
    },
    async collect() {
      const sessionsPayload = await upstream.get("sessions");
      const meta = loadMeta(config.dataDir, metaSchema);
      // Existující, ale nečitelný soubor nesmí smazat dříve načtené stavy; chyba ponechá poslední data a zkusí se znovu.
      if (!meta && getSection?.("projects")?.data?.metaImportedAt && metaStamp(config.dataDir) !== null) throw new Error("metadata projektů nelze přečíst");
      const built = build({ sessionsPayload, meta, salt, projectNames: config.projectNames });
      shared.latestBySourceCwd = built.latestBySourceCwd; shared.meta = meta;
      return { data: { items: built.items, total: built.total, truncated: built.truncated, metaImportedAt: meta ? meta.importedAt : null } };
    },
  };
}
module.exports = { create, build, createResolver, counted };
