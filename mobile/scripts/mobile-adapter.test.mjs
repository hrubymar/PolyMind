// Mock test mobilního adapteru (renderer/mobile.js) bez telefonu:
// falešný Capacitor bridge + minimální DOM. Ověří, že se panel tváří
// jako Electron webview: líné vytvoření, executeJavaScript vrací
// totéž co Electron, navigační události, sendInputEvent emulace.
//
// DŮLEŽITÉ: mock musí kopírovat skutečný injektovaný bridge
// (native-bridge.js), ne @capacitor/core bundle. Injektovaný bridge
// NEMÁ registerPlugin – nabízí jen Plugins.<jméno>, nativePromise
// a addListener(jméno, událost, handler), přičemž legacy
// Plugins.<jméno>.addListener vrací {remove}, ne Promise. Mock
// s registerPlugin tuhle chybu maskoval a mobilní aplikace od 1.4.0
// na telefonu vůbec nefungovala (bílé panely, chybějící verze).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const mobileJs = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'renderer', 'mobile.js'),
  'utf8');

function makeWorld({ withBridge = true, platform = 'android',
                     desktopSite = true, engineUA = null } = {}) {
  const calls = [];
  const listeners = {};
  const nativePromise = async (pluginName, method, options) => {
    calls.push([method, options, pluginName]);
    if (method === 'eval') {
      // Nativní strana vrací JSON řetězec výsledku; skript
      // rendereru sám vrací JSON řetězec.
      return { value: JSON.stringify(JSON.stringify({ ok: true })) };
    }
    if (method === 'getVersion') return { version: '1.4.0' };
    if (method === 'getLogPath') return { path: '/data/polymind.log' };
    return {};
  };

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
      // Test přepínání panelů si rect/offsetParent přepisuje podle
      // toho, který panel je zrovna zobrazený (skrytý panel má
      // v prohlížeči rect 0 a offsetParent null).
      this.rect = { x: 0, y: 100, width: 390, height: 600 };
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
      return this.rect;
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
  if (!desktopSite) storage.set('mobileDesktopSite', '0');
  const window = {
    PolyMindVersion: '9.9.9',
    addEventListener: () => {},
    visualViewport: null,
  };
  if (platform === 'ios') {
    window.webkit = { messageHandlers: { bridge: {} } };
  } else {
    // Android WebView má androidBridge vždy, i kdyby injektovaný
    // bridge skript selhal.
    window.androidBridge = { postMessage: () => {} };
  }
  if (withBridge) {
    // Přesně tvar injektovaného native-bridge.js: žádný
    // registerPlugin, legacy Plugins + nativePromise + addListener.
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => platform,
      Plugins: {
        PolyMindWebViews: {
          addListener: (eventName, handler) => {
            listeners[eventName] = handler;
            return { remove: async () => {} };
          },
        },
        SystemBars: {},
      },
      PluginHeaders: [
        { name: 'PolyMindWebViews', methods: [{ name: 'create' }] },
        { name: 'SystemBars', methods: [{ name: 'hide' }] },
      ],
      nativePromise,
      addListener: (pluginName, eventName, handler) => {
        listeners[eventName] = handler;
        return { remove: async () => {} };
      },
    };
  }
  window.window = window;
  const context = vm.createContext({
    window,
    document,
    navigator: {
      language: 'cs-CZ',
      userAgent: engineUA || (platform === 'ios'
        ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) ' +
          'AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
        : 'Mozilla/5.0 (Linux; Android 15; SM-S921B Build/AP3A; wv) ' +
          'AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 ' +
          'Chrome/140.0.7339.51 Mobile Safari/537.36'),
    },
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
  assert.match(createCall[1].userAgent, /Chrome\/140\.0\.7339\.51/);
  assert.doesNotMatch(createCall[1].userAgent, /; wv|Version\/4\.0|Android/);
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
  const logCall = calls.find(([name, args]) =>
    name === 'log' && args.event === 'send-result');
  assert.equal(JSON.parse(logCall[1].data).service, 'claude');
  // Startovní diagnostika bridge se loguje taky.
  const bridgeLog = calls.find(([name, args]) =>
    name === 'log' && args.event === 'mobile-bridge');
  assert.ok(bridgeLog, 'mobile-bridge log existuje');
  assert.equal(JSON.parse(bridgeLog[1].data).hasRegisterPlugin, false);
  assert.equal(JSON.parse(bridgeLog[1].data).bridgeError, null);
});

test('chybějící bridge: viditelná chyba v panelu, verze z buildu', async () => {
  const { window } = makeWorld({ withBridge: false });
  // Mobilní vrstva nesmí spadnout ani se tvářit jako desktop.
  assert.ok(window.PolyMindMobile, 'PolyMindMobile existuje i bez bridge');
  assert.match(window.PolyMindMobileError, /Capacitor bridge se nenačetl/);
  const view = window.PolyMindMobile.createView(
    { id: 'chatgpt', name: 'ChatGPT' }, 'https://chatgpt.com/');
  assert.match(view.textContent, /ChatGPT/);
  assert.match(view.textContent, /Capacitor bridge se nenačetl/);
  await assert.rejects(() => view.executeJavaScript('1'),
    /není k dispozici|Capacitor bridge/);
  assert.match(view.textContent, /Klikni pro opakování/);
  // Verze je zapéčená v buildu, bridge ji nemusí potvrdit.
  assert.equal(await window.desktop.getVersion(), '9.9.9');
});

test('zapéčená verze sedí s package.json a načítá se před mobile.js', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const version = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8')).version;
  const versionJs = readFileSync(join(root, 'renderer', 'version.js'), 'utf8');
  assert.ok(versionJs.includes(`window.PolyMindVersion = '${version}'`),
    `renderer/version.js musí obsahovat verzi ${version} z package.json`);
  const indexHtml = readFileSync(join(root, 'renderer', 'index.html'), 'utf8');
  assert.ok(indexHtml.indexOf('version.js') < indexHtml.indexOf('mobile.js'),
    'version.js se načítá před mobile.js');
  assert.ok(indexHtml.indexOf('mobile.js') < indexHtml.indexOf('renderer.js'),
    'mobile.js se načítá před renderer.js');
});

test('UA bez WebView otisku: Android mobilní web', async () => {
  const { window, calls } = makeWorld({ desktopSite: false });
  const view = window.PolyMindMobile.createView(
    { id: 'grok', name: 'Grok' }, 'https://grok.com/');
  await view.executeJavaScript('1');
  const ua = calls.find(([name]) => name === 'create')[1].userAgent;
  // Skutečný model/Android/verze Chromu, ale bez „; wv“ a
  // „Version/4.0“, podle kterých Google blokuje přihlášení.
  assert.match(ua, /Linux; Android 15; SM-S921B/);
  assert.match(ua, /Chrome\/140\.0\.7339\.51 Mobile Safari\/537\.36/);
  assert.doesNotMatch(ua, /; wv|Version\/4\.0/);
});

test('UA bez WebView otisku: iOS desktop i mobilní web je Safari', async () => {
  for (const desktopSite of [true, false]) {
    const { window, calls } = makeWorld({ platform: 'ios', desktopSite });
    const view = window.PolyMindMobile.createView(
      { id: 'gemini', name: 'Gemini' }, 'https://gemini.google.com/');
    await view.executeJavaScript('1');
    const ua = calls.find(([name]) => name === 'create')[1].userAgent;
    assert.match(ua, /AppleWebKit\/605\.1\.15/);
    assert.match(ua, /Version\/18\.5/);
    assert.match(ua, /Safari\//);
    assert.doesNotMatch(ua, /Chrome|; wv/);
    if (desktopSite) {
      assert.match(ua, /Macintosh; Intel Mac OS X/);
      assert.doesNotMatch(ua, /Mobile/);
    } else {
      assert.match(ua, /iPhone; CPU iPhone OS 18_5/);
      assert.match(ua, /Mobile\/15E148 Safari\/604\.1/);
    }
  }
});

test('přepínání panelů vč. dev: aktivní panel jde dopředu jako poslední', async () => {
  // Regrese 2026-12-22: po zobrazení dev tabu (GitHub/Azure) se
  // po kliku na AI AI panel nedostal do popředí a zůstal jen dev
  // tab. syncBounds iterovalo v pořadí vytvoření, takže později
  // vytvořený dev panel dostal setBounds až po AI panelu a jeho
  // popup se v nativní vrstvě vytáhl dopředu přes aktivní AI.
  const { window, calls, elements } = makeWorld();
  const views = {};
  for (const [id, name] of [['grok', 'Grok'], ['github', 'GitHub'],
                            ['azure', 'Azure DevOps'], ['claude', 'Claude']]) {
    views[id] = window.PolyMindMobile.createView(
      { id, name }, `https://${id}.example/`);
    await views[id].executeJavaScript('1'); // panel vytvořený
  }
  const showOnly = (activeId) => {
    for (const [id, view] of Object.entries(views)) {
      const active = id === activeId;
      // Dev panel nemá patičku Pokračuj, je o ni vyšší než AI.
      view.rect = active
        ? { x: 0, y: 100, width: 390, height: id === 'github' || id === 'azure' ? 645 : 600 }
        : { x: 0, y: 0, width: 0, height: 0 };
      view.offsetParent = active ? {} : null;
    }
    calls.length = 0;
    window.PolyMindMobile.syncBounds();
    return calls.filter(([name]) => name === 'setBounds')
      .map(([, args]) => args);
  };
  const assertFrontLast = (bounds, activeId) => {
    assert.ok(bounds.length > 0, `setBounds volání pro ${activeId}`);
    const last = bounds.at(-1);
    assert.equal(last.id, activeId,
      `poslední setBounds musí být aktivní panel ${activeId}`);
    assert.equal(last.visible, true);
    assert.equal(last.front, true, `${activeId} musí jít dopředu`);
    for (const args of bounds.slice(0, -1)) {
      assert.equal(args.front, false,
        `${args.id} na pozadí nesmí jít dopředu`);
    }
  };

  // Při vytvoření panelů výše už syncBounds poslalo dopředu první
  // panel (grok), proto začínáme přepnutím na jinou AI.
  assertFrontLast(showOnly('claude'), 'claude');   // AI -> AI
  assertFrontLast(showOnly('github'), 'github');   // AI -> GitHub
  assertFrontLast(showOnly('grok'), 'grok');       // GitHub -> AI (regrese)
  assertFrontLast(showOnly('azure'), 'azure');     // AI -> Azure
  assertFrontLast(showOnly('claude'), 'claude');   // Azure -> jiná AI
  assertFrontLast(showOnly('github'), 'github');   // AI -> GitHub
  assertFrontLast(showOnly('azure'), 'azure');     // GitHub -> Azure
  assertFrontLast(showOnly('grok'), 'grok');       // Azure -> AI

  // Overlay nad dev panelem: composer i nastavení panely schovají
  // a po zavření se vrátí správný (dev) panel dopředu.
  assertFrontLast(showOnly('github'), 'github');
  for (const overlayId of ['polymind-column', 'settings-backdrop']) {
    elements[overlayId].hidden = false;
    calls.length = 0;
    window.PolyMindMobile.syncBounds();
    const hidden = calls.filter(([name]) => name === 'setBounds')
      .map(([, args]) => args);
    assert.ok(hidden.length > 0, `overlay ${overlayId} schová panely`);
    for (const args of hidden) {
      assert.equal(args.visible, false, `${args.id} pod overlayem skrytý`);
      assert.equal(args.front, false);
    }
    elements[overlayId].hidden = true;
    assertFrontLast(showOnly('github'), 'github');
  }
  // A z dev panelu po overlayi zpět na AI.
  assertFrontLast(showOnly('claude'), 'claude');
});

test('nativní pluginy: popup pozadí panelu nejde dopředu', () => {
  // JS pořadí volání nestačí, kdyby nativní strana popup pozadí
  // panelu dál tahala dopředu (původní příčina regrese výše).
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const java = readFileSync(join(root, 'mobile', 'native', 'android',
    'PolyMindWebViewsPlugin.java'), 'utf8');
  const swift = readFileSync(join(root, 'mobile', 'native', 'ios',
    'PolyMindWebViewsPlugin.swift'), 'utf8');
  assert.doesNotMatch(java, /if \(visible\) popup\.bringToFront\(\)/);
  assert.match(java, /front \? Z_FRONT_POPUP : Z_BACKGROUND_POPUP/);
  assert.match(java, /id\.equals\(frontId\)/);
  assert.doesNotMatch(swift,
    /if visible \{\s*\n\s*popup\.superview\?\.bringSubviewToFront\(popup\)/);
  assert.match(swift, /front\s*\n?\s*\? self\.zFrontPopup : self\.zBackgroundPopup/);
  assert.match(swift, /panelId == frontId/);
});
