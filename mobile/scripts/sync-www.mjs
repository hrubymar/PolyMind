// Zkopíruje sdílený renderer (../renderer) do mobile/www pro Capacitor.
// Jeden kód pro desktop (Electron) i mobil (Android/iOS) — oprava
// v rendereru platí všude. Tooltip soubory jsou jen desktopové
// (index.html je nenačítá, takže se nekopírují).
//
// Seznam souborů se odvozuje z renderer/index.html (<script src>
// a <link rel="stylesheet">), ne z ručně udržovaného seznamu:
// nový skript v indexu se do mobilního buildu dostane sám a
// chybějící soubor build shodí tady, ne až bílým panelem na
// telefonu. Výjimka je version.js, který se generuje níže.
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
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(mobileRoot, '..');
const source = join(repoRoot, 'renderer');
const webDir = join(mobileRoot, 'www');

// Soubory, které index.html načítá a které se kopírují z rendereru.
// version.js se generuje, externí URL se ignorují.
export function collectEntries(indexHtml) {
  const entries = [];
  const add = (ref) => {
    if (!ref || /^(https?:)?\/\//.test(ref) || ref.startsWith('data:')) {
      return;
    }
    const clean = ref.split(/[?#]/)[0].replace(/^\.\//, '');
    if (clean === 'version.js') return; // generuje se níže
    if (clean && !entries.includes(clean)) entries.push(clean);
  };
  for (const match of indexHtml.matchAll(
      /<script[^>]+src="([^"]+)"/g)) {
    add(match[1]);
  }
  for (const match of indexHtml.matchAll(
      /<link[^>]+rel="stylesheet"[^>]*>/g)) {
    const href = match[0].match(/href="([^"]+)"/);
    if (href) add(href[1]);
  }
  for (const match of indexHtml.matchAll(
      /<link[^>]+href="([^"]+)"[^>]*rel="stylesheet"/g)) {
    add(match[1]);
  }
  return entries;
}

export async function syncWww() {
  const indexHtmlSource = await readFile(
    join(source, 'index.html'), 'utf8');
  const entries = collectEntries(indexHtmlSource);
  if (entries.length === 0) {
    throw new Error(
      'sync-www: v renderer/index.html nejsou žádné skripty/styly, ' +
      'seznam pro mobilní build nelze odvodit');
  }
  for (const entry of entries) {
    if (!existsSync(join(source, entry))) {
      throw new Error(
        `sync-www: index.html načítá ${entry}, ale v renderer/ chybí`);
    }
  }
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

  let indexHtml = indexHtmlSource;
  for (const directive of ["script-src 'self'", "style-src 'self'"]) {
    if (!indexHtml.includes(directive)) {
      throw new Error(
        `sync-www: v renderer/index.html chybí CSP ${directive}, ` +
        'mobilní CSP úpravu nelze aplikovat');
    }
    indexHtml = indexHtml.replace(directive, `${directive} 'unsafe-inline'`);
  }
  await writeFile(join(webDir, 'index.html'), indexHtml);
  console.log(`Renderer zkopírován do ${webDir} (verze ${version}, ` +
    `soubory: ${entries.join(', ')})`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await syncWww();
}
