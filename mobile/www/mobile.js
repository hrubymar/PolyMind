// Mobilní vrstva PolyMindu (Android/iOS přes Capacitor).
//
// Na desktopu (Electron) tenhle soubor nic nedělá. V mobilní aplikaci
// vystaví window.PolyMindMobile, přes které renderer vytváří panely:
// každý panel je nativní WebView (Android WebView / iOS WKWebView)
// ovládané pluginem PolyMindWebViews, ale pro renderer se tváří jako
// Electron <webview> (executeJavaScript, loadURL, getURL, události
// did-navigate / did-finish-load / did-fail-load, sendInputEvent).
// Díky tomu composer, štafeta, arbitr i Pokračuj běží beze změny.
//
// Nativní WebView leží nad HTML UI, proto se jeho poloha průběžně
// synchronizuje s obdélníkem zástupného prvku v panelu a při otevřeném
// overlayi (composer, nastavení, výsledky arbitra, menu Pokračuj) se
// všechny nativní panely schovají. Panely na pozadí zůstávají živé ve
// stejné velikosti pod aktivním panelem, takže generování i čtení
// odpovědí funguje i pro AI, která zrovna není vidět. Panely se
// vytvářejí líně až při prvním zobrazení nebo odeslání.
(() => {
  const bakedVersion = window.PolyMindVersion || '';
  const cap = window.Capacitor;
  // Nativní prostředí poznáme i bez window.Capacitor: Android WebView
  // má window.androidBridge, iOS window.webkit.messageHandlers.bridge.
  // Kdyby injektovaný bridge skript selhal, aplikace se nesmí tiše
  // tvářit jako desktop (bílé <webview> panely, verze „…“), ale musí
  // chybu ukázat přímo v panelu.
  const bridgePlatform = window.androidBridge ? 'android'
    : (window.webkit?.messageHandlers?.bridge ? 'ios' : null);
  let capPlatform = null;
  try {
    if (cap && typeof cap.getPlatform === 'function') {
      capPlatform = cap.getPlatform();
    } else if (cap && typeof cap.isNativePlatform === 'function' &&
        cap.isNativePlatform()) {
      capPlatform = 'android';
    }
  } catch { /* poškozený bridge; rozhodne bridgePlatform */ }
  const platform = bridgePlatform ||
    (['android', 'ios'].includes(capPlatform) ? capPlatform : null);
  if (!platform) return; // desktop (Electron)
  document.body.classList.add('mobile');

  // POZOR: window.Capacitor.registerPlugin() definuje až JS bundle
  // @capacitor/core, který tahle aplikace nenačítá (žádný bundler).
  // Injektovaný nativní bridge (native-bridge.js) nabízí jen legacy
  // API: Capacitor.Plugins.<jméno>.<metoda>(options),
  // Capacitor.nativePromise(jméno, metoda, options) a
  // Capacitor.addListener(jméno, událost, handler). Volání
  // registerPlugin tu dřív házelo TypeError, celá mobilní vrstva
  // spadla a renderer běžel jako desktop – proto bílé panely
  // a chybějící verze na Androidu i iOS od 1.4.0.
  function makePlugin(name) {
    if (cap && typeof cap.registerPlugin === 'function') {
      try { return cap.registerPlugin(name); } catch { /* legacy níže */ }
    }
    const legacy = cap?.Plugins?.[name];
    const unavailable = (what) => new Error(
      `Capacitor bridge/plugin ${name}.${what} není k dispozici ` +
      `(window.Capacitor ${cap ? 'existuje, ale bez plugin API' : 'chybí úplně'}, ` +
      `platforma ${platform})`);
    return new Proxy({}, {
      get: (_target, prop) => {
        if (typeof prop !== 'string') return undefined;
        if (prop === 'addListener') {
          return (eventName, handler) => {
            try {
              if (legacy && typeof legacy.addListener === 'function') {
                // Legacy addListener vrací {remove}, ne Promise.
                return Promise.resolve(legacy.addListener(eventName, handler));
              }
              if (cap && typeof cap.addListener === 'function') {
                return Promise.resolve(cap.addListener(name, eventName, handler));
              }
            } catch (err) { return Promise.reject(err); }
            return Promise.reject(unavailable(`addListener(${eventName})`));
          };
        }
        return (options) => {
          try {
            if (cap && typeof cap.nativePromise === 'function') {
              return cap.nativePromise(name, prop, options || {});
            }
            if (legacy && typeof legacy[prop] === 'function') {
              return Promise.resolve(legacy[prop](options || {}));
            }
          } catch (err) { return Promise.reject(err); }
          return Promise.reject(unavailable(prop));
        };
      },
    });
  }
  const plugin = makePlugin('PolyMindWebViews');

  // Registrace listenerů se nesmí tiše spolknout: když selže
  // (chybějící bridge/plugin), navigace/Zpět/odkaz by prostě
  // nefungovaly a v logu by nebylo proč. Chyba jde do logu
  // i do window.PolyMindMobileListenerErrors pro diagnostiku.
  window.PolyMindMobileListenerErrors = [];
  function addListenerLogged(eventName, handler) {
    plugin.addListener(eventName, handler).catch((err) => {
      const message = String(err?.message || err);
      window.PolyMindMobileListenerErrors.push({ eventName, message });
      try { console.error(`PolyMind listener ${eventName}:`, err); } catch {}
      plugin.log({
        event: 'listener-registration-failed',
        data: JSON.stringify({ eventName, error: message }),
        level: 'error',
      }).catch(() => {});
    });
  }

  // Samodiagnostika: když bridge/plugin neodpovídá, chyba je vidět
  // v panelu i v logu, ne jako bílá plocha a „Verze …“.
  const pluginHeaderKnown = Array.isArray(cap?.PluginHeaders)
    ? cap.PluginHeaders.some((h) => h && h.name === 'PolyMindWebViews')
    : null;
  const bridgeUsable = !!(cap &&
    (typeof cap.nativePromise === 'function' ||
     typeof cap.registerPlugin === 'function' ||
     cap.Plugins?.PolyMindWebViews));
  const bridgeError = !bridgeUsable
    ? `Capacitor bridge se nenačetl (platforma ${platform}, ` +
      `window.Capacitor ${cap ? 'existuje bez plugin API' : 'chybí úplně'}). ` +
      'Panely nelze vytvořit. Pošli prosím screenshot a log ' +
      'z Nastavení → Obecné → Diagnostika.'
    : (pluginHeaderKnown === false
      ? 'Nativní plugin PolyMindWebViews není v aplikaci registrovaný ' +
        '(chybí v Capacitor.PluginHeaders). Panely nelze vytvořit. ' +
        'Pošli prosím screenshot a log z Nastavení → Obecné → Diagnostika.'
      : null);
  window.PolyMindMobileError = bridgeError;
  plugin.log({
    event: 'app-start',
    data: JSON.stringify({ version: bakedVersion, platform }),
    level: 'info',
  }).catch(() => {});
  plugin.log({
    event: 'mobile-bridge',
    data: JSON.stringify({
      platform,
      version: bakedVersion,
      hasCapacitor: !!cap,
      hasRegisterPlugin: typeof cap?.registerPlugin === 'function',
      hasNativePromise: typeof cap?.nativePromise === 'function',
      hasLegacyPlugin: !!cap?.Plugins?.PolyMindWebViews,
      pluginHeaderKnown,
      bridgeError,
    }),
    level: bridgeError ? 'error' : 'info',
  }).catch(() => {});

  // Plugin volání nesmí viset navždy: po timeoutu viditelná chyba.
  const withTimeout = (promise, ms, label) => Promise.race([
    promise,
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error(
        `${label}: nativní plugin neodpověděl do ${Math.round(ms / 1000)} s`)), ms);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }),
  ]);

  // Celá plocha: systémové lišty (stavová i navigační tlačítka)
  // schovat; gesto/swipe od okraje je dočasně ukáže. Po návratu
  // do aplikace nebo zavření klávesnice je schovat znovu.
  const systemBars = makePlugin('SystemBars');
  const hideSystemBars = () => {
    try { systemBars.hide().catch(() => {}); } catch { /* starší build */ }
  };
  hideSystemBars();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) hideSystemBars();
  });
  window.addEventListener('focus', hideSystemBars);

  // Desktopový web je výchozí: stránky pak vypadají jako na počítači
  // a automatizace (hledání vstupu, nový chat) používá stejné prvky
  // jako desktopová verze. V nastavení jde přepnout na mobilní web.
  //
  // User-Agent nesmí nést otisk vloženého WebView: Google přihlášení
  // (disallowed_useragent, „Tento prohlížeč nebo aplikace zřejmě nemá
  // dostatečné zabezpečení“) blokuje podle tokenů „; wv“ a
  // „Version/4.0“ v UA, podle client-hints značky „Android WebView“
  // a hlavičky X-Requested-With. Samotný čistý UA proto nestačí –
  // nativní strana přepisuje i client hints metadata a hlavičky
  // (viz PolyMindWebViewsPlugin). Verze Chromu/Safari se bere ze
  // skutečného enginu (navigator.userAgent hlavního WebView), aby
  // UA, client hints a možnosti enginu navzájem seděly; pevná stará
  // verze (dřív Chrome/131) je sama o sobě podezřelá.
  const engineUA = String(navigator.userAgent || '');
  const chromeVersion = (engineUA.match(/Chrome\/([\d.]+)/) || [])[1] ||
    '131.0.0.0';
  const iosVersion = (engineUA.match(/CPU iPhone OS ([\d_]+)/) || [])[1] ||
    '18_0';
  const iosVersionDotted = iosVersion.replace(/_/g, '.');
  // Mobilní Android UA = výchozí UA enginu bez WebView otisku
  // („; wv“, „Version/4.0“); model a verze Androidu zůstávají
  // skutečné, jako v Chrome pro Android.
  const androidMobileUA = /Android/.test(engineUA)
    ? engineUA.replace(/;\s*wv(?=[;)])/, '')
        .replace(/\sVersion\/[\d.]+(?=\sChrome\/)/, '')
    : 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 ' +
      `(KHTML, like Gecko) Chrome/${chromeVersion} Mobile Safari/537.36`;
  const DESKTOP_UA = platform === 'ios'
    // WKWebView je WebKit: desktopová podoba je Safari na Macu, ne
    // Chrome na Linuxu (nesedící engine Google pozná). Tokeny
    // Version/ a Safari/ musí být přítomné, jinak WKWebView vypadá
    // jako vložený prohlížeč.
    ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
      'AppleWebKit/605.1.15 (KHTML, like Gecko) ' +
      `Version/${iosVersionDotted} Safari/605.1.15`
    : 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 ' +
      `(KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
  const MOBILE_UA = platform === 'ios'
    ? `Mozilla/5.0 (iPhone; CPU iPhone OS ${iosVersion} like Mac OS X) ` +
      'AppleWebKit/605.1.15 (KHTML, like Gecko) ' +
      `Version/${iosVersionDotted} Mobile/15E148 Safari/604.1`
    : androidMobileUA;
  const desktopSite = () =>
    localStorage.getItem('mobileDesktopSite') !== '0';
  const userAgent = () => (desktopSite() ? DESKTOP_UA : MOBILE_UA);
  // Služba s forceDesktopSite (Copilot) má desktop identitu
  // vždy: Microsoft mobilní zařízení po přihlášení posílá do
  // appstore místo chatu.
  const userAgentFor = (svc) =>
    (svc.forceDesktopSite ? DESKTOP_UA : userAgent());

  const adapters = new Map(); // id -> adapter
  let activeId = null;
  // Panel, který jsme naposledy poslali nativně dopředu. Při změně
  // aktivního panelu front volání vynutíme i tehdy, když se bounds
  // klíč nezměnil (z-order mohl mezitím rozhodit třeba popup
  // vytvořený panelem na pozadí).
  let lastFrontId = null;

  function dispatch(adapter, type, url) {
    const event = new Event(type);
    event.url = url || adapter.currentUrl;
    adapter.el.dispatchEvent(event);
  }

  addListenerLogged('navigation', (data) => {
    // Diagnostika prázdných panelů: typ události a hostitel do logu.
    try {
      const host = data.url ? new URL(data.url).host : '';
      window.desktop?.log('panel-navigation',
        { id: data.id, type: data.type, host });
    } catch { /* log není kritický */ }
    const adapter = adapters.get(data.id);
    if (!adapter) return;
    // Měření doby načtení panelu: od začátku navigace (první
    // navigate, přesměrování čas neresetuje) po finish. Příští
    // log ukáže čísla před/po optimalizacích načítání.
    if (data.type === 'navigate') {
      adapter.navigating = true;
      if (!adapter.loadStartedAt) adapter.loadStartedAt = Date.now();
    } else if (data.type === 'finish') {
      adapter.navigating = false;
      // Odložený přepínač desktopového webu se po dokončení
      // navigace může znovu zkusit (panel už negeneruje).
      if (adapter.pendingUserAgent) checkPendingUserAgent(adapter);
      if (adapter.loadStartedAt) {
        try {
        window.desktop?.log('panel-load-ms', {
          id: data.id,
          ms: Date.now() - adapter.loadStartedAt,
          host: data.url ? new URL(data.url).host : '',
        });
        } catch { /* log není kritický */ }
        adapter.loadStartedAt = 0;
      }
    } else if (data.type === 'fail' || data.type === 'gone') {
      adapter.navigating = false;
      adapter.loadStartedAt = 0;
    }
    if (data.url) adapter.currentUrl = data.url;
    if (typeof data.canGoBack === 'boolean') {
      adapter.canGoBackState = data.canGoBack;
    }
    if (typeof data.canGoForward === 'boolean') {
      adapter.canGoForwardState = data.canGoForward;
    }
    if (data.type === 'finish') dispatch(adapter, 'did-finish-load');
    else if (data.type === 'fail') dispatch(adapter, 'did-fail-load');
    else if (data.type === 'gone') {
      // Renderer procesu stránky spadl; panel se příště vytvoří znovu.
      adapter.created = false;
      adapter.createPromise = null;
      adapter.lastBoundsKey = '';
      clearProbe(adapter);
      dispatch(adapter, 'did-fail-load');
    } else if (data.type === 'in-page') {
      dispatch(adapter, 'did-navigate-in-page');
    } else {
      dispatch(adapter, 'did-navigate');
    }
  });

  function createView(svc, initialUrl) {
    const el = document.createElement('div');
    el.className = 'mobile-webview';
    el.id = `view-${svc.id}`;
    el.tabIndex = -1;
    // Placeholder je vidět, dokud nativní WebView panel nezakryje;
    // při chybě bridge/pluginu v něm zůstane důvod, ne bílá plocha.
    el.textContent = bridgeError ? `${svc.name}\n${bridgeError}` : svc.name;

    const adapter = {
      svc,
      el,
      currentUrl: initialUrl,
      created: false,
      createPromise: null,
      nextCreateRetryAt: 0,
      canGoBackState: false,
      canGoForwardState: false,
      lastBoundsKey: '',
      navigating: false,
      probeTimer: null,
      probeRetried: false,
      resetPromise: null,
      loadedUrl: null,
      appliedDesktopSite: null,
      pendingUserAgent: false,
    };
    adapters.set(svc.id, adapter);

    const ensureCreatedRaw = (force = false) => {
      if (adapter.created) return Promise.resolve();
      if (!adapter.createPromise) {
        if (!force && Date.now() < adapter.nextCreateRetryAt) {
          return Promise.reject(new Error(
            bridgeError || `${svc.name}: vytvoření panelu se nezdařilo`));
        }
        const createUrl = adapter.currentUrl;
        adapter.createPromise = withTimeout(plugin.create({
          id: svc.id,
          url: createUrl,
          userAgent: userAgentFor(svc),
          forceDesktopSite: !!svc.forceDesktopSite,
          // Desktop identita nesmí prozradit dotyk; nativní
          // strana podle toho nastaví maxTouchPoints (Android
          // document-start, iOS user script) i pro popupy.
          desktopSite: !!svc.forceDesktopSite || desktopSite(),
          touchPoints: navigator.maxTouchPoints || 5,
          // Nativní blokace obchodu panel vrátí sem (Copilot).
          signInUrl: svc.signInUrl || '',
        }), 15000, `Vytvoření panelu ${svc.name}`).then(async () => {
          adapter.created = true;
          adapter.loadedUrl = createUrl;
          adapter.appliedDesktopSite =
            !!svc.forceDesktopSite || desktopSite();
          adapter.nextCreateRetryAt = 0;
          adapter.lastBoundsKey = '';
          // URL se během vytváření změnila (loadURL/reset race):
          // panel musí doběhnout na aktuální adresu, ne na tu,
          // se kterou create startoval.
          if (adapter.currentUrl && adapter.currentUrl !== createUrl) {
            adapter.loadedUrl = adapter.currentUrl;
            await plugin.loadUrl({ id: svc.id, url: adapter.currentUrl })
              .catch(() => {});
          }
          syncBounds();
          scheduleProbe(adapter);
        }).catch((err) => {
          adapter.createPromise = null;
          // Bez cooldownu by syncBounds (každých 250 ms) volal
          // create pořád dokola; klik na panel zkusí hned znovu.
          adapter.nextCreateRetryAt = Date.now() + 15000;
          el.textContent = `${svc.name}: ${err.message || err}\n` +
            'Klikni pro opakování. Log: Nastavení → Obecné → Diagnostika.';
          try {
            window.desktop?.log('panel-create-failed',
              { id: svc.id, error: String(err.message || err) }, 'error');
          } catch { /* log není kritický */ }
          throw err;
        });
      }
      return adapter.createPromise;
    };
    // Během resetu se create nesmí rozběhnout souběžně: destroy
    // by mohl doběhnout až po něm a nový panel zničit, nebo
    // naopak create doběhne se starou URL. Volající počkají na
    // reset a teprve pak vytvářejí (s aktuální currentUrl).
    const ensureCreated = (force = false) => {
      if (adapter.resetPromise) {
        return adapter.resetPromise.then(() => ensureCreatedRaw(force));
      }
      return ensureCreatedRaw(force);
    };
    adapter.ensureCreated = ensureCreated;
    el.addEventListener('click', () => {
      if (!adapter.created) ensureCreated(true).catch(() => {});
    });

    el.isCreated = () => adapter.created;
    el.getURL = () => adapter.currentUrl;
    el.loadURL = (url) => {
      adapter.currentUrl = url;
      ensureCreated()
        .then(() => {
          // I stejná URL se načítá znovu: „nová konverzace“ míří
          // často na tutéž adresu jako domů a reload je záměr.
          adapter.loadedUrl = url;
          return plugin.loadUrl({ id: svc.id, url });
        })
        .catch(async () => {
          // Nativní panel mezitím zmizel (renderer proces spadl,
          // adapter o tom ještě neví): domů/odkaz nesmí tiše
          // nic nedělat, panel se vytvoří znovu a URL načte.
          adapter.created = false;
          adapter.createPromise = null;
          try {
            await ensureCreated(true);
          } catch {
            dispatch(adapter, 'did-fail-load', url);
          }
        });
    };
    el.reload = () => {
      if (!adapter.created) { ensureCreated(true).catch(() => {}); return; }
      plugin.reload({ id: svc.id }).catch(() => {
        adapter.created = false;
        adapter.createPromise = null;
        ensureCreated(true).catch(() => {});
      });
    };
    // Reset zaseknutého panelu: nativní WebView se zničí
    // a vytvoří znovu od domovské stránky. Cookies/přihlášení
    // v úložišti aplikace zůstávají, maže se jen panel a jeho
    // historie. Chyba se nepolyká – volající ji zaloguje
    // a v panelu zůstane viditelný důvod z ensureCreated.
    el.resetPanel = (url) => {
      adapter.currentUrl = url;
      // Souběžné resety se řadí za sebe; druhý doběhne s URL
      // toho posledního (currentUrl se mezitím přepsala).
      const run = async () => {
        adapter.canGoBackState = false;
        adapter.canGoForwardState = false;
        adapter.probeRetried = false;
        adapter.navigating = false;
        clearProbe(adapter);
        // Create, který ještě běží, musí doběhnout před
        // destroy – jinak destroy mine a create pak panel
        // vytvoří se starou (zaseknutou) URL.
        if (adapter.createPromise) {
          await adapter.createPromise.catch(() => {});
        }
        try {
          await plugin.destroy({ id: svc.id });
        } catch { /* panel už nativně neexistuje: vytvořit nový */ }
        adapter.created = false;
        adapter.createPromise = null;
        adapter.loadedUrl = null;
        adapter.nextCreateRetryAt = 0;
        adapter.lastBoundsKey = '';
        el.textContent = svc.name;
        await ensureCreatedRaw(true);
        syncBounds();
        dispatch(adapter, 'did-navigate', adapter.currentUrl);
      };
      adapter.resetPromise = (adapter.resetPromise || Promise.resolve())
        .then(run, run);
      // resetPromise nesmí navždy blokovat ensureCreated, když
      // reset selže; po doběhnutí se uvolní (chyba jde volajícímu).
      const mine = adapter.resetPromise;
      mine.catch(() => {}).then(() => {
        if (adapter.resetPromise === mine) adapter.resetPromise = null;
      });
      return mine;
    };
    el.canGoBack = () => adapter.canGoBackState;
    el.canGoForward = () => adapter.canGoForwardState;
    el.goBack = () => plugin.goBack({ id: svc.id }).catch(() => {});
    el.goForward = () => plugin.goForward({ id: svc.id }).catch(() => {});
    el.executeJavaScript = async (script) => {
      await ensureCreated(true);
      const result = await withTimeout(
        plugin.eval({ id: svc.id, script }), 50000,
        `Skript v panelu ${svc.name}`);
      // Nativní strana vrací výsledek jako JSON řetězec; skripty
      // rendereru samy vracejí JSON řetězec, takže po jednom parse
      // dostane renderer přesně to, co by vrátil Electron.
      try { return JSON.parse(result.value); } catch { return result.value; }
    };
    const nativeFocus = el.focus.bind(el);
    el.focus = (options) => {
      nativeFocus(options);
      if (adapter.created) {
        plugin.focus({ id: svc.id }).catch(() => {});
      }
    };
    // Důvěryhodné vstupy Electronu na mobilu nejsou; Enter a klik se
    // emulují událostmi uvnitř stránky. Odesílací logika rendereru
    // výsledek vždy ověří a má další pokusy (klik na tlačítko podle
    // popisku), takže emulace stačí.
    el.sendInputEvent = (input) => {
      if (!adapter.created) return;
      let script = null;
      if (input.type === 'keyDown' && input.keyCode === 'Enter') {
        const ctrl = (input.modifiers || []).includes('control');
        script = `(() => {
          const target = document.activeElement;
          if (!target) return false;
          for (const type of ['keydown', 'keypress', 'keyup']) {
            target.dispatchEvent(new KeyboardEvent(type, {
              key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
              ctrlKey: ${ctrl}, bubbles: true, cancelable: true,
            }));
          }
          return true;
        })()`;
      } else if (input.type === 'mouseDown') {
        script = `(() => {
          const target = document.elementFromPoint(${input.x}, ${input.y});
          if (!target) return false;
          const opts = { bubbles: true, cancelable: true,
            clientX: ${input.x}, clientY: ${input.y}, button: 0 };
          target.dispatchEvent(new MouseEvent('mousedown', opts));
          target.dispatchEvent(new MouseEvent('mouseup', opts));
          target.dispatchEvent(new MouseEvent('click', opts));
          return true;
        })()`;
      }
      if (script) {
        plugin.eval({ id: svc.id, script }).catch(() => {});
      }
    };
    return el;
  }

  // Watchdog prázdného panelu: po vytvoření se zeptá stránky, co
  // v ní skutečně je (URL, titulek, délka textu, viewport), zapíše
  // to do diagnostického logu a prázdnou/about:blank stránku jednou
  // znovu načte. Bez toho je bílá plocha na telefonu nediagnostikovatelná.
  //
  // Nativní eval vrací výsledek jako JSON řetězec a probe skript
  // sám vrací JSON řetězec, takže result.value je dvakrát
  // kódovaný JSON. Dřív se parsovalo jen jednou: probe byl
  // řetězec, spread ho rozepsal po znacích ({"0":"{",...}),
  // probe.href neexistovalo a každý zdravě načtený panel se
  // vyhodnotil jako prázdný a znovu načetl (v logu 73×
  // panel-probe-reload, i u stránky s 19 350 znaky textu).
  function parseProbeResult(value) {
    let probe = value;
    for (let i = 0; i < 3 && typeof probe === 'string'; i++) {
      try { probe = JSON.parse(probe); } catch { return {}; }
    }
    return probe && typeof probe === 'object' ? probe : {};
  }
  function isBlankProbe(probe, navigating = false) {
    // Během probíhající navigace je about:blank/prázdno normální
    // mezistav (přesměrování, pomalá síť) – reload by navigaci
    // zrušil a panel mohl zaseknout. Watchdog počká na finish.
    if (navigating) return false;
    if (!probe.href || probe.href === 'about:blank') return true;
    // Reload jen skutečně prázdnou stránku: načteno, žádný text
    // a žádný composer. Stránka s textem/composerem se nikdy
    // znovu nenačítá, i kdyby readyState ještě nebyl complete.
    return probe.ready === 'complete' && !probe.text && !probe.composer;
  }
  function clearProbe(adapter) {
    if (adapter.probeTimer) {
      clearTimeout(adapter.probeTimer);
      adapter.probeTimer = null;
    }
  }
  function scheduleProbe(adapter, delay = 6000) {
    clearProbe(adapter);
    const timer = setTimeout(async () => {
      adapter.probeTimer = null;
      if (!adapter.created) return;
      try {
        const result = await withTimeout(plugin.eval({
          id: adapter.svc.id,
          script: `JSON.stringify({href: location.href, title: document.title,
            ready: document.readyState,
            text: (document.body?.innerText || '').trim().length,
            composer: [...document.querySelectorAll(
              'textarea, [contenteditable="true"], [contenteditable=""]')]
              .some((el) => el.getBoundingClientRect().width > 80),
            w: window.innerWidth, h: window.innerHeight})`,
        }), 10000, `Probe panelu ${adapter.svc.name}`);
        const probe = parseProbeResult(result.value);
        window.desktop?.log('panel-probe', { id: adapter.svc.id, ...probe });
        if (adapter.navigating &&
            (!probe.href || probe.href === 'about:blank' || !probe.text)) {
          // Navigace ještě běží: nereloadovat, zeptat se znovu
          // po jejím dokončení (finish probe znovu naplánuje
          // přes tenhle odklad, retry se nespotřebuje).
          window.desktop?.log('panel-probe-deferred',
            { id: adapter.svc.id, href: probe.href || null });
          scheduleProbe(adapter, 6000);
          return;
        }
        if (isBlankProbe(probe, adapter.navigating) &&
            !adapter.probeRetried) {
          adapter.probeRetried = true;
          window.desktop?.log('panel-probe-reload', { id: adapter.svc.id });
          await plugin.loadUrl({ id: adapter.svc.id, url: adapter.currentUrl });
          scheduleProbe(adapter, 6000);
        }
      } catch (err) {
        window.desktop?.log('panel-probe-failed',
          { id: adapter.svc.id, error: String(err?.message || err) });
      }
    }, delay);
    adapter.probeTimer = timer;
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  // --- Synchronizace polohy nativních panelů ---------------------------
  // Všechny overlaye, pod kterými nativní panely nesmí zůstat
  // vidět (jinak je panel zakryje a uživatel je uvězněný –
  // přesně diagnostický souhrn po stisku Zpět). Nový backdrop
  // v index.html sem patří taky; test to hlídá proti HTML.
  const OVERLAY_IDS = ['summary-backdrop', 'log-backdrop',
    'link-backdrop', 'arbiter-backdrop', 'settings-backdrop',
    'polymind-column'];
  function overlayOpen() {
    for (const id of OVERLAY_IDS) {
      const el = document.getElementById(id);
      if (el && !el.hidden) return true;
    }
    if (document.querySelector('.continue-wrap:focus-within')) return true;
    return false;
  }

  function setBounds(adapter, rect, visible, front, behindUi = false) {
    const key = [Math.round(rect.x), Math.round(rect.y),
      Math.round(rect.width), Math.round(rect.height),
      visible ? 1 : 0, front ? 1 : 0, behindUi ? 1 : 0].join(':');
    if (key === adapter.lastBoundsKey) return;
    adapter.lastBoundsKey = key;
    plugin.setBounds({
      id: adapter.svc.id,
      x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      visible, front, behindUi,
    }).catch(() => { adapter.lastBoundsKey = ''; });
  }

  // Panel, do kterého se právě odesílá (fronta v renderer.js):
  // po dobu odesílání má popředí i přes composer overlay, jinak
  // by injekce a syntetické vstupy mířily do skrytého WebView
  // na pozadí a selhávaly (log 1.5.15). Po odeslání se popředí
  // uvolní a overlay (composer, Stop štafety) je zase vidět.
  let sendFrontId = null;
  function setSendFront(id) {
    sendFrontId = id || null;
    syncBounds();
  }

  function syncBounds() {
    let activeRect = null;
    let activeAdapter = null;
    for (const adapter of adapters.values()) {
      const rect = adapter.el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 &&
          adapter.el.offsetParent !== null) {
        activeRect = rect;
        activeAdapter = adapter;
        break;
      }
    }
    const overlay = overlayOpen();
    const sendFrontActive = !!sendFrontId && !!activeAdapter &&
      activeAdapter.svc.id === sendFrontId;
    if (activeAdapter && (!overlay || sendFrontActive)) {
      activeId = activeAdapter.svc.id;
    }
    if ((overlay && !sendFrontActive) || !activeRect) {
      // Po zavření overlaye se aktivní panel musí znovu poslat
      // dopředu, i kdyby se jeho bounds mezitím nezměnily.
      lastFrontId = null;
      for (const adapter of adapters.values()) {
        if (adapter.created) {
          setBounds(adapter, activeRect || { x: 0, y: 0, width: 0, height: 0 },
            false, false);
        }
      }
      return;
    }
    if (activeAdapter.svc.id !== lastFrontId) {
      // Přepnutí panelu (vč. dev → AI): front volání aktivního
      // panelu i pozadí předchozího vynutit, cache bounds klíče
      // nesmí přepnutí spolknout. Jinak po zobrazení GitHub/Azure
      // zůstával dev panel nativně nahoře a AI se nedostala
      // do popředí, i když v HTML už byla aktivní.
      activeAdapter.lastBoundsKey = '';
      const previous = adapters.get(lastFrontId);
      if (previous) previous.lastBoundsKey = '';
      try {
        window.desktop?.log('panel-front',
          { id: activeAdapter.svc.id, previous: lastFrontId });
      } catch { /* log není kritický */ }
    }
    // Pořadí volání je součást opravy: nejdřív všechny panely na
    // pozadí (front=false), aktivní panel úplně poslední
    // (front=true). Dřív se iterovalo v pořadí vytvoření, takže
    // později vytvořený dev panel dostal své setBounds až po AI
    // panelu a jeho popup (přihlášení GitHub/Azure) se v nativní
    // vrstvě bezpodmínečně vytáhl dopředu přes čerstvě aktivní AI.
    const ordered = [...adapters.values()]
      .filter((adapter) => adapter !== activeAdapter);
    ordered.push(activeAdapter);
    for (const adapter of ordered) {
      if (adapter === activeAdapter) {
        if (!adapter.created) {
          adapter.ensureCreated().catch(() => {});
        } else {
          setBounds(adapter, activeRect, true, true);
          lastFrontId = adapter.svc.id;
        }
      } else if (adapter.created) {
        // Pozadí: stejná velikost pod aktivním panelem, ať stránka
        // dál generuje a jde z ní číst odpověď. Dokud aktivní
        // panel ještě není vytvořený, pozadí musí jít POD HTML
        // UI (behindUi): jinak zakryje zástupný prvek aktivního
        // panelu vč. chybové hlášky a kliky na opakování jdou do
        // stránky na pozadí místo do placeholderu.
        setBounds(adapter, activeRect, true, false,
          !activeAdapter.created);
      }
    }
  }
  // Interval je jen pojistka (explicitní syncBounds volá
  // applyVisible/setSendFront/back); setBounds se cachuje podle
  // klíče, takže opakované volání nativně nic nepřekresluje ani
  // nenačítá. Ve skryté aplikaci se přeskočí úplně.
  setInterval(() => { if (!document.hidden) syncBounds(); }, 250);
  window.addEventListener('resize', syncBounds);
  window.addEventListener('orientationchange', syncBounds);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncBounds);
  }

  // --- Tlačítko Zpět (Android) -----------------------------------------
  addListenerLogged('backButton', () => {
    const summary = document.getElementById('summary-backdrop');
    const settings = document.getElementById('settings-backdrop');
    const arbiter = document.getElementById('arbiter-backdrop');
    const link = document.getElementById('link-backdrop');
    const logViewer = document.getElementById('log-backdrop');
    const column = document.getElementById('polymind-column');
    // Pořadí = vizuální vrstvení: souhrn se otevírá z nastavení/
    // logu, Zpět ho musí zavřít jako první, ne schovat pod panel.
    if (summary && !summary.hidden) {
      document.getElementById('summary-close')?.click();
    } else if (logViewer && !logViewer.hidden) {
      document.getElementById('log-close')?.click();
    } else if (link && !link.hidden) {
      document.getElementById('link-close')?.click();
    } else if (settings && !settings.hidden) {
      document.getElementById('settings-close')?.click();
    } else if (arbiter && !arbiter.hidden) {
      document.getElementById('arbiter-results-close')?.click();
    } else if (column && !column.hidden) {
      document.getElementById('polymind-close')?.click();
    } else if (document.querySelector('.continue-wrap:focus-within')) {
      document.activeElement?.blur();
    } else {
      const adapter = adapters.get(activeId);
      if (adapter && adapter.canGoBackState) {
        plugin.goBack({ id: adapter.svc.id }).catch(() => {});
      } else {
        plugin.exitApp().catch(() => {});
      }
    }
    setTimeout(syncBounds, 50);
  });

  // --- Náhrada Electron bridge (window.desktop) -------------------------
  const compareVersions = (a, b) => {
    const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    }
    return 0;
  };
  let pendingUpdate = null;
  let updateStatusCallback = null;
  let lastUpdatePhase = null;
  addListenerLogged('updateStatus', (data) => {
    lastUpdatePhase = data.phase;
    // Po zabití procesu nativní strana nabídne stažené APK znovu
    // (pendingInstall s časovým limitem); pendingUpdate tu ještě
    // nemusí existovat, tlačítko instalace ho ale potřebuje.
    if (!pendingUpdate && data.latest) {
      pendingUpdate = { latest: data.latest };
    }
    try {
      window.desktop?.log('update-install',
        { phase: data.phase, latest: data.latest,
          percent: data.percent, error: data.error || null },
        data.phase === 'error' ? 'error' : 'info');
    } catch { /* log není kritický */ }
    if (updateStatusCallback) {
      updateStatusCallback({
        phase: data.phase,
        latest: data.latest,
        params: { latest: data.latest, percent: data.percent,
          error: data.error },
      });
    }
  });

  window.desktop = {
    // Verze je zapéčená v buildu (version.js); nativní odpověď ji
    // jen potvrdí. Když bridge neodpoví, verze nesmí zmizet.
    getVersion: () => withTimeout(plugin.getVersion(), 5000, 'Verze aplikace')
      .then((r) => r.version || bakedVersion)
      .catch(() => bakedVersion),
    notify: (title, body) => {
      plugin.notify({ title, body }).catch(() => {});
    },
    openExternal: (url) => {
      plugin.openExternal({ url }).catch(() => {});
    },
    log: (event, data, level) => {
      plugin.log({ event, data: JSON.stringify(data || {}),
        level: level || 'info' }).catch(() => {});
    },
    getLogPath: () => plugin.getLogPath()
      .then((r) => r.path),
    // Diagnostický log na mobilu: prohlížeč v aplikaci (readLog),
    // sdílení souboru přes systémový share sheet (shareLog) a export
    // do Stažených/Souborů (exportLog). Chyby se propagují do UI –
    // dřív se tu tiše spolkly a tlačítka vypadala, že nic nedělají.
    readLog: () => withTimeout(plugin.readLog(), 10000, 'Čtení logu'),
    shareLog: () => withTimeout(plugin.shareLog(), 15000, 'Sdílení logu'),
    exportLog: () => withTimeout(plugin.exportLog(), 15000, 'Export logu'),
    openLog: () => withTimeout(plugin.shareLog(), 15000, 'Sdílení logu'),
    showLogFolder: () =>
      withTimeout(plugin.exportLog(), 15000, 'Export logu'),
    onToggleService: () => {},
    onTogglePolymind: () => {},
    onUpdateStatus: (cb) => { updateStatusCallback = cb; },
    usageTooltipShow: () => {},
    usageTooltipHide: () => {},
    restartForUpdate: () => {},
    openReleases: (url) => {
      plugin.openExternal({
        url: url || 'https://github.com/hrubymar/PolyMind/releases',
      }).catch(() => {});
    },
    installUpdate: async () => {
      // Android: APK se stáhne a otevře systémový instalátor
      // (instalaci pak potvrdí uživatel, tiše to nejde).
      // iOS: IPA se takhle nainstalovat nedá, otevře se release.
      if (platform === 'android' && pendingUpdate?.assetUrl) {
        try {
          // Po návratu z nastavení oprávnění / zavření
          // instalátoru stačí znovu spustit instalátor nad
          // staženým APK, nestahovat znovu.
          if (['needs-permission', 'installer-opened']
              .includes(lastUpdatePhase)) {
            try {
              await plugin.installDownloadedUpdate({
                version: pendingUpdate.latest,
              });
              return { phase: lastUpdatePhase,
                latest: pendingUpdate.latest,
                params: { latest: pendingUpdate.latest } };
            } catch { /* stažený soubor zmizel: stáhnout znovu */ }
          }
          await plugin.downloadAndInstall({
            // API adresa assetu + Accept octet-stream: přímá
            // browser_download_url na telefonu vracela ~43 kB
            // HTML místo APK (log 2026-12-22). Velikost jako
            // text, Capacitor getLong číslo z JS ztrácel (0).
            url: pendingUpdate.assetApiUrl || pendingUpdate.assetUrl,
            version: pendingUpdate.latest,
            size: String(pendingUpdate.assetSize || 0),
          });
          return { phase: 'downloading',
            latest: pendingUpdate.latest,
            params: { latest: pendingUpdate.latest, percent: 0 } };
        } catch (err) {
          return { phase: 'error',
            params: { error: String(err?.message || err) } };
        }
      }
      plugin.openExternal({
        url: pendingUpdate?.releaseUrl ||
          'https://github.com/hrubymar/PolyMind/releases',
      }).catch(() => {});
      return { phase: 'manual-platform' };
    },
    checkForUpdates: async () => {
      try {
        const [version, response] = await Promise.all([
          withTimeout(plugin.getVersion(), 5000, 'Verze aplikace')
            .then((r) => r.version || bakedVersion)
            .catch(() => bakedVersion),
          fetch('https://api.github.com/repos/hrubymar/PolyMind/releases/latest'),
        ]);
        if (!response.ok) return { phase: 'check-failed' };
        const release = await response.json();
        const latest = String(release.tag_name || '').replace(/^v/, '');
        if (latest && compareVersions(latest, version) > 0) {
          const suffix = platform === 'ios'
            ? '-ios-unsigned.ipa' : '-android.apk';
          const asset = (release.assets || []).find(
            (a) => String(a.name || '').endsWith(suffix));
          pendingUpdate = {
            latest,
            releaseUrl: release.html_url,
            assetUrl: asset?.browser_download_url || null,
            assetApiUrl: asset?.url || null,
            // Velikost assetu: nativní strana proti ní ověří,
            // že se APK stáhlo celé, než spustí instalátor.
            assetSize: asset?.size || 0,
          };
          return {
            phase: 'available',
            latest,
            releaseUrl: release.html_url,
            params: { latest, version },
          };
        }
        return { phase: 'up-to-date', params: { version } };
      } catch {
        return { phase: 'check-failed' };
      }
    },
  };

  // --- Přepínač desktopového webu: odložit pro rušné panely ----------
  // Reload kvůli změně UA nesmí zabít generující odpověď ani
  // rozepsaný text. Rušný panel se označí pendingUserAgent a
  // přepnutí se použije, až bude klidný (kontrola po navigaci
  // a periodicky). Stejná detekce jako Muse auto-refresh
  // v rendereru (Stop tlačítko / rozepsaný vstup).
  const BUSY_PROBE = `(() => {
    const inputs = [...document.querySelectorAll(
      'textarea, [contenteditable], div[role="textbox"]')];
    const draft = inputs.some((el) => {
      const value = el.value !== undefined ? el.value : el.textContent || '';
      return value.trim().length > 0;
    });
    const generating = [...document.querySelectorAll('button, [role="button"]')]
      .some((b) => {
        const r = b.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        const label = ((b.getAttribute('aria-label') || '') + ' ' +
          (b.title || '') + ' ' + (b.textContent || '')).toLowerCase();
        return /stop|zastavit|přerušit|arrêter|detener|parar|остановить/
          .test(label);
      });
    return JSON.stringify({ draft, generating });
  })()`;
  async function panelBusy(adapter) {
    try {
      const result = await withTimeout(
        plugin.eval({ id: adapter.svc.id, script: BUSY_PROBE }),
        10000, `Stav panelu ${adapter.svc.name}`);
      let state = result.value;
      for (let i = 0; i < 3 && typeof state === 'string'; i++) {
        state = JSON.parse(state);
      }
      return !!(state && (state.draft || state.generating));
    } catch {
      return true; // stav nejde ověřit: neriskovat reload
    }
  }
  async function checkPendingUserAgent(adapter) {
    if (!adapter.pendingUserAgent || !adapter.created) return;
    const desired = !!adapter.svc.forceDesktopSite || desktopSite();
    if (adapter.appliedDesktopSite === desired) {
      adapter.pendingUserAgent = false;
      return;
    }
    if (await panelBusy(adapter)) return;
    adapter.pendingUserAgent = false;
    adapter.appliedDesktopSite = desired;
    try {
      window.desktop?.log('ua-switch-applied', { id: adapter.svc.id });
    } catch { /* log není kritický */ }
    plugin.setUserAgent({ userAgent: userAgent(),
      desktopUserAgent: DESKTOP_UA, ids: [adapter.svc.id],
      touchPoints: navigator.maxTouchPoints || 5 }).catch(() => {});
  }
  function applyUserAgentSwitch() {
    for (const adapter of adapters.values()) {
      if (!adapter.created || adapter.svc.forceDesktopSite) continue;
      const desired = desktopSite();
      if (adapter.appliedDesktopSite === desired) {
        adapter.pendingUserAgent = false;
        continue;
      }
      // Rušnost se ověří asynchronně; do té doby panel označit
      // jako odložený, ať ho periodická kontrola neztratí.
      adapter.pendingUserAgent = true;
      panelBusy(adapter).then((busy) => {
        if (busy) {
          try {
            window.desktop?.log('ua-switch-deferred',
              { id: adapter.svc.id });
          } catch { /* log není kritický */ }
        } else {
          checkPendingUserAgent(adapter);
        }
      });
    }
  }
  const uaRetryTimer = setInterval(() => {
    if (document.hidden) return;
    for (const adapter of adapters.values()) {
      if (adapter.pendingUserAgent) checkPendingUserAgent(adapter);
    }
  }, 5000);
  if (uaRetryTimer && typeof uaRetryTimer.unref === 'function') {
    uaRetryTimer.unref();
  }

  // --- Přepínač desktopového webu v nastavení ---------------------------
  const generalPanel = document.querySelector(
    '[data-section-panel="general"]');
  if (generalPanel) {
    const cs = (localStorage.getItem('settings') || '')
      .includes('"language":"cs"') ||
      (navigator.language || '').startsWith('cs');
    const group = document.createElement('div');
    group.className = 'settings-group';
    group.innerHTML = `
      <h3>${cs ? 'Webové stránky AI' : 'AI websites'}</h3>
      <label class="radio">
        <input type="checkbox" id="mobile-desktop-site">
        <span>${cs
          ? 'Desktopová verze stránek (jako na počítači)'
          : 'Desktop version of websites (like on a computer)'}</span>
      </label>
      <p class="settings-hint">${cs
        ? 'Desktopová verze drží stejné ovládání jako na počítači, ' +
          'mobilní verze je čitelnější, ale některé akce (nový chat) ' +
          'můžou být schované v menu stránky.'
        : 'The desktop version keeps the same controls as on a ' +
          'computer; the mobile version is more readable, but some ' +
          'actions (new chat) may hide in the site menu.'}</p>`;
    generalPanel.appendChild(group);
    const box = group.querySelector('#mobile-desktop-site');
    box.checked = desktopSite();
    box.addEventListener('change', () => {
      localStorage.setItem('mobileDesktopSite', box.checked ? '1' : '0');
      applyUserAgentSwitch();
    });
  }

  // --- Odkaz zvenku (Android intent „Otevřít v PolyMind“) -------------
  // Magic link z e-mailu: MainActivity předá URL pluginu, ten ji
  // pošle sem. Při studeném startu může odkaz dorazit dřív, než
  // renderer zaregistruje handler – proto fronta + dotaz na
  // pending odkaz po startu. Na iOS cizí domény přes universal
  // links otevřít nejdou, tam zůstává vložení odkazu v panelu.
  let openLinkHandler = null;
  let pendingOpenLink = null;
  let lastOpenLink = { url: null, at: 0 };
  function deliverOpenLink(url) {
    if (!url) return;
    // Tentýž intent se může doručit podruhé (recreate aktivity,
    // retained event + onNewIntent); magic link token je často
    // jednorázový, druhé doručení by panel znovu navigovalo na
    // už spotřebovaný odkaz. Nativní strana dedupuje taky.
    const now = Date.now();
    if (url === lastOpenLink.url && now - lastOpenLink.at < 60000) {
      try {
        window.desktop?.log('open-link-duplicate-ignored',
          { host: new URL(url).host });
      } catch { /* log není kritický */ }
      return;
    }
    lastOpenLink = { url, at: now };
    if (openLinkHandler) openLinkHandler(url);
    else pendingOpenLink = url;
  }
  function onOpenLink(handler) {
    openLinkHandler = handler;
    if (pendingOpenLink) {
      const url = pendingOpenLink;
      pendingOpenLink = null;
      handler(url);
    }
  }
  // Nativní strana posílá retained event, takže odkaz ze studeného
  // startu dorazí právě jednou, až se tenhle listener přidá.
  addListenerLogged('openLink', (data) => {
    deliverOpenLink(data?.url);
  });

  window.PolyMindMobile = { createView, syncBounds, setSendFront, platform, onOpenLink,
    // Pro regresní testy (mobile-adapter.test.mjs).
    _probe: { parseProbeResult, isBlankProbe },
    _overlayOpen: overlayOpen,
    _checkPendingUserAgent: checkPendingUserAgent,
    _applyUserAgentSwitch: applyUserAgentSwitch };
})();
