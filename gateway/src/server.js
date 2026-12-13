"use strict";
// HTTP vrstva: pouze GET/HEAD na /v1/*, autentizace, rate-limit, ETag. Nikdy nenaslouchá mimo 127.0.0.1.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { loadConfig, HOST } = require("./config");
const { createUpstream } = require("./upstream");
const { createManager } = require("./manager");
const { createSections } = require("./collectors");
const { createAuth } = require("./auth");
const { loadSalt } = require("./ids");
const { build, ORDER } = require("./snapshot");

const SNAPSHOT_SCHEMA = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "schemas", "snapshot.v1.schema.json"), "utf8"));
const META_SCHEMA = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "schemas", "projects-meta.v1.schema.json"), "utf8"));
const MAX_URL = 2048;

function createApp(options = {}) {
  const config = options.config || loadConfig(options.env || process.env, options.overrides);
  const clock = options.clock || Date.now;
  const log = options.log || ((line) => process.stdout.write(`${new Date().toISOString()} ${line}\n`));
  const startedAt = clock();
  const salt = loadSalt(config.dataDir);
  const upstream = options.upstream || createUpstream(config.upstream);
  const shared = {};
  const ctx = { config, upstream, schema: SNAPSHOT_SCHEMA, metaSchema: META_SCHEMA, salt, shared, clock, manager: null, getSection: (n) => ctx.manager?.entries.get(n) };
  const sections = createSections({ ...ctx, get manager() { return ctx.manager; } });
  const manager = createManager({ upstream, sections, schema: SNAPSHOT_SCHEMA, clock, dataDir: config.dataDir, namePolicy: config.projectNames, log, ...(options.manager || {}) });
  ctx.manager = manager;
  const auth = createAuth({ dataDir: config.dataDir, allowedLogins: config.allowedLogins, allowedDevices: config.allowedDevices, clock });

  const base = (res, status, extra = {}) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, max-age=0, must-revalidate",
      "X-Api-Schema": "1", "X-Gateway-Version": config.version, "X-Content-Type-Options": "nosniff", ...extra,
    });
  };
  const send = (req, res, status, payload, extra) => {
    const body = JSON.stringify(payload);
    base(res, status, { "Content-Length": Buffer.byteLength(body), ...extra });
    res.end(req.method === "HEAD" ? undefined : body);
  };
  const error = (req, res, status, code, message, extra) => send(req, res, status, { error: { code, message } }, extra);

  const server = http.createServer(async (req, res) => {
    const t0 = Date.now();
    let pathname = "-";
    res.on("finish", () => log(`${req.method} ${pathname} ${res.statusCode} ${Date.now() - t0}ms`));
    try {
      req.resume();
      if (!req.url || req.url.length > MAX_URL) return error(req, res, 414, "bad_request", "Adresa je příliš dlouhá");
      let url;
      try { url = new URL(req.url, "http://localhost"); } catch { return error(req, res, 400, "bad_request", "Neplatná adresa"); }
      pathname = ["/v1/health", "/v1/snapshot"].includes(url.pathname) ? url.pathname : "(jiná cesta)";
      // 1) autentizace (stejná odpověď pro všechny cesty a metody → nelze zjišťovat existenci cest)
      // za Serve je peer vždy loopback; zámek pokusů proto počítáme podle tailnet adresy klienta
      const verdict = auth.check({ headers: req.headers, remote: String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "?").slice(0, 64) });
      if (!verdict.ok) {
        if (verdict.why) log(`odmítnuto ${verdict.status}: ${verdict.why}`);
        const msg = { 401: "Požadavek nelze ověřit", 403: "Přístup odepřen", 429: "Příliš mnoho požadavků" }[verdict.status];
        return error(req, res, verdict.status, verdict.code, msg, verdict.retryAfter ? { "Retry-After": String(verdict.retryAfter) } : undefined);
      }
      // 2) pouze čtení
      if (req.method !== "GET" && req.method !== "HEAD") return error(req, res, 405, "method_not_allowed", "Povoleno je pouze čtení", { Allow: "GET, HEAD" });
      if (url.pathname === "/v1/health") return send(req, res, 200, { ok: true, schema: 1, version: config.version, generatedAt: new Date(clock()).toISOString() });
      if (url.pathname === "/v1/snapshot") {
        for (const key of url.searchParams.keys()) if (key !== "sections") return error(req, res, 400, "bad_request", "Neznámý parametr");
        let names = ORDER;
        if (url.searchParams.has("sections")) {
          names = url.searchParams.get("sections").split(",").filter(Boolean);
          if (!names.length || names.length > ORDER.length || names.some((n) => !ORDER.includes(n)) || new Set(names).size !== names.length) return error(req, res, 400, "bad_request", "Neznámá sekce");
        }
        const got = await manager.snapshot(names, clock());
        const { body, etag } = build({ sections: got, names, now: clock(), version: config.version, startedAt, monitor: manager.monitor });
        if (req.headers["if-none-match"] === etag) { base(res, 304, { ETag: etag }); return res.end(); }
        return send(req, res, 200, body, { ETag: etag });
      }
      return error(req, res, 404, "not_found", "Nenalezeno");
    } catch (err) {
      log(`chyba: ${err.code || err.name}`);
      if (!res.headersSent) error(req, res, 500, "internal", "Vnitřní chyba");
    }
  });
  server.headersTimeout = 10_000; server.requestTimeout = 15_000; server.keepAliveTimeout = 5_000; server.maxConnections = 64;

  return {
    config, manager, auth, upstream, server, ctx,
    listen: () => new Promise((resolve, reject) => { server.once("error", reject); server.listen(config.port, HOST, () => resolve(server.address())); }),
    close: () => new Promise((resolve) => { manager.close(); server.close(() => resolve()); server.closeAllConnections?.(); }),
  };
}

module.exports = { createApp, SNAPSHOT_SCHEMA, META_SCHEMA };
