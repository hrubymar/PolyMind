// Mock test mobilního adapteru (renderer/mobile.js) bez telefonu:
// falešný Capacitor plugin + minimální DOM. Ověří, že se panel tváří
// jako Electron webview: líné vytvoření, executeJavaScript vrací
// totéž co Electron, navigační události, sendInputEvent emulace.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const mobileJs = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'renderer', 'mobile.js'),
  'utf8');

function makeWorld() {
  const calls = [];
  const listeners = {};
  const plugin = new Proxy({}, {
    get: (_target, prop) => {
      if (prop === 'addListener') {
        return async (name, handler) => { listeners[name] = handler; };
      }
      return async (args) => {
        calls.push([prop, args]);
        if (prop === 'eval') {
          // Nativní strana vrací JSON řetězec výsledku; skript
          // rendereru sám vrací JSON řetězec.
          return { value: JSON.stringify(JSON.stringify({ ok: true })) };
        }
        if (prop === 'getVersion') return { version: '1.4.0' };
        if (prop === 'getLogPath') return { path: '/data/polymind.log' };
        return {};
      };
    },
  });

  class FakeElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.classList = { add: () => {}, toggle: () => {} };
      this.dataset = {};
      this.style = {};
      this.hidden = false;
      this.offsetParent = {};
      this.listeners = {};
    }
    appendChild(child) { this.children.push(child); return child; }
    append(...children) { this.children.push(...children); }
    querySelector() { return new FakeElement('input'); }
    addEventListener(name, handler) {
      (this.listeners[name] = this.listeners[name] || []).push(handler);
    }
    dispatchEvent(event) {
      for (const handler of this.listeners[event.type] || []) handler(event);
      return true;
    }
    getBoundingClientRect() {
      return { x: 0, y: 100, width: 390, height: 600 };
    }
    focus() {}
    blur() {}
    click() {}
  }

  const elements = {};
  const document = {
    body: new FakeElement('body'),
    activeElement: null,
    createElement: (tag) => new FakeElement(tag),
    getElementById: (id) => elements[id] || null,
    querySelector: () => null,
    addEventListener: () => {},
    hidden: false,
  };
  // Overlay prvky existují a jsou schované (žádný overlay otevřený).
  for (const id of ['settings-backdrop', 'arbiter-backdrop', 'polymind-column']) {
    elements[id] = new FakeElement('div');
    elements[id].hidden = true;
  }

  const storage = new Map();
  const window = {
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      registerPlugin: (name) => name === 'SystemBars'
        ? { hide: async () => { calls.push(['systemBarsHide']); } }
        : plugin,
    },
    addEventListener: () => {},
    visualViewport: null,
  };
  window.window = window;
  const context = vm.createContext({
    window,
    document,
    navigator: { language: 'cs-CZ' },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
    },
    Event: class Event { constructor(type) { this.type = type; } },
    setInterval: () => 0,
    setTimeout,
    fetch: async () => ({ ok: false }),
    console,
  });
  vm.runInContext(mobileJs, context);
  return { window, calls, listeners, elements };
}

test('adapter: líné vytvoření, eval, navigace, Enter', async () => {
  const { window, calls, listeners } = makeWorld();
  assert.ok(window.PolyMindMobile, 'PolyMindMobile existuje');
  assert.equal(typeof window.desktop.getVersion, 'function');

  const view = window.PolyMindMobile.createView(
    { id: 'claude', name: 'Claude' }, 'https://claude.ai/');
  assert.equal(view.isCreated(), false);
  assert.equal(view.getURL(), 'https://claude.ai/');
  assert.equal(calls.filter(([name]) => name === 'create').length, 0);

  // executeJavaScript vytvoří panel a vrátí řetězec jako Electron.
  const raw = await view.executeJavaScript('(() => JSON.stringify({ok:true}))()');
  assert.equal(typeof raw, 'string');
  assert.deepEqual(JSON.parse(raw), { ok: true });
  assert.equal(view.isCreated(), true);
  const createCall = calls.find(([name]) => name === 'create');
  assert.equal(createCall[1].id, 'claude');
  assert.match(createCall[1].userAgent, /Chrome\/131/);
  assert.doesNotMatch(createCall[1].userAgent, /Mobile/);

  // Navigační událost z nativní strany.
  const seen = [];
  view.addEventListener('did-navigate', (event) => seen.push(event.url));
  view.addEventListener('did-finish-load', () => seen.push('finish'));
  listeners.navigation({
    id: 'claude', type: 'navigate',
    url: 'https://claude.ai/chat/1', canGoBack: true, canGoForward: false,
  });
  listeners.navigation({ id: 'claude', type: 'finish', url: 'https://claude.ai/chat/1' });
  assert.deepEqual(seen, ['https://claude.ai/chat/1', 'finish']);
  assert.equal(view.getURL(), 'https://claude.ai/chat/1');
  assert.equal(view.canGoBack(), true);

  // Enter se emuluje skriptem uvnitř stránky.
  view.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  const evalCalls = calls.filter(([name]) => name === 'eval');
  assert.match(evalCalls.at(-1)[1].script, /KeyboardEvent/);

  // Klik na souřadnice odesílacího tlačítka.
  view.sendInputEvent({ type: 'mouseDown', x: 350, y: 700, button: 'left' });
  assert.match(calls.filter(([n]) => n === 'eval').at(-1)[1].script,
    /elementFromPoint\(350, 700\)/);

  // Bounds sync: viditelný panel dostane polohu a front.
  window.PolyMindMobile.syncBounds();
  const bounds = calls.filter(([name]) => name === 'setBounds').at(-1);
  assert.equal(bounds[1].visible, true);
  assert.equal(bounds[1].front, true);
  assert.equal(bounds[1].height, 600);
});

test('desktop bridge náhrada: verze a log', async () => {
  const { window, calls } = makeWorld();
  assert.equal(await window.desktop.getVersion(), '1.4.0');
  window.desktop.notify('Hotovo', 'Všechny AI doběhly');
  window.desktop.log('send-result', { service: 'claude', ok: true });
  assert.ok(calls.some(([name]) => name === 'notify'));
  const logCall = calls.find(([name]) => name === 'log');
  assert.equal(JSON.parse(logCall[1].data).service, 'claude');
});
