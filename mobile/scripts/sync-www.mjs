// Zkopíruje sdílený renderer (../renderer) do mobile/www pro Capacitor.
// Jeden kód pro desktop (Electron) i mobil (Android/iOS) — oprava
// v rendereru platí všude. Tooltip soubory jsou jen desktopové.
//
// Dvě mobilní odchylky od kopie:
// 1. version.js se generuje z kořenového package.json, aby zapéčená
//    verze v APK/IPA vždy seděla s verzí balíčku (renderer ji ukáže
//    i bez funkčního bridge).
// 2. V index.html se do CSP přidá 'unsafe-inline' pro skripty a styly:
//    Capacitor injektuje svůj bridge jako inline skript do stránky
//    a renderer používá inline style atributy (--svc barvy). Desktopové
//    CSP v renderer/index.html zůstává přísné.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(mobileRoot, '..');
const source = join(repoRoot, 'renderer');
const webDir = join(mobileRoot, 'www');
const entries = ['styles.css', 'i18n.js', 'mobile.js', 'link.js', 'auth.js', 'logsummary.js', 'sendqueue.js', 'renderer.js'];

export async function syncWww() {
  await rm(webDir, { recursive: true, force: true });
  await mkdir(webDir, { recursive: true });
  for (const entry of entries) {
    await cp(join(source, entry), join(webDir, entry));
  }

  const version = JSON.parse(
    await readFile(join(repoRoot, 'package.json'), 'utf8')).version;
  await writeFile(join(webDir, 'version.js'),
    '// Generováno mobile/scripts/sync-www.mjs z kořenového package.json.\n' +
    `window.PolyMindVersion = '${version}';\n`);

  let indexHtml = await readFile(join(source, 'index.html'), 'utf8');
  for (const directive of ["script-src 'self'", "style-src 'self'"]) {
    if (!indexHtml.includes(directive)) {
      throw new Error(
        `sync-www: v renderer/index.html chybí CSP ${directive}, ` +
        'mobilní CSP úpravu nelze aplikovat');
    }
    indexHtml = indexHtml.replace(directive, `${directive} 'unsafe-inline'`);
  }
  await writeFile(join(webDir, 'index.html'), indexHtml);
  console.log(`Renderer zkopírován do ${webDir} (verze ${version})`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await syncWww();
}
