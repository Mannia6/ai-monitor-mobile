"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); }

// Atomický zápis: tmp + fsync + rename, práva 0600.
function writeFileAtomic(file, text) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, "w", 0o600);
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// Čtení běžného souboru (ne symlink) s limitem velikosti; jinak null.
function readRegularFile(file, maxBytes) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(file, "utf8");
  } catch { return null; }
}
function readJsonFile(file, maxBytes = 4 * 1024 * 1024) {
  const text = readRegularFile(file, maxBytes);
  if (text == null) return null;
  try { return JSON.parse(text); } catch { return null; }
}

const sha256 = (value) => crypto.createHash("sha256").update(value).digest();
const iso = (ms) => new Date(ms).toISOString();
const isoOrNull = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const clampPct = (v) => (finite(v) && v >= 0 && v <= 100 ? v : null);
const count = (v) => (finite(v) && v >= 0 ? Math.floor(v) : 0);
const countOrNull = (v) => (finite(v) && v >= 0 ? Math.floor(v) : null);
// Odstraní řídicí znaky a ořízne text.
const cleanText = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

module.exports = { ensureDir, writeFileAtomic, readRegularFile, readJsonFile, sha256, iso, isoOrNull, finite, clampPct, count, countOrNull, cleanText };
