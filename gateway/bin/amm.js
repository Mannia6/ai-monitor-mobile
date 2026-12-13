#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { loadConfig, dataDirOf } = require("../src/config");
const { addToken, revokeToken, rotateToken, loadTokens } = require("../src/auth");
const { importProjects, setUnmappedName, loadMeta } = require("../src/projects-meta");
const { setAllowedLogin, clearAllowedLogins, setAllowedDevices, clearAllowedDevices, describeConfig } = require("../src/settings");

const [, , cmd, sub, ...rest] = process.argv;
const flag = (name) => rest.includes(name);
const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
const usage = () => {
  console.log(`AI MONITOR Mobile – brána (read-only)
  serve                                   spustí bránu na 127.0.0.1:8799 (nebo port z config.json)
  token add <jméno> | list | revoke <id> | rotate <id>
  projects import <soubor> [--apply] [--merge|--replace] [--origin 127.0.0.1:8788]
  projects name <adresář> <název>         vlastní název nezařazeného adresáře (prázdný název = zrušit)
  projects show                           počty (bez názvů a cest)
  config allow-login --from-tailscale | <login>   povolí jediný login Tailscale
  config allow-device <IP> [IP…]          povolí jen tato zařízení (obě Tailscale IP telefonu)
  config clear-device                     zruší omezení na zařízení
  config clear-login | show               zruší omezení / vypíše nastavení (bez tajných údajů)
  autostart: windows/autostart.sh install | remove | start | stop | status`);
};
try {
  // Výpis, odvolání a výměna tokenu musí jít i s vadným config.json.
  const config = cmd === "token" && ["list", "revoke", "rotate"].includes(sub) ? { dataDir: dataDirOf() } : loadConfig();
  const { SNAPSHOT_SCHEMA, META_SCHEMA } = (() => { const { SNAPSHOT_SCHEMA, META_SCHEMA } = require("../src/server"); return { SNAPSHOT_SCHEMA, META_SCHEMA }; })();
  if (cmd === "serve") {
    // Zmizelá konfigurace vedle platných tokenů by tiše vypnula omezení účtu a zařízení.
    if (!fs.existsSync(path.join(config.dataDir, "config.json")) && loadTokens(config.dataDir).length) {
      throw new Error("Chybí config.json, ale existují tokeny. Nastavte omezení (config allow-login / allow-device), nebo režim jen s tokenem potvrďte příkazem: config clear-login");
    }
    const { createApp } = require("../src/server");
    const app = createApp({ config });
    const busy = (err) => {
      if (err.code !== "EADDRINUSE") { console.error(`Chyba: ${err.message}`); process.exit(1); }
      console.error(`Brána už běží (port ${config.port} je obsazený) – druhá instance se nespustí.`);
      process.exit(3); // bez app.close(): druhá instance nesmí nic zapsat
    };
    app.listen().then((a) => {
      console.log(`Brána naslouchá na ${a.address}:${a.port} (pouze loopback). Datový adresář: ${config.dataDir}`);
      if (!config.allowedLogins.length) console.log("Pozn.: kontrola identity Tailscale je vypnutá (allowedLogins prázdné); platí jen token zařízení.");
      if (!loadTokens(config.dataDir).length) console.log("Pozn.: není žádný token; všechny požadavky budou odmítnuty. Vytvořte: amm token add <jméno>");
    }, busy);
    if (process.env.AMM_DEBUG_STATS === "1") { // jen pro měření: počty upstream dotazů a obnov sekcí (bez dat)
      const t = setInterval(() => process.stderr.write(`${JSON.stringify({ upstream: app.upstream.stats.calls, manager: app.manager.stats, sse: app.manager.sseHealthy() })}\n`), 10_000); t.unref();
    }
    const stop = () => app.close().then(() => process.exit(0));
    process.on("SIGINT", stop); process.on("SIGTERM", stop);
  } else if (cmd === "config" && sub === "allow-login") {
    setAllowedLogin(config, flag("--from-tailscale") || rest[0] === "--from-tailscale" ? null : rest[0])
      .then(() => console.log("Povolený login uložen (nezobrazuje se). Restartujte bránu."))
      .catch((e) => { console.error(`Chyba: ${e.message}`); process.exitCode = 1; });
  } else if (cmd === "config" && sub === "clear-login") { clearAllowedLogins(config); console.log("Omezení na login zrušeno. Restartujte bránu."); }
  else if (cmd === "config" && sub === "allow-device") { setAllowedDevices(config, rest); console.log("Povolená zařízení uložena. Restartujte bránu."); }
  else if (cmd === "config" && sub === "clear-device") { clearAllowedDevices(config); console.log("Omezení na zařízení zrušeno. Restartujte bránu."); }
  else if (cmd === "config" && sub === "show") console.log(JSON.stringify(describeConfig(config), null, 2));
  else if (cmd === "token" && sub === "add") {
    const { id, token } = addToken(config.dataDir, rest[0]);
    console.log(`Token zařízení ${id} (zobrazen JEN TEĎ, uložen pouze jako hash):\n${token}`);
  } else if (cmd === "token" && sub === "list") {
    for (const t of loadTokens(config.dataDir)) console.log(`${t.id}  ${t.name}  vytvořen ${t.createdAt}  scope ${t.scopes.join(",")}`);
  } else if (cmd === "token" && sub === "revoke") console.log(revokeToken(config.dataDir, rest[0]) ? "Odvoláno." : "Token nenalezen.");
  else if (cmd === "token" && sub === "rotate") {
    const r = rotateToken(config.dataDir, rest[0]);
    console.log(r ? `Nový token pro ${r.id} (zobrazen JEN TEĎ):\n${r.token}` : "Token nenalezen.");
  } else if (cmd === "projects" && sub === "import") {
    const file = rest.find((x) => !x.startsWith("--") && x !== opt("--origin"));
    if (!file) throw new Error("Chybí soubor exportu");
    const st = fs.lstatSync(file);
    if (!st.isFile()) throw new Error("Vstup musí být běžný soubor");
    if (st.size > 1024 * 1024) throw new Error("Soubor je větší než 1 MiB");
    const result = importProjects({ dataDir: config.dataDir, text: fs.readFileSync(file, "utf8"), origin: opt("--origin") || "127.0.0.1:8788", apply: flag("--apply"), mode: flag("--replace") ? "replace" : flag("--merge") ? "merge" : undefined, schema: META_SCHEMA });
    console.log(JSON.stringify(result, null, 2));
    if (!result.applied) console.log(result.unchanged ? "Beze změny." : "DRY-RUN: nic nezapsáno. Zapište volbou --apply.");
  } else if (cmd === "projects" && sub === "name") {
    console.log(JSON.stringify(setUnmappedName({ dataDir: config.dataDir, directory: rest[0], name: rest.slice(1).join(" "), schema: META_SCHEMA })));
  } else if (cmd === "projects" && sub === "show") {
    const m = loadMeta(config.dataDir, META_SCHEMA);
    console.log(m ? JSON.stringify({ revision: m.revision, importedAt: m.importedAt, projects: m.projects.length, unmapped: m.unmapped.length }) : "Žádná metadata.");
  } else { usage(); process.exitCode = cmd ? 2 : 0; }
} catch (err) { console.error(`Chyba: ${err.message}`); process.exitCode = 1; }
