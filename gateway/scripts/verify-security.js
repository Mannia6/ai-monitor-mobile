#!/usr/bin/env node
"use strict";
// Bezpečnostní testy proti BĚŽÍCÍ bráně a izolovaný test s nedostupným AI MONITOREM.
// Dočasný token vždy odvolá. Nevypisuje token, login, adresy ani obsah odpovědí.
//   node scripts/verify-security.js [https://<pc>.<tailnet>.ts.net]
const { spawn, spawnSync } = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadConfig } = require("../src/config");
const { addToken, revokeToken } = require("../src/auth");

const config = loadConfig();
const remoteUrl = process.argv[2];
// Skript na tuto adresu posílá platný dočasný token, proto jen HTTPS adresa v tailnetu.
if (remoteUrl && !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(remoteUrl)) { console.error("Adresa musí mít tvar https://<pc>.<tailnet>.ts.net"); process.exit(2); }
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed += 1; console.log(`${ok ? "OK   " : "CHYBA"} ${name}${detail ? ` (${detail})` : ""}`); };
const get = (port, p, headers = {}, method = "GET") => new Promise((resolve) => {
  const req = http.request({ host: "127.0.0.1", port, path: p, method, headers, agent: false }, (res) => {
    let body = ""; res.on("data", (c) => { body += c; }); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on("error", () => resolve({ status: 0, headers: {}, body: "" })); req.setTimeout(30_000, () => req.destroy()); req.end();
});
// Požadavek přes Tailscale HTTPS z PC (curl.exe); hlavičky jdou standardním vstupem, ne argumenty procesu.
const viaServe = (p, token) => spawnSync("curl.exe", ["-sS", "-m", "20", "-o", "NUL", "-w", "%{http_code}", "-K", "-", `${remoteUrl}${p}`],
  { cwd: "/mnt/c", encoding: "utf8", input: token ? `header = "Authorization: Bearer ${token}"\n` : "" }).stdout.trim();
// Řetězce, které se v odpovědi nesmí objevit.
const LEAKS = { "cesta /home, /mnt": /\/(home|mnt|Users)\//, "cesta Windows": /[A-Za-z]:\\\\/, "e-mail": /[\w.+-]+@[\w-]+\.\w{2,}/, "klíč/token": /amm1_|sk-[A-Za-z0-9_-]{16}|gh[pousr]_[A-Za-z0-9]{20}|eyJ[\w-]{20,}\./, "obsah konverzace": /"(prompt|messages?_text|content|transcript|cwd|sessionId|account|email)"\s*:/i };

async function live() {
  const port = config.port;
  const { id, token } = addToken(config.dataDir, "kontrola");
  try {
    await new Promise((r) => setTimeout(r, 2100)); // brána čte tokeny nejvýše každé 2 s
    const headers = { Authorization: `Bearer ${token}`, "X-Forwarded-For": config.allowedDevices[0] || "", "Tailscale-User-Login": config.allowedLogins[0] || "" };
    const st = async (p, h = headers, m) => (await get(port, p, h, m)).status;
    check("bez tokenu → 401", (await st("/v1/snapshot", { "X-Forwarded-For": "100.64.0.90" })) === 401);
    check("neplatný token → 401", (await st("/v1/snapshot", { Authorization: "Bearer amm1_neplatny", "X-Forwarded-For": "100.64.0.91" })) === 401);
    const codes = []; for (let i = 0; i < 5; i += 1) codes.push(await st("/v1/health", { Authorization: "Bearer spatny", "X-Forwarded-For": "100.64.0.92" }));
    check("5 chybných pokusů → zámek 429", codes.at(-1) === 429, codes.join(","));
    check("zámek neblokuje schválené zařízení", (await st("/v1/health")) === 200);
    check("cizí identita → 403", (await st("/v1/health", { ...headers, "Tailscale-User-Login": "nikdo@invalid" })) === 403);
    check("cizí zařízení → 403", (await st("/v1/health", { ...headers, "X-Forwarded-For": "100.64.0.93" })) === 403);
    for (const m of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) check(`${m} → 405`, (await st("/v1/snapshot", headers, m)) === 405);
    for (const p of ["/api/limits", "/api/sessions", "/api/diagnostics", "/", "/v1/../api/limits", "/v1/snapshot/x"]) check(`${p} → 404`, (await st(p)) === 404);
    check("neznámý parametr → 400", (await st("/v1/snapshot?path=/etc/passwd")) === 400);
    const snap = await get(port, "/v1/snapshot", headers);
    check("snapshot → 200", snap.status === 200, `${Buffer.byteLength(snap.body)} B`);
    for (const [name, re] of Object.entries(LEAKS)) check(`snapshot neobsahuje: ${name}`, !re.test(snap.body));
    check("snapshot neobsahuje login ani název PC", ![...config.allowedLogins, os.hostname()].some((s) => s && snap.body.includes(s)));
    check("bez hlavičky Access-Control-Allow-Origin", !("access-control-allow-origin" in snap.headers));
    if (remoteUrl) {
      check("přes Tailscale z PC bez tokenu → 401", viaServe("/v1/health") === "401");
      const code = viaServe("/v1/health", token);
      check("přes Tailscale z PC s PLATNÝM tokenem → 403 (jiné zařízení)", code === "403", code);
    }
  } finally {
    revokeToken(config.dataDir, id);
    await new Promise((r) => setTimeout(r, 2100));
    check("po odvolání token neplatí", (await get(port, "/v1/health", { Authorization: `Bearer ${token}`, "X-Forwarded-For": "100.64.0.94" })).status === 401);
  }
}

async function monitorDown() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amm-down-"));
  const { token } = addToken(dir, "kontrola");
  fs.writeFileSync(path.join(dir, "config.json"), "{}\n"); // vědomě jen s tokenem
  const child = spawn(process.execPath, [path.join(__dirname, "..", "bin", "amm.js"), "serve"], { env: { ...process.env, AMM_DATA_DIR: dir, AMM_PORT: "8798", AMM_UPSTREAM: "http://127.0.0.1:8797" }, stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 1500));
    const res = await get(8798, "/v1/snapshot", { Authorization: `Bearer ${token}` });
    let body = {}; try { body = JSON.parse(res.body); } catch { /* hlásí kontrola níže */ }
    check("AI MONITOR nedostupný → 200", res.status === 200);
    check("AI MONITOR nedostupný → monitor.reachable=false", body.gateway?.monitor?.reachable === false);
    console.log(`--   sekce při nedostupném Monitoru: ${Object.entries(body.sections || {}).map(([k, v]) => `${k}=${v.status}`).join(" ")}`);
  } finally { child.kill("SIGTERM"); fs.rmSync(dir, { recursive: true, force: true }); }
}

live().then(monitorDown).then(() => { console.log(failed ? `Neúspěšných: ${failed}` : "Vše v pořádku."); process.exitCode = failed ? 1 : 0; });
