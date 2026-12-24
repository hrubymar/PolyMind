// Test diagnostického souhrnu z logu (renderer/logsummary.js).
// Spuštění: node scripts/logsummary.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildLogSummary, isHeadingOnly } =
  require('../renderer/logsummary.js');

const SECRET_PROMPT = 'TAJNY-TEXT-PROMPTU-NESMI-DO-SOUHRNU';
const SECRET_ANSWER = 'TAJNY-TEXT-ODPOVEDI-NESMI-DO-SOUHRNU';

const labels = {
  title: 'Diagnostický souhrn',
  headingOnly: 'pravděpodobně jen nadpis',
  stuck: 'Kde se to zaseklo',
  turn: 'kolo',
  stuckTurn: 'kolo',
  sendFailed: 'ODESLÁNÍ SELHALO',
  captureFailed: 'ZACHYCENÍ SELHALO (timeout)',
};
const names = { kimi: 'Kimi K3', deepseek: 'DeepSeek' };

// Desktopový formát: JSON řádky. Debata Kimi + DeepSeek, Kimi
// zachycena jen jako nadpis (1 blok, 86 znaků jako v reálném logu),
// DeepSeek v kole 4 neodpověděl (timeout zachycení).
const desktopLog = [
  { at: '2026-12-20T18:00:00.000Z', level: 'info', event: 'app-start',
    version: '1.5.14', platform: 'linux' },
  { at: '2026-12-20T18:00:05.000Z', level: 'info', event: 'relay-start',
    style: 'debate', rounds: 3, services: ['kimi', 'deepseek'],
    topicLength: 42, topicPreview: SECRET_PROMPT },
  { at: '2026-12-20T18:00:06.000Z', level: 'info', event: 'relay-turn',
    service: 'kimi', step: 'argument', mode: 'new', promptLength: 120 },
  { at: '2026-12-20T18:00:09.000Z', level: 'info', event: 'send-result',
    service: 'kimi', mode: 'new', ok: true, via: 'relay',
    detail: 'odesláno', url: 'https://www.kimi.ai/chat/secret' },
  { at: '2026-12-20T18:00:40.000Z', level: 'info', event: 'relay-capture',
    service: 'kimi', waitMs: 31000, blocks: 1, length: 86,
    preview: SECRET_ANSWER },
  { at: '2026-12-20T18:00:41.000Z', level: 'info', event: 'relay-turn',
    service: 'deepseek', step: 'argument', mode: 'new', promptLength: 300 },
  { at: '2026-12-20T18:00:44.000Z', level: 'info', event: 'send-result',
    service: 'deepseek', mode: 'new', ok: true, via: 'relay' },
  { at: '2026-12-20T18:01:10.000Z', level: 'info', event: 'relay-capture',
    service: 'deepseek', waitMs: 26000, blocks: 17, length: 3716,
    preview: SECRET_ANSWER },
  { at: '2026-12-20T18:01:11.000Z', level: 'info', event: 'relay-turn',
    service: 'kimi', step: 'argument', mode: 'continue', promptLength: 3800 },
  { at: '2026-12-20T18:01:14.000Z', level: 'info', event: 'send-result',
    service: 'kimi', mode: 'continue', ok: true, via: 'relay' },
  { at: '2026-12-20T18:01:50.000Z', level: 'info', event: 'relay-capture',
    service: 'kimi', waitMs: 36000, blocks: 13, length: 801,
    preview: SECRET_ANSWER },
  { at: '2026-12-20T18:01:51.000Z', level: 'info', event: 'relay-turn',
    service: 'deepseek', step: 'argument', mode: 'continue',
    promptLength: 900 },
  { at: '2026-12-20T18:01:54.000Z', level: 'info', event: 'send-result',
    service: 'deepseek', mode: 'continue', ok: true, via: 'relay' },
  { at: '2026-12-20T18:06:54.000Z', level: 'warn',
    event: 'relay-capture-failed', service: 'deepseek', waitMs: 300000,
    lastLength: 0, lastPreview: SECRET_ANSWER },
  { at: '2026-12-20T18:06:54.500Z', level: 'warn', event: 'relay-failed',
    style: 'debate', service: 'deepseek', detail: SECRET_ANSWER },
  // Šum, který do souhrnu nepatří:
  { at: '2026-12-20T18:07:00.000Z', level: 'error',
    event: 'panel-console', message: SECRET_ANSWER },
].map((entry) => JSON.stringify(entry)).join('\n');

const summary = buildLogSummary(desktopLog, { labels, names });
console.log(summary);
console.log('---');

// Časová osa: start, kola, odeslání i zachycení po AI.
assert.match(summary, /Diagnostický souhrn/);
assert.match(summary, /kolo 1: Kimi K3/);
assert.match(summary, /kolo 2: DeepSeek/);
assert.match(summary, /Kimi K3: sent/);
assert.match(summary, /DeepSeek: answer captured 3716/);
// Odpověď jen jako nadpis je označená u správné AI a kola.
assert.match(summary, /Kimi K3: answer captured 86 .*⚠ pravděpodobně jen nadpis.*\[kolo 1\]/);
// Celá odpověď (13 bloků) nadpisová není.
assert.equal((summary.match(/jen nadpis/g) || []).length, 1);
// Zaseknuté kolo: DeepSeek, kolo 4, timeout zachycení.
assert.match(summary, /Kde se to zaseklo:/);
assert.match(summary, /- .*DeepSeek, kolo 4: ZACHYCENÍ SELHALO \(timeout\)/);
// Žádné texty promptů/odpovědí ani URL.
assert.ok(!summary.includes(SECRET_PROMPT), 'prompt nesmí do souhrnu');
assert.ok(!summary.includes(SECRET_ANSWER), 'odpověď nesmí do souhrnu');
assert.ok(!summary.includes('kimi.ai'), 'URL nesmí do souhrnu');

// Mobilní formát: "YYYY-MM-DD HH:mm:ss [level] event {JSON}".
const mobileLog = [
  '2026-12-22 15:04:41 [info] app-start {"version":"1.5.14","platform":"android"}',
  '2026-12-22 15:05:00 [info] relay-start {"style":"debate","rounds":2,"services":["kimi","deepseek"],"topicLength":10,"topicPreview":"' + SECRET_PROMPT + '"}',
  '2026-12-22 15:05:01 [info] relay-turn {"service":"kimi","step":"argument","mode":"new","promptLength":80}',
  '2026-12-22 15:05:04 [warn] send-result {"service":"kimi","mode":"new","ok":false,"via":"relay","detail":"' + SECRET_ANSWER + '"}',
  '2026-12-22 15:05:04 [warn] relay-failed {"style":"debate","service":"kimi","detail":"x"}',
  'rozbitý řádek bez formátu',
].join('\n');
const mobileSummary = buildLogSummary(mobileLog, { labels, names });
console.log(mobileSummary);
assert.match(mobileSummary, /2026-12-22 15:05:01 {2}kolo 1: Kimi K3/);
assert.match(mobileSummary, /Kimi K3: ODESLÁNÍ SELHALO/);
assert.match(mobileSummary, /- 2026-12-22 15:05:04 Kimi K3, kolo 1: ODESLÁNÍ SELHALO/);
assert.ok(!mobileSummary.includes(SECRET_PROMPT));
assert.ok(!mobileSummary.includes(SECRET_ANSWER));

// Prázdný / bez událostí.
assert.match(buildLogSummary('', { labels, names }),
  /No sending, relay or arbiter events/);
assert.match(buildLogSummary('{"event":"panel-console"}', { labels }),
  /No sending/);

// Heuristika nadpisu.
assert.equal(isHeadingOnly({ blocks: 1, length: 65 }), true);
assert.equal(isHeadingOnly({ blocks: 1, length: 97 }), true);
assert.equal(isHeadingOnly({ blocks: 1, length: 801 }), false);
assert.equal(isHeadingOnly({ blocks: 13, length: 86 }), false);
assert.equal(isHeadingOnly({ blocks: 2, length: 164 }), false);

// Doba načítání panelů: průměr/max v souhrnu.
const loadSummary = buildLogSummary([
  '2026-12-24 12:08:09 [info] panel-load-ms {"id":"muse","ms":1000,"host":"muse.ai"}',
  '2026-12-24 12:08:20 [info] panel-load-ms {"id":"grok","ms":3000,"host":"grok.com"}',
  '2026-12-24 12:08:21 [info] send-result {"service":"grok","ok":true,"via":"broadcast"}',
].join('\n'), { labels, names });
assert.match(loadSummary, /Panel loading: avg 2\.0 s, max 3\.0 s \(2 loads\)/);


// --- Deduplikace selhání, strop seznamu, app-start reset ---
{
  const lines = [
    { at: '2026-12-24T10:00:00Z', event: 'relay-start',
      style: 'debate', rounds: 2, services: ['kimi', 'deepseek'] },
    { at: '2026-12-24T10:00:01Z', event: 'relay-turn', service: 'kimi' },
    // Stejné selhání třikrát (retry) + generické relay-failed:
    { at: '2026-12-24T10:00:02Z', event: 'send-result',
      service: 'kimi', ok: false },
    { at: '2026-12-24T10:00:03Z', event: 'send-result',
      service: 'kimi', ok: false },
    { at: '2026-12-24T10:00:04Z', event: 'send-result',
      service: 'kimi', ok: false },
    { at: '2026-12-24T10:00:05Z', event: 'relay-failed', service: 'kimi' },
    // Restart aplikace uprostřed štafety: další selhání nesmí
    // dostat staré číslo kola.
    { at: '2026-12-24T10:01:00Z', event: 'app-start', version: '1.5.18' },
    { at: '2026-12-24T10:01:05Z', event: 'send-result',
      service: 'deepseek', ok: false },
    // Capture bez délek: žádné „undefined“ v souhrnu.
    { at: '2026-12-24T10:01:06Z', event: 'relay-capture',
      service: 'kimi' },
  ].map((entry) => JSON.stringify(entry)).join('\n');
  const text = buildLogSummary(lines, { labels, names });
  const stuckSection = text.split('Kde se to zaseklo:')[1] || '';
  assert.equal((stuckSection.match(/Kimi K3, kolo 1: ODESLÁNÍ SELHALO/g) || []).length, 1,
    'stejné selhání se v seznamu neopakuje');
  assert.ok(!stuckSection.includes('relay failed'),
    'generické relay-failed po konkrétním selhání se nepřidává');
  assert.match(stuckSection, /DeepSeek: ODESLÁNÍ SELHALO/,
    'po app-start selhání nemá staré číslo kola');
  assert.ok(!text.includes('undefined'),
    'chybějící délky se nevypisují jako undefined');
}

// Strop seznamu zaseknutí + mnoho panel-load-ms (max bez spreadu).
{
  const lines = [];
  for (let i = 0; i < 30; i++) {
    lines.push(JSON.stringify({
      at: '2026-12-24T10:00:00Z', event: 'send-result',
      service: `svc${i}`, ok: false,
    }));
  }
  for (let i = 0; i < 5000; i++) {
    lines.push(JSON.stringify({
      at: '2026-12-24T10:00:00Z', event: 'panel-load-ms',
      ms: i === 4999 ? 9000 : 100,
    }));
  }
  const text = buildLogSummary(lines.join('\n'), { labels, names });
  const stuckLines = text.split('\n')
    .filter((line) => line.startsWith('- '));
  assert.equal(stuckLines.length, 20, 'seznam zaseknutí má strop 20');
  assert.match(text, /10 older events omitted/);
  assert.match(text, /Panel loading: avg 0\.1 s, max 9\.0 s \(5000 loads\)/);
}

console.log('logsummary.test.mjs: OK');
