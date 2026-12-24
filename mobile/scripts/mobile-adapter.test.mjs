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
                     desktopSite = true, engineUA = null,
                     onMethod = null } = {}) {
  const calls = [];
  const listeners = {};
  const nativePromise = async (pluginName, method, options) => {
    calls.push([method, options, pluginName]);
    if (onMethod) {
      const custom = await onMethod(method, options);
      if (custom !== undefined) return custom;
    }
    if (method === 'eval') {
      // Nativní strana vrací JSON řetězec výsledku; skript
      // rendereru sám vrací JSON řetězec.
      return { value: JSON.stringify(JSON.stringify({ ok: true })) };
    }
    if (method === 'getVersion') return { version: '1.4.0' };
    if (method === 'getLogPath') return { path: '/data/polymind.log' };
    if (method === 'readLog') {
      return { content: 'radek1\nradek2\n', path: '/data/polymind.log',
        size: 14, truncated: false };
    }
    if (method === 'exportLog') return { path: 'Download/polymind.log' };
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
    querySelector(selector) {
      this.queryCache = this.queryCache || {};
      if (!this.queryCache[selector]) {
        this.queryCache[selector] = new FakeElement('input');
      }
      return this.queryCache[selector];
    }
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
    click() { this.clickCount = (this.clickCount || 0) + 1; }
  }

  const elements = {};
  const document = {
    body: new FakeElement('body'),
    activeElement: null,
    createElement: (tag) => new FakeElement(tag),
    getElementById: (id) => elements[id] || null,
    querySelector: (selector) => selector.includes('data-section-panel')
      ? (elements.generalPanel = elements.generalPanel
          || new FakeElement('div'))
      : null,
    addEventListener: () => {},
    hidden: false,
  };
  // Overlay prvky existují a jsou schované (žádný overlay otevřený).
  for (const id of ['settings-backdrop', 'arbiter-backdrop',
                    'polymind-column', 'summary-backdrop',
                    'log-backdrop', 'link-backdrop',
                    'summary-close', 'settings-close', 'log-close',
                    'link-close', 'arbiter-results-close',
                    'polymind-close']) {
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
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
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
  // Start aplikace se loguje jako na desktopu.
  const startLog = calls.find(([name, args]) =>
    name === 'log' && args.event === 'app-start');
  assert.ok(startLog, 'app-start log existuje');
  // Diagnostika: čtení/sdílení/export logu jdou přes plugin
  // a chyby se nepolykají (dřív tlačítka tiše nic nedělala).
  assert.equal(await window.desktop.getLogPath(), '/data/polymind.log');
  const read = await window.desktop.readLog();
  assert.match(read.content, /radek1/);
  await window.desktop.shareLog();
  assert.equal((await window.desktop.exportLog()).path,
    'Download/polymind.log');
  for (const method of ['readLog', 'shareLog', 'exportLog']) {
    assert.ok(calls.some(([name]) => name === method), method);
  }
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
  assert.match(swift, /id == frontId/);
});

test('otevřít odkaz: validace URL a směrování podle domény', () => {
  // Magic link z e-mailu (Cursor): odkaz se vkládá do panelu, kde
  // přihlášení začalo, nebo ho Android intent nasměruje podle
  // domény. Čisté helpery z renderer/link.js.
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const linkJs = readFileSync(join(root, 'renderer', 'link.js'), 'utf8');
  const sandbox = { window: {}, module: { exports: {} }, URL };
  vm.runInNewContext(linkJs, sandbox);
  const { normalizeOpenUrl, serviceIdForUrl } = sandbox.module.exports;
  assert.equal(typeof normalizeOpenUrl, 'function');
  assert.equal(typeof sandbox.window.PolyMindLink.normalizeOpenUrl, 'function');

  // Platné odkazy, vč. zkopírovaného celého e-mailu a bez schématu.
  assert.equal(
    normalizeOpenUrl('https://cursor.com/loginDeepControl?code=abc'),
    'https://cursor.com/loginDeepControl?code=abc');
  assert.equal(
    normalizeOpenUrl('Klikni sem: https://auth.cursor.com/magic?token=xyz.'),
    'https://auth.cursor.com/magic?token=xyz');
  assert.equal(normalizeOpenUrl('(https://claude.ai/login)'),
    'https://claude.ai/login');
  assert.equal(normalizeOpenUrl('cursor.com/login'),
    'https://cursor.com/login');
  assert.equal(normalizeOpenUrl('//chatgpt.com/auth'),
    'https://chatgpt.com/auth');
  assert.equal(normalizeOpenUrl('http://localhost:3000/callback'),
    'http://localhost:3000/callback');

  // Neplatné / nebezpečné vstupy se odmítnou.
  for (const bad of ['', '   ', 'žádný odkaz', 'javascript:alert(1)',
                     'data:text/html,hi', 'file:///etc/passwd',
                     'mailto:a@b.cz', 'intent://cursor.com#Intent;end',
                     'https://', 'https://bez-tecky/login']) {
    assert.equal(normalizeOpenUrl(bad), null, `odmítnout: ${bad}`);
  }

  const hosts = {
    grok: ['grok.com'], cursor: ['cursor.com', 'cursor.sh'],
    claude: ['claude.ai'], github: ['github.com'],
    azure: ['dev.azure.com', 'visualstudio.com'],
  };
  assert.equal(serviceIdForUrl(hosts, 'https://cursor.com/login'), 'cursor');
  assert.equal(serviceIdForUrl(hosts, 'https://auth.cursor.com/magic'),
    'cursor');
  assert.equal(serviceIdForUrl(hosts, 'https://www.claude.ai/login'),
    'claude');
  assert.equal(serviceIdForUrl(hosts, 'https://github.com/login'), 'github');
  assert.equal(serviceIdForUrl(hosts, 'https://dev.azure.com/org'), 'azure');
  // Neznámá doména -> null, volající použije aktuální panel.
  assert.equal(serviceIdForUrl(hosts, 'https://example.com/login'), null);
  assert.equal(serviceIdForUrl(hosts, 'https://notcursor.com/login'), null);
  assert.equal(serviceIdForUrl(hosts, 'nesmysl'), null);
});

test('otevřít odkaz: dialog, tlačítko a Android intent filter', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (...parts) => readFileSync(join(root, ...parts), 'utf8');
  const indexHtml = read('renderer', 'index.html');
  assert.match(indexHtml, /id="link-backdrop"/);
  assert.match(indexHtml, /id="link-input"/);
  assert.ok(indexHtml.indexOf('link.js') < indexHtml.indexOf('renderer.js'),
    'link.js se načítá před renderer.js');
  const renderer = read('renderer', 'renderer.js');
  assert.match(renderer, /data-act="link"/);
  assert.match(renderer, /function openLinkDialog/);
  assert.match(renderer, /function openExternalLink/);
  const mobile = read('renderer', 'mobile.js');
  assert.match(mobile, /link-backdrop/, 'dialog je overlay i pro mobil');
  assert.match(mobile, /addListenerLogged\('openLink'/);
  // Android: intent filter v generovaném manifestu + předání URL.
  const prepare = read('mobile', 'scripts', 'prepare-native.mjs');
  assert.match(prepare, /android\.intent\.action\.VIEW/);
  assert.match(prepare, /android\.intent\.category\.BROWSABLE/);
  assert.match(prepare, /android:scheme="https"/);
  const mainActivity = read('mobile', 'native', 'android', 'MainActivity.java');
  assert.match(mainActivity, /handleOpenIntent\(getIntent\(\)\)/);
  assert.match(mainActivity, /onNewIntent/);
  const plugin = read('mobile', 'native', 'android',
    'PolyMindWebViewsPlugin.java');
  assert.match(plugin, /notifyListeners\("openLink", event, true\)/,
    'retained event: odkaz dorazí právě jednou i ze studeného startu');
  // sync-www seznam odvozuje z index.html, link.js se kopíruje.
  assert.match(read('mobile', 'scripts', 'sync-www.mjs'),
    /collectEntries/);
});

test('detekce přihlášení: klasifikace signálů a skrytí tlačítka odkazu', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (...parts) => readFileSync(join(root, ...parts), 'utf8');
  const sandbox = { window: {}, module: { exports: {} }, URL };
  vm.runInNewContext(read('renderer', 'auth.js'), sandbox);
  const { classifyAuth, linkButtonHidden, signInRedirectUrl,
    signInRedirectDecision, isMarketingUrl } =
    sandbox.module.exports;
  const state = (id, signals) => classifyAuth(id, signals).state;

  // Nepřihlášený: formulář, magic link, guest režim se Sign in.
  assert.equal(state('claude', { password: true, loginUrl: true }), 'out');
  assert.equal(state('cursor', { magicLink: true, loginUrl: true }), 'out',
    'Cursor „Check your email“');
  assert.equal(state('cursor', { emailForm: true, loginButton: true }), 'out');
  assert.equal(state('chatgpt', { composer: true, loginButton: true }), 'out',
    'ChatGPT guest: composer + Log in');
  assert.equal(state('github', { loginButton: true }), 'out');
  assert.equal(state('gemini', { loginUrl: true }), 'out');

  // Přihlášený: účet/avatar, odhlášení v menu, composer u služby
  // bez guest režimu, GitHub meta user-login (signál account).
  assert.equal(state('chatgpt', { composer: true, account: true }), 'in');
  assert.equal(state('copilot', { composer: true, signOut: true }), 'in');
  assert.equal(state('claude', { composer: true }), 'in');
  assert.equal(state('cursor', { composer: true }), 'in');
  assert.equal(state('github', { account: true }), 'in');
  assert.equal(state('azure', { account: true, signOut: true }), 'in');

  // Neznámý: guest composer bez účtu, prázdná/načítací stránka,
  // rozporné signály. Tlačítko v těchto stavech zůstává.
  assert.equal(state('deepseek', { composer: true }), 'unknown');
  assert.equal(state('grok', { composer: true }), 'unknown');
  assert.equal(state('claude', {}), 'unknown');
  assert.equal(state('chatgpt',
    { composer: true, account: true, loginButton: true }), 'unknown');

  // Copilot mobilní landing: „Download the app“ + Microsoft
  // avatar ME není přihlášený chat; chat s účtem ano.
  const landing = classifyAuth('copilot',
    { downloadApp: true, account: true, loginButton: true });
  assert.equal(landing.state, 'out');
  assert.equal(landing.reason, 'app-download-landing');
  assert.equal(state('copilot',
    { composer: true, account: true, downloadApp: true }), 'in');

  // Přesměrování na přímý login vstup: jen nepřihlášená landing
  // stránka v kořeni domény, ne chat/konverzace/login stránka.
  const copilot = { id: 'copilot', home: 'https://copilot.com/chats',
    signInUrl: 'https://copilot.com/login?ru=%2Fchats',
    signInRedirectHosts: ['copilot.microsoft.com',
      'www.microsoft.com', 'microsoft.com'] };
  const out = { state: 'out', reason: 'app-download-landing' };
  assert.equal(signInRedirectUrl(copilot, out,
    { downloadApp: true, url: 'https://copilot.com/' }),
    'https://copilot.com/login?ru=%2Fchats');
  // Obnovená marketingová URL z minula (přesně Martinův případ
  // 1.5.11): copilot.microsoft.com i microsoft.com landing se
  // přesměrují na login, dřív podmínka host+kořen tiše selhala.
  assert.equal(signInRedirectUrl(copilot, out,
    { url: 'https://copilot.microsoft.com/' }),
    'https://copilot.com/login?ru=%2Fchats');
  assert.equal(signInRedirectUrl(copilot, out,
    { downloadApp: true,
      url: 'https://www.microsoft.com/cs-cz/microsoft-copilot' }),
    'https://copilot.com/login?ru=%2Fchats');
  assert.equal(signInRedirectUrl(copilot, out,
    { url: 'https://www.microsoft.com/en-us/copilot' }),
    'https://copilot.com/login?ru=%2Fchats');
  assert.equal(isMarketingUrl(copilot,
    'https://copilot.microsoft.com/'), true);
  assert.equal(isMarketingUrl(copilot,
    'https://copilot.com/chats/abc'), false);
  // Rozhodnutí nese důvod do logu.
  assert.equal(signInRedirectDecision(copilot, out,
    { downloadApp: true, url: 'https://copilot.com/' }).decision,
    'app-download-landing');
  assert.equal(signInRedirectDecision(copilot, { state: 'in' },
    { composer: true, account: true,
      url: 'https://copilot.com/' }).decision, 'composer-present',
    'přihlášený chat s composerem se nepřesměrovává');
  assert.equal(signInRedirectDecision(copilot, out,
    { url: 'https://login.microsoftonline.com/common/oauth2' })
    .decision, 'already-login');
  assert.equal(signInRedirectUrl(copilot, { state: 'in' },
    { composer: true, url: 'https://copilot.com/' }), null);
  assert.equal(signInRedirectUrl(copilot, out,
    { composer: true, url: 'https://copilot.com/' }), null,
    'guest chat s composerem se na login nenutí');
  assert.equal(signInRedirectUrl(copilot, out,
    { url: 'https://copilot.com/login?ru=%2Fchats' }), null,
    'z login stránky se znovu nepřesměrovává');
  // Návrat z OAuth na landingv2 se nepamatuje a přesměruje se;
  // panel v obchodě (serverový redirect) se vrací na login
  // bez ohledu na auth stav.
  assert.equal(isMarketingUrl(copilot,
    'https://copilot.com/landingv2'), true);
  assert.equal(isMarketingUrl(copilot,
    'https://copilot.com/chats'), false);
  assert.equal(signInRedirectDecision(copilot, { state: 'in' },
    { url: 'https://play.google.com/store/apps/details?id=x' })
    .decision, 'app-store');
  assert.equal(signInRedirectUrl(copilot, { state: 'unknown' },
    { url: 'https://apps.apple.com/app/id1' }),
    'https://copilot.com/login?ru=%2Fchats');
  // Log 2026-12-22 22:20: Microsoft po OAuth poslal panel na
  // office-appstore-direct, auth unknown/no-signal – i tak se
  // musí vrátit na přihlašovací vstup, ne zůstat v shopu.
  assert.equal(isMarketingUrl(copilot,
    'https://www.microsoft.com/cs-CZ/microsoft-365/office-appstore-direct?ocid=m365_app_qrcode'),
    true);
  assert.equal(signInRedirectDecision(copilot,
    { state: 'unknown', reason: 'no-signal' },
    { url: 'https://www.microsoft.com/cs-CZ/microsoft-365/office-appstore-direct' })
    .decision, 'marketing-url');
  assert.equal(signInRedirectUrl(copilot, out,
    { url: 'https://copilot.com/chats/abc' }), null);
  assert.equal(signInRedirectUrl({ id: 'claude' }, out,
    { url: 'https://claude.ai/' }), null,
    'služba bez signInUrl se nepřesměrovává');

  // UI pravidlo: skrýt jen při jistém přihlášení.
  assert.equal(linkButtonHidden('in'), true);
  assert.equal(linkButtonHidden('out'), false);
  assert.equal(linkButtonHidden('unknown'), false);

  // Zapojení: auth.js před renderer.js, sync do mobilu, renderer
  // klasifikuje a skrývá tlačítko, přechody loguje.
  const indexHtml = read('renderer', 'index.html');
  assert.ok(indexHtml.indexOf('auth.js') < indexHtml.indexOf('renderer.js'));
  assert.match(read('mobile', 'scripts', 'sync-www.mjs'),
    /collectEntries/);
  const renderer = read('renderer', 'renderer.js');
  assert.match(renderer, /PolyMindAuth[.]classifyAuth/);
  assert.match(renderer, /linkButtonHidden/);
  assert.match(renderer, /diag[(]'auth-state'/);
  // Copilot: nová doména, přímý login vstup a přesměrování
  // z landing stránky (jinak na mobilu jen „Download the app“).
  assert.match(renderer,
    /home: 'https:\/\/copilot\.com\/chats'/);
  assert.match(renderer,
    /signInUrl: 'https:\/\/copilot\.com\/login\?ru=%2Fchats'/);
  assert.match(renderer, /m365\.cloud\.microsoft/);
  assert.match(renderer, /redirect-loop/);
  assert.match(renderer, /signInRedirectDecision/);
  assert.match(renderer, /signin-redirect-decision/);
  assert.match(renderer, /restored-marketing-url/);
  assert.match(renderer, /signInRedirectHosts/);
  // Obchod s aplikacemi se v panelu neotevře nikde: renderer
  // (link.js), desktop (nav.js + will-navigate), Android, iOS.
  const linkSandbox = { window: {}, module: { exports: {} }, URL };
  vm.runInNewContext(read('renderer', 'link.js'), linkSandbox);
  const { isAppStoreUrl } = linkSandbox.module.exports;
  assert.equal(isAppStoreUrl(
    'https://play.google.com/store/apps/details?id=com.microsoft.copilot'),
    true);
  assert.equal(isAppStoreUrl('https://apps.apple.com/app/id1'), true);
  assert.equal(isAppStoreUrl('market://details?id=x'), true);
  assert.equal(isAppStoreUrl(
    'intent://scan/#Intent;scheme=market;end'), true);
  assert.equal(isAppStoreUrl('https://copilot.com/'), false);
  assert.match(read('nav.js'), /isAppStoreUrl/);
  assert.match(read('main.js'), /will-navigate/);
  // Serverový redirect na obchod: desktop will-redirect,
  // Android onPageStarted, iOS navigationResponse – všechny
  // vrací panel na přihlašovací vstup, ne jen blokují klik.
  assert.match(read('main.js'), /will-redirect/);
  assert.match(read('main.js'), /panel-store-blocked/);
  const androidPlugin = read('mobile', 'native', 'android',
    'PolyMindWebViewsPlugin.java');
  assert.match(androidPlugin, /panel-store-blocked/);
  assert.match(androidPlugin, /recoverFromStore/);
  assert.match(androidPlugin, /page-started/);
  assert.match(androidPlugin, /signInUrls/);
  assert.match(androidPlugin, /forceDesktopIds/);
  assert.match(androidPlugin, /maxTouchPoints/);
  assert.match(androidPlugin, /"intercept"/);
  assert.match(renderer, /forceDesktopSite: true/);
  const iosPlugin = read('mobile', 'native', 'ios',
    'PolyMindWebViewsPlugin.swift');
  assert.match(iosPlugin, /panel-store-blocked/);
  assert.match(iosPlugin, /recoverFromStore/);
  assert.match(iosPlugin, /navigationResponse/);
  assert.match(iosPlugin, /forceDesktopIds/);
  assert.match(iosPlugin, /maxTouchPoints/);
  assert.match(read('renderer', 'mobile.js'), /signInUrl: svc\.signInUrl/);
  assert.match(renderer, /diag[(]'signin-redirect'/);
  assert.match(renderer, /downloadApp/);
  assert.ok(read('renderer', 'styles.css')
    .includes('.pane-head button[hidden]'));
});

test('in-app aktualizace Android: oprávnění, ověření APK, instalátor', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (...parts) => readFileSync(join(root, ...parts), 'utf8');
  const plugin = read('mobile', 'native', 'android',
    'PolyMindWebViewsPlugin.java');
  const prepare = read('mobile', 'scripts', 'prepare-native.mjs');
  const mobile = read('renderer', 'mobile.js');
  const renderer = read('renderer', 'renderer.js');

  // Manifest oprávnění + runtime kontrola + nastavení neznámých
  // aplikací; po návratu z nastavení instalátor pokračuje sám.
  assert.match(prepare, /REQUEST_INSTALL_PACKAGES/);
  assert.match(plugin, /canRequestPackageInstalls/);
  assert.match(plugin, /ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
  assert.match(plugin, /handleOnResume/);
  assert.match(plugin, /pendingInstallApk/);
  assert.match(plugin, /"needs-permission"/);
  assert.match(plugin, /"installer-opened"/);

  // Instalátor: FileProvider content URI, MIME a flagy.
  assert.match(plugin, /FileProvider\.getUriForFile/);
  assert.match(plugin, /application\/vnd\.android\.package-archive/);
  assert.match(plugin, /FLAG_GRANT_READ_URI_PERMISSION/);
  assert.match(plugin, /FLAG_ACTIVITY_NEW_TASK/);

  // Stažený balíček se ověří před instalací a chyby se logují
  // i ukazují (fáze error), nic se tiše nespolkne.
  assert.match(plugin, /getResponseCode/);
  assert.match(plugin, /incomplete download/);
  assert.match(plugin, /getPackageArchiveInfo/);
  assert.match(plugin, /update-install/);
  assert.match(mobile, /assetSize/);
  // Stažení přes GitHub API asset (přímá URL vracela HTML)
  // a velikost jako text (getLong číslo z JS ztrácel).
  assert.match(mobile, /assetApiUrl/);
  assert.match(mobile, /size: String\(pendingUpdate\.assetSize/);
  assert.match(plugin, /application\/octet-stream/);
  assert.match(plugin, /api\.github\.com/);
  assert.match(mobile, /installDownloadedUpdate/);
  assert.match(mobile, /'update-install'/);

  // UI fáze: oprávnění i otevřený instalátor mají vlastní text
  // a akční tlačítko, chyba jde zopakovat.
  assert.match(renderer, /'needs-permission': 'updateNeedsPermission'/);
  assert.match(renderer, /'installer-opened': 'updateInstallerOpened'/);
  assert.match(renderer, /openInstallSettings/);
  assert.match(renderer, /installDownloaded/);

  // iOS parita metod pluginu.
  const ios = read('mobile', 'native', 'ios',
    'PolyMindWebViewsPlugin.swift');
  assert.match(ios, /name: "installDownloadedUpdate"/);
});

test('diagnostický log na mobilu: prohlížeč, sdílení, export', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (...parts) => readFileSync(join(root, ...parts), 'utf8');
  const plugin = read('mobile', 'native', 'android',
    'PolyMindWebViewsPlugin.java');
  const ios = read('mobile', 'native', 'ios',
    'PolyMindWebViewsPlugin.swift');
  const prepare = read('mobile', 'scripts', 'prepare-native.mjs');
  const mobile = read('renderer', 'mobile.js');
  const renderer = read('renderer', 'renderer.js');
  const indexHtml = read('renderer', 'index.html');

  // Příčina původní chyby: log ve filesDir, FileProvider bez
  // files-path. Sdílí se cache kopie a prepare files-path přidává.
  assert.match(prepare, /files-path/);
  assert.match(plugin, /getCacheDir\(\),\s*"polymind\.log"/);
  assert.match(plugin, /public void readLog/);
  assert.match(plugin, /public void exportLog/);
  assert.match(plugin, /MediaStore\.Downloads/);
  assert.match(plugin, /DIRECTORY_DOWNLOADS/);

  // iOS parita metod vč. pluginMethods.
  for (const method of ['readLog', 'shareLog', 'exportLog']) {
    assert.match(ios, new RegExp(`name: "${method}"`));
    assert.match(ios, new RegExp(`func ${method}`));
  }
  assert.match(ios, /viaShare/);

  // Bridge chyby propaguje, UI je ukazuje a loguje.
  assert.match(mobile, /readLog: \(\) => withTimeout\(plugin\.readLog/);
  assert.doesNotMatch(mobile, /shareLog\(\)\.catch\(\(\) => \{\}\)/);
  assert.match(renderer, /openLogViewer/);
  assert.match(renderer, /exportLogDownloads/);
  assert.match(renderer, /logActionFailed/);
  assert.match(renderer, /diag\('log-action'/);

  // Prohlížeč logu v HTML: hledání, kopírování, sdílení, varování
  // o úryvcích promptů před sdílením.
  for (const id of ['log-backdrop', 'log-search', 'log-content',
    'log-copy', 'log-share', 'log-status']) {
    assert.ok(indexHtml.includes(`id="${id}"`), id);
  }
  assert.match(indexHtml, /logShareHint/);
  // Mobilní overlay/back: prohlížeč schová nativní panely a Zpět
  // ho zavře.
  assert.match(mobile, /log-backdrop/);
});

test('reset panelu: zničit a vytvořit znovu od domovské stránky', async () => {
  // Martin 2026-12-24: černý zaseknutý ChatGPT na 1.5.15, šipky
  // ani domů nereagují. Reset musí nativní panel skutečně
  // zničit a vytvořit nový, ne jen reloadnout zaseknutou stránku.
  const { window, calls, listeners } = makeWorld();
  const view = window.PolyMindMobile.createView(
    { id: 'chatgpt', name: 'ChatGPT' }, 'https://chatgpt.com/c/stuck');
  await view.executeJavaScript('1');
  listeners.navigation({
    id: 'chatgpt', type: 'navigate',
    url: 'https://chatgpt.com/c/stuck',
    canGoBack: true, canGoForward: true,
  });
  assert.equal(view.canGoBack(), true);
  calls.length = 0;

  await view.resetPanel('https://chatgpt.com/');
  const methods = calls.map(([name]) => name);
  assert.ok(methods.includes('destroy'), 'nativní destroy se volá');
  assert.ok(methods.indexOf('destroy') < methods.indexOf('create'),
    'destroy předchází novému create');
  const createCall = calls.find(([name]) => name === 'create');
  assert.equal(createCall[1].id, 'chatgpt');
  assert.equal(createCall[1].url, 'https://chatgpt.com/',
    'nový panel startuje na domovské stránce, ne zaseknuté URL');
  assert.equal(view.getURL(), 'https://chatgpt.com/');
  assert.equal(view.canGoBack(), false);
  assert.equal(view.canGoForward(), false);
  assert.equal(view.isCreated(), true);

  // Zapojení ve všech vrstvách: tlačítko v hlavičce každého
  // panelu (AI i dev), resetPane v rendereru, destroy v obou
  // nativních pluginech a text ve všech jazycích.
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (...parts) => readFileSync(join(root, ...parts), 'utf8');
  const renderer = read('renderer', 'renderer.js');
  assert.match(renderer, /data-act="reset"/);
  assert.match(renderer, /function resetPane/);
  assert.match(renderer, /diag\('panel-reset'/);
  assert.match(read('renderer', 'mobile.js'), /el\.resetPanel/);
  const java = read('mobile', 'native', 'android',
    'PolyMindWebViewsPlugin.java');
  assert.match(java, /public void destroy\(PluginCall call\)/);
  assert.match(java, /panel-destroy/);
  // Chybějící panel se přizná, domů/reload tiše nic nedělá.
  assert.match(java, /panel-missing/);
  const swift = read('mobile', 'native', 'ios',
    'PolyMindWebViewsPlugin.swift');
  assert.match(swift, /name: "destroy"/);
  assert.match(swift, /func destroy/);
  const i18n = read('renderer', 'i18n.js');
  assert.equal(i18n.match(/resetPanel:/g).length, 16,
    'resetPanel ve všech 16 jazycích');
});

test('probe watchdog: načtená stránka se znovu nenačítá, prázdná ano', () => {
  const { window } = makeWorld();
  const { parseProbeResult, isBlankProbe } = window.PolyMindMobile._probe;
  // Nativní eval vrací JSON řetězec a probe skript sám vrací JSON
  // řetězec: result.value je dvakrát kódovaný. Dřív se parsovalo
  // jen jednou, probe byl řetězec a zdravý panel (Muse, text
  // 19350, ready interactive) se reloadoval — 73× v živém logu.
  const healthy = JSON.stringify(JSON.stringify({
    href: 'https://muse.ai/thread/x', title: 'Muse',
    ready: 'interactive', text: 19350, composer: true, w: 423, h: 759,
  }));
  const probe = parseProbeResult(healthy);
  assert.equal(probe.href, 'https://muse.ai/thread/x');
  assert.equal(probe.text, 19350);
  assert.equal(isBlankProbe(probe), false,
    'načtená stránka s textem a composerem není prázdná');
  // Jednou kódovaný i objektový tvar taky projde.
  assert.equal(isBlankProbe(parseProbeResult(JSON.stringify({
    href: 'https://claude.ai/', ready: 'complete', text: 500,
    composer: true,
  }))), false);
  // Skutečně prázdná stránka: reload jednou ano.
  assert.equal(isBlankProbe(parseProbeResult(JSON.stringify(
    JSON.stringify({
      href: 'https://claude.ai/', ready: 'complete', text: 0,
      composer: false,
    })))), true);
  assert.equal(isBlankProbe({ href: 'about:blank', ready: 'complete',
    text: 0, composer: false }), true);
  assert.equal(isBlankProbe({}), true);
  // Stránka jen s composerem (nový chat bez textu) není prázdná.
  assert.equal(isBlankProbe({ href: 'https://chatgpt.com/',
    ready: 'complete', text: 0, composer: true }), false);
  // Ještě se načítající stránka bez textu se nereloaduje.
  assert.equal(isBlankProbe({ href: 'https://grok.com/',
    ready: 'loading', text: 0, composer: false }), false);
  // Během probíhající navigace about:blank/prázdno není důvod
  // k reloadu (zrušil by navigaci).
  assert.equal(isBlankProbe({ href: 'about:blank', ready: 'loading',
    text: 0, composer: false }, true), false);
  assert.equal(isBlankProbe({ href: 'https://claude.ai/',
    ready: 'complete', text: 0, composer: false }, true), false);
  // Poškozený výsledek = prázdný probe, ne pád.
  assert.equal(Object.keys(parseProbeResult('není json')).length, 0);
});

test('diagnostický souhrn: overlay schová panely, Zpět ho zavře první', async () => {
  // Regrese auditu: summary-backdrop nebyl v overlayOpen ani
  // v back handleru, takže souhrn zůstal uvězněný pod nativním
  // panelem a Zpět místo něj zavíralo nastavení/panel.
  const { window, calls, listeners, elements } = makeWorld();
  const view = window.PolyMindMobile.createView(
    { id: 'claude', name: 'Claude' }, 'https://claude.ai/');
  await view.executeJavaScript('1');
  window.PolyMindMobile.syncBounds();
  assert.equal(window.PolyMindMobile._overlayOpen(), false);

  // Souhrn otevřený nad nastavením (otevírá se z něj).
  elements['settings-backdrop'].hidden = false;
  elements['summary-backdrop'].hidden = false;
  assert.equal(window.PolyMindMobile._overlayOpen(), true);
  calls.length = 0;
  window.PolyMindMobile.syncBounds();
  const bounds = calls.filter(([name]) => name === 'setBounds')
    .map(([, args]) => args);
  assert.ok(bounds.length > 0);
  for (const args of bounds) {
    assert.equal(args.visible, false, 'panel pod souhrnem skrytý');
  }

  // Zpět zavře nejdřív souhrn, nastavení zůstává.
  listeners.backButton();
  assert.equal(elements['summary-close'].clickCount, 1);
  assert.equal(elements['settings-close'].clickCount || 0, 0);
  elements['summary-backdrop'].hidden = true;
  listeners.backButton();
  assert.equal(elements['settings-close'].clickCount, 1);

  // Všechny backdropy z index.html musí být v OVERLAY_IDS.
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const indexHtml = readFileSync(join(root, 'renderer', 'index.html'),
    'utf8');
  const mobile = readFileSync(join(root, 'renderer', 'mobile.js'), 'utf8');
  for (const match of indexHtml.matchAll(/id="([a-z-]+-backdrop)"/g)) {
    assert.ok(mobile.includes(`'${match[1]}'`),
      `${match[1]} musí být overlay pro mobilní panely`);
  }
});

test('pozadí pod HTML, dokud aktivní panel není vytvořený', async () => {
  const { window, calls } = makeWorld();
  const grok = window.PolyMindMobile.createView(
    { id: 'grok', name: 'Grok' }, 'https://grok.com/');
  const claude = window.PolyMindMobile.createView(
    { id: 'claude', name: 'Claude' }, 'https://claude.ai/');
  await grok.executeJavaScript('1'); // grok vytvořený, claude líný
  // Přepnutí na nevytvořený claude: grok nesmí zakrýt jeho
  // placeholder/chybovou hlášku ani brát kliky.
  grok.rect = { x: 0, y: 0, width: 0, height: 0 };
  grok.offsetParent = null;
  claude.rect = { x: 0, y: 100, width: 390, height: 600 };
  claude.offsetParent = {};
  calls.length = 0;
  window.PolyMindMobile.syncBounds();
  const grokBounds = calls.filter(([name, args]) =>
    name === 'setBounds' && args.id === 'grok').at(-1);
  assert.ok(grokBounds, 'grok dostane setBounds');
  assert.equal(grokBounds[1].behindUi, true,
    'pozadí jde pod HTML UI, dokud aktivní panel nevznikne');
  assert.equal(grokBounds[1].front, false);
});

test('reset během create doběhne s novou URL', async () => {
  // Create trvá 60 ms; reset přijde uprostřed. Destroy nesmí
  // minout a nový panel musí startovat na domovské URL.
  let createCount = 0;
  const { window, calls } = makeWorld({
    onMethod: async (method) => {
      if (method === 'create') {
        createCount++;
        if (createCount === 1) {
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
        return {};
      }
      return undefined;
    },
  });
  const view = window.PolyMindMobile.createView(
    { id: 'chatgpt', name: 'ChatGPT' }, 'https://chatgpt.com/c/stuck');
  const sending = view.executeJavaScript('1').catch(() => null);
  const resetting = view.resetPanel('https://chatgpt.com/');
  await resetting;
  await sending;
  const methods = calls.map(([name]) => name);
  const creates = calls.filter(([name]) => name === 'create');
  assert.equal(creates.length, 2, 'create před resetem i po něm');
  assert.equal(creates[1][1].url, 'https://chatgpt.com/',
    'druhý create startuje na domovské URL');
  assert.ok(methods.indexOf('destroy') > methods.indexOf('create'),
    'destroy až po doběhnutí prvního create');
  assert.ok(methods.lastIndexOf('create') > methods.indexOf('destroy'),
    'nový create až po destroy');
  assert.equal(view.getURL(), 'https://chatgpt.com/');
  assert.equal(view.isCreated(), true);
});

test('sync-www: seznam se odvozuje z index.html', async () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const { collectEntries } = await import('./sync-www.mjs');
  const indexHtml = readFileSync(join(root, 'renderer', 'index.html'),
    'utf8');
  const entries = collectEntries(indexHtml);
  // Každý skript z indexu (kromě generovaného version.js) je
  // v seznamu a soubor v rendereru existuje.
  for (const match of indexHtml.matchAll(/<script[^>]+src="([^"]+)"/g)) {
    if (match[1] === 'version.js') {
      assert.ok(!entries.includes('version.js'),
        'version.js se generuje, nekopíruje');
    } else {
      assert.ok(entries.includes(match[1]),
        `${match[1]} musí být v sync-www seznamu`);
    }
  }
  assert.ok(entries.includes('styles.css'));
  assert.ok(!entries.includes('tooltip.js'),
    'desktopový tooltip se nekopíruje');
  // Nový skript v indexu se do seznamu dostane sám.
  assert.ok(collectEntries(
    '<script src="novy.js"></script>').includes('novy.js'));
});

test('přepínač desktopového webu nereloaduje rušný panel', async () => {
  let busy = true;
  const { window, calls, elements } = makeWorld({
    onMethod: async (method, options) => {
      if (method === 'eval' && options.script.includes('draft')) {
        return { value: JSON.stringify(JSON.stringify(
          { draft: busy, generating: false })) };
      }
      return undefined;
    },
  });
  const view = window.PolyMindMobile.createView(
    { id: 'claude', name: 'Claude' }, 'https://claude.ai/');
  await view.executeJavaScript('1');
  // Přepnout na mobilní web: panel má rozepsaný text, reload
  // se musí odložit.
  const group = elements.generalPanel.children.at(-1);
  const box = group.querySelector('#mobile-desktop-site');
  box.checked = false;
  calls.length = 0;
  for (const handler of box.listeners.change || []) handler();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(calls.filter(([name]) => name === 'setUserAgent').length,
    0, 'rušný panel se nereloaduje');
  // Až bude klidný, odložené přepnutí se použije jen pro něj.
  busy = false;
  await window.PolyMindMobile._checkPendingUserAgent(
    { svc: { id: 'claude' }, created: true, pendingUserAgent: true,
      appliedDesktopSite: true });
  const uaCalls = calls.filter(([name]) => name === 'setUserAgent');
  assert.equal(uaCalls.length, 1);
  assert.equal(uaCalls[0][1].ids.length, 1);
  assert.equal(uaCalls[0][1].ids[0], 'claude');
});

test('mobilní audit: nativní pojistky Android+iOS', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (...parts) => readFileSync(join(root, ...parts), 'utf8');
  const java = read('mobile', 'native', 'android',
    'PolyMindWebViewsPlugin.java');
  const swift = read('mobile', 'native', 'ios',
    'PolyMindWebViewsPlugin.swift');
  const prepare = read('mobile', 'scripts', 'prepare-native.mjs');
  const mobile = read('renderer', 'mobile.js');

  // Kamera/mikrofon jen známé originy, Android jen s oprávněním.
  assert.match(java, /isMediaOriginAllowed/);
  assert.match(java, /media-permission-denied/);
  assert.match(java, /grantAllowedMedia/);
  assert.match(swift, /isMediaOriginAllowed/);
  assert.match(swift, /decisionHandler\(\.deny\)/);

  // Logování URL jen scheme+host, nikdy celá URL s tokenem.
  assert.match(java, /safeUrl\(url\)/);
  assert.doesNotMatch(java, /nativeLog\([^)]*\+ url\)/);
  assert.doesNotMatch(java, /nativeLog\([^)]*\+ target/);
  assert.match(swift, /safeUrl\(url\)/);
  assert.doesNotMatch(swift, /url\.absoluteString\) via/);

  // Popup: zavírací tlačítko, zásobník, Zpět popup první.
  assert.match(java, /panel-popup-close/);
  assert.match(java, /closePopup\(instance\.frontId, popup, "back"\)/);
  assert.match(java, /computeIfAbsent\(id, k -> new ArrayList<>\(\)\)/);
  assert.match(swift, /makePopup/);
  assert.match(swift, /target=_blank|targetFrame == nil/);

  // ERR_ABORTED a iOS chybová stránka.
  assert.match(java, /ERR_ABORTED/);
  assert.match(swift, /showErrorPage/);
  assert.match(swift, /WKDownloadDelegate/);

  // Externí schémata/stahování.
  assert.match(java, /external-scheme-blocked/);
  assert.match(java, /download-blocked/);
  assert.match(java, /hasGesture/);
  assert.match(swift, /external-scheme-blocked/);

  // Update: redirect hosty, validate před instalátorem, TTL.
  assert.match(java, /update redirect to untrusted host/);
  assert.match(java, /PENDING_INSTALL_TTL_MS/);
  assert.match(java, /restorePendingInstall/);

  // Log integrita a destroy evalů.
  assert.match(java, /logExecutor/);
  assert.match(java, /rotateLogIfNeeded/);
  assert.match(java, /rejectPendingEvals/);
  assert.match(swift, /logQueue/);
  assert.match(swift, /rejectPendingEvals/);

  // Identita: žádný cizí model, document-start se nehromadí.
  assert.doesNotMatch(java, /Pixel 8/);
  assert.match(java, /modelFromUserAgent/);
  assert.match(java, /documentStartScripts/);
  assert.match(swift, /applyTouchIdentity/);
  assert.doesNotMatch(mobile, /Pixel 8/);

  // prepare-native: idempotence, backup, splash, ikony.
  assert.match(prepare, /seenPermissions/);
  assert.match(prepare, /android\.hardware\.camera/);
  assert.match(prepare, /fullBackupContent/);
  assert.match(prepare, /app_webview/);
  assert.match(prepare, /windowSplashScreenBackground/);
  assert.match(prepare, /compositeIcon\(1024/);
  assert.match(prepare, /ic_launcher_background">#0B0E17|#0B0E17/);

  // engines + dedupe magic linku + chyby listenerů.
  const pkg = JSON.parse(read('mobile', 'package.json'));
  assert.equal(pkg.engines.node, '>=24');
  assert.match(mobile, /open-link-duplicate-ignored/);
  assert.match(java, /open-link-duplicate-ignored/);
  assert.match(mobile, /listener-registration-failed/);
});
