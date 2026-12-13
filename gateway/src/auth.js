"use strict";
// Autentizace: token zařízení (uložen jen jako SHA-256), volitelná identita Tailscale, rate-limit a zámek.
const crypto = require("node:crypto");
const path = require("node:path");
const { sha256, readJsonFile, writeFileAtomic } = require("./util");

const PREFIX = "amm1_";
const FAIL_LIMIT = 5, FAIL_WINDOW_MS = 5 * 60_000, LOCK_BASE_MS = 15 * 60_000, LOCK_MAX_MS = 24 * 3600_000;
const RATE_PER_MIN = 60;

const tokensFile = (dataDir) => path.join(dataDir, "tokens.json");
const newToken = () => `${PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
const loadTokens = (dataDir) => { const t = readJsonFile(tokensFile(dataDir), 256 * 1024); return Array.isArray(t?.tokens) ? t.tokens : []; };
function saveTokens(dataDir, tokens) { writeFileAtomic(tokensFile(dataDir), `${JSON.stringify({ version: 1, tokens }, null, 2)}\n`); }

function addToken(dataDir, name, now = Date.now()) {
  const token = newToken();
  const tokens = loadTokens(dataDir);
  const id = crypto.randomBytes(4).toString("hex");
  tokens.push({ id, name: String(name || "zařízení").replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 40) || "zařízení", sha256: sha256(token).toString("hex"), createdAt: new Date(now).toISOString(), scopes: ["read"] });
  saveTokens(dataDir, tokens);
  return { id, token };
}
function revokeToken(dataDir, id) {
  const tokens = loadTokens(dataDir), kept = tokens.filter((t) => t.id !== id);
  if (kept.length === tokens.length) return false;
  saveTokens(dataDir, kept); return true;
}
function rotateToken(dataDir, id, now = Date.now()) {
  const tokens = loadTokens(dataDir), old = tokens.find((t) => t.id === id);
  if (!old) return null;
  const token = newToken();
  old.sha256 = sha256(token).toString("hex"); old.rotatedAt = new Date(now).toISOString();
  saveTokens(dataDir, tokens);
  return { id, token };
}

// Důvod odmítnutí jen do místního záznamu: nikdy neobsahuje token, login ani adresu.
function explain(headers, presented, { allowedLogins, allowedDevices }) {
  const header = headers.authorization;
  const form = header === undefined ? "chybí" : presented ? "Bearer" : "špatný tvar";
  const token = presented ? `, token délka ${presented.length}, předpona ${presented.startsWith(PREFIX) ? "ano" : "ne"}` : "";
  const match = (list, name) => (list.length ? (list.includes(String(headers[name] || "")) ? "souhlasí" : "nesouhlasí") : "nekontroluje se");
  return `hlavička ${form}${token}; identita ${match(allowedLogins, "tailscale-user-login")}; zařízení ${match(allowedDevices, "x-forwarded-for")}`;
}

function createAuth({ dataDir, allowedLogins = [], allowedDevices = [], clock = Date.now }) {
  const failures = new Map();   // adresa → {times[], level, lockedUntil}
  const rate = new Map();       // id tokenu → {minute, n}
  let cache = { at: 0, tokens: [] };
  const tokens = () => { const now = clock(); if (now - cache.at > 2000) cache = { at: now, tokens: loadTokens(dataDir) }; return cache.tokens; };
  const reload = () => { cache = { at: 0, tokens: [] }; };

  function check({ headers, remote }) {
    const now = clock();
    const f = failures.get(remote) || { times: [], level: 0, lockedUntil: 0 };
    const why = () => explain(headers, /^Bearer (\S{1,200})$/.exec(String(headers.authorization || ""))?.[1] || "", { allowedLogins, allowedDevices });
    if (f.lockedUntil > now) return { ok: false, why: `zámek po chybných pokusech; ${why()}`, status: 429, code: "rate_limited", retryAfter: Math.ceil((f.lockedUntil - now) / 1000) };
    const header = String(headers.authorization || "");
    const presented = /^Bearer (\S{1,200})$/.exec(header)?.[1] || "";
    const hash = sha256(presented);
    let match = null;
    for (const t of tokens()) { // bez předčasného ukončení; porovnání v konstantním čase
      const ok = /^[0-9a-f]{64}$/.test(t.sha256 || "") && crypto.timingSafeEqual(hash, Buffer.from(t.sha256, "hex"));
      if (ok && !match) match = t;
    }
    if (!match) {
      f.times = f.times.filter((x) => now - x < FAIL_WINDOW_MS); f.times.push(now);
      if (f.times.length >= FAIL_LIMIT) { f.level = Math.min(f.level + 1, 8); f.lockedUntil = now + Math.min(LOCK_MAX_MS, LOCK_BASE_MS * 2 ** (f.level - 1)); f.times = []; }
      failures.set(remote, f);
      if (failures.size > 1000) failures.delete(failures.keys().next().value);
      return { ok: false, why: `token neodpovídá; ${why()}`, status: f.lockedUntil > now ? 429 : 401, code: f.lockedUntil > now ? "rate_limited" : "unauthorized", retryAfter: f.lockedUntil > now ? Math.ceil((f.lockedUntil - now) / 1000) : undefined };
    }
    if (allowedLogins.length) {
      const login = String(headers["tailscale-user-login"] || "");
      if (!login || !allowedLogins.includes(login)) return { ok: false, why: why(), status: 403, code: "forbidden" };
    }
    if (allowedDevices.length && !allowedDevices.includes(String(headers["x-forwarded-for"] || ""))) {
      return { ok: false, why: why(), status: 403, code: "forbidden" };
    }
    const minute = Math.floor(now / 60_000);
    const r = rate.get(match.id) || { minute, n: 0 };
    if (r.minute !== minute) { r.minute = minute; r.n = 0; }
    r.n += 1; rate.set(match.id, r);
    if (r.n > RATE_PER_MIN) return { ok: false, status: 429, code: "rate_limited", retryAfter: 60 - Math.floor((now % 60_000) / 1000) };
    f.times = []; // úspěch vynuluje počítadlo pokusů (úroveň zámku klesá až po dlouhém klidu)
    return { ok: true, token: match };
  }
  return { check, reload };
}

module.exports = { createAuth, addToken, revokeToken, rotateToken, loadTokens, PREFIX };
