"use strict";
const os = require("node:os");
const path = require("node:path");
const { readJsonFile } = require("./util");

const HOST = "127.0.0.1"; // pevně; brána nikdy nenaslouchá jinde
const VERSION = "0.2.0-g2";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function loadConfig(env = process.env, overrides = {}) {
  const dataDir = env.AMM_DATA_DIR || path.join(os.homedir(), ".ai-monitor-mobile");
  const file = readJsonFile(path.join(dataDir, "config.json")) || {};
  const port = Number(env.AMM_PORT || file.port || 8799);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Neplatný port");
  const upstream = new URL(env.AMM_UPSTREAM || file.upstream || "http://127.0.0.1:8788");
  if (upstream.protocol !== "http:" || !LOOPBACK.has(upstream.hostname)) throw new Error("Upstream musí být HTTP na loopbacku");
  const home = os.homedir();
  const cfg = {
    host: HOST, port, version: VERSION, dataDir,
    upstream: { host: upstream.hostname.replace(/^\[|\]$/g, ""), port: Number(upstream.port || 80) },
    // O1: výchozí = skutečný název složky; "anonymous" = „Nezařazený adresář #n“
    projectNames: file.projectNames === "anonymous" ? "anonymous" : "basename",
    allowedLogins: Array.isArray(file.allowedLogins) ? file.allowedLogins.filter((x) => typeof x === "string").slice(0, 5) : [],
    // Povolená zařízení = tailnet IP klienta z X-Forwarded-For (Serve ji přepisuje); prázdné = bez omezení
    allowedDevices: Array.isArray(file.allowedDevices) ? file.allowedDevices.filter((x) => typeof x === "string").slice(0, 5) : [],
    idleMinutes: [1, 5, 10, 15, 30].includes(file.idleMinutes) ? file.idleMinutes : 10,
    ttlSeconds: { limits: 15, activity: 15, agents: 15, system: 60, projects: 60, usage: 60, work: 300, ...(file.ttlSeconds || {}) },
    codexSessionsDir: env.AMM_CODEX_SESSIONS_DIR || path.join(env.CODEX_HOME || path.join(home, ".codex"), "sessions"),
    claudeLimitsFile: env.AMM_CLAUDE_LIMITS_FILE || path.join(home, ".claude", "ai-monitor", "limits.json"),
    claudeProjectsDir: env.AMM_CLAUDE_PROJECTS_DIR || path.join(home, ".claude", "projects"),
    procRoot: env.AMM_PROC_ROOT || "/proc",
    powershell: env.AMM_POWERSHELL || "powershell.exe",
    ...overrides,
  };
  return cfg;
}

module.exports = { loadConfig, HOST, VERSION };
