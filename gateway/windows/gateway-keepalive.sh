#!/usr/bin/env bash
# Drží bránu AI MONITOR Mobile běžící (a tím i distribuci WSL). Spouští se nejvýše jednou.
# AI MONITOR tento skript NESPOUŠTÍ. Zastavení: windows/autostart.sh stop
set -uo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="${AMM_DATA_DIR:-${HOME}/.ai-monitor-mobile}"
LOG="${DATA_DIR}/gateway.log"
PID_FILE="${DATA_DIR}/keepalive.pid"
umask 077
mkdir -p "${DATA_DIR}"
exec 9>"${DATA_DIR}/keepalive.lock"
flock -n 9 || exit 0

# Spuštění z Windows nenačítá ~/.bashrc; Node z nvm je třeba doplnit (stejně jako AI MONITOR).
if ! command -v node >/dev/null 2>&1; then
  export NVM_DIR="${NVM_DIR:-${HOME}/.nvm}"
  # shellcheck disable=SC1091
  [[ -s "${NVM_DIR}/nvm.sh" ]] && . "${NVM_DIR}/nvm.sh" >/dev/null
fi
command -v node >/dev/null 2>&1 || { echo "$(date -Is) Node.js nebyl nalezen" >>"${LOG}"; exit 1; }
# Interop: PATH ze služby nemusí obsahovat Windows adresáře.
command -v powershell.exe >/dev/null 2>&1 || export PATH="${PATH}:/mnt/c/Windows/System32/WindowsPowerShell/v1.0"

echo $$ >"${PID_FILE}"
child=""
stop() { [[ -n "${child}" ]] && kill "${child}" 2>/dev/null && wait "${child}" 2>/dev/null; rm -f "${PID_FILE}"; exit 0; }
trap stop TERM INT HUP

delay=2
while true; do
  [[ -f "${LOG}" && $(stat -c %s "${LOG}") -gt 1048576 ]] && mv -f "${LOG}" "${LOG}.1"
  started=$SECONDS
  node "${ROOT_DIR}/bin/amm.js" serve >>"${LOG}" 2>&1 9>&- &
  child=$!
  wait "${child}"
  code=$?
  child=""
  [[ ${code} -eq 3 ]] && break            # port už obsluhuje jiná instance
  (( SECONDS - started > 300 )) && delay=2
  echo "$(date -Is) brána skončila kódem ${code}, restart za ${delay} s" >>"${LOG}"
  sleep "${delay}" 9>&- &
  wait $!
  (( delay = delay < 60 ? delay * 2 : 60 ))
done
rm -f "${PID_FILE}"
