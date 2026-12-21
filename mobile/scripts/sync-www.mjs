// Zkopíruje sdílený renderer (../renderer) do mobile/www pro Capacitor.
// Jeden kód pro desktop (Electron) i mobil (Android/iOS) — oprava
// v rendereru platí všude. Tooltip soubory jsou jen desktopové.
import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(mobileRoot, '..', 'renderer');
const webDir = join(mobileRoot, 'www');
const entries = ['index.html', 'styles.css', 'i18n.js', 'mobile.js', 'renderer.js'];

export async function syncWww() {
  await rm(webDir, { recursive: true, force: true });
  await mkdir(webDir, { recursive: true });
  for (const entry of entries) {
    await cp(join(source, entry), join(webDir, entry));
  }
  console.log(`Renderer zkopírován do ${webDir}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await syncWww();
}
