"use strict";
// Úpravy místní konfigurace brány (config.json v datovém adresáři, 0600).
const net = require("node:net");
const path = require("node:path");
const { writeFileAtomic, cleanText } = require("./util");
const { readConfigFile } = require("./config-file");
const { readTailscaleLogin } = require("./collectors/system");
const { loadTokens } = require("./auth");

const file = (dataDir) => path.join(dataDir, "config.json");
const read = (dataDir) => readConfigFile(dataDir);
const write = (dataDir, value) => writeFileAtomic(file(dataDir), `${JSON.stringify(value, null, 2)}\n`);

async function setAllowedLogin(config, login, lookup = readTailscaleLogin) {
  const value = cleanText(login ?? await lookup(config.powershell), 120);
  if (!value || /\s/.test(value)) throw new Error("Login se nepodařilo zjistit; je Tailscale přihlášený?");
  write(config.dataDir, { ...read(config.dataDir), allowedLogins: [value] });
}
function clearAllowedLogins(config) { write(config.dataDir, { ...read(config.dataDir), allowedLogins: [] }); }
function setAllowedDevices(config, addresses) {
  if (!addresses.length || addresses.length > 5 || !addresses.every((a) => net.isIP(a))) throw new Error("Zadejte 1–5 IP adres zařízení z Tailscale");
  write(config.dataDir, { ...read(config.dataDir), allowedDevices: addresses });
}
function clearAllowedDevices(config) { write(config.dataDir, { ...read(config.dataDir), allowedDevices: [] }); }
// Popis nastavení bez tajných a osobních údajů.
const describeConfig = (config) => ({
  host: config.host, port: config.port, upstreamPort: config.upstream.port, projectNames: config.projectNames,
  identityCheck: config.allowedLogins.length > 0, allowedDevices: config.allowedDevices.length, tokens: loadTokens(config.dataDir).length, idleMinutes: config.idleMinutes, ttlSeconds: config.ttlSeconds,
});

module.exports = { setAllowedLogin, clearAllowedLogins, setAllowedDevices, clearAllowedDevices, describeConfig };
