// Parita lokalizace (renderer/i18n.js): každý jazyk musí mít přesně
// stejné klíče jako angličtina, neprázdné hodnoty a stejné zástupné
// značky {name} apod. Chybějící klíč by jinak tiše spadl na angličtinu
// (t() má fallback), takže bez tohohle testu se mezery nepoznají.
// Spuštění: npm test (nebo node --test scripts/i18n.test.mjs)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(root, 'renderer', 'i18n.js'), 'utf8');

// i18n.js je klasický skript pro prohlížeč (žádné exporty); LOCALES a
// RTL_LOCALES z něj vytáhneme ve vm kontextu. navigator/document se
// používají až uvnitř funkcí, které tu nevoláme.
const context = vm.createContext({});
vm.runInContext(
  `${source}\n;globalThis.__LOCALES = LOCALES;` +
    '\nglobalThis.__RTL_LOCALES = RTL_LOCALES;',
  context,
);
const LOCALES = context.__LOCALES;
const RTL_LOCALES = context.__RTL_LOCALES;

const placeholders = (text) =>
  [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('i18n: 16 jazyků, en je referenční', () => {
  assert.equal(Object.keys(LOCALES).length, 16);
  assert.ok(LOCALES.en, 'chybí en');
  assert.ok(LOCALES.cs, 'chybí cs');
});

test('i18n: všechny jazyky mají stejné klíče jako en', () => {
  const enKeys = Object.keys(LOCALES.en);
  for (const [code, dict] of Object.entries(LOCALES)) {
    const missing = enKeys.filter((key) => !(key in dict));
    const extra = Object.keys(dict).filter((key) => !(key in LOCALES.en));
    assert.deepEqual(missing, [], `${code}: chybí klíče ${missing.join(', ')}`);
    assert.deepEqual(extra, [], `${code}: klíče navíc ${extra.join(', ')}`);
  }
});

test('i18n: hodnoty jsou neprázdné řetězce se stejnými {zástupnými} značkami', () => {
  for (const [code, dict] of Object.entries(LOCALES)) {
    for (const [key, value] of Object.entries(dict)) {
      assert.equal(typeof value, 'string', `${code}.${key} není řetězec`);
      assert.ok(value.trim().length > 0, `${code}.${key} je prázdné`);
      assert.deepEqual(
        placeholders(value),
        placeholders(LOCALES.en[key]),
        `${code}.${key}: zástupné značky nesedí s en`,
      );
    }
  }
});

test('i18n: RTL jazyky existují a jsou označené', () => {
  for (const code of RTL_LOCALES) {
    assert.ok(LOCALES[code], `RTL jazyk ${code} chybí v LOCALES`);
  }
  assert.ok(RTL_LOCALES.has('ar'), 'ar musí být RTL');
  assert.ok(RTL_LOCALES.has('ur'), 'ur musí být RTL');
});
