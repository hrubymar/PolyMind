# PolyMind

*Many minds, one workspace.*

Desktopová aplikace pro Windows a Linux, která zobrazí devět AI vedle
sebe v jednom okně: Grok, Muse, Cursor, Claude, ChatGPT, Kimi K3
(kimi.ai), DeepSeek, Gemini a Copilot, volitelně i GitHub a Azure DevOps. Postavená na Electronu, takže všechny
weby běží v plnohodnotném Chromiu a přihlášení zůstává uložené
(každý web má vlastní trvalou session).

## Co umí

- Zaškrtávátka nahoře určují, které panely jsou vidět — klidně všechny
  AI najednou, případně i GitHub a Azure DevOps (Ctrl+1 až 9 podle
  pořadí v nastavení)
- Pilulka **PolyMind** (první v liště, jako další AI, Ctrl+0) zobrazí
  speciální sloupec s composerem a historií; šířka sloupce jde táhnout
  za předěl a pamatuje se. V composeru zaškrtneš,
  do kterých AI se má zadání odeslat, a tlačítko Odeslat (nebo Ctrl+Enter)
  ho pošle do všech vybraných AI jako novou konverzaci a rovnou odešle
  k vyřešení. Stav odeslání se vypíše pod polem. Grok a Claude
  dostanou prompt předvyplněný přes ?q=, odeslání se zkouší
  důvěryhodným klikem na odesílací tlačítko, pak Enterem
  a Ctrl+Enterem; u Muse se nejdřív otevře nový postranní chat.
  Přepínač **Nová konverzace / Pokračovat** volí, jestli další prompt
  založí nová vlákna, nebo jako follow-up pokračuje v aktuálních
  konverzacích vybraných AI (rozepsaný koncept v panelu se nemaže,
  prompt se připojí za něj). Třetí režim **Štafeta** předává téma mezi
  vybranými AI v pořadí pilulek: ve stylu *kritika a oprava* první AI
  odpoví, další odpověď zkritizuje a první ji opraví (počet kol =
  počet kritiků, kteří se protočí); ve stylu *debata* AI proti sobě
  argumentují na zadaný počet kol. Odpověď se z panelu zachytí
  automaticky (čeká se na ustálení textu a zmizení tlačítka Stop),
  průběh jde zastavit tlačítkem Zastavit štafetu a každý tah se zapíše
  do historie. **Historie** uchovává posledních 100 spojených
  konverzací včetně režimu, cílových AI a adres vzniklých konverzací:
  navazující zprávy v režimu Pokračovat se stejnými AI se neukládají
  jako nová historie, ale zařadí se pod spojenou konverzaci. V historii
  jsou výchozí sbalené a rozbalí je tlačítko „▸ +N navazujících“.
  V historii jde hledat (i v navazujících zprávách), prompt znovu použít a celou
  sadu konverzací jedním klikem znovu otevřít — další prompt pak
  pokračuje v ní.
- Dole v každém AI panelu je tlačítko **Pokračuj**: po najetí nabídne
  ostatní AI a po výběru vezme celou konverzaci z otevřené obrazovky
  panelu a pošle ji do vybrané AI jako novou konverzaci s pokynem
  převzít ji, shrnout, kde se skončilo, a navrhnout další krok
  (dlouhé konverzace se zkrátí na začátek a konec). Přenos se zapíše
  do historie.
- Nastavení (⚙) se otevírá jako subokno se sekcemi **Obecné**
  (jazyk rozhraní — automaticky podle systému, výchozí angličtina,
  překlady do 16 jazyků včetně češtiny a RTL; rozdělení obrazovky na
  sloupce, řádky nebo čtverce), **AI** (pořadí AI tlačítek šipkami a
  zaškrtávátko, jestli se AI vůbec nabízí ve volbách; chování pilulek
  — více panelů vedle sebe, nebo taby), **Development** (pořadí
  GitHubu a Azure DevOps a jejich chování — panel jako část obrazovky,
  nebo přepínač přes celou obrazovku; když není vidět ani jeden dev
  panel, logický oddělovač v liště zmizí) a **Aktualizace** (verze,
  ruční kontrola). Zavře se křížkem, kliknutím mimo nebo Esc.
- Diagnostika: aplikace píše log do souboru `polymind.log` v datovém
  adresáři (Nastavení → Obecné → Diagnostika: Otevřít log / Zobrazit ve
  složce, cesta je tam vypsaná). Zapisuje start aplikace, výsledky
  odeslání (broadcast/štafeta/Pokračuj), zachycené odpovědi štafety
  a chyby panelů; soubor se při 2 MB rotuje. Obsahuje krátké úryvky
  promptů a odpovědí — před odesláním k analýze si ho projdi.
  Panely na pozadí neusínají (vypnutý background throttling
  i Chromium uspávání překrytých oken) a notifikace z panelů jsou
  povolené. Muse panel navíc dostává každou minutu keepalive
  a nečinný (bez konceptu a běžící odpovědi) se po 10 minutách sám
  obnoví, aby notifikace a žádosti o schválení nečekaly na ruční
  refresh; vypnout to jde v Nastavení → Obecné → Diagnostika.
- Azure DevOps panel jde přes přihlašovací vstup
  `app.vssps.visualstudio.com/_signin`, který po přihlášení vrátí na
  https://dev.azure.com/ — samotné dev.azure.com nepřihlášeného
  přesměruje na marketingovou stránku. Microsoft/Azure přihlašování
  běží přímo v panelu, ne ve výchozím prohlížeči.
- Autoupdate: aplikace po startu a každé 4 hodiny zkontroluje
  GitHub Releases tohoto repozitáře. Když je novější verze, ukáže
  proužek nahoře a po kliknutí stáhne a nainstaluje instalátor pro
  danou platformu (Windows `.exe`, Linux `.deb` přes `pkexec`,
  AppImage přepíše sama sebe). Ruční kontrola i číslo verze jsou
  v Nastavení → Aktualizace.
- Dvojklik na pilulku otevře panel přes celou obrazovku stejně jako
  GitHub/Azure v režimu „přes celou obrazovku“; odškrtnutí pilulky
  nebo další dvojklik vrátí původní panely. GitHub a Azure DevOps
  jsou v liště oddělené čárou od AI. Buy me a coffee (ko-fi.com/hrubymar) a Nastavení
  jsou jen ikony. Křížek vedle domečku v hlavičce panel zavře.
- Každý panel si pamatuje poslední otevřenou stránku a při dalším
  spuštění na ni naváže (domeček vrací na úvodní stránku služby).
- Po najetí na pilulku AI (nebo název panelu) se ukáže bublina
  s procenty využití limitu a časem obnovení (Claude 5h/týden,
  ChatGPT/Codex 5h/týden, Cursor plán, Grok týdenní limit a dotazy;
  u ostatních se procenta hledají v textu stránky, třeba v nastavení
  využití služby). Obnovuje se po načtení, každých 5 minut,
  po odeslání zadání a při najetí.
  Čte se stejný endpoint, jaký používá webové UI služby, s tvým
  přihlášením v panelu — data nikam neodcházejí, ale endpointy nejsou
  oficiální a můžou se změnit.
- V každém panelu zpět / vpřed / obnovit / domů, F5 nebo Ctrl+R obnoví panel
- Přihlášení se pamatuje i po restartu aplikace
- Odkazy ven se otevírají v systémovém prohlížeči,
  přihlašovací okna zůstávají uvnitř aplikace
- Zvolené panely i výběr AI pro odeslání si aplikace pamatuje

## Spuštění ze zdrojáků

Potřebuješ Node.js 26+ (verze je zapsaná i v `.nvmrc`).

```bash
npm install
npm start
```

Při prvním spuštění se v panelech přihlas jako v prohlížeči.
Hesla aplikace nikam neposílá ani neukládá — drží si jen cookies
session, stejně jako prohlížeč.

## Sestavení instalátoru

```bash
npm run dist:win     # Windows: NSIS instalátor (.exe)
npm run dist:linux   # Linux: AppImage + .deb
```

Ikona („orbitální jádro“) se před sestavením vygeneruje sama (`scripts/generate-icon.js`),
takže v repozitáři žádný binární soubor není. Výsledek najdeš ve složce `dist/`. Windows instalátor je nejlepší
sestavovat na Windows (na Linuxu by electron-builder potřeboval Wine),
Linux balíčky zase na Linuxu. Jednodušší je GitHub Actions workflow
(`.github/workflows/build.yml`): při každém pushi do `main` sestaví
Windows instalátor i Linux balíčky, nabídne je ke stažení jako
artifacts u daného běhu v záložce Actions a navíc z nich vytvoří
GitHub Release `v<verze>` (pokud ještě neexistuje) — z něj si pak
aplikace stahuje autoupdate. Aby autoupdate novou verzi poznal,
musí se při vydání zvýšit `version` v `package.json`. Ručně jde
workflow spustit tamtéž přes Run workflow.

## Poznámky

- Je to obal nad oficiálními weby. Jediná výjimka jsou procenta
  využití limitů popsaná výše (neoficiální endpointy webového UI).
  Odeslání zadání vyplní vstupní pole na webu dané AI a klikne na
  odeslání; když web změní vzhled, může být potřeba upravit hledání pole.
- Cursor na webu jsou cloud agenti (cursor.com/agents) — zadání tam
  zakládá nového agenta, který může potřebovat vybraný repozitář.
- Někteří poskytovatelé přihlášení (hlavně Google) občas blokují
  přihlašování ve vložených prohlížečích. Pokud se ti to stane,
  přihlas se přes e-mail, X účet, resp. Meta účet.
