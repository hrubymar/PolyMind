'use strict';

// Kam smí panely navigovat uvnitř aplikace a co se má otevřít venku.
// Čistá logika bez Electronu, aby šla otestovat v Node.

// Hosty, které smí otevřít okno uvnitř aplikace (chat + přihlašování).
// Všechno ostatní se otevírá v systémovém prohlížeči.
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
  'appleid.apple.com',
  'cursor.com',
  'claude.ai',
  'anthropic.com',
  'chatgpt.com',
  'openai.com',
  'kimi.ai',
  'kimi.com',
  'moonshot.ai',
  'deepseek.com',
  'google.com',
  'github.com',
  'dev.azure.com',
  'visualstudio.com',
  'microsoft.com',
  'microsoftonline.com',
  'live.com',
  'azure.com',
  'windows.net',
  'msauth.net',
  'msftauth.net',
];

// Microsoft/Azure přihlašování nemá smysl v samostatném popup okně —
// má proběhnout přímo v panelu, jinak se po přihlášení session
// do panelu nevrátí (a dřív tlačítko Přihlásit se dokonce otevíralo
// výchozí prohlížeč, protože azure.microsoft.com nebylo interní).
const SAME_PANEL_HOSTS = [
  'dev.azure.com',
  'visualstudio.com',
  'microsoft.com',
  'microsoftonline.com',
  'live.com',
  'azure.com',
  'windows.net',
  'msauth.net',
  'msftauth.net',
];

function hostMatches(hostname, hosts) {
  return hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

function parseHttpUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function isInternal(url) {
  const parsed = parseHttpUrl(url);
  return !!parsed && hostMatches(parsed.hostname, INTERNAL_HOSTS);
}

// Odkaz do obchodu s aplikacemi se v panelu nikdy neotevře
// (Copilot „Download the app“ uneslo panel na Play Store).
// Stejnou blokaci mají mobilní pluginy i renderer (link.js).
const STORE_HOSTS = ['play.google.com', 'apps.apple.com',
  'itunes.apple.com'];
function isAppStoreUrl(url) {
  const text = String(url || '').trim();
  if (/^(market|itms-apps|itms):/i.test(text)) return true;
  if (/^intent:/i.test(text) &&
      /market|play\.google\.com|com\.android\.vending/i.test(text)) {
    return true;
  }
  const parsed = parseHttpUrl(text);
  return !!parsed && hostMatches(parsed.hostname, STORE_HOSTS);
}

// 'same-panel' | 'popup' | 'external' | 'blocked'
function windowOpenAction(url) {
  if (isAppStoreUrl(url)) return 'blocked';
  const parsed = parseHttpUrl(url);
  if (!parsed) return 'external';
  if (hostMatches(parsed.hostname, SAME_PANEL_HOSTS)) return 'same-panel';
  if (hostMatches(parsed.hostname, INTERNAL_HOSTS)) return 'popup';
  return 'external';
}

module.exports = { INTERNAL_HOSTS, SAME_PANEL_HOSTS, isInternal,
  windowOpenAction, isAppStoreUrl };
