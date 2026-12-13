"use strict";
// Statická kontrola zdrojů brány: žádné zakázané konstrukce (vzdálené příkazy, čtení přihlašovacích údajů, externí závislosti).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory() && !["tests", "node_modules", "schemas", "scripts"].includes(e.name)) walk(f); else if (e.name.endsWith(".js")) files.push(f); } })(root);
const code = (f) => fs.readFileSync(f, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

test("žádné zakázané konstrukce ve zdrojích brány", () => {
  const forbidden = [[/auth\.json/, "čtení přihlašovacích údajů"], [/\bcmdline\b/, "čtení příkazových řádků procesů"], [/\benviron\b/, "čtení prostředí procesů"], [/shell\s*:\s*true/, "shell"], [/\beval\s*\(/, "eval"], [/new Function\b/, "new Function"], [/\bexecSync\b|\bexecFile(Sync)?\b|(?<![.\w])exec\s*\(/, "exec (child_process)"], [/0\.0\.0\.0/, "bind na všechna rozhraní"], [/method\s*:\s*["'](POST|PUT|DELETE|PATCH)/i, "zápisový upstream dotaz"], [/\.codex\/auth|\.claude\/\.credentials|credentials/i, "přihlašovací údaje"], [/process\.env\.[A-Z_]*TOKEN/, "token z prostředí"]];
  for (const f of files) for (const [re, why] of forbidden) assert.ok(!re.test(code(f)), `${path.relative(root, f)}: ${why}`);
});
test("žádné externí závislosti (jen node: moduly a relativní require)", () => {
  assert.ok(!fs.existsSync(path.join(root, "node_modules")));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")); assert.ok(!pkg.dependencies && !pkg.devDependencies);
  for (const f of files) for (const m of code(f).matchAll(/require\(["']([^"']+)["']\)/g)) assert.ok(m[1].startsWith("node:") || m[1].startsWith("."), `${path.relative(root, f)} → ${m[1]}`);
});
test("naslouchání výhradně přes pevné HOST 127.0.0.1; spawn jen v system.js a bez shellu", () => {
  const srv = code(path.join(root, "src", "server.js")); assert.match(srv, /server\.listen\(config\.port, HOST/);
  assert.match(code(path.join(root, "src", "config.js")), /const HOST = "127\.0\.0\.1"/);
  for (const f of files) if (/child_process/.test(code(f))) assert.equal(path.basename(f), "system.js");
});
test("jediný zdroj HTTP volání ven je upstream.js (GET, pevná tabulka) a SSE odběr v manager.js", () => {
  for (const f of files) if (/http\.request\(|http\.get\(/.test(code(f))) assert.ok(["upstream.js", "manager.js"].includes(path.basename(f)), path.relative(root, f));
  assert.match(code(path.join(root, "src", "upstream.js")), /method: "GET"/);
});
