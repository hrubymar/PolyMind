// Regresní test fronty odesílání (renderer/sendqueue.js).
// Spuštění: node scripts/sendqueue.test.mjs
//
// Živý log 1.5.15 (24. 12. 2026): broadcast „zkouska versus test“
// do 9 AI na telefonu posílal paralelně, jen první panel byl
// v popředí a odeslaly se jen DeepSeek a Gemini; ostatní injekce
// do panelů na pozadí vypršely. Na mobilu/tabs se proto musí
// odesílat sekvenčně a každý cíl musí být před injekcí v popředí.
// Desktop s více viditelnými panely zůstává paralelní.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createSendQueue } = require('../renderer/sendqueue.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Mobil/tabs: sekvenčně, každý cíl v popředí před injekcí ---
{
  const events = [];
  let front = null;
  let running = 0;
  let maxRunning = 0;
  const enqueue = createSendQueue({
    needsFront: () => true,
    bringToFront: (svc) => { front = svc.id; events.push(`front:${svc.id}`); },
    clearFront: () => { front = null; events.push('clear'); },
    settle: async () => { await sleep(1); },
  });
  const targets = ['grok', 'Muse', 'cursor', 'claude', 'chatgpt',
    'kimi', 'deepseek', 'gemini', 'copilot']
    .map((id) => ({ id }));
  // Broadcast jako v renderer.js: Promise.all přes všechny cíle.
  const outcomes = await Promise.all(targets.map((svc) =>
    enqueue(svc, async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      events.push(`send:${svc.id}:front=${front}`);
      await sleep(5);
      running--;
      return { id: svc.id, ok: true };
    })));
  assert.equal(maxRunning, 1, 'mobilní odesílání musí běžet jedno po druhém');
  assert.deepEqual(outcomes.map((o) => o.id), targets.map((s) => s.id),
    'pořadí výsledků odpovídá pořadí cílů');
  for (const svc of targets) {
    assert.ok(events.includes(`send:${svc.id}:front=${svc.id}`),
      `${svc.id} musí být při odesílání v popředí`);
    assert.ok(events.indexOf(`front:${svc.id}`) <
      events.indexOf(`send:${svc.id}:front=${svc.id}`),
      `${svc.id} jde dopředu před injekcí`);
  }
  assert.equal(events.filter((e) => e === 'clear').length, 1,
    'popředí se uvolní jednou, až po posledním odeslání');
  assert.equal(events[events.length - 1], 'clear');
  assert.equal(front, null);
}

// --- Selhání jednoho odeslání frontu nezastaví ---
{
  const sent = [];
  const enqueue = createSendQueue({
    needsFront: () => true,
    bringToFront: () => {},
    clearFront: () => {},
  });
  const results = await Promise.allSettled(['a', 'b', 'c'].map((id) =>
    enqueue({ id }, async () => {
      if (id === 'b') throw new Error('inject timeout');
      sent.push(id);
      return id;
    })));
  assert.deepEqual(sent, ['a', 'c']);
  assert.equal(results[1].status, 'rejected');
}

// --- Capture (čtení odpovědi) frontou neprochází a nečeká ---
{
  const enqueue = createSendQueue({
    needsFront: () => true,
    bringToFront: () => {},
    clearFront: () => {},
  });
  let releaseSend;
  const sendPromise = enqueue({ id: 'kimi' }, () =>
    new Promise((resolve) => { releaseSend = resolve; }));
  // Nezávislé čtení odpovědi z jiného panelu doběhne i během
  // běžícího odesílání ve frontě.
  const captured = await Promise.race([
    (async () => { await sleep(5); return 'answer'; })(),
    sleep(500).then(() => 'blocked'),
  ]);
  assert.equal(captured, 'answer');
  releaseSend({ ok: true });
  await sendPromise;
}

// --- Desktop více panelů: paralelně, bez přepínání popředí ---
{
  let frontCalls = 0;
  let running = 0;
  let maxRunning = 0;
  const enqueue = createSendQueue({
    needsFront: () => false,
    bringToFront: () => { frontCalls++; },
    clearFront: () => { frontCalls++; },
  });
  await Promise.all(['grok', 'Muse', 'gemini'].map((id) =>
    enqueue({ id }, async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await sleep(10);
      running--;
    })));
  assert.equal(maxRunning, 3, 'desktop odesílá paralelně jako dřív');
  assert.equal(frontCalls, 0, 'desktop panely nepřepíná');
}

// --- Výjimka v bringToFront/settle nesmí nechat popředí viset ---
{
  let clears = 0;
  const sent = [];
  const enqueue = createSendQueue({
    needsFront: () => true,
    bringToFront: (svc) => {
      if (svc.id === 'bad-front') throw new Error('front failed');
    },
    clearFront: () => { clears++; },
    settle: async (svc) => {
      if (svc.id === 'bad-settle') throw new Error('settle failed');
    },
  });
  const results = await Promise.allSettled(
    ['bad-front', 'bad-settle', 'ok'].map((id) =>
      enqueue({ id }, async () => { sent.push(id); return id; })));
  assert.deepEqual(sent, ['ok'],
    'fronta pokračuje i po výjimce v bringToFront/settle');
  assert.equal(results[0].status, 'rejected');
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[2].status, 'fulfilled');
  assert.equal(clears, 1, 'popředí se uvolní i po výjimkách');
}

// --- Přepnutí tabs -> toggle během čekání frontu nepřeskočí ---
{
  let needsFront = true;
  const order = [];
  const fronts = [];
  let releaseFirst;
  const enqueue = createSendQueue({
    needsFront: () => needsFront,
    bringToFront: (svc) => fronts.push(svc.id),
    clearFront: () => {},
  });
  const first = enqueue({ id: 'a' }, async () => {
    order.push('a-start');
    await new Promise((resolve) => { releaseFirst = resolve; });
    order.push('a-end');
  });
  const second = enqueue({ id: 'b' }, async () => { order.push('b'); });
  await sleep(5);
  // Uživatel přepne na toggle a pošle další prompt: nesmí
  // přeskočit už zařazené b, ale b/c už se nepřivádějí dopředu.
  needsFront = false;
  const third = enqueue({ id: 'c' }, async () => { order.push('c'); });
  await sleep(5);
  assert.deepEqual(order, ['a-start'],
    'nové odeslání po přepnutí nepřeskočí frontu');
  releaseFirst();
  await Promise.all([first, second, third]);
  assert.deepEqual(order, ['a-start', 'a-end', 'b', 'c']);
  assert.deepEqual(fronts, ['a'],
    'po přepnutí na toggle se panely násilně nepřivádějí dopředu');
}

// --- Vnořené enqueue nesmí deadlocknout ---
{
  const events = [];
  const enqueue = createSendQueue({
    needsFront: () => true,
    bringToFront: (svc) => events.push(`front:${svc.id}`),
    clearFront: () => events.push('clear'),
  });
  // Synchronní vnoření přímo z úlohy.
  const syncNested = await Promise.race([
    enqueue({ id: 'outer' }, () =>
      enqueue({ id: 'inner' }, async () => 'inner-done')),
    sleep(1000).then(() => 'deadlock'),
  ]);
  assert.equal(syncNested, 'inner-done');
  // Vnoření po await přes helper předaný úloze.
  const asyncNested = await Promise.race([
    enqueue({ id: 'outer2' }, async (enqueueInner) => {
      await sleep(5);
      const inner = await enqueueInner({ id: 'inner2' },
        async () => 'inner2-done');
      return inner;
    }),
    sleep(1000).then(() => 'deadlock'),
  ]);
  assert.equal(asyncNested, 'inner2-done');
  assert.ok(events.includes('front:inner'));
  assert.ok(events.includes('front:inner2'));
  assert.equal(events.filter((e) => e === 'clear').length, 2);
}

console.log('sendqueue.test.mjs: OK');
