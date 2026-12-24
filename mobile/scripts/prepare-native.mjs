// Připraví nativní projekt (android/ nebo ios/) pro build.
//
// Nativní projekty se negenerují do repozitáře (obsahují binární
// soubory: gradle wrapper, ikony). Místo toho je tenhle skript při
// každém buildu vygeneruje přes Capacitor CLI (připnutá verze
// v package.json), vloží do nich plugin PolyMindWebViews z native/,
// nastaví verzi podle kořenového package.json, vygeneruje ikony
// a nakonec spustí cap sync. Každý patch ověřuje, že šablona vypadá
// tak, jak čeká — když Capacitor šablonu změní, build spadne tady
// s jasnou hláškou, ne až na telefonu.
//
// Použití: node scripts/prepare-native.mjs android|ios
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { inflateSync, deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncWww } from './sync-www.mjs';

const platform = process.argv[2];
if (!['android', 'ios'].includes(platform)) {
  console.error('Použití: node scripts/prepare-native.mjs android|ios');
  process.exit(1);
}
const mobileRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(mobileRoot, '..');
const version = JSON.parse(
  readFileSync(join(repoRoot, 'package.json'), 'utf8')).version;
const [major, minor, patchVersion] = version.split('.').map((n) => parseInt(n, 10) || 0);
if (minor >= 100 || patchVersion >= 1000) {
  console.error(`Verze ${version}: minor/patch mimo rozsah versionCode vzorce`);
  process.exit(1);
}
const versionCode = major * 100000 + minor * 1000 + patchVersion;

function run(cmd, args, cwd = mobileRoot) {
  console.log(`> ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd, stdio: 'inherit' });
}
function patch(file, replacements) {
  let text = readFileSync(file, 'utf8');
  for (const [from, to] of replacements) {
    if (text.includes(to)) continue; // už aplikováno (opakovaný běh)
    if (!text.includes(from)) {
      throw new Error(`Patch selhal, v ${file} chybí: ${from.slice(0, 90)}`);
    }
    text = text.replace(from, to);
  }
  writeFileSync(file, text);
  console.log(`Patchnuto: ${file}`);
}
// Verze se přepisuje regexem, aby opakovaný prepare po bumpu verze
// fungoval i nad už vygenerovaným projektem (ne jen nad šablonou).
function patchRegex(file, replacements) {
  let text = readFileSync(file, 'utf8');
  for (const [pattern, to] of replacements) {
    if (!pattern.test(text)) {
      throw new Error(`Patch selhal, v ${file} chybí: ${pattern}`);
    }
    text = text.replace(pattern, to);
  }
  writeFileSync(file, text);
  console.log(`Patchnuto: ${file}`);
}
function generateIcon(size, out) {
  mkdirSync(dirname(out), { recursive: true });
  execFileSync(process.execPath, [
    join(repoRoot, 'scripts', 'generate-icon.js'),
    '--size', String(size), '--out', out,
  ], { stdio: 'inherit' });
}

// --- PNG kodek pro splash/ikony ---------------------------------------
// Ikona z generate-icon.js má průhledné rohy (zaoblený čtverec).
// iOS ikona průhlednost nesmí mít a splash má být tmavý s logem,
// ne výchozí Capacitor obrázek. Bez závislostí: dekódovat vlastní
// generované PNG (8bit RGBA/RGB, bez prokládání), složit na tmavé
// pozadí a zakódovat zpět.
const SPLASH_BG = [0x0b, 0x0e, 0x17, 255];

function decodePng(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) {
    throw new Error('decodePng: není PNG');
  }
  let offset = 8;
  let width = 0; let height = 0; let colorType = 6;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || ![2, 6].includes(data[9]) || data[12] !== 0) {
        throw new Error(`decodePng: nepodporovaný formát ${data[8]}/${data[9]}/${data[12]}`);
      }
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    offset += 12 + length;
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(width * height * 4);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const row = raw.subarray(pos, pos + stride);
    pos += stride;
    const prev = y > 0
      ? pixels.subarray((y - 1) * width * 4, y * width * 4) : null;
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < channels; c++) {
        const i = x * channels + c;
        const left = x > 0 ? row[i - channels] : 0;
        const up = prev ? prev[x * 4 + c] : 0;
        const upLeft = prev && x > 0 ? prev[(x - 1) * 4 + c] : 0;
        let value = row[i];
        if (filter === 1) value += left;
        else if (filter === 2) value += up;
        else if (filter === 3) value += Math.floor((left + up) / 2);
        else if (filter === 4) {
          const paeth = left + up - upLeft;
          const pa = Math.abs(paeth - left);
          const pb = Math.abs(paeth - up);
          const pc = Math.abs(paeth - upLeft);
          value += pa <= pb && pa <= pc ? left : (pb <= pc ? up : upLeft);
        } else if (filter !== 0) {
          throw new Error(`decodePng: neznámý filtr ${filter}`);
        }
        // Pozor: left/upLeft čtou z právě rekonstruovaného řádku;
        // row je pohled do raw, takže se musí přepisovat na místě.
        row[i] = value & 0xff;
        pixels[(y * width + x) * 4 + c] = value & 0xff;
      }
      if (channels === 3) pixels[(y * width + x) * 4 + 3] = 255;
    }
  }
  return { width, height, pixels };
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  let c = 0xffffffff;
  for (const byte of body) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
  return Buffer.concat([len, body, crc]);
}
function encodePng(width, height, pixels) {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    pixels.copy(raw, y * (width * 4 + 1) + 1, y * width * 4,
      (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Ikona (size×size z generate-icon.js) složená na tmavé pozadí
// plátna canvasW×canvasH; drawSize je velikost, ve které se ikona
// kreslí (větší než plátno = ořez insetu zaobleného čtverce).
function compositeIcon(canvasW, canvasH, iconSize, drawSize, out) {
  const tmp = mkdtempSync(join(tmpdir(), 'polymind-icon-'));
  try {
    const iconPath = join(tmp, 'icon.png');
    generateIcon(iconSize, iconPath);
    const icon = decodePng(readFileSync(iconPath));
    if (icon.width !== iconSize || icon.height !== iconSize) {
      throw new Error(`Ikona má ${icon.width}×${icon.height}, čekáno ${iconSize}`);
    }
    const pixels = Buffer.alloc(canvasW * canvasH * 4);
    for (let i = 0; i < canvasW * canvasH; i++) {
      pixels.set(SPLASH_BG, i * 4);
    }
    const x0 = Math.round((canvasW - drawSize) / 2);
    const y0 = Math.round((canvasH - drawSize) / 2);
    for (let y = 0; y < canvasH; y++) {
      const iy = Math.floor((y - y0) * iconSize / drawSize);
      if (iy < 0 || iy >= iconSize) continue;
      for (let x = 0; x < canvasW; x++) {
        const ix = Math.floor((x - x0) * iconSize / drawSize);
        if (ix < 0 || ix >= iconSize) continue;
        const src = (iy * iconSize + ix) * 4;
        const alpha = icon.pixels[src + 3] / 255;
        if (alpha === 0) continue;
        const dst = (y * canvasW + x) * 4;
        for (let c = 0; c < 3; c++) {
          pixels[dst + c] = Math.round(
            icon.pixels[src + c] * alpha + pixels[dst + c] * (1 - alpha));
        }
        pixels[dst + 3] = 255;
      }
    }
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, encodePng(canvasW, canvasH, pixels));
    // Ověřit rozměry i neprůhledné rohy zapsaného souboru.
    const check = decodePng(readFileSync(out));
    if (check.width !== canvasW || check.height !== canvasH
        || check.pixels[3] !== 255) {
      throw new Error(`Složený obrázek ${out} nesedí: ` +
        `${check.width}×${check.height}, roh alfa ${check.pixels[3]}`);
    }
    console.log(`Obrázek: ${out} (${canvasW}×${canvasH})`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

await syncWww();
if (!existsSync(join(mobileRoot, platform))) {
  run('npx', ['cap', 'add', platform]);
}

if (platform === 'android') {
  const javaDir = join(mobileRoot, 'android', 'app', 'src', 'main', 'java',
    'cz', 'martin', 'polymind');
  mkdirSync(javaDir, { recursive: true });
  copyFileSync(join(mobileRoot, 'native', 'android', 'PolyMindWebViewsPlugin.java'),
    join(javaDir, 'PolyMindWebViewsPlugin.java'));
  copyFileSync(join(mobileRoot, 'native', 'android', 'MainActivity.java'),
    join(javaDir, 'MainActivity.java'));

  // Manifest se zajišťuje idempotentně: opakovaný prepare nad
  // už vygenerovaným projektem nesmí duplikovat oprávnění ani
  // atributy (dřívější patch podle přesného bloku duplicity
  // v manifestu skutečně vyrobil).
  const manifestFile = join(mobileRoot, 'android', 'app', 'src', 'main',
    'AndroidManifest.xml');
  {
    let manifest = readFileSync(manifestFile, 'utf8');
    // Deduplikace uses-permission (první výskyt zůstává).
    const seenPermissions = new Set();
    manifest = manifest.replace(
      /^[ \t]*<uses-permission android:name="([^"]+)" \/>\n/gm,
      (line, name) => {
        if (seenPermissions.has(name)) return '';
        seenPermissions.add(name);
        return line;
      });
    const permissions = ['INTERNET', 'POST_NOTIFICATIONS',
      'REQUEST_INSTALL_PACKAGES', 'CAMERA', 'RECORD_AUDIO',
      'MODIFY_AUDIO_SETTINGS'];
    for (const permission of permissions) {
      const name = `android.permission.${permission}`;
      if (!manifest.includes(`android:name="${name}"`)) {
        manifest = manifest.replace('</manifest>',
          `    <uses-permission android:name="${name}" />\n</manifest>`);
      }
    }
    // Kamera/mikrofon nejsou povinný hardware: aplikace musí
    // jít nainstalovat i na zařízení bez nich.
    for (const feature of ['android.hardware.camera',
                           'android.hardware.microphone']) {
      if (!manifest.includes(`android:name="${feature}"`)) {
        manifest = manifest.replace('</manifest>',
          `    <uses-feature android:name="${feature}" ` +
          `android:required="false" />\n</manifest>`);
      }
    }
    // windowSoftInputMode právě jednou.
    const softInput = manifest.match(/android:windowSoftInputMode="[^"]*"/g);
    if (!softInput) {
      if (!manifest.includes('android:launchMode="singleTask"')) {
        throw new Error('AndroidManifest nemá launchMode singleTask');
      }
      manifest = manifest.replace('android:launchMode="singleTask"',
        'android:launchMode="singleTask"\n' +
        '            android:windowSoftInputMode="adjustResize"');
    } else if (softInput.length > 1) {
      let kept = false;
      manifest = manifest.replace(
        /\n[ \t]*android:windowSoftInputMode="[^"]*"/g,
        (line) => {
          if (kept) return '';
          kept = true;
          return line;
        });
    }
    // Záloha: WebView data (cookies/přihlášení) a diagnostický
    // log se do cloudové zálohy ani device-transferu nedostanou.
    if (!manifest.includes('android:fullBackupContent')) {
      if (manifest.includes('android:allowBackup="true"')) {
        manifest = manifest.replace('android:allowBackup="true"',
          'android:allowBackup="true"\n' +
          '        android:fullBackupContent="@xml/backup_rules"\n' +
          '        android:dataExtractionRules="@xml/data_extraction_rules"');
      } else {
        manifest = manifest.replace('<application',
          '<application\n        android:allowBackup="true"\n' +
          '        android:fullBackupContent="@xml/backup_rules"\n' +
          '        android:dataExtractionRules="@xml/data_extraction_rules"');
      }
    }
    // Odkaz z e-mailu („Otevřít v PolyMind“): magic link
    // přihlášení musí doběhnout ve stejném prohlížeči/panelu, kde
    // začalo. Intent filter pro http/https nabídne PolyMind ve
    // výběru aplikace; MainActivity URL předá pluginu a JS vrstva
    // ji nasměruje do panelu podle domény. Na iOS cizí domény přes
    // universal links otevřít nejdou, tam zůstává vložení odkazu.
    const viewFilters = manifest.match(
      /<intent-filter>\s*<action android:name="android\.intent\.action\.VIEW" \/>[\s\S]*?<\/intent-filter>/g);
    if (!viewFilters) {
      const launcher = `<intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>`;
      if (!manifest.includes(launcher)) {
        throw new Error('AndroidManifest nemá LAUNCHER intent-filter');
      }
      manifest = manifest.replace(launcher, `${launcher}
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="http" />
                <data android:scheme="https" />
            </intent-filter>`);
    } else if (viewFilters.length > 1) {
      let kept = false;
      manifest = manifest.replace(
        /[ \t]*<intent-filter>\s*<action android:name="android\.intent\.action\.VIEW" \/>[\s\S]*?<\/intent-filter>\n/g,
        (block) => {
          if (kept) return '';
          kept = true;
          return block;
        });
    }
    writeFileSync(manifestFile, manifest);
    console.log(`Patchnuto: ${manifestFile}`);
  }

  // Pravidla zálohy (viz manifest výše): vyloučit WebView
  // úložiště, log a stav aktualizace.
  const xmlDir = join(mobileRoot, 'android', 'app', 'src', 'main',
    'res', 'xml');
  mkdirSync(xmlDir, { recursive: true });
  const backupExcludes = `    <exclude domain="root" path="app_webview" />
    <exclude domain="file" path="polymind.log" />
    <exclude domain="sharedpref" path="polymind-update.xml" />`;
  writeFileSync(join(xmlDir, 'backup_rules.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
${backupExcludes}
</full-backup-content>
`);
  writeFileSync(join(xmlDir, 'data_extraction_rules.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
    <cloud-backup>
${backupExcludes}
    </cloud-backup>
    <device-transfer>
${backupExcludes}
    </device-transfer>
</data-extraction-rules>
`);
  console.log('Patchnuto: backup_rules.xml, data_extraction_rules.xml');

  // FileProvider: log leží ve vnitřním úložišti (filesDir), ale
  // výchozí Capacitor file_paths.xml povoluje jen cache a external –
  // sdílení logu proto padalo na „Failed to find configured root“.
  {
    const filePaths = join(mobileRoot, 'android', 'app', 'src', 'main',
      'res', 'xml', 'file_paths.xml');
    if (!readFileSync(filePaths, 'utf8').includes('files-path')) {
      patch(filePaths, [
        ['<cache-path name="my_cache_images" path="." />',
         '<cache-path name="my_cache_images" path="." />\n' +
         '    <files-path name="my_files" path="." />'],
      ]);
    }
  }

  const gradleFile = join(mobileRoot, 'android', 'app', 'build.gradle');
  // androidx.webkit: přepis client hints metadat, document-start
  // skript a allow-list X-Requested-With hlavičky v pluginu
  // (Google přihlášení jinak blokuje vložené WebView).
  if (!readFileSync(gradleFile, 'utf8')
      .includes('androidx.webkit:webkit')) {
    patch(gradleFile, [
      ['    implementation project(\':capacitor-android\')',
       '    implementation project(\':capacitor-android\')\n' +
       '    implementation "androidx.webkit:webkit:$androidxWebkitVersion"'],
    ]);
  }
  patchRegex(gradleFile, [
    [/versionCode \d+/, `versionCode ${versionCode}`],
    [/versionName "[^"]*"/, `versionName "${version}"`],
  ]);
  // Stabilní podpis debug APK z CI secretů, aby šly aktualizace
  // instalovat přes předchozí verzi bez odinstalace (a ztráty
  // přihlášení). Bez secretů se použije výchozí debug keystore,
  // který se v CI generuje pokaždé nový.
  const keystore = process.env.POLYMIND_ANDROID_KEYSTORE_PATH;
  if (keystore) {
    const missing = ['POLYMIND_ANDROID_KEYSTORE_PASSWORD',
      'POLYMIND_ANDROID_KEY_ALIAS', 'POLYMIND_ANDROID_KEY_PASSWORD']
      .filter((name) => !process.env[name]);
    if (missing.length) {
      console.error(`Chybí signing secrety: ${missing.join(', ')}`);
      process.exit(1);
    }
    const esc = (v) => String(v || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const gradle = readFileSync(gradleFile, 'utf8');
    if (gradle.includes('signingConfigs {')) {
      // Opakovaný prepare / změna secretů: přepsat hodnoty,
      // ne přidat druhý signingConfigs blok.
      patchRegex(gradleFile, [
        [/storeFile file\("[^"]*"\)/,
         `storeFile file("${esc(keystore)}")`],
        [/storePassword (?:"[^"]*"|System\.getenv\("[^"]*"\))/,
         'storePassword System.getenv("POLYMIND_ANDROID_KEYSTORE_PASSWORD")'],
        [/keyAlias "[^"]*"/,
         `keyAlias "${esc(process.env.POLYMIND_ANDROID_KEY_ALIAS)}"`],
        [/keyPassword (?:"[^"]*"|System\.getenv\("[^"]*"\))/,
         'keyPassword System.getenv("POLYMIND_ANDROID_KEY_PASSWORD")'],
      ]);
    } else {
      patch(gradleFile, [
        ['    buildTypes {',
         `    signingConfigs {
        debug {
            storeFile file("${esc(keystore)}")
            storePassword System.getenv("POLYMIND_ANDROID_KEYSTORE_PASSWORD")
            keyAlias "${esc(process.env.POLYMIND_ANDROID_KEY_ALIAS)}"
            keyPassword System.getenv("POLYMIND_ANDROID_KEY_PASSWORD")
        }
    }
    buildTypes {`],
      ]);
    }
    console.log('Podpis: stabilní keystore z POLYMIND_ANDROID_KEYSTORE_PATH');
  }

  const densities = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
  for (const [density, size] of Object.entries(densities)) {
    const dir = join(mobileRoot, 'android', 'app', 'src', 'main', 'res',
      `mipmap-${density}`);
    generateIcon(size, join(dir, 'ic_launcher.png'));
    generateIcon(size, join(dir, 'ic_launcher_round.png'));
    generateIcon(Math.round(size * 2.25), join(dir, 'ic_launcher_foreground.png'));
  }

  // Adaptivní ikona: tmavé pozadí místo výchozí bílé, ať rohy
  // masky nesvítí kolem tmavého loga.
  const resDir = join(mobileRoot, 'android', 'app', 'src', 'main', 'res');
  writeFileSync(join(resDir, 'values', 'ic_launcher_background.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#0B0E17</color>
</resources>
`);

  // Splash: tmavé pozadí + logo PolyMindu místo výchozího
  // Capacitor obrázku. Layer-list drawable (žádné PNG per
  // density), logo jako jeden xxxhdpi obrázek; Android 12+
  // splash API přes windowSplashScreen* v launch stylu.
  for (const entry of readdirSync(resDir)) {
    if (entry.startsWith('drawable')) {
      const splashPng = join(resDir, entry, 'splash.png');
      if (existsSync(splashPng)) rmSync(splashPng);
    }
  }
  generateIcon(768, join(resDir, 'drawable-xxxhdpi',
    'polymind_splash_logo.png'));
  writeFileSync(join(resDir, 'drawable', 'splash.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item>
        <shape android:shape="rectangle">
            <solid android:color="#0B0E17" />
        </shape>
    </item>
    <item android:gravity="center"
        android:width="192dp" android:height="192dp">
        <bitmap android:src="@drawable/polymind_splash_logo"
            android:gravity="center" />
    </item>
</layer-list>
`);
  {
    const stylesFile = join(resDir, 'values', 'styles.xml');
    const styles = readFileSync(stylesFile, 'utf8');
    if (!styles.includes('windowSplashScreenBackground')) {
      patch(stylesFile, [
        ['<item name="android:background">@drawable/splash</item>',
         `<item name="android:background">@drawable/splash</item>
        <item name="windowSplashScreenBackground">#0B0E17</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/polymind_splash_logo</item>`],
      ]);
    }
  }
  console.log('Patchnuto: splash (tmavé pozadí + logo)');
} else {
  const appDir = join(mobileRoot, 'ios', 'App', 'App');
  copyFileSync(join(mobileRoot, 'native', 'ios', 'PolyMindWebViewsPlugin.swift'),
    join(appDir, 'PolyMindWebViewsPlugin.swift'));
  copyFileSync(join(mobileRoot, 'native', 'ios', 'CapacitorView.swift'),
    join(appDir, 'CapacitorView.swift'));

  // Přidat plugin soubor do Xcode projektu (deterministická ID).
  const pbxproj = join(mobileRoot, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
  const fileRefId = 'AA1111111111111111111111';
  const buildFileId = 'AA2222222222222222222222';
  let pbx = readFileSync(pbxproj, 'utf8');
  if (!pbx.includes('PolyMindWebViewsPlugin.swift')) {
    const anchorBuild = '/* AppDelegate.swift in Sources */ = {isa = PBXBuildFile;';
    const anchorRef = '/* AppDelegate.swift */ = {isa = PBXFileReference;';
    if (!pbx.includes(anchorBuild) || !pbx.includes(anchorRef)) {
      throw new Error('project.pbxproj nemá očekávané kotvy pro přidání pluginu');
    }
    pbx = pbx.replace(/(.*\/\* AppDelegate\.swift in Sources \*\/ = \{isa = PBXBuildFile;.*\n)/,
      `$1\t\t${buildFileId} /* PolyMindWebViewsPlugin.swift in Sources */ = {isa = PBXBuildFile; fileRef = ${fileRefId} /* PolyMindWebViewsPlugin.swift */; };\n`);
    pbx = pbx.replace(/(.*\/\* AppDelegate\.swift \*\/ = \{isa = PBXFileReference;.*\n)/,
      `$1\t\t${fileRefId} /* PolyMindWebViewsPlugin.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = PolyMindWebViewsPlugin.swift; sourceTree = "<group>"; };\n`);
    pbx = pbx.replace(/(\/\* AppDelegate\.swift \*\/,\n)/,
      `$1\t\t\t\t${fileRefId} /* PolyMindWebViewsPlugin.swift */,\n`);
    pbx = pbx.replace(/(\/\* AppDelegate\.swift in Sources \*\/,\n)/,
      `$1\t\t\t\t${buildFileId} /* PolyMindWebViewsPlugin.swift in Sources */,\n`);
    writeFileSync(pbxproj, pbx);
    console.log(`Patchnuto: ${pbxproj}`);
  }
  patchRegex(pbxproj, [
    [/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`],
    [/CURRENT_PROJECT_VERSION = [^;]+;/g,
      `CURRENT_PROJECT_VERSION = ${versionCode};`],
  ]);

  {
    // Každý klíč zvlášť: opakovaný prepare nesmí duplikovat
    // usage descriptions, i kdyby část už v plist byla.
    const plistFile = join(appDir, 'Info.plist');
    let plist = readFileSync(plistFile, 'utf8');
    const usageKeys = [
      ['NSCameraUsageDescription',
       'PolyMind uses the camera only when an AI website asks for it.'],
      ['NSMicrophoneUsageDescription',
       'PolyMind uses the microphone only when an AI website asks for it.'],
      ['NSPhotoLibraryUsageDescription',
       'PolyMind accesses photos only when you attach one in an AI website.'],
    ];
    for (const [key, text] of usageKeys) {
      if (plist.includes(`<key>${key}</key>`)) continue;
      const anchor = '<key>UIViewControllerBasedStatusBarAppearance</key>';
      if (!plist.includes(anchor)) {
        throw new Error(`Info.plist nemá kotvu pro ${key}`);
      }
      plist = plist.replace(anchor,
        `<key>${key}</key>\n\t<string>${text}</string>\n\t${anchor}`);
    }
    writeFileSync(plistFile, plist);
    console.log(`Patchnuto: ${plistFile}`);
  }

  // iOS ikona bez průhledných rohů (App Store průhlednost
  // odmítá): logo složené na tmavé pozadí, mírně zvětšené,
  // ať inset zaobleného čtverce zmizí pod maskou systému.
  compositeIcon(1024, 1024, 1024, Math.round(1024 * 1.08),
    join(appDir, 'Assets.xcassets', 'AppIcon.appiconset',
      'AppIcon-512@2x.png'));
  // Splash: tmavé pozadí + logo místo výchozího Capacitor
  // obrázku (všechny tři škály tentýž 2732×2732 soubor).
  const splashDir = join(appDir, 'Assets.xcassets', 'Splash.imageset');
  compositeIcon(2732, 2732, 900, 900,
    join(splashDir, 'splash-2732x2732.png'));
  for (const name of ['splash-2732x2732-1.png',
                      'splash-2732x2732-2.png']) {
    copyFileSync(join(splashDir, 'splash-2732x2732.png'),
      join(splashDir, name));
  }
}

run('npx', ['cap', 'sync', platform]);

if (platform === 'ios') {
  // cap sync přepíše packageClassList podle npm pluginů; lokální
  // plugin do něj musíme dopsat až po syncu. Registrace běží i přes
  // MainViewController v CapacitorView.swift, tohle je druhá pojistka.
  const configFile = join(mobileRoot, 'ios', 'App', 'App', 'capacitor.config.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  config.packageClassList = [...new Set([
    ...(config.packageClassList || []), 'PolyMindWebViewsPlugin',
  ])];
  writeFileSync(configFile, JSON.stringify(config, null, '\t'));
  console.log(`Patchnuto: ${configFile}`);
}

console.log(`Hotovo: ${platform} projekt připraven, verze ${version} (${versionCode})`);
