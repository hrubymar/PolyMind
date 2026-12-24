// Regrese 1.5.19: signing config se secrety musí obsahovat storeFile
// i hesla čitelná gradle krokem bez env (validateSigningDebug padalo
// na "Keystore file not set for signing config debug", když gradle
// četlo hesla přes System.getenv a assemble krok env neměl).
import assert from 'node:assert/strict';
import { applySigningConfig, escapeGroovyString }
  from '../mobile/scripts/signing.mjs';

const template = `android {
    defaultConfig { applicationId "cz.martin.polymind" }
    buildTypes {
        release { minifyEnabled true }
    }
}
`;
const env = {
  POLYMIND_ANDROID_KEYSTORE_PATH: '/tmp/runner/polymind.keystore',
  POLYMIND_ANDROID_KEYSTORE_PASSWORD: 'pa$$"word\\1',
  POLYMIND_ANDROID_KEY_ALIAS: 'polymind',
  POLYMIND_ANDROID_KEY_PASSWORD: 'key$pass',
};

// Se secrety: signingConfigs.debug se storeFile a escapovanými hesly.
{
  const { text, applied, missing } = applySigningConfig(template, env);
  assert.equal(applied, true);
  assert.deepEqual(missing, []);
  assert.match(text, /signingConfigs \{\s*debug \{/);
  assert.match(text, /storeFile file\("\/tmp\/runner\/polymind\.keystore"\)/);
  assert.match(text, /storePassword "pa\\\$\\\$\\"word\\\\1"/);
  assert.match(text, /keyAlias "polymind"/);
  assert.match(text, /keyPassword "key\\\$pass"/);
  assert.doesNotMatch(text, /System\.getenv/);
  // Opakovaný běh (změna secretů) nepřidá druhý blok a přepíše hodnoty.
  const again = applySigningConfig(text,
    { ...env, POLYMIND_ANDROID_KEYSTORE_PATH: '/tmp/other.keystore' });
  assert.equal(again.applied, true);
  assert.equal(again.text.match(/signingConfigs \{/g).length, 1);
  assert.match(again.text, /storeFile file\("\/tmp\/other\.keystore"\)/);
}

// Bez secretů: text beze změny, fallback na výchozí debug podpis.
{
  const { text, applied } = applySigningConfig(template, {});
  assert.equal(applied, false);
  assert.equal(text, template);
}

// Částečné secrety: text beze změny, chybějící vyjmenované, build nespadne.
{
  const partial = { POLYMIND_ANDROID_KEYSTORE_PATH: '/tmp/k.keystore' };
  const { text, applied, missing } = applySigningConfig(template, partial);
  assert.equal(applied, false);
  assert.equal(text, template);
  assert.equal(missing.length, 3);
}

// Existující prázdný debug blok ze šablony: řádky se doplní dovnitř.
{
  const withEmpty = template.replace('    buildTypes {',
    '    signingConfigs {\n        debug {\n        }\n    }\n    buildTypes {');
  const { text, applied } = applySigningConfig(withEmpty, env);
  assert.equal(applied, true);
  assert.match(text, /storeFile file\("\/tmp\/runner\/polymind\.keystore"\)/);
  assert.match(text, /keyPassword "key\\\$pass"/);
}

assert.equal(escapeGroovyString('a$b"c\\d'), 'a\\$b\\"c\\\\d');
console.log('signing.test.mjs: OK');
