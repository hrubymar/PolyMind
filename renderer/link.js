// Otevření odkazu v panelu (magic linky z e-mailu apod.).
//
// Cursor a další AI posílají přihlašovací odkaz e-mailem a vyžadují
// otevřít ho ve stejném prohlížeči, kde přihlášení začalo. Panel
// nemá adresní řádek, takže odkaz jde vložit přes tlačítko
// „Otevřít odkaz“ v hlavičce panelu; na Androidu navíc intent
// filter nabídne „Otevřít v PolyMind“ přímo z e-mailu a odkaz se
// nasměruje do panelu podle domény. Čisté funkce tady, aby šly
// testovat bez prohlížeče (mobile/scripts/mobile-adapter.test.mjs).
(() => {
  // Z vloženého textu vytáhne první použitelnou http/https adresu.
  // Uživatel může zkopírovat celý e-mail, ne jen odkaz, a odkaz
  // může být bez schématu. Jiná schémata (javascript:, data:,
  // file:, intent:…) se odmítnou – do panelu patří jen web.
  function normalizeOpenUrl(input) {
    if (!input) return null;
    const text = String(input).trim();
    if (!text) return null;
    let candidate = null;
    const withScheme = text.match(/https?:\/\/[^\s<>"']+/i);
    if (withScheme) {
      candidate = withScheme[0];
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(text)) {
      // Explicitní jiné schéma než http/https (javascript:, data:,
      // mailto:…) – odmítnout, ne hádat.
      return null;
    } else {
      // Bez schématu: první token, který vypadá jako doména.
      const token = text.split(/\s+/).find((part) =>
        /^[^\s/]+\.[^\s/]+/.test(part.replace(/^\/\//, '')));
      if (!token) return null;
      candidate = `https://${token.replace(/^\/\//, '')}`;
    }
    // Odkaz zkopírovaný z textu může mít na konci interpunkci
    // nebo uzavírací závorku věty, která k němu nepatří.
    candidate = candidate.replace(/[)\]}>.,;:!?]+$/, '');
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname ||
        (parsed.hostname !== 'localhost' && !parsed.hostname.includes('.'))) {
      return null;
    }
    // Userinfo trik (https://cursor.com@evil.example/): skutečný
    // host je až za @ a odkaz by v důvěryhodném panelu otevřel
    // cizí stránku. Magic linky userinfo nikdy nenesou.
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  }

  // Rozbor odkazu pro UI: skutečný host a příznaky, podle kterých
  // se neznámá / nezabezpečená doména nesmí načíst tiše do
  // důvěryhodného panelu, ale až po potvrzení s viditelným hostem.
  function inspectOpenUrl(input) {
    const url = normalizeOpenUrl(input);
    if (!url) {
      // I odmítnutý odkaz může nést userinfo trik; host pro
      // varování vytáhnout z hrubého parsování, když to jde.
      try {
        const raw = new URL(String(input || '').trim());
        if (raw.username || raw.password) {
          return { url: null, host: raw.hostname, scheme: raw.protocol,
            userinfo: true, localhost: raw.hostname === 'localhost',
            insecure: raw.protocol === 'http:' };
        }
      } catch { /* neparsovatelné */ }
      return null;
    }
    const parsed = new URL(url);
    return {
      url,
      host: parsed.hostname,
      scheme: parsed.protocol,
      userinfo: false,
      localhost: parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' || parsed.hostname === '::1',
      insecure: parsed.protocol === 'http:',
    };
  }

  // Panel pro odkaz podle domény: hostsMap je id -> seznam domén
  // (SERVICE_HOSTS v renderer.js), subdomény patří téže službě
  // (auth.cursor.com -> Cursor). Neznámá doména vrací null a
  // volající ji smí otevřít až po potvrzení s viditelným hostem
  // (inspectOpenUrl), ne tiše v aktuálním panelu.
  function serviceIdForUrl(hostsMap, url) {
    let hostname;
    try {
      hostname = new URL(url).hostname.toLowerCase();
    } catch {
      return null;
    }
    for (const [id, hosts] of Object.entries(hostsMap || {})) {
      for (const host of hosts || []) {
        const domain = String(host).toLowerCase();
        if (hostname === domain || hostname.endsWith(`.${domain}`)) {
          return id;
        }
      }
    }
    return null;
  }

  // Odkaz do obchodu s aplikacemi (Google Play / App Store /
  // market/intent schéma)? V panelu se nikdy neotevře – Copilot
  // „Download the app“ takhle uneslo panel na Play Store stránku
  // místo chatu. Stejnou blokaci mají nativní pluginy i desktop
  // (nav.js), tady je pro renderer (vložený odkaz, intent zvenku).
  const STORE_HOSTS = ['play.google.com', 'apps.apple.com',
    'itunes.apple.com'];
  function isAppStoreUrl(url) {
    const text = String(url || '').trim();
    if (/^(market|itms-apps|itms):/i.test(text)) return true;
    if (/^intent:/i.test(text) &&
        /market|play\.google\.com|com\.android\.vending/i.test(text)) {
      return true;
    }
    try {
      const parsed = new URL(text);
      const hostname = parsed.hostname.replace(/\.+$/, '');
      return STORE_HOSTS.some((host) => hostname === host ||
        hostname.endsWith(`.${host}`));
    } catch { return false; }
  }

  const api = { normalizeOpenUrl, inspectOpenUrl, serviceIdForUrl,
    isAppStoreUrl };
  if (typeof window !== 'undefined') window.PolyMindLink = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
