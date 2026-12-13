# AI MONITOR Mobile – brána (gateway)

[English](README.md) | **Čeština**

Samostatná **read-only** brána mezi mobilním klientem a AI MONITOREM. Node ≥ 22, **bez externích závislostí**, nasloucháním **jen na `127.0.0.1:8799`**.

```bash
node bin/amm.js token add telefon              # vytvoří token zařízení (zobrazen jen jednou)
node bin/amm.js serve                          # spustí bránu (ručně, bez autostartu)
curl -H "Authorization: Bearer <token>" http://127.0.0.1:8799/v1/snapshot

node bin/amm.js projects import <export.json>            # dry-run (výchozí; jen z instance 127.0.0.1:8788)
node bin/amm.js projects import <export.json> --apply    # zápis (záloha .bak, atomicky, 0600)
node bin/amm.js projects name /cesta/ke/slozce "Vlastní název"

npm test                                       # testy, bez sítě mimo loopback
node scripts/verify-against-monitor.js         # shoda statistik s živým AI MONITOREM (jen GET)
node scripts/measure.js                        # měření režie brány (spustí vlastní proces brány)
```

Datový adresář: `~/.ai-monitor-mobile/` (0700; `config.json`, `tokens.json` – jen SHA-256 hashe, `salt`, `projects-meta.json`, `last-good.json`). Volitelné proměnné: `AMM_DATA_DIR`, `AMM_PORT` (≥ 1024), `AMM_UPSTREAM` (jen loopback HTTP).

`config.json` upravujte příkazy `config …`. Ručně přidané volby, např. `{"projectNames":"anonymous","idleMinutes":10,"ttlSeconds":{"usage":60}}` (`projectNames` je `"basename"` nebo `"anonymous"`), doplňte k existujícím klíčům. Neznámý klíč nebo vadná hodnota bránu zastaví. Bez `config.json` se brána s vydanými tokeny nespustí; režim jen s tokenem potvrdí `config clear-login`.

Ztracený nebo vyzrazený token: `token revoke <id>` funguje i s vadnou konfigurací a běžící brána ho přestane přijímat do dvou sekund.

Brána **nikdy**: nepředává konverzace/prompty/zdrojové kódy/přihlašovací údaje/úplné cesty, nevolá jinou metodu než GET, nepřijímá příkazy, nenaslouchá mimo loopback, nezapíše nic mimo svůj datový adresář.
