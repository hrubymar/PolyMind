// Signing config pro Android debug APK ze CI secretů.
//
// Hesla se zapisují do generovaného build.gradle (gitignored, v CI
// efemérní), protože stávající workflow je předává jen prepare kroku,
// ne gradle kroku — System.getenv v gradle by při assemble vrátilo
// null a validateSigningDebug by spadlo. Nová workflow šablona
// (mobile/ci/android.yml) prepare spouští bez keystore env a signing
// řeší sama přes getenv v assemble kroku, takže tenhle zápis
// plaintextu se jí netýká.
//
// Escapování musí pokrýt i $ — v Groovy GStringu by $heslo bylo
// interpretované jako proměnná.

export function escapeGroovyString(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$');
}

const SECRET_NAMES = [
  'POLYMIND_ANDROID_KEYSTORE_PASSWORD',
  'POLYMIND_ANDROID_KEY_ALIAS',
  'POLYMIND_ANDROID_KEY_PASSWORD',
];

// Vrátí { text, applied, missing } — bez všech secretů text nemění
// (fallback na výchozí debug podpis, build nesmí spadnout).
export function applySigningConfig(gradleText, env) {
  const keystore = env.POLYMIND_ANDROID_KEYSTORE_PATH;
  if (!keystore) return { text: gradleText, applied: false, missing: [] };
  const missing = SECRET_NAMES.filter((name) => !env[name]);
  if (missing.length) return { text: gradleText, applied: false, missing };

  const esc = escapeGroovyString;
  const values = {
    storeFile: `storeFile file("${esc(keystore)}")`,
    storePassword:
      `storePassword "${esc(env.POLYMIND_ANDROID_KEYSTORE_PASSWORD)}"`,
    keyAlias: `keyAlias "${esc(env.POLYMIND_ANDROID_KEY_ALIAS)}"`,
    keyPassword: `keyPassword "${esc(env.POLYMIND_ANDROID_KEY_PASSWORD)}"`,
  };

  if (gradleText.includes('signingConfigs {')) {
    // Opakovaný prepare / změna secretů: přepsat hodnoty, ne přidat
    // druhý blok. Chybějící řádky (prázdný debug blok ze šablony)
    // doplnit dovnitř debug bloku.
    let text = gradleText;
    const patterns = {
      storeFile: /storeFile file\("[^"]*"\)/,
      storePassword: /storePassword (?:"[^"]*"|System\.getenv\("[^"]*"\))/,
      keyAlias: /keyAlias "[^"]*"/,
      keyPassword: /keyPassword (?:"[^"]*"|System\.getenv\("[^"]*"\))/,
    };
    for (const [key, pattern] of Object.entries(patterns)) {
      if (pattern.test(text)) {
        text = text.replace(pattern, values[key]);
      } else if (/signingConfigs \{\s*debug \{/.test(text)) {
        text = text.replace(/signingConfigs \{\s*debug \{/,
          (m) => `${m}\n            ${values[key]}`);
      } else {
        text = text.replace('signingConfigs {',
          `signingConfigs {\n        debug {\n            ${values[key]}\n        }`);
      }
    }
    return { text, applied: true, missing: [] };
  }

  if (!gradleText.includes('    buildTypes {')) {
    throw new Error('V build.gradle chybí buildTypes blok pro signingConfigs');
  }
  const text = gradleText.replace('    buildTypes {',
    `    signingConfigs {\n        debug {\n            ${values.storeFile}\n` +
    `            ${values.storePassword}\n            ${values.keyAlias}\n` +
    `            ${values.keyPassword}\n        }\n    }\n    buildTypes {`);
  return { text, applied: true, missing: [] };
}
