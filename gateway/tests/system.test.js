"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { parse, runPowerShell, SCRIPT, ENCODED } = require("../src/collectors/system");
const { validate } = require("../src/validate");
const { SNAPSHOT_SCHEMA } = require("../src/server");

const good = { ramTotalMb: 16291, ramFreeMb: 4870, cpuPercent: 63, diskFreeGb: 168, diskTotalGb: 476, batteryPercent: 89, onAc: true, uptimeSeconds: 50904 };

test("parse: whitelist polí, přísná validace; cizí pole se zahodí; chybná hodnota = chyba (ne nula)", () => {
  assert.deepEqual(parse(JSON.stringify({ ...good, extra: "TAJNÉ" })).host, good);
  assert.equal(parse(JSON.stringify({ ...good, batteryPercent: null })).host.batteryPercent, null);
  for (const bad of [{ cpuPercent: -1 }, { cpuPercent: 101 }, { ramTotalMb: "x" }, { uptimeSeconds: null }]) assert.throws(() => parse(JSON.stringify({ ...good, ...bad })));
  assert.throws(() => parse("není json")); assert.deepEqual(validate(SNAPSHOT_SCHEMA, "#/$defs/system", parse(JSON.stringify(good))), []);
});
test("runPowerShell: timeout ukončí proces; příliš velký výstup se odmítne; nenulový kód = chyba", async () => {
  await assert.rejects(runPowerShell(process.execPath, { timeoutMs: 200, args: ["-e", "setTimeout(()=>{},5000)"] }), /timeout/);
  await assert.rejects(runPowerShell(process.execPath, { args: ["-e", "process.stdout.write('x'.repeat(5000))"] }), /velký/);
  await assert.rejects(runPowerShell(process.execPath, { args: ["-e", "process.exit(3)"] }), /kódem 3/);
  assert.equal(await runPowerShell(process.execPath, { args: ["-e", "process.stdout.write('{}')"] }), "{}");
});
test("příkaz je pevný: skript nemá žádný vstup z prostředí/argumentů a je kódován jako UTF-16LE base64", () => {
  assert.equal(Buffer.from(ENCODED, "base64").toString("utf16le"), SCRIPT);
  assert.ok(!/\$args|\$env:|Read-Host|Invoke-Expression|iex |Start-Process|Invoke-WebRequest|Set-|Remove-|New-Item/i.test(SCRIPT), "skript je jen čtecí");
  assert.ok(ENCODED.length < 8000);
});
test("skutečný PowerShell hostitele Windows vrací platné hodnoty (přeskočeno, pokud není k dispozici)", { skip: spawnSync("sh", ["-c", "command -v powershell.exe"]).status !== 0 && "powershell.exe není k dispozici" }, async () => {
  const t0 = Date.now(); const out = parse(await runPowerShell("powershell.exe")); const ms = Date.now() - t0;
  assert.ok(out.host.ramTotalMb > 1000 && out.host.diskTotalGb > 10 && out.host.uptimeSeconds > 10); assert.ok(out.host.cpuPercent >= 0 && out.host.cpuPercent <= 100);
  assert.ok(ms < 8000, `trvalo ${ms} ms`); assert.deepEqual(validate(SNAPSHOT_SCHEMA, "#/$defs/system", out), []);
});
