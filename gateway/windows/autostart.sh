#!/usr/bin/env bash
# Automatické spuštění brány po přihlášení do Windows (zástupce ve složce Po spuštění; bez práv správce).
#   install | remove | start | stop | status
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="${AMM_DATA_DIR:-${HOME}/.ai-monitor-mobile}"
PID_FILE="${DATA_DIR}/keepalive.pid"
NAME="AI MONITOR Mobile brana"
DISTRO="${WSL_DISTRO_NAME:-Ubuntu}"
POWERSHELL="$(command -v powershell.exe || echo /mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe)"
ARGS="--headless wsl.exe -d ${DISTRO} --exec /bin/bash \"${ROOT_DIR}/windows/gateway-keepalive.sh\""
[[ "${ROOT_DIR}${DISTRO}" == *[\'\"\$\`]* ]] && { echo "Nepodporované znaky v cestě." >&2; exit 1; }

ps_run() { (cd /mnt/c && "${POWERSHELL}" -NoLogo -NoProfile -NonInteractive -Command "$1") | tr -d '\r'; }
LNK="(Join-Path ([Environment]::GetFolderPath('Startup')) '${NAME}.lnk')"
running() { [[ -f "${PID_FILE}" ]] && kill -0 "$(cat "${PID_FILE}" 2>/dev/null)" 2>/dev/null && grep -q gateway-keepalive "/proc/$(cat "${PID_FILE}")/cmdline" 2>/dev/null; }

case "${1:-status}" in
  install)
    ps_run "\$l=(New-Object -ComObject WScript.Shell).CreateShortcut(${LNK}); \$l.TargetPath=\"\$env:SystemRoot\\System32\\conhost.exe\"; \$l.Arguments='${ARGS}'; \$l.WindowStyle=7; \$l.Description='Read-only brana AI MONITOR Mobile (127.0.0.1:8799)'; \$l.Save()"
    echo "Autostart zapnut. Vypnutí: $0 remove (nebo Správce úloh > Aplikace po spuštění)." ;;
  remove)
    ps_run "Remove-Item -LiteralPath ${LNK} -ErrorAction SilentlyContinue"
    echo "Autostart vypnut. Běžící bránu zastavíte: $0 stop" ;;
  start)
    running && { echo "Brána už běží."; exit 0; }
    ps_run "Start-Process -WindowStyle Hidden -FilePath conhost.exe -ArgumentList '${ARGS}'"
    for _ in $(seq 1 20); do running && break; sleep 0.5; done
    running && echo "Spuštěno." || { echo "Nepodařilo se spustit; viz ${DATA_DIR}/gateway.log" >&2; exit 1; } ;;
  stop)
    running || { echo "Brána z autostartu neběží."; exit 0; }
    kill "$(cat "${PID_FILE}")"
    for _ in $(seq 1 20); do running || break; sleep 0.5; done
    echo "Zastaveno." ;;
  status)
    echo "autostart: $(ps_run "if (Test-Path -LiteralPath ${LNK}) {'zapnut'} else {'vypnut'}")"
    running && echo "proces: běží (PID $(cat "${PID_FILE}"))" || echo "proces: neběží"
    ss -ltn | grep -q '127.0.0.1:8799 ' && echo "port 8799: naslouchá" || echo "port 8799: nenaslouchá" ;;
  *) echo "Použití: $0 install|remove|start|stop|status" >&2; exit 2 ;;
esac
