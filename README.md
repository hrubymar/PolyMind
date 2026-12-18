# MyAIClient

Desktopová aplikace pro Windows a Linux, která zobrazí Grok (grok.com)
a Muse (muse.ai) vedle sebe v jednom okně. Postavená na Electronu,
takže oba weby běží v plnohodnotném Chromiu a přihlášení zůstává uložené
(každý web má vlastní trvalou session).

## Co umí

- Grok a Muse vedle sebe, předěl jde táhnout myší (dvojklik = 50/50)
- Přepínání zobrazení: jen Grok / oba / jen Muse (tlačítka nebo Ctrl+1/2/3)
- V každém panelu zpět / vpřed / obnovit / domů, F5 nebo Ctrl+R obnoví panel
- Přihlášení se pamatuje i po restartu aplikace
- Odkazy ven z Groku/Muse se otevírají v systémovém prohlížeči,
  přihlašovací okna zůstávají uvnitř aplikace
- Poměr panelů i zvolené zobrazení si aplikace pamatuje

## Spuštění ze zdrojáků

Potřebuješ Node.js 26+ (verze je zapsaná i v `.nvmrc`).

```bash
npm install
npm start
```

Při prvním spuštění se v obou panelech přihlas jako v prohlížeči.
Hesla aplikace nikam neposílá ani neukládá — drží si jen cookies
session, stejně jako prohlížeč.

## Sestavení instalátoru

```bash
npm run dist:win     # Windows: NSIS instalátor (.exe)
npm run dist:linux   # Linux: AppImage + .deb
```

Ikona se před sestavením vygeneruje sama (`scripts/generate-icon.js`),
takže v repozitáři žádný binární soubor není. Výsledek najdeš ve složce `dist/`. Windows instalátor je nejlepší
sestavovat na Windows (na Linuxu by electron-builder potřeboval Wine),
Linux balíčky zase na Linuxu. Jednodušší je GitHub Actions workflow
(`.github/workflows/build.yml`): při každém pushi do `main` sestaví
Windows instalátor i Linux balíčky a nabídne je ke stažení jako
artifacts u daného běhu v záložce Actions. Ručně ho jde spustit
tamtéž přes Run workflow.

## Poznámky

- Je to jen obal nad oficiálními weby, žádná neoficiální API.
  Když Grok nebo Muse změní web, aplikace funguje dál.
- Někteří poskytovatelé přihlášení (hlavně Google) občas blokují
  přihlašování ve vložených prohlížečích. Pokud se ti to stane,
  přihlas se přes e-mail, X účet, resp. Meta účet.
