// Regresní testy renderer funkcí (audit 2026-12-24, oblast
// RENDERER FUNKCE). Spuštění: node scripts/renderer.test.mjs
//
// renderer.js není modul (běží v okně aplikace), takže se čisté
// helpery a build*Script funkce vytahují ze zdrojáku a spouštějí
// v Node s mock DOM tvarovaným jako stránka AI panelu.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const src = readFileSync(new URL('../renderer/renderer.js', import.meta.url),
  'utf8');

function extractFunction(name) {
  const start = src.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, `funkce ${name} existuje`);
  const rest = src.slice(start + 10);
  const marker = rest.search(
    /\n(async function |function |const |let |document\.|window\.|setInterval\()/);
  let body = marker >= 0 ? rest.slice(0, marker) : rest;
  body = body.replace(/\n(\/\/.*\n?)+$/, '\n');
  return src.slice(start, start + 10) + body;
}

// --- Čisté helpery ---------------------------------------------------------
const helpersStart = src.indexOf('// --- Čisté helpery');
const helpersEnd = src.indexOf('\nfunction loadState');
assert.ok(helpersStart >= 0 && helpersEnd > helpersStart);
const helperSandbox = { console, setTimeout, clearTimeout, URL };
vm.createContext(helperSandbox);
vm.runInContext(
  src.slice(helpersStart, helpersEnd) +
  '\n;globalThis.__helpers = { QUERY_PROMPT_MAX_LENGTH, queryPromptUrl,' +
  ' stripPromptQuery, withExecTimeout, isStatusBlock, captureReady,' +
  ' formatMs, sanitizeHistoryEntry, pruneHistory, findContinueEntry };',
  helperSandbox);
const H = helperSandbox.__helpers;

// ?q= jen pro krátké prompty
assert.equal(H.queryPromptUrl({ id: 'grok' }, 'hi'),
  'https://grok.com/?q=hi');
assert.ok(H.queryPromptUrl({ id: 'claude' },
  'x'.repeat(H.QUERY_PROMPT_MAX_LENGTH)));
assert.equal(H.queryPromptUrl({ id: 'grok' },
  'x'.repeat(H.QUERY_PROMPT_MAX_LENGTH + 1)), null,
  'dlouhý prompt nesmí do URL');
assert.equal(H.queryPromptUrl({ id: 'chatgpt' }, 'hi'), null);
assert.equal(H.stripPromptQuery('https://grok.com/?q=secret&x=1'),
  'https://grok.com/?x=1');
assert.equal(H.stripPromptQuery('https://claude.ai/chat/abc'),
  'https://claude.ai/chat/abc');

// formatMs bez „59:60“
assert.equal(H.formatMs(59999), '60 s');
assert.equal(H.formatMs(3599500), '60:00');
assert.equal(H.formatMs(65000), '1:05');
assert.equal(H.formatMs(0), '0 s');

// Stavové bloky capture
for (const status of ['Thought for 12s', 'Thinking…', 'Working…',
                      'Searching the web…', 'Searched the web',
                      'Přemýšlím…', 'Hledám na webu…',
                      'Request interrupted']) {
  assert.equal(H.isStatusBlock(status), true, `status: ${status}`);
}
for (const answer of ['Working capital is the difference between…',
                      'Thought for the day: be kind to others and ' +
                      'keep going with the plan we discussed yesterday.']) {
  assert.equal(H.isStatusBlock(answer), false, `odpověď: ${answer}`);
}

// Capture: heading-only se nepřijme hned, krátká odpověď po klidu ano
assert.equal(H.captureReady({ blocks: 1, text: 'Nadpis odpovědi',
  generating: false, stablePolls: 4, sawGenerating: true }), false,
  'heading-only 1 blok ≤160 se po 6 s nepřijme');
assert.equal(H.captureReady({ blocks: 1, text: 'Krátká odpověď.',
  generating: false, stablePolls: 8, sawGenerating: true }), false,
  'text pod 20 znaků není odpověď');
assert.equal(H.captureReady({ blocks: 1,
  text: 'Ano, tohle je krátká finální odpověď.',
  generating: false, stablePolls: 8, sawGenerating: true }), true);
assert.equal(H.captureReady({ blocks: 5, text: 'x'.repeat(500),
  generating: false, stablePolls: 4, sawGenerating: true }), true);
assert.equal(H.captureReady({ blocks: 5, text: 'x'.repeat(500),
  generating: true, stablePolls: 9, sawGenerating: true }), false);

// Historie: validace typů
assert.equal(H.sanitizeHistoryEntry(null), null);
assert.equal(H.sanitizeHistoryEntry({ prompt: 42, targets: [] }), null);
assert.equal(H.sanitizeHistoryEntry({ prompt: 'x', targets: 'no' }), null);
{
  const clean = H.sanitizeHistoryEntry({
    id: 'a', at: '2026-12-24T10:00:00Z', mode: 'bogus', prompt: 'p',
    targets: [{ id: 'grok', ok: 1, url: 'https://grok.com/?q=secret' },
              { id: 7 }, 'junk', null],
    followUps: [{ prompt: 'f' }, { prompt: 3 }, null],
    result: { turns: [] },
  });
  assert.equal(clean.mode, 'new');
  assert.equal(JSON.stringify(clean.targets),
    JSON.stringify([{ id: 'grok', ok: true, url: 'https://grok.com/' }]));
  assert.equal(clean.followUps.length, 1);
}
// Strop velikosti historie
{
  const entries = Array.from({ length: 10 }, (_, i) => ({
    id: String(i), prompt: 'x'.repeat(1000), targets: [{ id: 'grok' }],
    followUps: [],
  }));
  const pruned = H.pruneHistory(entries, 3000);
  assert.ok(pruned.trimmed);
  assert.ok(JSON.stringify(pruned.entries).length <= 3000);
  assert.equal(pruned.entries[0].id, '0', 'nejnovější zůstávají');
}
// Pokračování jen k čerstvému záznamu stejného druhu
{
  const now = Date.parse('2026-12-24T12:00:00Z');
  const fresh = { mode: 'new', at: '2026-12-24T11:00:00Z',
    targets: [{ id: 'grok' }, { id: 'claude' }] };
  assert.equal(H.findContinueEntry([fresh], ['claude', 'grok'], now),
    fresh);
  assert.equal(H.findContinueEntry(
    [{ ...fresh, at: '2026-12-20T11:00:00Z' }], ['grok', 'claude'], now),
    null, 'starý záznam se stejnou sadou není táž konverzace');
  assert.equal(H.findContinueEntry(
    [{ ...fresh, mode: 'relay' }], ['grok', 'claude'], now), null,
    'štafeta není cíl pokračování');
  assert.equal(H.findContinueEntry([fresh], ['grok'], now), null);
}
// Timeout wrapper
await assert.rejects(
  H.withExecTimeout(new Promise(() => {}), 20, 'test'),
  /test timeout/);
assert.equal(await H.withExecTimeout(Promise.resolve(7), 1000), 7);

// --- Auth / link čisté moduly ---------------------------------------------
const auth = require('../renderer/auth.js');
const copilot = { id: 'copilot', home: 'https://copilot.com/chats',
  signInUrl: 'https://copilot.com/login?ru=%2Fchats',
  signInRedirectHosts: ['copilot.microsoft.com', 'www.microsoft.com',
    'microsoft.com'] };
const out = { state: 'out' };
assert.equal(auth.isMarketingUrl(copilot, 'https://www.copilot.com/'),
  true, 'www.copilot.com/ je marketing');
assert.equal(auth.signInRedirectUrl(copilot, out,
  { url: 'https://www.copilot.com/' }), copilot.signInUrl);
assert.equal(auth.signInRedirectDecision(copilot, out,
  { url: 'https://copilot.com/login-help' }).decision,
  'no-composer-path', '/login-help není already-login');
assert.equal(auth.signInRedirectDecision(copilot, out,
  { url: 'https://copilot.com/some-unknown-page' }).decision,
  'no-composer-path', 'neznámá cesta bez composeru -> login');
assert.equal(auth.signInRedirectUrl(copilot, out,
  { url: 'https://copilot.com/chats/abc' }), null,
  'chat cesta bez composeru se nenutí');
assert.equal(auth.signInRedirectUrl(copilot, { state: 'in' },
  { url: 'https://copilot.com/settings' }), null,
  'přihlášený se z neznámé cesty nenutí');
assert.equal(auth.isLoginPath('/login-help'), false);
assert.equal(auth.isLoginPath('/login'), true);

const link = require('../renderer/link.js');
assert.equal(link.normalizeOpenUrl('https://cursor.com@evil.example/x'),
  null, 'userinfo trik se odmítne');
assert.equal(link.inspectOpenUrl('https://cursor.com@evil.example/x').host,
  'evil.example');
assert.equal(link.inspectOpenUrl('http://localhost:3000/cb').localhost,
  true);
assert.equal(link.inspectOpenUrl('http://example.com/x').insecure, true);

// --- Mock DOM pro injekční skripty -----------------------------------------
function mockEl(options = {}) {
  const rect = options.rect || { left: 0, top: 0, width: 40, height: 40 };
  const el = {
    tagName: options.tag || 'BUTTON',
    type: options.type || '',
    title: options.title || '',
    textContent: options.text || '',
    className: options.className || '',
    disabled: !!options.disabled,
    readOnly: !!options.readOnly,
    children: options.children || [],
    _attrs: options.attrs || {},
    _style: options.style ||
      { visibility: 'visible', display: 'block', opacity: '1' },
    _value: options.value || '',
    _truncate: options.truncate || 0,
    clicked: false,
    focused: false,
    getBoundingClientRect() {
      return { ...rect, right: rect.left + rect.width,
        bottom: rect.top + rect.height };
    },
    getAttribute(name) {
      if (name === 'aria-label') return options.aria || null;
      if (name === 'placeholder') return options.placeholder || null;
      return el._attrs[name] ?? null;
    },
    click() { el.clicked = true; },
    focus() { el.focused = true; },
    dispatchEvent() { return true; },
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    compareDocumentPosition() { return 4; },
  };
  Object.defineProperty(el, 'value', {
    get() { return el._value; },
    set(v) { el._value = el._truncate ? String(v).slice(0, el._truncate) : v; },
  });
  if (options.noValue) delete el.value;
  return el;
}

class MockEvent { constructor(type, init) { this.type = type; Object.assign(this, init); } }
class MockTextArea {}
Object.defineProperty(MockTextArea.prototype, 'value', {
  get() { return this._value || ''; },
  set(v) {
    this._value = this._truncate ? String(v).slice(0, this._truncate) : v;
  },
});
class MockInput {}
Object.defineProperty(MockInput.prototype, 'value', {
  get() { return this._value || ''; },
  set(v) { this._value = v; },
});

function pageSandbox({ buttons = [], fields = [], leaf = [],
                       headings = [], bodyText = '' } = {}) {
  const document = {
    title: '',
    body: { innerText: bodyText },
    activeElement: fields[0] || null,
    querySelector(selector) {
      if (selector.includes('dialog')) return null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector.includes('h1')) return headings;
      if (selector.includes('main p')) return [];
      if (selector === 'div, span') return leaf;
      if (selector.startsWith('p, li')) return [];
      if (selector.includes('password')) return [];
      if (selector.includes('email')) return [];
      if (selector.includes('account')) return [];
      if (selector.includes('textarea') ||
          selector.includes('contenteditable')) return fields;
      if (selector.includes('button')) return buttons;
      return [];
    },
    execCommand() { return true; },
    createRange() {
      return { selectNodeContents() {}, collapse() {} };
    },
    elementFromPoint() { return null; },
  };
  const sandbox = {
    console, setTimeout, clearTimeout, document,
    window: { innerWidth: 1200, innerHeight: 900,
      getSelection: () => ({ removeAllRanges() {}, addRange() {} }) },
    location: { href: 'https://example.com/chat', pathname: '/chat' },
    navigator: {},
    getComputedStyle: (el) => el._style,
    Event: MockEvent, InputEvent: MockEvent, KeyboardEvent: MockEvent,
    MouseEvent: MockEvent,
    HTMLTextAreaElement: MockTextArea, HTMLInputElement: MockInput,
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    t: (key) => key,
    currentLocale: 'en',
  };
  sandbox.window.document = document;
  vm.createContext(sandbox);
  return sandbox;
}

function loadBuilders(sandbox) {
  vm.runInContext([
    'buildInjectScript', 'buildCheckSentScript', 'buildSendScript',
    'buildStatusScript', 'buildExtractScript', 'buildUsageScript',
    'buildTranscriptScript',
  ].map(extractFunction).join('\n'), sandbox);
  return sandbox;
}

const composerRect = { left: 100, top: 700, width: 600, height: 60 };
const cornerRect = { left: 650, top: 715, width: 36, height: 36 };

// Inject: vzdálené „Create new chat“ nesmí vyhrát nad rohovou ikonou
{
  const field = mockEl({ tag: 'TEXTAREA', rect: composerRect,
    placeholder: 'Message…' });
  const distant = mockEl({ text: 'Create new chat',
    rect: { left: 10, top: 10, width: 160, height: 36 } });
  const corner = mockEl({ rect: cornerRect });
  const sandbox = loadBuilders(pageSandbox(
    { buttons: [distant, corner], fields: [field] }));
  const raw = await vm.runInContext(
    sandbox.buildInjectScript('hello world prompt', 'chatgpt', 'new'),
    sandbox);
  const result = JSON.parse(raw);
  assert.equal(result.ok, true);
  assert.equal(result.button.x, cornerRect.left + 18,
    'rohová ikona u vstupu vyhrává nad vzdáleným Create new chat');
  assert.equal(field.value, 'hello world prompt');
}
// Inject: přesný Send u vstupu vyhrává; starý text se stejným
// začátkem se přepíše celý, neodešle se místo nového.
{
  const prefix = 'x'.repeat(40);
  const field = mockEl({ tag: 'TEXTAREA', rect: composerRect,
    placeholder: 'Message…', value: `${prefix} OLD TAIL` });
  const send = mockEl({ aria: 'Send', rect: cornerRect });
  const restart = mockEl({ text: 'Restart running prune',
    rect: { left: 620, top: 640, width: 120, height: 30 } });
  const sandbox = loadBuilders(pageSandbox(
    { buttons: [restart, send], fields: [field] }));
  const raw = await vm.runInContext(
    sandbox.buildInjectScript(`${prefix} NEW TAIL`, 'chatgpt', 'new'),
    sandbox);
  const result = JSON.parse(raw);
  assert.equal(result.ok, true);
  assert.equal(field.value, `${prefix} NEW TAIL`,
    'starý text se stejným začátkem se nesmí odeslat');
  assert.equal(result.button.label, 'send');
}
// Inject: oříznutý dlouhý prompt = selhání, ne tiché odeslání části
{
  const field = mockEl({ tag: 'TEXTAREA', rect: composerRect,
    placeholder: 'Message…', truncate: 50 });
  const sandbox = loadBuilders(pageSandbox({ fields: [field] }));
  const raw = await vm.runInContext(
    sandbox.buildInjectScript('y'.repeat(300), 'chatgpt', 'new'),
    sandbox);
  const result = JSON.parse(raw);
  assert.equal(result.ok, false);
  assert.equal(result.truncated, true);
}
// Inject: search textarea není composer
{
  const search = mockEl({ tag: 'TEXTAREA', placeholder: 'Search chats',
    rect: { left: 100, top: 100, width: 600, height: 40 } });
  const field = mockEl({ tag: 'TEXTAREA', rect: composerRect,
    placeholder: 'Ask anything' });
  const sandbox = loadBuilders(pageSandbox(
    { fields: [search, field] }));
  const raw = await vm.runInContext(
    sandbox.buildInjectScript('prompt text', 'copilot', 'new'), sandbox);
  assert.equal(JSON.parse(raw).ok, true);
  assert.equal(field.value, 'prompt text');
  assert.equal(search.value, '');
}

// Záložní send: jen viditelné tlačítko blízko vstupu, přesný popisek
{
  const field = mockEl({ tag: 'TEXTAREA', rect: composerRect,
    placeholder: 'Message…', value: 'prompt' });
  const distantSend = mockEl({ text: 'Send feedback',
    rect: { left: 10, top: 10, width: 140, height: 36 } });
  const restart = mockEl({ text: 'Restart',
    rect: { left: 620, top: 640, width: 90, height: 30 } });
  const corner = mockEl({ rect: cornerRect });
  const sandbox = loadBuilders(pageSandbox(
    { buttons: [distantSend, restart, corner], fields: [field] }));
  const result = JSON.parse(vm.runInContext(
    sandbox.buildSendScript(), sandbox));
  assert.equal(result, 'corner-click');
  assert.equal(corner.clicked, true);
  assert.equal(distantSend.clicked, false);
  assert.equal(restart.clicked, false);
}
{
  const field = mockEl({ tag: 'TEXTAREA', rect: composerRect,
    placeholder: 'Message…', value: 'prompt' });
  const hiddenSend = mockEl({ aria: 'Send', rect: cornerRect,
    style: { visibility: 'hidden', display: 'block', opacity: '0' } });
  const visibleSend = mockEl({ aria: 'Send message',
    rect: { left: 600, top: 715, width: 36, height: 36 } });
  const sandbox = loadBuilders(pageSandbox(
    { buttons: [hiddenSend, visibleSend], fields: [field] }));
  const result = JSON.parse(vm.runInContext(
    sandbox.buildSendScript(), sandbox));
  assert.equal(result, 'click');
  assert.equal(hiddenSend.clicked, false, 'skryté tlačítko se nekliká');
  assert.equal(visibleSend.clicked, true);
}
{
  const distantSend = mockEl({ text: 'Send',
    rect: { left: 10, top: 10, width: 80, height: 36 } });
  const sandbox = loadBuilders(pageSandbox({ buttons: [distantSend] }));
  const result = JSON.parse(vm.runInContext(
    sandbox.buildSendScript(), sandbox));
  assert.equal(result, 'no-input');
  assert.equal(distantSend.clicked, false,
    'bez vstupu se náhodné Send tlačítko nekliká');
}

// CheckSent: celý text; oříznutý zbytek = neodesláno
{
  const prompt = 'a'.repeat(120);
  const field = mockEl({ tag: 'TEXTAREA', rect: composerRect,
    value: prompt.slice(0, 60) });
  const sandbox = loadBuilders(pageSandbox({ fields: [field] }));
  assert.equal(JSON.parse(vm.runInContext(
    sandbox.buildCheckSentScript(prompt), sandbox)), false,
    'oříznutý prompt v poli není odeslaný');
  field._value = '';
  assert.equal(JSON.parse(vm.runInContext(
    sandbox.buildCheckSentScript(prompt), sandbox)), true);
  field._value = prompt;
  assert.equal(JSON.parse(vm.runInContext(
    sandbox.buildCheckSentScript(prompt), sandbox)), false);
}

// Status: search box není composer, skryté Sign out není přihlášení,
// cizí Stop negeneruje
{
  const search = mockEl({ tag: 'TEXTAREA', placeholder: 'Search',
    rect: composerRect });
  const hiddenSignOut = mockEl({ text: 'Sign out',
    rect: { left: 10, top: 10, width: 90, height: 30 },
    style: { visibility: 'hidden', display: 'none', opacity: '0' } });
  const farStop = mockEl({ aria: 'Stop generating',
    rect: { left: 10, top: 10, width: 40, height: 40 } });
  const sandbox = loadBuilders(pageSandbox(
    { buttons: [hiddenSignOut, farStop], fields: [search] }));
  const data = JSON.parse(vm.runInContext(
    sandbox.buildStatusScript(), sandbox));
  assert.equal(data.composer, false, 'search textarea není composer');
  assert.equal(data.signOut, false, 'skryté Sign out není signál');
  assert.equal(data.generating, false);
}
{
  const field = mockEl({ tag: 'TEXTAREA', rect: composerRect,
    placeholder: 'Message Copilot' });
  const nearStop = mockEl({ aria: 'Stop',
    rect: cornerRect });
  const signOut = mockEl({ text: 'Sign out',
    rect: { left: 10, top: 10, width: 90, height: 30 } });
  const sandbox = loadBuilders(pageSandbox(
    { buttons: [nearStop, signOut], fields: [field] }));
  const data = JSON.parse(vm.runInContext(
    sandbox.buildStatusScript(), sandbox));
  assert.equal(data.composer, true);
  assert.equal(data.generating, true, 'Stop u composeru = generuje');
  assert.equal(data.signOut, true, 'viditelné Sign out je signál');
}

// Extract: cizí Stop capture neblokuje
{
  const field = mockEl({ tag: 'TEXTAREA', rect: composerRect,
    placeholder: 'Message…' });
  const farStop = mockEl({ aria: 'Stop',
    rect: { left: 10, top: 10, width: 40, height: 40 } });
  const sandbox = loadBuilders(pageSandbox(
    { buttons: [farStop], fields: [field] }));
  const data = JSON.parse(vm.runInContext(
    sandbox.buildExtractScript(), sandbox));
  assert.equal(data.generating, false);
  const nearStop = mockEl({ aria: 'Stop', rect: cornerRect });
  const sandbox2 = loadBuilders(pageSandbox(
    { buttons: [nearStop], fields: [field] }));
  const data2 = JSON.parse(vm.runInContext(
    sandbox2.buildExtractScript(), sandbox2));
  assert.equal(data2.generating, true);
}

// Usage fallback: „% remaining“ není využito
{
  const sandbox = loadBuilders(pageSandbox(
    { bodyText: 'Usage: 20% remaining this week. 35% used.' }));
  const result = await vm.runInContext(
    sandbox.buildUsageScript({ id: 'kimi' }), sandbox);
  assert.equal(result.lines[0].percent, 35);
  const sandbox2 = loadBuilders(pageSandbox(
    { bodyText: 'You have 20% remaining.' }));
  const result2 = await vm.runInContext(
    sandbox2.buildUsageScript({ id: 'kimi' }), sandbox2);
  assert.equal(result2, null, 'samotné % remaining se nezobrazí jako využito');
}

// Transcript leaf-div fallback
{
  const leaf = [
    mockEl({ tag: 'DIV', text: 'První zpráva konverzace v div bloku.',
      rect: { left: 100, top: 100, width: 500, height: 40 } }),
    mockEl({ tag: 'DIV', text: 'Odpověď asistenta také v div bloku.',
      rect: { left: 100, top: 160, width: 500, height: 40 } }),
  ];
  for (const el of leaf) el.innerText = el.textContent;
  const sandbox = loadBuilders(pageSandbox({ leaf }));
  const data = JSON.parse(vm.runInContext(
    sandbox.buildTranscriptScript(), sandbox));
  assert.match(data.text, /První zpráva/);
  assert.match(data.text, /Odpověď asistenta/);
}

console.log('renderer.test.mjs: OK');
