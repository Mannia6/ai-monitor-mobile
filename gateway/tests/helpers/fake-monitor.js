"use strict";
// Falešný AI MONITOR: servíruje fixture, počítá volání, umí zpoždění, chyby a vypnutí.
const http = require("node:http");

const ROUTES = { "/api/limits": "limits", "/api/live-speed/snapshot": "liveSpeed", "/api/diagnostics": "diagnostics", "/api/work-report": "workReport", "/api/sessions": "sessions", "/api/usage-history": "usageHistory" };

function createFakeMonitor(data, { delayMs = {} } = {}) {
  const calls = {}; const methods = []; const events = new Set(); const heavy = new Set(["obsLive", "obsTokens", "usageHistory", "workReport", "sessions"]); let running = 0; const peak = { heavy: 0 };
  const state = { diagnostics: null, failing: new Set() };
  const server = http.createServer((req, res) => {
    methods.push(req.method);
    const url = new URL(req.url, "http://x");
    let key = ROUTES[url.pathname];
    if (url.pathname === "/api/observability") key = req.headers["x-observer-view"] === "tokens" ? "obsTokens" : "obsLive";
    if (url.pathname === "/api/source-events") {
      res.writeHead(200, { "Content-Type": "text/event-stream" }); res.write("retry: 3000\n\nevent: ready\ndata: {}\n\n"); events.add(res); req.on("close", () => events.delete(res)); return;
    }
    if (!key || req.method !== "GET") { res.writeHead(404); return res.end("{}"); }
    calls[key] = (calls[key] || 0) + 1;
    const isHeavy = heavy.has(key); if (isHeavy) { running += 1; peak.heavy = Math.max(peak.heavy, running); res.on("close", () => { running -= 1; }); }
    const send = () => {
      if (state.failing.has(key)) { res.writeHead(500, { "Content-Type": "application/json" }); return res.end("{}"); }
      const payload = key === "diagnostics" && state.diagnostics ? state.diagnostics : data[key];
      res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(payload));
    };
    delayMs[key] ? setTimeout(send, delayMs[key]) : send();
  });
  return {
    calls, methods, state, data, peak,
    emitHeartbeat: () => { for (const r of events) r.write("event: heartbeat\ndata: {}\n\n"); },
    emitChange: () => { for (const r of events) r.write("event: source-changed\ndata: {}\n\n"); },
    sseClients: () => events.size,
    start: () => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port))),
    stop: () => new Promise((r) => { for (const e of events) e.end(); server.close(() => r()); server.closeAllConnections?.(); }),
  };
}
module.exports = { createFakeMonitor };
