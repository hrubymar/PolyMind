// Regresní testy desktop bezpečnosti (audit 1.5.18): allowlist
// externích odkazů, blokace obchodu, limity logu, validace vstupů.
// Spuštění: node --test scripts/desktop-security.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const nav = require('../nav.js');
const main = require('../main.js');

test('externě smí jen http/https, mailto/tel s potvrzením', () => {
  assert.equal(nav.externalAction('https://example.com/x'), 'external');
  assert.equal(nav.externalAction('http://example.com/x'), 'external');
  assert.equal(nav.externalAction('mailto:a@example.com'),
    'external-confirm');
  assert.equal(nav.externalAction('tel:+420123456789'), 'external-confirm');
  for (const url of [
    'file:///etc/passwd',
    'smb://server/share',
    'ms-msdt:/id PCWDiagnostic',
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'intent://x#Intent;scheme=market;end',
    'market://details?id=x',
    'vscode://file/etc/passwd',
    '  javascript:alert(1)',
    'not a url',
    '',
    null,
    undefined,
  ]) {
    assert.equal(nav.externalAction(url), 'blocked', String(url));
    assert.equal(nav.windowOpenAction(url), 'blocked', String(url));
  }
});

test('window-open: interní jen https na konkrétní hosty', () => {
  assert.equal(nav.windowOpenAction('https://claude.ai/new'), 'popup');
  assert.equal(nav.windowOpenAction('https://accounts.google.com/'),
    'popup');
  assert.equal(nav.windowOpenAction('https://login.microsoftonline.com/'),
    'same-panel');
  assert.equal(nav.windowOpenAction('https://dev.azure.com/org'),
    'same-panel');
  // Celé google.com/microsoft.com/windows.net interní nejsou.
  assert.equal(nav.windowOpenAction('https://www.google.com/'), 'external');
  assert.equal(nav.windowOpenAction('https://evil.google.com/'),
    'external');
  assert.equal(nav.windowOpenAction('https://www.microsoft.com/'),
    'external');
  assert.equal(
    nav.windowOpenAction('https://evil.blob.core.windows.net/x'),
    'external');
  // http na interní host nesmí do panelu/popupu.
  assert.equal(nav.windowOpenAction('http://accounts.google.com/'),
    'external');
  assert.equal(nav.windowOpenAction('http://login.microsoftonline.com/'),
    'external');
  assert.equal(nav.isInternal('http://claude.ai/'), false);
  assert.equal(nav.isInternal('https://claude.ai/'), true);
  // Podvržená subdoména interní není.
  assert.equal(nav.windowOpenAction('https://claude.ai.evil.com/'),
    'external');
  assert.equal(nav.windowOpenAction('https://example.com/'), 'external');
});

test('blokace obchodu i s tečkou na konci hostu', () => {
  for (const url of [
    'https://play.google.com/store/apps/details?id=x',
    'https://play.google.com./store/apps/details?id=x',
    'https://PLAY.GOOGLE.COM./store',
    'https://apps.apple.com./app/id1',
    'market://details?id=x',
    'itms-apps://itunes.apple.com/app/id1',
  ]) {
    assert.equal(nav.isAppStoreUrl(url), true, url);
    assert.equal(nav.windowOpenAction(url), 'blocked', url);
    assert.equal(nav.panelNavigationAllowed(url), false, url);
  }
  assert.equal(nav.isAppStoreUrl('https://play.google.com.evil.com/'),
    false);
});

test('panel navigace: web ano, cizí schémata ne', () => {
  assert.equal(nav.panelNavigationAllowed('https://example.com/'), true);
  assert.equal(nav.panelNavigationAllowed('http://example.com/'), true);
  assert.equal(nav.panelNavigationAllowed('about:blank'), true);
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)',
    'data:text/html,x', 'intent://x', 'smb://x/y']) {
    assert.equal(nav.panelNavigationAllowed(url), false, url);
  }
});

test('log: data nepřepíšou at/level/event a záznam má strop', () => {
  const entry = main.buildLogEntry('info', 'real-event', {
    at: '1970-01-01',
    level: 'error',
    event: 'fake',
    ok: true,
  });
  assert.notEqual(entry.at, '1970-01-01');
  assert.equal(entry.level, 'info');
  assert.equal(entry.event, 'real-event');
  assert.equal(entry.ok, true);

  const big = {};
  for (let i = 0; i < 40; i++) big[`k${i}`] = 'x'.repeat(5000);
  const capped = main.buildLogEntry('warn', 'big', big);
  assert.ok(Buffer.byteLength(JSON.stringify(capped)) <=
    main.LOG_ENTRY_MAX_BYTES);
  assert.equal(capped.truncated, true);

  assert.equal(main.buildLogEntry('bogus', 'e').level, 'info');
  assert.equal(main.buildLogEntry('info', 'a\nb').event, 'a b');
});

test('log: rotace před i po zápisu, čtení jen konce', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polymind-log-'));
  const logPath = path.join(dir, 'polymind.log');
  const logger = main.createLogger(logPath, 2000);
  for (let i = 0; i < 50; i++) {
    logger.write('info', 'tick', { i, pad: 'y'.repeat(200) });
  }
  assert.ok(fs.statSync(logPath).size <= 2000 + main.LOG_ENTRY_MAX_BYTES);
  const tail = main.readLogTail(logPath, 1000);
  assert.ok(tail.content.length <= 1000);
  assert.equal(tail.truncated, true);
  assert.ok(tail.content.includes('"tick"'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('log: obří jednořádkový soubor nevrátí prázdno', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polymind-log-'));
  const logPath = path.join(dir, 'polymind.log');
  fs.writeFileSync(logPath, 'z'.repeat(100000)); // žádný nový řádek
  const tail = main.readLogTail(logPath, 4096);
  assert.equal(tail.truncated, true);
  assert.ok(tail.content.length > 0);
  assert.ok(tail.content.length <= 4096);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('validace notify a tooltip payloadu (null, NaN, délky)', () => {
  assert.equal(main.sanitizeNotify(null), null);
  assert.equal(main.sanitizeNotify('x'), null);
  const notify = main.sanitizeNotify(
    { title: 't'.repeat(500), body: 42 });
  assert.equal(notify.title.length, 120);
  assert.equal(notify.body, '');

  assert.equal(main.sanitizeTooltipPayload(null), null);
  const tip = main.sanitizeTooltipPayload({
    name: 'Grok', x: NaN, y: Infinity, height: 'abc',
    lines: [{ label: 'a'.repeat(500), percent: 250 }],
  });
  assert.equal(tip.x, 0);
  assert.equal(tip.y, 0);
  assert.equal(tip.height, 180);
  assert.equal(tip.lines[0].label.length, 120);
  assert.equal(tip.lines[0].percent, 100);
});
