# AI MONITOR Mobile – gateway

**English** | [Čeština](README.cs.md)

A separate **read-only** gateway between the mobile client and AI MONITOR. Node ≥ 22.15, **no external dependencies**, listens **only on `127.0.0.1:8799`**. Command-line messages are currently Czech.

```bash
# 1. configuration first (the gateway does not start without config.json)
node bin/amm.js config allow-login --from-tailscale
node bin/amm.js config allow-device <phone IPv4> <phone IPv6>
#    ...or deliberately token only, without account and device checks:  node bin/amm.js config clear-login

# 2. token, then start
node bin/amm.js token add phone                # create a device token (shown only once)
node bin/amm.js serve                          # start the gateway (manually, no autostart)
curl -H "Authorization: Bearer <token>" http://127.0.0.1:8799/v1/snapshot

node bin/amm.js projects import <export.json>            # dry run (default; only from instance 127.0.0.1:8788)
node bin/amm.js projects import <export.json> --apply    # write (.bak backup, atomic, 0600)
node bin/amm.js projects name /path/to/folder "Custom name"

npm test                                       # tests, no network beyond loopback
node scripts/verify-against-monitor.js         # statistics match a live AI MONITOR (GET only)
node scripts/measure.js                        # gateway overhead (starts its own gateway process)
```

Data directory: `~/.ai-monitor-mobile/` (0700; `config.json`, `tokens.json` – SHA-256 hashes only, `salt`, `projects-meta.json`, `last-good.json`). Optional variables: `AMM_DATA_DIR`, `AMM_PORT` (≥ 1024), `AMM_UPSTREAM` (loopback HTTP only).

Edit `config.json` with the `config …` commands. Options added by hand, e.g. `{"projectNames":"anonymous","idleMinutes":10,"ttlSeconds":{"usage":60}}` (`projectNames` is `"basename"` or `"anonymous"`), go next to the existing keys. An unknown key or a bad value stops the gateway. Without `config.json` the gateway does not start. The check happens at start: damaging the file later does not stop a running gateway, which keeps the settings it loaded. A renamed project may still be sent under its old name while the desktop monitor is unreachable, until the gateway is restarted or the monitor is back.

Lost or leaked token: `token revoke <id>` works even with a broken configuration, and a running gateway stops accepting it within two seconds.

The gateway **never** forwards conversations, prompts, source code, credentials or full paths, never calls anything but GET, accepts no commands, listens on nothing but loopback and writes nothing outside its data directory.
