#!/usr/bin/env bash
# Kontrola, co je z PC dostupné: brána a AI MONITOR jen na loopbacku, Serve jen 443 -> brána, Funnel vypnutý.
# Jen čte; nic nenastavuje. Výstup neobsahuje jména stroje ani účtu.
set -uo pipefail
fail=0
ok()  { echo "OK   $1"; }
bad() { echo "CHYBA $1"; fail=1; }
info(){ echo "--   $1"; }
ps_run() { (cd /mnt/c && powershell.exe -NoLogo -NoProfile -NonInteractive -Command "$1") 2>/dev/null | tr -d '\r'; }

wsl_bad="$(ss -ltnH | awk '$4 ~ /:(8787|8788|8799)$/ && $4 !~ /^(127\.0\.0\.1|\[::1\]):/ {print $4}')"
[[ -z "${wsl_bad}" ]] && ok "WSL: porty 8787/8788/8799 naslouchají jen na loopbacku" || bad "WSL: naslouchá mimo loopback: ${wsl_bad}"

win="$(ps_run 'Get-NetTCPConnection -State Listen -LocalPort 8787,8788,8799 -ErrorAction SilentlyContinue | % { "$($_.LocalAddress):$($_.LocalPort)" }')"
win_bad="$(echo "${win}" | grep -vE '^(127\.0\.0\.1|::1):' | grep . || true)"
[[ -z "${win_bad}" ]] && ok "Windows: porty 8787/8788/8799 jen na loopbacku" || bad "Windows: naslouchá mimo loopback: ${win_bad}"

ts='$e=Join-Path $env:ProgramFiles "Tailscale\tailscale.exe"; if(-not (Test-Path $e)){"missing"; exit}'
serve="$(ps_run "${ts}; & \$e serve status --json")"
if [[ "${serve}" == missing ]]; then
  info "Tailscale není nainstalován – vzdálený přístup neexistuje"
else
  # Vypíše jen porty, cíle a příznak Funnelu (bez jmen).
  summary="$(printf '%s' "${serve}" | python3 -c '
import json,sys
try: d=json.loads(sys.stdin.read() or "{}")
except Exception: print("nečitelné"); sys.exit()
tcp=sorted((d.get("TCP") or {}).keys())
targets=sorted({h.get("Proxy") or "jiný obsah" for w in (d.get("Web") or {}).values() for h in (w.get("Handlers") or {}).values()})
funnel=any((d.get("AllowFunnel") or {}).values())
print(";".join(tcp), ";".join(targets), "funnel=%s"%funnel, sep="|")')"
  case "${summary}" in
    "||funnel=False") info "Serve zatím není nastaven" ;;
    "443|http://127.0.0.1:8799|funnel=False") ok "Serve: jen HTTPS 443 -> 127.0.0.1:8799, Funnel vypnutý" ;;
    *) bad "Serve má neočekávané nastavení: ${summary}" ;;
  esac
fi
exit ${fail}
