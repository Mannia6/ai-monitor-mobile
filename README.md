# AI MONITOR Mobile

Read-only mobile dashboard for AI coding agents (Codex, Claude Code) running on your own PC: usage limits, agent state, tokens, working time, projects and machine health. Companion to the desktop AI MONITOR, a modified fork of [Session Observer](https://github.com/Ax-For/session-observer) by Ax-For, published by the same author as a separate repository (version 0.1.1 based on upstream commit `85e84134`). You need that fork: the original project has no `manage-dev.sh` and lacks some of the API the gateway reads. Developed with AI assistance (Claude, Codex). The UI is in Czech.

```
Android app ── Tailscale (HTTPS, tailnet only) ──> gateway 127.0.0.1:8799 ──> AI MONITOR 127.0.0.1:8788
```

## Parts

- `gateway/` – Node.js 22.15+, no dependencies, listens on loopback only, `GET`/`HEAD` only. See `gateway/README.md`.
- `android/` – Kotlin + Jetpack Compose, Android 8+.

## Security design

- **What leaves the PC:** usage limits, token and time totals, agent process state, system metrics (CPU, memory, disk, battery, uptime) and project names. No conversations, prompts, source code or credentials. Names containing a path are replaced; `"projectNames": "anonymous"` replaces every name, including imported ones. The response is built from an allow-list and validated against a JSON schema. A project name you choose is free text – do not put secrets in it. Renaming on the PC does not erase what the phone has cached until its next successful refresh.
- **What the gateway reads:** the desktop API on loopback, `/proc` (process name, start time, working directory), Claude Code limits file and log timestamps, and as a fallback the tail of Codex logs (rate limits only).
- **Access:** per-device token (only its SHA-256 is stored), optional Tailscale login and device-IP allow-list, rate limit and lockout. A damaged `config.json` stops the gateway instead of dropping the restrictions.
- **The app** keeps the token and last snapshot encrypted with an Android Keystore key, excludes them from backups, does not follow redirects, refuses to pair on a phone without a screen lock and locks itself with biometrics or PIN.
- **Trust boundary:** designed for a PC used by one trusted person. Another local process can reach the loopback ports and can forge the identity headers that Tailscale Serve normally sets; the token is what protects the gateway there, and the desktop monitor has no authentication in this mode.
- Never expose the gateway with Tailscale Funnel or a public port.

This is a personal project without warranty.

## Setup (česky)

Ověřeno na: Windows + WSL2 (Ubuntu 26.04), Node.js 26, Java 21, Android SDK 37, Gradle 9.7.1, AGP 9.4.1, Kotlin 2.2.10, Tailscale, telefon Samsung.

### 1. Tailscale (instalace a přihlášení)
1. Nainstalujte Tailscale na Windows i telefon, stejný účet.
2. PC přejmenujte na neutrální název (po zapnutí HTTPS je vidět ve veřejných záznamech certifikátů).
3. Zapněte MagicDNS, HTTPS Certificates a schvalování zařízení.
4. Omezte telefon na port 443. **Nejdřív si uložte kopii současných pravidel.** Výchozí pravidlo „povolit vše“ je potřeba nahradit a tím se změní přístup i ostatním zařízením v tailnetu; ty doplňte vlastními pravidly. Návrat = obnovit uloženou kopii.

```jsonc
// Access controls. 100.x.y.z nahraďte adresami ze stránky Machines.
{
  "hosts": { "pc": "100.x.y.z", "phone": "100.x.y.z" },
  "grants": [{ "src": ["phone"], "dst": ["pc"], "ip": ["tcp:443"] }]
}
```

### 2. Nastavení brány, potom spuštění
Příkazy se spouštějí ve složce `gateway/` (`cd gateway`, po dokončení `cd ..`). Brána nemá závislosti, `npm install` není potřeba.

```bash
node bin/amm.js config allow-login --from-tailscale          # jen váš účet (po přihlášení Tailscale)
node bin/amm.js config allow-device <IPv4 telefonu> <IPv6 telefonu>
node bin/amm.js config show                                   # zkontrolujte identityCheck a allowedDevices
node bin/amm.js token add phone                               # token se ukáže jen jednou
```

Potom spusťte **jednu** instanci: buď ručně `node bin/amm.js serve`, nebo s hlídáním a spouštěním po přihlášení do Windows `windows/autostart.sh install && windows/autostart.sh start`. Po každé změně nastavení bránu restartujte; nové a odvolané tokeny se načtou do dvou sekund.

Desktopový monitor musí běžet v bezpečném režimu na `127.0.0.1:8788` (`./manage-dev.sh start` v desktopovém repozitáři). Údaje o počítači se čtou přes `powershell.exe`, tedy jen ve WSL.

### Zpřístupnění přes Tailscale Serve
Až běží brána s nastavenými omezeními. Na Windows nejdřív zkontrolujte, že port 443 nic neobsluhuje (`tailscale serve status`), potom:

```powershell
tailscale serve --bg --https=443 http://127.0.0.1:8799   # nikdy "funnel"
tailscale serve --https=443 off                          # vypnutí jen tohoto pravidla
```

Nepoužívejte `tailscale serve reset`, smazalo by i ostatní nastavení Serve na počítači.

### 3. Telefon
Telefon musí mít zámek obrazovky. Sestavte APK (níže), nainstalujte a zadejte `https://<pc>.<tailnet>.ts.net` a token. Token neposílejte e-mailem ani chatem.

## Build

```bash
(cd gateway && npm test)                                       # AI_MONITOR_DIR=<desktop repo> enables two comparison tests
(cd android && ./gradlew testDebugUnitTest assemblePersonal)   # needs Android SDK 37 and Java 17+
```

`app-personal.apk` (in `android/app/build/outputs/apk/personal/`) is signed with your local debug key, for your own phone only. `assembleRelease` produces an unsigned APK unless `android/keystore.properties` provides your release key. No binaries are distributed here; if you distribute an APK, include the licenses of the bundled libraries.

## License

MIT, see `LICENSE` and `THIRD_PARTY_NOTICES.md`.
