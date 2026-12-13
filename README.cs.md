# AI MONITOR Mobile

[English](README.md) | **Čeština**

Mobilní přehled (jen pro čtení) o AI agentech na vašem počítači (Codex, Claude Code): limity, stav agentů, tokeny, odpracovaný čas, projekty a stav počítače. Doplněk desktopového [AI MONITORU](https://github.com/Mannia6/session-observer), upraveného forku [Session Observer](https://github.com/Ax-For/session-observer) od Ax-For, který stejný autor zveřejňuje v samostatném repozitáři (verze 0.1.1 založená na commitu `85e84134`). Ten fork potřebujete: původní projekt nemá `manage-dev.sh` a chybí mu část API, které brána čte. Vyvíjeno s pomocí AI (Claude, Codex). Android aplikace je anglicky a na českém telefonu česky; desktopové rozhraní a hlášky brány jsou česky.

```
Android aplikace ── Tailscale (HTTPS, jen tailnet) ──> brána 127.0.0.1:8799 ──> AI MONITOR 127.0.0.1:8788
```

<p>
  <img src="docs/screenshots/telefon-prehled.jpg" width="24%" alt="Přehled">
  <img src="docs/screenshots/cs-projects.png" width="24%" alt="Projekty">
  <img src="docs/screenshots/telefon-spotreba.jpg" width="24%" alt="Spotřeba">
  <img src="docs/screenshots/telefon-system.jpg" width="24%" alt="Systém">
</p>

_Přehled, Spotřeba a Systém jsou snímky ze skutečného telefonu. Projekty mají vymyšlená ukázková data._

## Části

- `gateway/` – Node.js 22.15+, bez závislostí, jen loopback, jen `GET`/`HEAD`. Viz `gateway/README.cs.md`.
- `android/` – Kotlin + Jetpack Compose, Android 8+.

## Zabezpečení

- **Co opouští počítač:** limity, součty tokenů a času, stav procesů agentů, údaje o počítači (procesor, paměť, disk, baterie, doba běhu) a názvy projektů. Žádné konverzace, prompty, zdrojové kódy ani přihlašovací údaje. Názvy obsahující cestu se nahrazují; `"projectNames": "anonymous"` nahrazuje všechny včetně importovaných. Odpověď se skládá z povolených polí a ověřuje proti JSON schématu. Vlastní název projektu je volný text – nedávejte do něj tajné údaje. Přejmenování na počítači nesmaže kopii v telefonu do další úspěšné obnovy.
- **Co brána čte:** API desktopu na loopbacku, `/proc` (jméno procesu, čas spuštění, pracovní adresář), soubor limitů Claude Code a časy logů, v záloze konec logů Codexu (jen limity).
- **Přístup:** token pro každé zařízení (ukládá se jen SHA-256), volitelně povolený Tailscale účet a IP zařízení, omezení počtu dotazů a zámek po chybách. Bez platného `config.json` se brána nespustí, poškozený soubor tak omezení tiše nevypne (už běžící proces drží, co načetl).
- **Aplikace** ukládá token a poslední snímek šifrované klíčem z Android Keystore, nezálohuje je, nenásleduje přesměrování, bez zámku obrazovky se nespáruje a zamyká se otiskem nebo PINem.
- **Hranice důvěry:** pro počítač, který používá jeden důvěryhodný člověk. Jiný místní proces se dostane na loopback a může podvrhnout hlavičky identity od Tailscale Serve; bránu tam chrání token a desktopový monitor v tomto režimu přihlášení nemá.
- Bránu nikdy nevystavujte přes Tailscale Funnel ani veřejný port.

Osobní projekt bez záruky.

## Zprovoznění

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
tailscale serve --bg --https=443 off                          # vypnutí jen tohoto pravidla
```

Nepoužívejte `tailscale serve reset`, smazalo by i ostatní nastavení Serve na počítači.

### 3. Telefon
Telefon musí mít zámek obrazovky. Sestavte APK (níže), nainstalujte a zadejte `https://<pc>.<tailnet>.ts.net` a token. Token neposílejte e-mailem ani chatem.

## Sestavení

```bash
(cd gateway && npm test)                                       # AI_MONITOR_DIR=<repozitář desktopu> zapne dva porovnávací testy
(cd android && ./gradlew testDebugUnitTest assemblePersonal)   # vyžaduje Android SDK 37 a Javu 17+
```

`app-personal.apk` (v `android/app/build/outputs/apk/personal/`) je podepsané místním ladicím klíčem, jen pro vlastní telefon. `assembleRelease` vytvoří nepodepsané APK, dokud vydavatelský klíč nedodá `android/keystore.properties`. Hotové soubory se tu nezveřejňují; pokud APK šíříte, přiložte licence knihoven.

## Licence

MIT, viz `LICENSE` a `THIRD_PARTY_NOTICES.md`.
