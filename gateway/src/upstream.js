"use strict";
// Klient AI MONITORU: POUZE pevný seznam GET dotazů. Z požadavku mobilu se do upstreamu nedostane nic.
const http = require("node:http");

const MAX_BYTES = 8 * 1024 * 1024;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const ROUTES = Object.freeze({
  limits: { path: () => "/api/limits", timeout: 3000 },
  liveSpeed: { path: () => "/api/live-speed/snapshot?minutes=5", timeout: 3000 },
  diagnostics: { path: () => "/api/diagnostics", timeout: 3000 },
  obsLive: { path: () => "/api/observability", headers: { "X-Observer-View": "live" }, timeout: 20000 },
  obsTokens: { path: () => "/api/observability", headers: { "X-Observer-View": "tokens" }, timeout: 20000 },
  usageHistory: { path: ({ from, to }) => {
    if (!DAY.test(from) || !DAY.test(to)) throw new Error("Neplatné datum");
    return `/api/usage-history?from=${from}&to=${to}`;
  }, timeout: 20000 },
  workReport: { path: () => "/api/work-report", timeout: 40000 },
  sessions: { path: () => "/api/sessions", timeout: 20000 },
});

function createUpstream({ host, port }, stats = { calls: {} }) {
  function get(name, params = {}) {
    const route = ROUTES[name];
    if (!route) return Promise.reject(new Error("Neznámý upstream dotaz"));
    stats.calls[name] = (stats.calls[name] || 0) + 1;
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value); } };
      let req;
      try {
        req = http.request({ host, port, method: "GET", path: route.path(params), headers: { Accept: "application/json", ...(route.headers || {}) }, agent: false }, (res) => {
          const chunks = []; let size = 0;
          res.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_BYTES) { req.destroy(); done(reject, Object.assign(new Error("Odpověď je příliš velká"), { code: "TOO_LARGE" })); return; }
            chunks.push(chunk);
          });
          res.on("end", () => {
            if (res.statusCode !== 200) return done(reject, Object.assign(new Error(`Upstream ${res.statusCode}`), { code: "UPSTREAM_STATUS" }));
            try { done(resolve, JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
            catch { done(reject, Object.assign(new Error("Neplatný JSON"), { code: "BAD_JSON" })); }
          });
          res.on("error", (e) => done(reject, e));
        });
      } catch (e) { return reject(e); }
      // Po timeoutu se spojení zruší; AI MONITOR při odpojení klienta dotaz zruší.
      const timer = setTimeout(() => { req.destroy(); done(reject, Object.assign(new Error("Upstream timeout"), { code: "ETIMEDOUT" })); }, route.timeout);
      req.on("error", (e) => done(reject, e));
      req.end();
    });
  }
  return { get, stats, host, port };
}

module.exports = { createUpstream, ROUTES };
