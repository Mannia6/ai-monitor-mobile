"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { ensureDir } = require("./util");

// Sůl pro ID nezařazených adresářů: z ID nelze slovníkem uhodnout cestu.
function loadSalt(dataDir) {
  const file = path.join(dataDir, "salt");
  try { const text = fs.readFileSync(file, "utf8").trim(); if (/^[0-9a-f]{64}$/.test(text)) return text; } catch { /* vytvoří se níže */ }
  ensureDir(dataDir);
  const salt = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(file, `${salt}\n`, { mode: 0o600 });
  return salt;
}
const dirId = (salt, cwd) => `dir:${crypto.createHmac("sha256", salt).update(String(cwd)).digest("hex").slice(0, 16)}`;

module.exports = { loadSalt, dirId };
