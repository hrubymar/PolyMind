// Detekce přihlášení v panelu: přihlášený / nepřihlášený / neznámý.
//
// Martinův požadavek: tlačítko „Otevřít odkaz“ v hlavičce panelu
// se nemá zobrazovat, když je přihlášený (magic link už není
// potřeba). Skrývá se ale jen při jistém „přihlášený“ – při
// „nepřihlášený“ i „neznámý“ zůstává, radši tlačítko navíc než
// schované ve chvíli, kdy je potřeba.
//
// Signály sbírá status skript v renderer.js přímo ve stránce
// panelu (viditelná přihlašovací tlačítka/formulář, magic-link
// stránka, composer, avatar/účet, odhlášení v menu); tady je
// čistá klasifikace, aby šla testovat bez prohlížeče
// (mobile/scripts/mobile-adapter.test.mjs).
(() => {
  // AI, které jdou používat i bez přihlášení: samotný composer
  // tam přihlášení nedokazuje, rozhoduje avatar/účet vs.
  // Sign in/Log in tlačítko. U ostatních služeb composer bez
  // přihlašovacích prvků přihlášení znamená (stránku bez účtu
  // vůbec neukážou).
  const GUEST_OK = new Set(['chatgpt', 'copilot', 'deepseek',
    'grok', 'kimi']);

  // signals: { password, emailForm, magicLink, loginButton,
  //   loginUrl, composer, generating, account, signOut,
  //   downloadApp, url }
  // Vrací { state: 'in'|'out'|'unknown', reason } – reason se
  // loguje do diagnostiky, ať je z logu poznat, proč se tlačítko
  // ukázalo/schovalo.
  function classifyAuth(serviceId, signals) {
    const s = signals || {};
    const account = !!(s.account || s.signOut);

    // Jistě nepřihlášený: přihlašovací formulář, magic-link
    // stránka („Check your email“), nebo viditelné Sign in
    // tlačítko bez účtu (guest režim ChatGPT apod.).
    if (s.magicLink) return { state: 'out', reason: 'magic-link' };
    // Marketingová „Download the app“ landing bez composeru
    // (Copilot na mobilu) není přihlášený chat, i když stránka
    // ukazuje Microsoft avatar („ME“) – účet v hlavičce
    // microsoft.com neznamená přihlášení do Copilot chatu.
    if (s.downloadApp && !s.composer && !s.generating) {
      return { state: 'out', reason: 'app-download-landing' };
    }
    if (s.password) return { state: 'out', reason: 'password-form' };
    if (s.emailForm && (s.loginUrl || s.loginButton)) {
      return { state: 'out', reason: 'email-form' };
    }
    if (s.loginButton && !account) {
      return { state: 'out', reason: 'login-button' };
    }
    if (s.loginUrl && !account && !s.composer && !s.generating) {
      return { state: 'out', reason: 'login-url' };
    }

    // Rozporné signály (účet i Sign in tlačítko zároveň):
    // nevěříme ani jednomu, tlačítko zůstává vidět.
    if (account && s.loginButton) {
      return { state: 'unknown', reason: 'account+login-button' };
    }

    // Jistě přihlášený: avatar/účet, viditelné odhlášení
    // (skryté „Sign out“ v zavřeném menu signál není – renderer
    // posílá jen viditelné), nebo composer u služby, která bez
    // účtu nefunguje.
    if (s.signOut) return { state: 'in', reason: 'sign-out' };
    if (s.account) return { state: 'in', reason: 'account' };
    if ((s.composer || s.generating) && !GUEST_OK.has(serviceId)) {
      return { state: 'in', reason: s.composer ? 'composer' : 'generating' };
    }

    // Guest composer bez účtu, marketingová/načítací stránka
    // apod. – nevíme, tlačítko zůstává.
    return { state: 'unknown', reason: s.composer ? 'guest-composer' : 'no-signal' };
  }

  // Marketingová URL služby (Copilot: copilot.microsoft.com,
  // microsoft.com/…/copilot, copilot.com landing)? Taková adresa
  // se nemá obnovovat ani pamatovat – panel má jít rovnou na
  // přihlašovací vstup. Hosty navíc deklaruje služba
  // (signInRedirectHosts), cesta musí být landing, ne chat/login.
  // www.copilot.com je tentýž host jako copilot.com (marketing
  // v kořeni); porovnávání hostů proto www. předponu ignoruje.
  function normalizeHost(hostname) {
    return String(hostname || '').toLowerCase().replace(/^www\./, '');
  }
  function serviceHosts(service) {
    const hosts = new Set();
    for (const raw of [service.signInUrl, service.home]) {
      try { hosts.add(normalizeHost(new URL(raw).hostname)); }
      catch { /* neplatná deklarace služby */ }
    }
    for (const host of service.signInRedirectHosts || []) {
      hosts.add(normalizeHost(host));
    }
    return hosts;
  }
  // Přihlašovací cesta = celý segment (/login, /auth/callback),
  // ne podřetězec: /login-help je nápověda, ne login stránka.
  function isLoginPath(pathname) {
    return /(^|\/)(login|signin|sign-in|auth|oauth)(\/|$)/i
      .test(pathname || '');
  }
  // Známá chat cesta služby; bez composeru (načítání, odhlášený
  // deep link) se z ní na login násilně nepřesměrovává.
  function isChatPath(pathname) {
    return /(^|\/)(chats?|conversation|thread)(\/|$)/i
      .test(pathname || '');
  }

  function isMarketingUrl(service, url) {
    if (!service || !service.signInUrl) return false;
    try {
      const current = new URL(url || '');
      if (!serviceHosts(service).has(normalizeHost(current.hostname))) {
        return false;
      }
      const path = current.pathname.toLowerCase();
      if (isLoginPath(path) || isChatPath(path)) {
        return false;
      }
      return path === '/' || path === '' ||
        // Návrat z OAuth (redirect_uri copilot.com/landingv2)
        // ani jiná landing cesta se nepamatuje/obnovuje.
        /(^|\/)landing(v\d+)?(\/|$)/.test(path) ||
        // Microsoft po OAuth mobil pošle na stažení aplikace
        // (office-appstore-direct) místo chatu – marketing.
        /appstore|app-store|download-app|get-the-app/.test(path) ||
        /(^|\/)(microsoft-)?copilot(\/|$)/.test(path) ||
        /^\/[a-z]{2}(-[a-z]{2})?\/?$/.test(path);
    } catch { return false; }
  }

  // Má se panel ze stránky bez chatu přesměrovat na přímý
  // přihlašovací vstup služby (svc.signInUrl)? Vrací rozhodnutí
  // { url, decision } – decision se loguje, ať je z diagnostiky
  // poznat, proč redirect (ne)proběhl. Dřívější podmínka
  // (jen host copilot.com + cesta /) na telefonu nezabrala:
  // obnovená URL byla copilot.microsoft.com / microsoft.com
  // marketing a podmínka tiše vrátila null.
  const STORE_HOSTS = ['play.google.com', 'apps.apple.com',
    'itunes.apple.com'];
  function isStoreUrl(url) {
    const text = String(url || '').trim();
    if (/^(market|itms-apps|itms):/i.test(text)) return true;
    if (/^intent:/i.test(text) &&
        /market|play\.google\.com|com\.android\.vending/i.test(text)) {
      return true;
    }
    try {
      const parsed = new URL(text);
      return STORE_HOSTS.some((host) => parsed.hostname === host ||
        parsed.hostname.endsWith(`.${host}`));
    } catch { return false; }
  }

  function signInRedirectDecision(service, auth, signals) {
    const s = signals || {};
    const no = (decision) => ({ url: null, decision });
    if (!service || !service.signInUrl) return no('no-signin-url');
    // Panel skončil v obchodě s aplikacemi (serverový redirect
    // přes shouldOverrideUrlLoading/decidePolicyFor neprojde,
    // takže ho nativní blokace nemusí zachytit): zpět na
    // přihlašovací vstup bez ohledu na auth stav.
    if (isStoreUrl(s.url)) {
      return { url: service.signInUrl, decision: 'app-store' };
    }
    let current;
    try {
      current = new URL(s.url || '');
    } catch { return no('bad-url'); }
    const signIn = new URL(service.signInUrl);
    // Už jsme na přihlášení (login stránka / OAuth) – znovu ne.
    // /login-help login není (segment, ne podřetězec).
    if ((normalizeHost(current.hostname) ===
          normalizeHost(signIn.hostname) &&
         current.pathname === signIn.pathname) ||
        isLoginPath(current.pathname) ||
        /(^|\.)login\.microsoftonline\.com$/.test(current.hostname) ||
        /(^|\.)accounts\.google\.com$/.test(current.hostname)) {
      return no('already-login');
    }
    // Chat s composerem (přihlášený i guest) se nikam nenutí,
    // ani když je na marketingové adrese v kořeni domény.
    if (s.composer || s.generating) return no('composer-present');
    // „Download the app“ / office-appstore landing bez composeru
    // je jistě marketing bez chatu, ať je auth stav jakýkoli
    // (log 22:20: auth unknown/no-signal a redirect neproběhl).
    if (s.downloadApp) {
      return { url: service.signInUrl, decision: 'app-download-landing' };
    }
    if (isMarketingUrl(service, s.url)) {
      return { url: service.signInUrl, decision: 'marketing-url' };
    }
    // Neznámá cesta na hostu služby bez composeru (www.copilot.com
    // marketing, /login-help, jiná landing) není chat: panel má
    // jít na přihlašovací vstup, který po přihlášení vrátí chat.
    // Známá chat cesta a jistě přihlášený stav se nenutí; cizí
    // host (OAuth prostředník apod.) taky ne.
    if (!isChatPath(current.pathname) &&
        serviceHosts(service).has(normalizeHost(current.hostname)) &&
        (!auth || auth.state !== 'in')) {
      return { url: service.signInUrl, decision: 'no-composer-path' };
    }
    if (!auth || auth.state !== 'out') {
      return no(`auth-${auth ? auth.state : 'unknown'}`);
    }
    return no(`not-marketing:${current.hostname}${current.pathname}`);
  }

  function signInRedirectUrl(service, auth, signals) {
    return signInRedirectDecision(service, auth, signals).url;
  }

  // UI pravidlo: skrýt jen při jistém přihlášení.
  function linkButtonHidden(state) {
    return state === 'in';
  }

  const api = { classifyAuth, linkButtonHidden, signInRedirectUrl,
    signInRedirectDecision, isMarketingUrl, isStoreUrl,
    isLoginPath, isChatPath, normalizeHost,
    GUEST_OK: [...GUEST_OK] };
  if (typeof window !== 'undefined') window.PolyMindAuth = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
