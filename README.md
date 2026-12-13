# AI MONITOR Mobile

Read-only mobile dashboard for AI coding agents (Codex, Claude Code) running on your own PC: usage limits, agent state, tokens, working time, projects and machine health. Companion to [AI MONITOR](https://github.com/Ax-For/session-observer) (a modified Session Observer). Developed with AI assistance (Claude, Codex). The UI is in Czech.

```
Android app ── Tailscale (HTTPS, tailnet only) ──> gateway 127.0.0.1:8799 ──> AI MONITOR 127.0.0.1:8788
```

## Parts

- `gateway/` – Node.js, no dependencies, listens on loopback only, `GET` only. See `gateway/README.md`.
- `android/` – Kotlin + Jetpack Compose, Android 8+.

## Security design

- Only aggregates and project names leave the PC: no conversations, prompts, source code, credentials or full paths. The response is built from an allow-list and validated against a JSON schema.
- Per-device token (only its SHA-256 is stored), optional Tailscale login and device-IP allow-list, rate limit and lockout.
- The app keeps the token and last snapshot encrypted with an Android Keystore key, excludes them from backups, does not follow redirects and locks itself with biometrics or PIN.
- Never expose the gateway with Tailscale Funnel or a public port.

This is a personal project without a security audit or warranty.

## Setup (česky)

Ověřeno na: Windows + WSL2 (Ubuntu 26.04), Node.js 26, Java 21, Android SDK 37, Gradle 9.7.1, AGP 9.4.1, Kotlin 2.2.10, Tailscale, telefon Samsung.

### 1. Počítač
1. Spusťte AI MONITOR v bezpečném režimu na `127.0.0.1:8788` (`./manage-dev.sh start`).
2. Ve složce `gateway/`: `node bin/amm.js serve`. Brána nemá žádné závislosti, není potřeba `npm install`.

Údaje o počítači (procesor, paměť, disk, baterie) se čtou přes `powershell.exe`, tedy jen ve WSL.

### 2. Tailscale
1. Nainstalujte Tailscale na Windows i telefon a přihlaste se stejným účtem.
2. PC v administraci přejmenujte na neutrální název (po zapnutí HTTPS je vidět ve veřejných záznamech certifikátů).
3. Zapněte MagicDNS, HTTPS Certificates a schvalování zařízení.
4. Omezte přístup telefonu na port 443, viz níže.
5. Na Windows: `tailscale serve --bg --https=443 http://127.0.0.1:8799`. **Nikdy `funnel`.**

```jsonc
// Access controls – IP nahraďte vlastními. Nahrazuje výchozí „povolit vše“.
{
  "hosts": { "pc": "100.0.0.1", "phone": "100.0.0.2" },
  "grants": [{ "src": ["phone"], "dst": ["pc"], "ip": ["tcp:443"] }]
}
```

### 3. Zabezpečení brány a spárování
```bash
node bin/amm.js config allow-login --from-tailscale   # jen váš účet
node bin/amm.js config allow-device <IPv4 telefonu> <IPv6 telefonu>
node bin/amm.js token add phone                       # token se ukáže jen jednou
windows/autostart.sh install                          # volitelně: spouštění po přihlášení do Windows
windows/autostart.sh start
```
Token neposílejte e-mailem ani chatem. Po změně nastavení bránu restartujte.

### 4. Telefon
Sestavte APK (níže), nainstalujte ho a zadejte adresu `https://<pc>.<tailnet>.ts.net` a token. Aktualizace musí být podepsána stejným klíčem jako předchozí instalace.

## Build

APK: `android/app/build/outputs/apk/release/app-release.apk` (signed with your local debug key; for personal use only).

```bash
cd gateway && npm test
cd android && ./gradlew testDebugUnitTest assembleRelease   # needs Android SDK 37
```

## License

MIT, see `LICENSE` and `THIRD_PARTY_NOTICES.md`.
