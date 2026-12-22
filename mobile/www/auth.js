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

    // Jistě přihlášený: avatar/účet/odhlášení v menu, nebo
    // composer u služby, která bez účtu nefunguje.
    if (s.signOut) return { state: 'in', reason: 'sign-out' };
    if (s.account) return { state: 'in', reason: 'account' };
    if ((s.composer || s.generating) && !GUEST_OK.has(serviceId)) {
      return { state: 'in', reason: s.composer ? 'composer' : 'generating' };
    }

    // Guest composer bez účtu, marketingová/načítací stránka
    // apod. – nevíme, tlačítko zůstává.
    return { state: 'unknown', reason: s.composer ? 'guest-composer' : 'no-signal' };
  }

  // Má se panel ze stránky bez chatu přesměrovat na přímý
  // přihlašovací vstup služby (svc.signInUrl)? Jen jistě
  // nepřihlášený, bez composeru, a jen z kořene domény služby
  // (landing stránka) – ne z login stránky samotné ani z
  // konkrétní konverzace. Vrací URL, nebo null.
  function signInRedirectUrl(service, auth, signals) {
    const s = signals || {};
    if (!service || !service.signInUrl) return null;
    if (!auth || auth.state !== 'out') return null;
    if (s.composer || s.generating) return null;
    try {
      const current = new URL(s.url || '');
      const signIn = new URL(service.signInUrl);
      const home = new URL(service.home || service.signInUrl);
      const hosts = new Set([signIn.hostname, home.hostname]);
      if (!hosts.has(current.hostname)) return null;
      if (current.pathname !== '/' && current.pathname !== '') {
        return null;
      }
      return service.signInUrl;
    } catch { return null; }
  }

  // UI pravidlo: skrýt jen při jistém přihlášení.
  function linkButtonHidden(state) {
    return state === 'in';
  }

  const api = { classifyAuth, linkButtonHidden, signInRedirectUrl,
    GUEST_OK: [...GUEST_OK] };
  if (typeof window !== 'undefined') window.PolyMindAuth = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
