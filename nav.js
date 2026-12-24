'use strict';

// Kam smí panely navigovat uvnitř aplikace a co se má otevřít venku.
// Čistá logika bez Electronu, aby šla otestovat v Node.
//
// Bezpečnostní pravidla (audit 1.5.18):
// - Externě (shell.openExternal) smí jen http/https; mailto/tel jen
//   po potvrzení uživatele; všechno ostatní (file:, smb:, ms-msdt:,
//   javascript:, data:, intent:, market:…) se blokuje.
// - Interní (popup / stejný panel) je jen https na konkrétní hosty
//   služeb a přihlašování. Celé domény typu google.com nebo
//   microsoft.com interní nejsou – obsah na libovolné subdoméně
//   (včetně uživatelského obsahu) nemá otevírat okno v aplikaci.
// - Hostname se normalizuje (malá písmena, tečka na konci pryč),
//   jinak by play.google.com. obešlo blokaci obchodu.

const INTERNAL_HOSTS = [
  'grok.com',
  'x.ai',
  'x.com',
  'twitter.com',
  'muse.ai',
  'facebook.com',
  'instagram.com',
  'meta.com',
  'accounts.google.com',
  'gemini.google.com',
  'appleid.apple.com',
  'cursor.com',
  'claude.ai',
  'auth.openai.com',
  'chatgpt.com',
  'kimi.ai',
  'kimi.com',
  'moonshot.ai',
  'deepseek.com',
  'copilot.com',
  'github.com',
  'dev.azure.com',
  'visualstudio.com',
  'portal.azure.com',
  'azure.microsoft.com',
  'login.microsoftonline.com',
  'login.microsoft.com',
  'account.microsoft.com',
  'copilot.microsoft.com',
  'login.live.com',
  'account.live.com',
  'msauth.net',
  'msftauth.net',
];

// Microsoft/Azure přihlašování nemá smysl v samostatném popup okně —
// má proběhnout přímo v panelu, jinak se po přihlášení session
// do panelu nevrátí (a dřív tlačítko Přihlásit se dokonce otevíralo
// výchozí prohlížeč, protože azure.microsoft.com nebylo interní).
// Jen konkrétní přihlašovací/dev hosty, ne celé microsoft.com ani
// windows.net (blob.core.windows.net je uživatelský obsah).
const SAME_PANEL_HOSTS = [
  'dev.azure.com',
  'visualstudio.com',
  'portal.azure.com',
  'azure.microsoft.com',
  'login.microsoftonline.com',
  'login.microsoft.com',
  'account.microsoft.com',
  'login.live.com',
  'account.live.com',
  'msauth.net',
  'msftauth.net',
];

function normalizeHostname(hostname) {
  return String(hostname || '').toLowerCase().replace(/\.+$/, '');
}

function hostMatches(hostname, hosts) {
  const host = normalizeHostname(hostname);
  if (!host) return false;
  return hosts.some((h) => host === h || host.endsWith(`.${h}`));
}

function parseUrl(url) {
  try {
    return new URL(String(url || '').trim());
  } catch {
    return null;
  }
}

function parseHttpUrl(url) {
  const parsed = parseUrl(url);
  if (!parsed) return null;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  return parsed;
}

// Interní je jen https: http odkaz na interní host se nesmí načíst
// v panelu/popupu (MITM by podstrčil přihlašovací stránku), otevře
// se venku, kde ho prohlížeč sám povýší na https.
function isInternal(url) {
  const parsed = parseHttpUrl(url);
  return !!parsed && parsed.protocol === 'https:' &&
    hostMatches(parsed.hostname, INTERNAL_HOSTS);
}

// Odkaz do obchodu s aplikacemi se v panelu nikdy neotevře
// (Copilot „Download the app“ uneslo panel na Play Store).
// Stejnou blokaci mají mobilní pluginy i renderer (link.js).
const STORE_HOSTS = ['play.google.com', 'apps.apple.com',
  'itunes.apple.com', 'apps.microsoft.com'];
function isAppStoreUrl(url) {
  const parsed = parseUrl(url);
  if (!parsed) return false;
  if (['market:', 'itms-apps:', 'itms:'].includes(parsed.protocol)) {
    return true;
  }
  if (parsed.protocol === 'intent:' &&
      /market|play\.google\.com|com\.android\.vending/i.test(parsed.href)) {
    return true;
  }
  return (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
    hostMatches(parsed.hostname, STORE_HOSTS);
}

// Co smí jít do shell.openExternal:
// 'external'         http/https – otevřít v systémovém prohlížeči
// 'external-confirm' mailto/tel – až po potvrzení uživatele
// 'blocked'          všechno ostatní (file:, smb:, ms-msdt:,
//                    javascript:, data:, vlastní protokoly…)
function externalAction(url) {
  if (isAppStoreUrl(url)) return 'blocked';
  const parsed = parseUrl(url);
  if (!parsed) return 'blocked';
  if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
    return parsed.hostname ? 'external' : 'blocked';
  }
  if (parsed.protocol === 'mailto:' || parsed.protocol === 'tel:') {
    return 'external-confirm';
  }
  return 'blocked';
}

// 'same-panel' | 'popup' | 'external' | 'external-confirm' | 'blocked'
function windowOpenAction(url) {
  if (isAppStoreUrl(url)) return 'blocked';
  const parsed = parseUrl(url);
  if (!parsed) return 'blocked';
  // OAuth knihovny občas otevřou prázdné okno a teprve pak do něj
  // navigují; popup má vlastní navigační ochranu v main.js.
  if (parsed.href === 'about:blank') return 'popup';
  if (parsed.protocol === 'https:') {
    if (hostMatches(parsed.hostname, SAME_PANEL_HOSTS)) return 'same-panel';
    if (hostMatches(parsed.hostname, INTERNAL_HOSTS)) return 'popup';
    return 'external';
  }
  return externalAction(url);
}

// Smí panel (webview/popup) na tuhle adresu navigovat uvnitř?
// Web ano, obchod a cizí schémata (file:, intent:, market:…) ne.
function panelNavigationAllowed(url) {
  if (isAppStoreUrl(url)) return false;
  const parsed = parseUrl(url);
  if (!parsed) return false;
  if (parsed.href === 'about:blank') return true;
  return parsed.protocol === 'https:' || parsed.protocol === 'http:';
}

module.exports = { INTERNAL_HOSTS, SAME_PANEL_HOSTS, isInternal,
  windowOpenAction, isAppStoreUrl, externalAction, panelNavigationAllowed,
  normalizeHostname, hostMatches };
