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
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const versionCode = major * 10000 + minor * 100 + patchVersion;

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

  patch(join(mobileRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), [
    ['<uses-permission android:name="android.permission.INTERNET" />',
     `<uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />`],
    ['android:launchMode="singleTask"',
     'android:launchMode="singleTask"\n            android:windowSoftInputMode="adjustResize"'],
    // Odkaz z e-mailu („Otevřít v PolyMind“): magic link
    // přihlášení musí doběhnout ve stejném prohlížeči/panelu, kde
    // začalo. Intent filter pro http/https nabídne PolyMind ve
    // výběru aplikace; MainActivity URL předá pluginu a JS vrstva
    // ji nasměruje do panelu podle domény (neznámá doména ->
    // aktuální panel). Na iOS cizí domény přes universal links
    // otevřít nejdou, tam zůstává vložení odkazu v panelu.
    [`<intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>`,
     `<intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="http" />
                <data android:scheme="https" />
            </intent-filter>`],
  ]);

  // FileProvider: log leží ve vnitřním úložišti (filesDir), ale
  // výchozí Capacitor file_paths.xml povoluje jen cache a external –
  // sdílení logu proto padalo na „Failed to find configured root“.
  patch(join(mobileRoot, 'android', 'app', 'src', 'main', 'res', 'xml',
    'file_paths.xml'), [
    ['<cache-path name="my_cache_images" path="." />',
     '<cache-path name="my_cache_images" path="." />\n' +
     '    <files-path name="my_files" path="." />'],
  ]);

  const gradleFile = join(mobileRoot, 'android', 'app', 'build.gradle');
  // androidx.webkit: přepis client hints metadat, document-start
  // skript a allow-list X-Requested-With hlavičky v pluginu
  // (Google přihlášení jinak blokuje vložené WebView).
  patch(gradleFile, [
    ['    implementation project(\':capacitor-android\')',
     '    implementation project(\':capacitor-android\')\n' +
     '    implementation "androidx.webkit:webkit:$androidxWebkitVersion"'],
  ]);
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
    const esc = (v) => String(v || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    patch(gradleFile, [
      ['    buildTypes {',
       `    signingConfigs {
        debug {
            storeFile file("${esc(keystore)}")
            storePassword "${esc(process.env.POLYMIND_ANDROID_KEYSTORE_PASSWORD)}"
            keyAlias "${esc(process.env.POLYMIND_ANDROID_KEY_ALIAS)}"
            keyPassword "${esc(process.env.POLYMIND_ANDROID_KEY_PASSWORD)}"
        }
    }
    buildTypes {`],
    ]);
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

  patch(join(appDir, 'Info.plist'), [
    ['<key>UIViewControllerBasedStatusBarAppearance</key>',
     `<key>NSCameraUsageDescription</key>
\t<string>PolyMind uses the camera only when an AI website asks for it.</string>
\t<key>NSMicrophoneUsageDescription</key>
\t<string>PolyMind uses the microphone only when an AI website asks for it.</string>
\t<key>NSPhotoLibraryUsageDescription</key>
\t<string>PolyMind accesses photos only when you attach one in an AI website.</string>
\t<key>UIViewControllerBasedStatusBarAppearance</key>`],
  ]);

  generateIcon(1024, join(appDir, 'Assets.xcassets', 'AppIcon.appiconset',
    'AppIcon-512@2x.png'));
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
