# AI MONITOR Mobile

**English** | [Čeština](README.cs.md)

Read-only mobile dashboard for AI coding agents (Codex, Claude Code) running on your own PC: usage limits, agent state, tokens, working time, projects and machine health. Companion to the desktop [AI MONITOR](https://github.com/Mannia6/session-observer), a modified fork of [Session Observer](https://github.com/Ax-For/session-observer) by Ax-For, published by the same author as a separate repository (version 0.1.1 based on upstream commit `85e84134`). You need that fork: the original project has no `manage-dev.sh` and lacks some of the API the gateway reads. Developed with AI assistance (Claude, Codex). The Android app is in English and switches to Czech on a Czech phone; the desktop UI and the gateway command-line messages are currently Czech.

```
Android app ── Tailscale (HTTPS, tailnet only) ──> gateway 127.0.0.1:8799 ──> AI MONITOR 127.0.0.1:8788
```

<p>
  <img src="docs/screenshots/en-overview.png" width="24%" alt="Overview">
  <img src="docs/screenshots/en-projects.png" width="24%" alt="Projects">
  <img src="docs/screenshots/en-usage.png" width="24%" alt="Usage">
  <img src="docs/screenshots/en-system.png" width="24%" alt="System">
</p>

_Android app with made-up demo data. On a Czech phone it is in Czech._

## Parts

- `gateway/` – Node.js 22.15+, no dependencies, listens on loopback only, `GET`/`HEAD` only. See `gateway/README.md`.
- `android/` – Kotlin + Jetpack Compose, Android 8+.

## Security design

- **What leaves the PC:** usage limits, token and time totals, agent process state, system metrics (CPU, memory, disk, battery, uptime) and project names. No conversations, prompts, source code or credentials. Names containing a path are replaced; `"projectNames": "anonymous"` replaces every name, including imported ones. The response is built from an allow-list and validated against a JSON schema. A project name you choose is free text – do not put secrets in it. Renaming on the PC does not erase what the phone has cached until its next successful refresh.
- **What the gateway reads:** the desktop API on loopback, `/proc` (process name, start time, working directory), Claude Code limits file and log timestamps, and as a fallback the tail of Codex logs (rate limits only).
- **Access:** per-device token (only its SHA-256 is stored), optional Tailscale login and device-IP allow-list, rate limit and lockout. The gateway does not start without a valid `config.json`, so a damaged file cannot silently drop the restrictions (an already running process keeps what it loaded).
- **The app** keeps the token and last snapshot encrypted with an Android Keystore key, excludes them from backups, does not follow redirects, refuses to pair on a phone without a screen lock and locks itself with biometrics or PIN.
- **Trust boundary:** designed for a PC used by one trusted person. Another local process can reach the loopback ports and can forge the identity headers that Tailscale Serve normally sets; the token is what protects the gateway there, and the desktop monitor has no authentication in this mode.
- Never expose the gateway with Tailscale Funnel or a public port.

This is a personal project without warranty.

## Setup

Verified on: Windows + WSL2 (Ubuntu 26.04), Node.js 26, Java 21, Android SDK 37, Gradle 9.7.1, AGP 9.4.1, Kotlin 2.2.10, Tailscale, a Samsung phone.

### 1. Tailscale (install and sign in)
1. Install Tailscale on Windows and on the phone, same account.
2. Rename the PC to a neutral name (once HTTPS is enabled, the name appears in public certificate logs).
3. Enable MagicDNS, HTTPS Certificates and device approval.
4. Limit the phone to port 443. **Save a copy of your current access rules first.** The default "allow all" rule has to be replaced, which also changes access for other devices in your tailnet; add your own rules for those. To roll back, restore the saved copy.

```jsonc
// Access controls. Replace 100.x.y.z with the addresses from the Machines page.
{
  "hosts": { "pc": "100.x.y.z", "phone": "100.x.y.z" },
  "grants": [{ "src": ["phone"], "dst": ["pc"], "ip": ["tcp:443"] }]
}
```

### 2. Configure the gateway, then start it
Run the commands in `gateway/` (`cd gateway`, afterwards `cd ..`). The gateway has no dependencies, no `npm install` is needed.

```bash
node bin/amm.js config allow-login --from-tailscale          # your account only (after signing in to Tailscale)
node bin/amm.js config allow-device <phone IPv4> <phone IPv6>
node bin/amm.js config show                                   # check identityCheck and allowedDevices
node bin/amm.js token add phone                               # the token is shown only once
```

Then start **one** instance: either manually with `node bin/amm.js serve`, or supervised and started after Windows sign-in with `windows/autostart.sh install && windows/autostart.sh start`. Restart the gateway after every configuration change; new and revoked tokens are picked up within two seconds.

The desktop monitor has to run in safe mode on `127.0.0.1:8788` (`./manage-dev.sh start` in the desktop repository). Machine data is read through `powershell.exe`, so only under WSL.

### Expose it with Tailscale Serve
Do this once the gateway runs with the restrictions in place. On Windows, first check that nothing serves port 443 (`tailscale serve status`), then:

```powershell
tailscale serve --bg --https=443 http://127.0.0.1:8799   # never "funnel"
tailscale serve --bg --https=443 off                          # turns off just this rule
```

Do not use `tailscale serve reset`; it would delete all other Serve settings on the computer.

### 3. Phone
The phone needs a screen lock. Build the APK (below), install it and enter `https://<pc>.<tailnet>.ts.net` and the token. Do not send the token by e-mail or chat.

## Build

```bash
(cd gateway && npm test)                                       # AI_MONITOR_DIR=<desktop repo> enables two comparison tests
(cd android && ./gradlew testDebugUnitTest assemblePersonal)   # needs Android SDK 37 and Java 17+
```

`app-personal.apk` (in `android/app/build/outputs/apk/personal/`) is signed with your local debug key, for your own phone only. `assembleRelease` produces an unsigned APK unless `android/keystore.properties` provides your release key. No binaries are distributed here; if you distribute an APK, include the licenses of the bundled libraries.

## License

MIT, see `LICENSE` and `THIRD_PARTY_NOTICES.md`.
