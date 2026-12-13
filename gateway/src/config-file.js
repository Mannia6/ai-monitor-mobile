"use strict";
// config.json: chybějící soubor = výchozí nastavení. Cokoli vadného je chyba, ne výchozí nastavení,
// jinak by poškozený soubor tiše vypnul kontrolu účtu a zařízení.
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const MAX_BYTES = 64 * 1024;
const list = (ok) => (v) => Array.isArray(v) && v.length <= 5 && v.every((x) => typeof x === "string" && ok(x));
const TTL_SECTIONS = ["limits", "activity", "agents", "system", "projects", "usage", "work"];
// Úplný výčet: neznámý klíč je nejspíš překlep, který by tiše nechal ochranu vypnutou.
const CHECKS = {
  port: (v) => Number.isInteger(v) && v >= 1024 && v <= 65535,
  upstream: (v) => typeof v === "string" && v.length <= 200,
  idleMinutes: (v) => [1, 5, 10, 15, 30].includes(v),
  ttlSeconds: (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v)
    && Object.entries(v).every(([k, n]) => TTL_SECTIONS.includes(k) && Number.isFinite(n) && n > 0),
  allowedLogins: list((x) => x.length > 0),
  allowedDevices: list((x) => net.isIP(x) !== 0),
  projectNames: (v) => v === "basename" || v === "anonymous",
};

function readConfigFile(dataDir) {
  const file = path.join(dataDir, "config.json");
  const bad = (why) => new Error(`Vadný config.json (${why}). Zastavte bránu (windows/autostart.sh stop) a soubor opravte nebo obnovte ze zálohy. Nemažte ho: tím by se vypnulo omezení účtu a zařízení. Odvolání tokenu (token revoke) funguje i teď.`);
  let text;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) throw bad("není běžný soubor");
    if (st.size > MAX_BYTES) throw bad("je příliš velký");
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw err.code ? bad(err.code) : err;
  }
  let value;
  try { value = JSON.parse(text); } catch { throw bad("není to JSON"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw bad("není to objekt");
  for (const [key, v] of Object.entries(value)) {
    if (!Object.hasOwn(CHECKS, key)) throw bad(`neznámá volba ${key.slice(0, 40)}`);
    if (!CHECKS[key](v)) throw bad(`neplatná hodnota ${key}`);
  }
  return value;
}

module.exports = { readConfigFile };
