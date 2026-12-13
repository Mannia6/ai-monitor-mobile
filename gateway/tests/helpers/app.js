"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createApp } = require("../../src/server");
const { addToken } = require("../../src/auth");
const { make } = require("./fixtures");
const { createFakeMonitor } = require("./fake-monitor");

// Spustí bránu proti falešnému AI MONITORU v dočasném datovém adresáři (náhodný port, jen loopback).
async function startStack({ fixtures = make(), monitor = true, delayMs, overrides = {}, manager = {}, files = {}, dir: givenDir, clock, token: givenToken } = {}) {
  const dir = givenDir || fs.mkdtempSync(path.join(os.tmpdir(), "amm-test-"));
  const fake = createFakeMonitor(fixtures, { delayMs });
  const upstreamPort = monitor ? await fake.start() : 1; // port 1 = nic neposlouchá
  const procRoot = path.join(dir, "proc"); fs.mkdirSync(procRoot, { recursive: true });
  const config = { ...require("../../src/config").loadConfig({ AMM_DATA_DIR: dir, AMM_PORT: "18999", AMM_UPSTREAM: `http://127.0.0.1:${upstreamPort}`, AMM_PROC_ROOT: procRoot, AMM_CODEX_SESSIONS_DIR: path.join(dir, "codex"), AMM_CLAUDE_LIMITS_FILE: path.join(dir, "claude-limits.json"), AMM_CLAUDE_PROJECTS_DIR: path.join(dir, "claude-projects"), AMM_POWERSHELL: process.execPath }), port: 0, ...overrides };
  config.powershell = overrides.powershell || process.execPath;
  config.powershellArgs = overrides.powershellArgs || ["-e", `process.stdout.write(${JSON.stringify(JSON.stringify({ ramTotalMb: 16291, ramFreeMb: 4870, cpuPercent: 63, diskFreeGb: 168, diskTotalGb: 476, batteryPercent: 89, onAc: true, uptimeSeconds: 50904 }))})`];
  const token = givenToken || addToken(dir, "test").token;
  const app = createApp({ config, clock, log: () => {}, manager: { firstWaitMs: 3000, heavyGapMs: 0, ...manager } });
  const addr = await app.listen();
  const port = addr.port;
  const request = (p, { method = "GET", headers = {}, auth = true, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method, headers: { ...(auth ? { Authorization: `Bearer ${token}` } : {}), ...headers }, agent: false }, (res) => {
      let text = ""; res.on("data", (c) => { text += c; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* prázdné tělo */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    req.on("error", reject); req.end(body);
  });
  return { dir, fake, app, port, token, request, files, async stop({ keep = false } = {}) { await app.close(); await fake.stop(); if (!keep) fs.rmSync(dir, { recursive: true, force: true }); } };
}
module.exports = { startStack };
