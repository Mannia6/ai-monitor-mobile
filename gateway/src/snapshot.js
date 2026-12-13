"use strict";
const crypto = require("node:crypto");
const { T_RECENT_MS } = require("./collectors/agents");

const ORDER = ["limits", "agents", "activity", "usage", "work", "projects", "system"];
const RANK = { running: 5, waiting: 4, recent: 3, inactive: 2, unknown: 1 };

// Odvozená pole bez zásahu do cache: stav projektu a odkazy procesů na projekty.
function derive(sections, now) {
  const agents = sections.agents?.data, projects = sections.projects?.data;
  if (!projects) return sections;
  const ids = new Set(projects.items.map((p) => p.id));
  const stateById = new Map();
  for (const p of agents?.processes || []) if (p.projectId) stateById.set(p.projectId, !stateById.has(p.projectId) || RANK[p.state] > RANK[stateById.get(p.projectId)] ? p.state : stateById.get(p.projectId));
  const items = projects.items.map((p) => {
    let state = stateById.get(p.id);
    if (!state) { const t = Date.parse(p.latestAt); state = !agents ? "unknown" : Number.isFinite(t) && now - t <= T_RECENT_MS ? "recent" : "inactive"; }
    return { ...p, state };
  });
  const out = { ...sections, projects: { ...sections.projects, data: { ...projects, items } } };
  if (agents) out.agents = { ...sections.agents, data: { ...agents, processes: agents.processes.map((p) => (p.projectId && !ids.has(p.projectId) ? { ...p, projectId: null } : p)) } };
  return out;
}

function build({ sections, names, now, version, startedAt, monitor }) {
  const derived = derive(sections, now);
  const ordered = {};
  for (const n of ORDER) if (names.includes(n)) ordered[n] = derived[n];
  const body = {
    schema: 1,
    generatedAt: new Date(now).toISOString(),
    gateway: { version, startedAt: new Date(startedAt).toISOString(), monitor: { reachable: monitor.reachable === true, checkedAt: new Date(monitor.checkedAt || now).toISOString(), safeMode: monitor.safeMode } },
    sections: ordered,
  };
  const etag = `W/"${crypto.createHash("sha1").update(JSON.stringify(ordered)).digest("hex").slice(0, 16)}"`;
  return { body, etag };
}

module.exports = { build, ORDER };
