"use strict";
// Skutečné údaje hostitele Windows přes interop. Příkaz je PEVNÝ (žádný vstup z požadavku).
const { spawn } = require("node:child_process");
const { count, clampPct, finite } = require("../util");

// Optimalizovaný skript (měřeno v G1: ≈ 2 s; CIM varianta 3–3,6 s). Získává jen 8 čísel.
const SCRIPT = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public class HM{
[StructLayout(LayoutKind.Sequential)]public struct S{public uint l;public uint load;public ulong tp;public ulong ap;public ulong tpf;public ulong apf;public ulong tv;public ulong av;public ulong ae;}
[DllImport("kernel32.dll")]public static extern bool GlobalMemoryStatusEx(ref S s);
[DllImport("kernel32.dll")]public static extern ulong GetTickCount64();
[DllImport("kernel32.dll")]public static extern bool GetSystemTimes(out long i,out long k,out long u);
public static string Ram(){var s=new S();s.l=64;GlobalMemoryStatusEx(ref s);return (s.tp>>20)+","+(s.ap>>20);}
public static int Cpu(){long i1,k1,u1,i2,k2,u2;GetSystemTimes(out i1,out k1,out u1);System.Threading.Thread.Sleep(300);GetSystemTimes(out i2,out k2,out u2);long idle=i2-i1,tot=(k2-k1)+(u2-u1);return tot>0?(int)(100-100*idle/tot):-1;}
}
'@
$r=(([HM]::Ram()) -split ',')
$p=[Windows.Forms.SystemInformation]::PowerStatus
$d=[IO.DriveInfo]::new('C')
$bat=$p.BatteryLifePercent; $hasBat=($p.BatteryChargeStatus -notmatch 'NoSystemBattery') -and $bat -le 1
[pscustomobject]@{ramTotalMb=[int]$r[0];ramFreeMb=[int]$r[1];cpuPercent=[HM]::Cpu();diskFreeGb=[int]($d.AvailableFreeSpace/1GB);diskTotalGb=[int]($d.TotalSize/1GB);batteryPercent=$(if($hasBat){[int]($bat*100)}else{$null});onAc=($p.PowerLineStatus -eq 'Online');uptimeSeconds=[int]([HM]::GetTickCount64()/1000)}|ConvertTo-Json -Compress
`;
const ENCODED = Buffer.from(SCRIPT, "utf16le").toString("base64");

function runPowerShell(binary, { timeoutMs = 8000, args } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args || ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", ENCODED], { stdio: ["ignore", "pipe", "ignore"], shell: false, windowsHide: true });
    let out = "", done = false;
    const finish = (fn, v) => { if (!done) { done = true; clearTimeout(timer); fn(v); } };
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish(reject, Object.assign(new Error("PowerShell timeout"), { code: "ETIMEDOUT" })); }, timeoutMs);
    child.stdout.on("data", (c) => { out += c; if (out.length > 2048) { child.kill("SIGKILL"); finish(reject, new Error("Výstup je příliš velký")); } });
    child.on("error", (e) => finish(reject, e));
    child.on("close", (code) => (code === 0 ? finish(resolve, out) : finish(reject, new Error(`PowerShell skončil kódem ${code}`))));
  });
}

function parse(text) {
  const raw = JSON.parse(String(text).trim().replace(/^﻿/, ""));
  const gb = (v) => (finite(v) && v >= 0 ? Math.floor(v) : null);
  const host = { cpuPercent: clampPct(raw.cpuPercent), ramTotalMb: gb(raw.ramTotalMb), ramFreeMb: gb(raw.ramFreeMb), diskFreeGb: gb(raw.diskFreeGb), diskTotalGb: gb(raw.diskTotalGb), uptimeSeconds: gb(raw.uptimeSeconds) };
  for (const [k, v] of Object.entries(host)) if (v == null) throw new Error(`Neplatná hodnota ${k}`); // raději chyba než nepravdivé 0
  host.batteryPercent = raw.batteryPercent == null ? null : clampPct(raw.batteryPercent);
  host.onAc = typeof raw.onAc === "boolean" ? raw.onAc : null;
  return { host };
}

// Přihlašovací jméno Tailscale hostitele (jen pro zápis do místní konfigurace brány; nikam se neposílá).
const LOGIN_SCRIPT = `
$ErrorActionPreference='Stop'
$exe = Join-Path $env:ProgramFiles 'Tailscale\\tailscale.exe'
$s = (& $exe status --json) | Out-String | ConvertFrom-Json
$u = $s.User.PSObject.Properties | Where-Object { $_.Name -eq [string]$s.Self.UserID } | Select-Object -First 1
[Console]::Out.Write($u.Value.LoginName)
`;
async function readTailscaleLogin(binary) {
  const out = await runPowerShell(binary, { args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(LOGIN_SCRIPT, "utf16le").toString("base64")], timeoutMs: 15000 });
  return out.trim();
}

function create({ config, clock = Date.now }) {
  return {
    name: "system", def: "system", needs: "none", heavy: false, ttlMs: config.ttlSeconds.system * 1000,
    async collect() { return { data: parse(await runPowerShell(config.powershell, { args: config.powershellArgs })), asOf: clock() }; },
  };
}
module.exports = { create, parse, runPowerShell, readTailscaleLogin, SCRIPT, ENCODED };
