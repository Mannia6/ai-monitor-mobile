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

## Build

```bash
cd gateway && npm test
cd android && ./gradlew testDebugUnitTest assembleRelease   # needs Android SDK 37
```

## License

MIT, see `LICENSE` and `THIRD_PARTY_NOTICES.md`.
