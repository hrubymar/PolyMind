// Mobilní aplikace (Android/iOS) nastavuje window.PolyMindMobile
// v mobile.js; na desktopu je to undefined a chování se nemění.
const IS_MOBILE = !!window.PolyMindMobile;

const SERVICES = [
  { id: 'grok', name: 'Grok', ai: true, color: '#e7e9ea', home: 'https://grok.com', newChat: 'https://grok.com/' },
  { id: 'muse', name: 'Muse', ai: true, color: '#8b7cff', home: 'https://muse.ai', newChat: 'https://muse.ai/' },
  { id: 'cursor', name: 'Cursor', ai: true, color: '#f5f5f5', home: 'https://cursor.com/agents', newChat: 'https://cursor.com/agents' },
  { id: 'claude', name: 'Claude', ai: true, color: '#e08a63', home: 'https://claude.ai/', newChat: 'https://claude.ai/new' },
  { id: 'chatgpt', name: 'ChatGPT', ai: true, color: '#10a37f', home: 'https://chatgpt.com/', newChat: 'https://chatgpt.com/' },
  { id: 'kimi', name: 'Kimi K3', ai: true, color: '#7c6cf0', home: 'https://www.kimi.ai/', newChat: 'https://www.kimi.ai/' },
  { id: 'deepseek', name: 'DeepSeek', ai: true, color: '#4d6bfe', home: 'https://chat.deepseek.com/', newChat: 'https://chat.deepseek.com/' },
  { id: 'gemini', name: 'Gemini', ai: true, color: '#4796e3', home: 'https://gemini.google.com/app', newChat: 'https://gemini.google.com/app' },
  // copilot.microsoft.com dnes přesměrovává na copilot.com.
  // Kořen copilot.com nepřihlášenému ukáže marketingovou stránku
  // „Sign into Copilot“ a na mobilu místo Sign in tlačítka jen
  // „Download the app“ – chat tam není a login s ru=%2F se po
  // přihlášení vracel právě na tuhle landing stránku (smyčka
  // landing -> login -> landing, Martin 1.5.11–1.5.13 „pořád
  // shop“). Vstup je proto /chats: ověřeno curl 2026-12-22 –
  // desktop UA dostane 302 na login?ru=%2Fchats a po přihlášení
  // chat, mobilní UA stránku „Microsoft 365 Copilot - Sign in“
  // bez Download CTA. signInUrl míří stejně na ru=%2Fchats.
  { id: 'copilot', name: 'Copilot', ai: true, color: '#38bdf8',
    home: 'https://copilot.com/chats',
    newChat: 'https://copilot.com/chats',
    signInUrl: 'https://copilot.com/login?ru=%2Fchats',
    signInRedirectHosts: ['copilot.microsoft.com', 'www.copilot.com',
      'www.microsoft.com', 'microsoft.com', 'go.microsoft.com'],
    // Microsoft po OAuth mobilní zařízení posílá do appstore
    // (office-appstore-direct, log 2026-12-22 22:20) místo chatu:
    // Copilot panel má vždy desktop identitu bez ohledu na
    // přepínač desktopového webu.
    forceDesktopSite: true },
  { id: 'github', name: 'GitHub', ai: false, color: '#f0f6fc', home: 'https://github.com/' },
  // Přímo přihlašovací vstup Azure DevOps: nepřihlášeného pošle na
  // Microsoft login a po přihlášení vrátí na https://dev.azure.com/
  // (samotné dev.azure.com nepřihlášeného přesměruje na marketingovou
  // stránku azure.microsoft.com, kde Přihlásit se otevíralo prohlížeč).
  { id: 'azure', name: 'Azure DevOps', ai: false, color: '#2ea6ff',
    home: 'https://app.vssps.visualstudio.com/_signin?realm=dev.azure.com&reply_to=https%3A%2F%2Fdev.azure.com%2F' },
];

const DEFAULT_VISIBLE = { grok: true, muse: true, cursor: true, github: false, azure: false }; // nové AI se zapnou zaškrtávátkem nahoře
const DEFAULT_SEND = { grok: true, muse: true, cursor: true }; // ostatní AI si uživatel zaškrtne v composeru

// --- Čisté helpery (testuje scripts/renderer.test.mjs) -------------------
// Bez DOM a bez globálního stavu aplikace, ať jdou ověřit v Node.

// Prompt v URL (?q= Grok/Claude) jen do téhle délky: delší zadání
// v adrese končí v historii prohlížeče panelu, logách serveru a
// zapamatované URL; dlouhé prompty jdou navigací + injekcí.
const QUERY_PROMPT_MAX_LENGTH = 1500;
function queryPromptUrl(svc, text) {
  if (!svc || typeof text !== 'string' ||
      text.length > QUERY_PROMPT_MAX_LENGTH) return null;
  if (svc.id === 'grok') {
    return `https://grok.com/?q=${encodeURIComponent(text)}`;
  }
  if (svc.id === 'claude') {
    return `https://claude.ai/new?q=${encodeURIComponent(text)}`;
  }
  return null;
}
// Zapamatovaná / historická URL nesmí nést prompt v ?q=.
function stripPromptQuery(url) {
  try {
    const parsed = new URL(url);
    if (!parsed.searchParams.has('q')) return url;
    parsed.searchParams.delete('q');
    return parsed.href;
  } catch { return url; }
}
// executeJavaScript bez časového limitu umí viset navždy (stránka
// na pozadí, zaseknutý panel) a s ním fronta odesílání i capture.
function withExecTimeout(promise, timeoutMs, label) {
  let timer = null;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label || 'executeJavaScript'} timeout`);
      err.code = 'exec-timeout';
      reject(err);
    }, timeoutMs);
  });
  return Promise.race([Promise.resolve(promise), timeout])
    .finally(() => clearTimeout(timer));
}
function execInView(view, script, timeoutMs = 15000, label) {
  if (!view || typeof view.executeJavaScript !== 'function') {
    return Promise.reject(new Error('panel není připravený'));
  }
  let result;
  try {
    result = view.executeJavaScript(script);
  } catch (err) {
    return Promise.reject(err);
  }
  return withExecTimeout(result, timeoutMs, label);
}
// Stavový text stránky během generování není odpověď. Široký
// filtr vč. lokalizací; vyžaduje stavový tvar (…/for/doba/konec),
// aby skutečná odpověď začínající třeba „Working capital…“
// nezmizela.
function isStatusBlock(block) {
  const text = String(block || '').trim();
  if (!text || text.length >= 200) return false;
  // „Thought for 12s“ ano, „Thought for the day: …“ ne: minulý
  // čas jen s dobou, průběhový tvar jen s výpustkou/koncem.
  if (/^(thought|worked|přemýšlel\w*)\s+(for\s+|po dobu\s+)?\d/i
      .test(text)) return true;
  if (/^(searched the web|searching the web|hledám na webu|prohledáno na webu|požadavek byl přerušen|request interrupted)\b/i
      .test(text)) return true;
  if (/^(searching|working|hledám|pracuji)\s+(for|on|na)\b.*(…|\.\.\.)\s*$/i
      .test(text)) return true;
  return new RegExp(
    '^(thinking|working|searching|browsing|reading|analy[sz]ing|' +
    'generating|reasoning|processing|loading|přemýšlím|přemýšlí|' +
    'pracuji|pracuje|hledám|hledá|prohledávám|generuji|generuje|' +
    'čekám|načítám|nachgedacht|denke nach|arbeitet|suche|gesucht|' +
    'réflexion|je réfléchis|recherche|buscando|pensando|trabajando)' +
    '(\\s*[.…:]|\\s*$)',
    'i').test(text);
}
// Rozhodnutí capture: odpověď je hotová, až text chvíli stojí,
// negeneruje se a není to jen nadpis (1 blok ≤160 znaků – Kimi
// debata 2026-12-20). Krátká skutečná odpověď se přijme po
// delším klidu, ne nikdy.
function captureReady({ blocks, text, generating, stablePolls,
                        sawGenerating }) {
  if (generating || !text || text.length < 20) return false;
  const headingOnly = blocks === 1 && text.length <= 160;
  if (!headingOnly) return stablePolls >= 4;
  // Nadpis během pauzy v generování vs. krátká finální odpověď:
  // po pozorovaném generování stačí 12 s klidu, jinak 30 s.
  return stablePolls >= (sawGenerating ? 8 : 20);
}
function formatMs(ms) {
  if (!ms && ms !== 0) return '';
  if (ms < 60000) return `${Math.round(ms / 1000)} s`;
  // Zaokrouhlit celkové sekundy dřív, než se dělí na minuty:
  // 3 599 500 ms nesmí dát „59:60“.
  const totalSeconds = Math.round(ms / 1000);
  return `${Math.floor(totalSeconds / 60)}:` +
    String(totalSeconds % 60).padStart(2, '0');
}
// Validace záznamu historie z localStorage: typy se nevěří
// (poškozené / ručně upravené úložiště nesmí shodit render).
function sanitizeHistoryEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.prompt !== 'string' || !entry.prompt) return null;
  if (!Array.isArray(entry.targets)) return null;
  const targets = entry.targets
    .filter((target) => target && typeof target === 'object' &&
      typeof target.id === 'string' && target.id)
    .map((target) => ({
      id: target.id,
      ok: !!target.ok,
      url: typeof target.url === 'string'
        ? stripPromptQuery(target.url) : '',
    }));
  if (!targets.length) return null;
  const followUps = (Array.isArray(entry.followUps)
    ? entry.followUps : [])
    .filter((followUp) => followUp &&
      typeof followUp === 'object' &&
      typeof followUp.prompt === 'string')
    .slice(-200)
    .map((followUp) => ({
      at: typeof followUp.at === 'string' ? followUp.at : '',
      mode: typeof followUp.mode === 'string' ? followUp.mode : '',
      prompt: followUp.prompt,
    }));
  const clean = {
    id: typeof entry.id === 'string' && entry.id
      ? entry.id : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    at: typeof entry.at === 'string' ? entry.at : '',
    mode: ['new', 'continue', 'relay', 'arbiter'].includes(entry.mode)
      ? entry.mode : 'new',
    prompt: entry.prompt,
    targets,
    followUps,
  };
  if (typeof entry.updatedAt === 'string') {
    clean.updatedAt = entry.updatedAt;
  }
  if (entry.relay && typeof entry.relay === 'object') {
    clean.relay = {
      style: entry.relay.style === 'debate' ? 'debate' : 'chain',
      rounds: Math.min(10, Math.max(1,
        parseInt(entry.relay.rounds, 10) || 2)),
    };
  }
  if (entry.arbiter && typeof entry.arbiter === 'object' &&
      typeof entry.arbiter.id === 'string') {
    clean.arbiter = { id: entry.arbiter.id };
  }
  // Celý výsledek (odpovědi) jen když má očekávaný tvar; jinak
  // položka zůstává bez výsledku místo pádu stránky výsledků.
  if (entry.result && typeof entry.result === 'object' &&
      (Array.isArray(entry.result.turns) ||
       Array.isArray(entry.result.answers))) {
    clean.result = entry.result;
  }
  return clean;
}
// Strop velikosti historie: nejstarší záznamy se oříznou, dokud
// serializovaná historie nepřekročí rozpočet (localStorage kvóta
// je ~5 MB a sdílí ji zbytek aplikace).
const HISTORY_MAX_BYTES = 1500000;
function pruneHistory(entries, maxBytes = HISTORY_MAX_BYTES) {
  const kept = entries.slice(0, 100);
  let trimmed = kept.length < entries.length;
  const size = () => JSON.stringify(kept).length;
  while (kept.length > 1 && size() > maxBytes) {
    kept.pop();
    trimmed = true;
  }
  return { entries: kept, trimmed };
}
// Pokračování se připojí jen k čerstvému záznamu stejného druhu
// (nová konverzace / pokračování, ne štafeta/arbitr) se stejnou
// sadou AI; starý záznam se stejnou sadou není táž konverzace.
function findContinueEntry(history, ids, now = Date.now()) {
  const entry = history[0];
  if (!entry || !['new', 'continue'].includes(entry.mode)) return null;
  const at = Date.parse(entry.updatedAt || entry.at || '');
  if (!Number.isFinite(at) || now - at > 24 * 60 * 60 * 1000) {
    return null;
  }
  const entryIds = (entry.targets || []).map((target) => target.id);
  if (entryIds.length !== ids.length ||
      !ids.every((id) => entryIds.includes(id))) return null;
  return entry;
}

function loadState(key, defaults) {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(key) || '{}') };
  } catch {
    return { ...defaults };
  }
}

const visible = loadState('visible', DEFAULT_VISIBLE);
const lastUrls = loadState('lastUrls', {});
// Domény, jejichž stránky si panel pamatuje pro příští spuštění.
const SERVICE_HOSTS = {
  grok: ['grok.com'], muse: ['muse.ai'], cursor: ['cursor.com', 'cursor.sh'],
  claude: ['claude.ai'], chatgpt: ['chatgpt.com'], kimi: ['kimi.ai', 'kimi.com'],
  deepseek: ['deepseek.com'], gemini: ['gemini.google.com'],
  copilot: ['copilot.com', 'copilot.microsoft.com',
    'm365.cloud.microsoft'], github: ['github.com'],
  azure: ['dev.azure.com', 'visualstudio.com'],
};
function isRememberedUrl(svc, url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return (SERVICE_HOSTS[svc.id] || []).some(
      (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`));
  } catch { return false; }
}
const sendTo = loadState('sendTo', DEFAULT_SEND);
// Sloupec PolyMind (composer + historie); migrace z dřívějšího composerOpen,
// při prvním spuštění je sloupec otevřený.
let polymindOpen = localStorage.getItem('polymindOpen') !== null
  ? localStorage.getItem('polymindOpen') === '1'
  // Na mobilu je sloupec celoobrazovkový overlay; poprvé ukázat panel.
  : !IS_MOBILE && localStorage.getItem('composerOpen') !== '0';
let polymindWidth = Math.min(1100, Math.max(480,
  parseInt(localStorage.getItem('polymindWidth') || '720', 10) || 720));
// 'new' = nová konverzace, 'continue' = follow-up do aktuálních vláken.
let composerMode = ['continue', 'relay', 'arbiter'].includes(localStorage.getItem('composerMode'))
  ? localStorage.getItem('composerMode') : 'new';
let arbiterId = localStorage.getItem('arbiterId') || 'muse';
if (!SERVICES.some((svc) => svc.id === arbiterId && svc.ai)) arbiterId = 'muse';
let relayStyle = localStorage.getItem('relayStyle') === 'debate' ? 'debate' : 'chain';
let relayRounds = Math.min(10, Math.max(1,
  parseInt(localStorage.getItem('relayRounds') || '2', 10) || 2));
// Historie broadcastů: [{ id, at, mode, prompt, targets: [{id, ok, url}] }]
let conversationEntryId = null;
let sendHistory = [];
// Rozbalené podkonverzace v historii; výchozí stav je sbalený.
const expandedHistory = new Set((() => {
  try {
    const parsed = JSON.parse(localStorage.getItem('expandedHistory') || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
})());
function saveExpandedHistory() {
  localStorage.setItem('expandedHistory', JSON.stringify([...expandedHistory]));
}
try {
  const parsed = JSON.parse(localStorage.getItem('sendHistory') || '[]');
  if (Array.isArray(parsed)) {
    sendHistory = parsed.map(sanitizeHistoryEntry).filter(Boolean);
  }
} catch { sendHistory = []; }
function saveHistory() {
  const pruned = pruneHistory(sendHistory);
  sendHistory = pruned.entries;
  let trimmed = pruned.trimmed;
  // Chyba kvóty: oříznout nejstarší a zkusit znovu, ne historii
  // tiše neuložit. Uživatel oříznutí uvidí v poznámce historie.
  for (;;) {
    try {
      localStorage.setItem('sendHistory', JSON.stringify(sendHistory));
      break;
    } catch {
      if (sendHistory.length <= 1) {
        // Ani jeden záznam se nevejde: zahodit jeho uložený
        // výsledek (odpovědi), prompt a cíle zůstanou.
        const only = sendHistory[0];
        if (only && only.result) {
          delete only.result;
          trimmed = true;
          continue;
        }
        break;
      }
      sendHistory = sendHistory.slice(0, -1);
      trimmed = true;
    }
  }
  if (trimmed) {
    diag('history-trimmed', { kept: sendHistory.length }, 'warn');
    const note = document.getElementById('history-note');
    if (note) {
      note.textContent = t('historyTrimmed');
      note.hidden = false;
    }
  }
}

const AI_IDS = SERVICES.filter((s) => s.ai).map((s) => s.id);
const ALL_IDS = SERVICES.map((s) => s.id);
const DEV_IDS = SERVICES.filter((s) => !s.ai).map((s) => s.id);
const settings = loadState('settings', {
  order: [...ALL_IDS],
  enabled: {}, // id -> false znamená: AI se vůbec nenabízí ve volbách
  devBehavior: 'panel', // 'panel' = část obrazovky, 'full' = přes celou obrazovku
  layout: 'columns', // 'columns' | 'rows' | 'grid'
  pillBehavior: 'toggle', // 'toggle' = více panelů, 'tabs' = jeden panel jako tab
  language: 'auto', // 'auto' = podle systému, jinak kód z i18n.js
  autoRefreshMuse: true, // obnovovat nečinný Muse panel (notifikace/schválení)
});
// Migrace pořadí: uložené pořadí zachovat, nové AI přidat na konec.
const savedOrder = Array.isArray(settings.order)
  ? [...new Set(settings.order.filter((id) => ALL_IDS.includes(id)))]
  : [];
settings.order = [...savedOrder, ...ALL_IDS.filter((id) => !savedOrder.includes(id))];
// AI a Dev se nikdy nemíchají: AI vždy před Dev, relativní pořadí zůstává.
settings.order = [
  ...settings.order.filter((id) => !DEV_IDS.includes(id)),
  ...settings.order.filter((id) => DEV_IDS.includes(id)),
];
if (!settings.enabled || typeof settings.enabled !== 'object') settings.enabled = {};
for (const id of ALL_IDS) {
  if (settings.enabled[id] === undefined) settings.enabled[id] = true;
}

if (!['toggle', 'tabs'].includes(settings.pillBehavior)) settings.pillBehavior = 'toggle';
// Na telefonu se vejde jeden panel; ostatní AI běží na pozadí.
if (IS_MOBILE) settings.pillBehavior = 'tabs';
setLocale(settings.language === 'auto' ? detectLocale() : settings.language);
applyI18n();
if (settings.pillBehavior === 'tabs') {
  const first = SERVICES.find((svc) => visible[svc.id] && isEnabled(svc)) ||
    SERVICES.find((svc) => svc.ai && isEnabled(svc));
  for (const svc of SERVICES) visible[svc.id] = !!first && svc.id === first.id;
}

function isEnabled(svc) {
  return settings.enabled[svc.id] !== false;
}
// GitHub/Azure zobrazené přes celou obrazovku (jen v režimu 'full').
let fullService = null;

function saveSettings() {
  localStorage.setItem('settings', JSON.stringify(settings));
}

// Diagnostický log do souboru (Nastavení → Obecné → Diagnostika).
function diag(event, data = {}, level = 'info') {
  try { window.desktop?.log?.(event, data, level); } catch { /* bez bridge */ }
}
window.addEventListener('error', (event) => {
  diag('window-error', { message: event.message, source: event.filename }, 'error');
});
window.addEventListener('unhandledrejection', (event) => {
  diag('unhandled-rejection',
    { message: String(event.reason && event.reason.message || event.reason) }, 'error');
});

const panesEl = document.getElementById('panes');
const usageState = {}; // id -> { percent, detail }
const views = {};
const panes = {};
let lastMuseLoadAt = Date.now();
const showBoxes = {};
const sendBoxes = {};
// Přihlášení per panel: 'in' | 'out' | 'unknown' (auth.js).
// Tlačítko „Otevřít odkaz“ se skryje jen při jistém 'in' –
// magic link už pak není potřeba; při 'out' i 'unknown'
// zůstává vidět.
const authState = {}; // id -> { state, reason }
const panelState = {}; // id -> { state, generatingSince, lastMs }
// Generace panelu: reset/vypnutí ji zvýší a běžící send/capture/
// poll na starém view podle ní pozná, že má skončit, místo aby
// psal do zničeného panelu nebo přepisoval stav nového.
const paneGeneration = {}; // id -> číslo
// Panel právě přivedený dopředu frontou odesílání (tabs invariant
// ho během odesílání nesmí přebít jiným panelem).
let sendFrontId = null;
const statusPollTimers = {};
const statusPollScheduledForce = {}; // id -> force pro debounce pollu
const signInRedirectAt = {}; // id -> čas posledního přesměrování na login
const signInRedirectHistory = {}; // id -> časy přesměrování (ochrana smyčky)
const signInDecisionLog = {}; // id -> poslední zalogované rozhodnutí
// Domeček/nová konverzace služby se signInUrl (Copilot): dokud
// není jistě přihlášený (nebo guest chat s composerem), vede
// rovnou na přihlašovací vstup – landing stránka na mobilu
// nabízí jen „Download the app“. Přihlášeného login vrátí do
// chatu (ru=/), takže ani omylem nevadí.
function homeUrl(svc) {
  if (svc.signInUrl) {
    const auth = authState[svc.id];
    if (!auth || (auth.state !== 'in' &&
        auth.reason !== 'guest-composer')) {
      return svc.signInUrl;
    }
  }
  return svc.home;
}
function applyLinkButtonVisibility(svc) {
  const pane = panes[svc.id];
  if (!pane) return;
  const btn = pane.querySelector('[data-act="link"]');
  if (btn) {
    btn.hidden = window.PolyMindAuth.linkButtonHidden(
      authState[svc.id]?.state || 'unknown');
  }
}
function setAuthState(svc, state, reason) {
  const prev = authState[svc.id];
  if (prev && prev.state === state && prev.reason === reason) return;
  authState[svc.id] = { state, reason };
  if (!prev || prev.state !== state) {
    diag('auth-state', { service: svc.id, state, reason });
  }
  applyLinkButtonVisibility(svc);
}

// --- Panely ---------------------------------------------------------------
// Panel (sloupec + webview) se vytváří až když je AI skutečně potřeba:
// zobrazená, nebo se do ní posílá. Nezaškrtnutá AI se nevytváří
// a nijak se nevolá (žádné načítání stránky, usage ani status poll).

function createPane(svc) {
  if (panes[svc.id]) return views[svc.id];
  const pane = document.createElement('section');
  pane.className = 'pane';
  pane.id = `pane-${svc.id}`;
  pane.innerHTML = `
    <div class="pane-head">
      <span class="pane-title" ${svc.ai ? `data-usage-hover="${svc.id}"` : ''}>
        <span class="dot" style="--svc:${svc.color}"></span>
        <strong>${svc.name}</strong>
      </span>
      <span class="spacer"></span>
      <button data-act="back" title="${t('back')}">←</button>
      <button data-act="forward" title="${t('forward')}">→</button>
      <button data-act="reload" title="${t('reload')}">⟳</button>
      <button data-act="home" title="${t('home')}">⌂</button>
      <button data-act="reset" title="${t('resetPanel')}" aria-label="${t('resetPanel')}"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v8"/><path d="M6.3 6.5a8 8 0 1 0 11.4 0"/></svg></button>
      <button data-act="link" title="${t('openLink')}" aria-label="${t('openLink')}"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button>
      <button data-act="close" class="pane-close" title="${t('closePanel')}">✕</button>
    </div>`;
  // Obnovená marketingová URL (Copilot landing) se neobnovuje:
  // panel jde rovnou na přihlášení, bez čekání na status poll.
  const remembered = isRememberedUrl(svc, lastUrls[svc.id]) &&
    !window.PolyMindAuth.isMarketingUrl(svc, lastUrls[svc.id]) &&
    !window.PolyMindLink.isAppStoreUrl(lastUrls[svc.id]);
  const initialUrl = remembered
    ? stripPromptQuery(lastUrls[svc.id]) : homeUrl(svc);
  if (!remembered && lastUrls[svc.id] &&
      window.PolyMindAuth.isMarketingUrl(svc, lastUrls[svc.id])) {
    diag('signin-redirect', { service: svc.id,
      reason: 'restored-marketing-url', url: lastUrls[svc.id] });
  }
  let view;
  if (IS_MOBILE) {
    view = window.PolyMindMobile.createView(svc, initialUrl);
  } else {
    view = document.createElement('webview');
    view.id = `view-${svc.id}`;
    view.setAttribute('src', initialUrl);
    view.setAttribute('partition', `persist:${svc.id}`);
    view.setAttribute('allowpopups', '');
  }
  pane.appendChild(view);
  // Lazy vytvořený webview nejde hned volat (loadURL/executeJavaScript
  // hodí chybu před dom-ready) — volající si na připravenost počká.
  view._readyPromise = new Promise((resolve) => {
    if (IS_MOBILE || typeof view.addEventListener !== 'function') {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, 15000);
    view.addEventListener('dom-ready', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

  // Dole v AI panelu tlačítko Pokračuj: po najetí nabídne ostatní AI
  // a celá otevřená konverzace se pošle do vybrané.
  if (svc.ai) {
    pane.classList.add('pane-ai');
    const foot = document.createElement('div');
    foot.className = 'pane-foot';
    foot.innerHTML = `
      <div class="continue-wrap">
        <div class="continue-menu" role="menu"></div>
        <button class="continue-btn">${t('continueButton')} ▴</button>
      </div>`;
    pane.appendChild(foot);
    const wrap = foot.querySelector('.continue-wrap');
    const menu = foot.querySelector('.continue-menu');
    const btn = foot.querySelector('.continue-btn');
    const build = () => buildContinueMenu(svc, menu, btn);
    wrap.addEventListener('mouseenter', build);
    wrap.addEventListener('focusin', build);
  }
  panesEl.appendChild(pane);
  panes[svc.id] = pane;
  views[svc.id] = view;

  const rememberUrl = (event) => {
    if (event.url && isRememberedUrl(svc, event.url) &&
        !window.PolyMindAuth.isMarketingUrl(svc, event.url) &&
        !window.PolyMindLink.isAppStoreUrl(event.url)) {
      // Prompt z ?q= se do zapamatované URL nikdy neukládá.
      lastUrls[svc.id] = stripPromptQuery(event.url);
      localStorage.setItem('lastUrls', JSON.stringify(lastUrls));
    }
  };
  view.addEventListener('did-navigate', rememberUrl);
  view.addEventListener('did-navigate-in-page', rememberUrl);
  if (!IS_MOBILE) {
    // Měření doby načtení panelu jako na mobilu (mobile.js):
    // od začátku navigace po finish, přesměrování čas neresetuje.
    let loadStartedAt = 0;
    view.addEventListener('did-start-loading', () => {
      if (!loadStartedAt) loadStartedAt = Date.now();
    });
    view.addEventListener('did-finish-load', () => {
      if (!loadStartedAt) return;
      let host = '';
      try { host = new URL(view.getURL()).host; } catch { /* bez URL */ }
      diag('panel-load-ms',
        { id: svc.id, ms: Date.now() - loadStartedAt, host });
      loadStartedAt = 0;
    });
    view.addEventListener('did-fail-load', () => { loadStartedAt = 0; });
  }
  if (svc.id === 'muse') {
    view.addEventListener('did-finish-load', () => { lastMuseLoadAt = Date.now(); });
  }

  const navButtons = {};
  pane.querySelectorAll('[data-act]').forEach((btn) => {
    navButtons[btn.dataset.act] = btn;
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      if (act === 'back' && view.canGoBack()) view.goBack();
      if (act === 'forward' && view.canGoForward()) view.goForward();
      if (act === 'reload') view.reload();
      if (act === 'home') view.loadURL(homeUrl(svc));
      if (act === 'reset') resetPane(svc);
      if (act === 'link') openLinkDialog(svc);
      if (act === 'close') closePane(svc);
    });
  });
  // Šipky zpět/vpřed zašednou, když není kam jít (desktop i mobil;
  // mobilní adapter stav drží z navigačních událostí pluginu).
  const refreshNavButtons = () => {
    try {
      if (navButtons.back) navButtons.back.disabled = !view.canGoBack();
      if (navButtons.forward) {
        navButtons.forward.disabled = !view.canGoForward();
      }
    } catch { /* webview ještě není dom-ready */ }
  };
  refreshNavButtons();
  applyLinkButtonVisibility(svc);
  for (const type of ['did-navigate', 'did-navigate-in-page',
                      'did-finish-load', 'dom-ready']) {
    view.addEventListener(type, refreshNavButtons);
  }
  // Po navigaci (typicky dokončené přihlášení přes magic link /
  // Google) stav přehodnotit hned, ne až při dalším 2,5s pollu,
  // aby tlačítko odkazu zmizelo bez restartu.
  for (const type of ['did-navigate', 'did-navigate-in-page',
                      'did-finish-load']) {
    view.addEventListener(type, () => scheduleStatusPoll(svc));
  }
  if (svc.ai) {
    view.addEventListener('did-finish-load', () => {
      setTimeout(() => refreshUsage(svc), 2500);
    });
    const title = pane.querySelector('[data-usage-hover]');
    if (title) attachUsageHover(title, svc);
  }
  // Hned po vytvoření ověřit přihlášení a případně přesměrovat
  // z marketingové landing stránky na login (bez cooldownu).
  scheduleStatusPoll(svc, true);
  return view;
}
function ensurePane(svc) {
  if (!svc || !isEnabled(svc)) return null;
  return createPane(svc);
}
async function ensureViewReady(svc) {
  const view = ensurePane(svc);
  if (view && view._readyPromise) await view._readyPromise;
  return view;
}
function removePane(svc) {
  if (panes[svc.id]) panes[svc.id].remove();
  delete panes[svc.id];
  delete views[svc.id];
}
// Vyčistit runtime stav panelu (reset / vypnutí): přihlášení,
// usage i stavová tečka starého view nesmí přežít do nového.
function clearPanelRuntimeState(svc) {
  paneGeneration[svc.id] = (paneGeneration[svc.id] || 0) + 1;
  delete authState[svc.id];
  delete usageState[svc.id];
  delete panelState[svc.id];
  delete usageLastRefresh[svc.id];
  delete signInRedirectAt[svc.id];
  delete signInRedirectHistory[svc.id];
  delete signInDecisionLog[svc.id];
  clearTimeout(statusPollTimers[svc.id]);
  const pill = showToggles.querySelector(`.toggle[data-svc="${svc.id}"]`);
  const dot = pill?.querySelector('.status-dot');
  if (dot) {
    dot.dataset.state = 'idle';
    dot.title = t('statusIdle');
  }
  const time = pill?.querySelector('.resp-time');
  if (time) time.textContent = '';
  if (tooltipServiceId === svc.id) hideUsageTooltip();
}
// Reset zaseknutého panelu (Martin 2026-12-24: černý ChatGPT,
// šipky ani domů nereagují): nativní WebView/webview se zničí
// a vytvoří znovu od domovské stránky. Přihlášení zůstává
// (cookies jsou v úložišti aplikace/partici, ne v panelu),
// zapamatovaná zaseknutá URL se zahodí, ať se neobnoví ani
// po restartu. Platí pro každou AI i dev panel, desktop i mobil.
async function resetPane(svc) {
  diag('panel-reset', { service: svc.id });
  delete lastUrls[svc.id];
  localStorage.setItem('lastUrls', JSON.stringify(lastUrls));
  // Běžící send/capture na starém view se zastaví přes generaci
  // (sendToServiceNow/waitForAnswer ji kontrolují po každém
  // await) a fronta se uvolní timeoutem executeJavaScript.
  clearPanelRuntimeState(svc);
  const view = views[svc.id];
  if (IS_MOBILE && view && typeof view.resetPanel === 'function') {
    try {
      await view.resetPanel(homeUrl(svc));
    } catch (err) {
      diag('panel-reset-failed',
        { service: svc.id, error: String(err?.message || err) });
    }
    applyVisible();
    scheduleStatusPoll(svc, true);
    return;
  }
  removePane(svc);
  createPane(svc);
  // Nový pane musí dostat pořadí/mřížku/skrytí podle aktuálního
  // rozložení, ne výchozí pozici na konci DOM.
  applyVisible();
}
// Při startu jen zobrazené a povolené panely.
for (const svc of SERVICES) {
  if (isEnabled(svc) && visible[svc.id]) createPane(svc);
}

// Dvojklik na pilulku: panel přes celou plochu panelů, stejně jako
// GitHub/Azure v režimu „přes celou obrazovku“. Odškrtnutí pilulky
// (nebo další dvojklik) vrátí původní panely.
let lastFullExit = { id: null, at: 0 };
let fullReturnVisible = true;
function toggleFullService(svc) {
  if (lastFullExit.id === svc.id && Date.now() - lastFullExit.at < 500) {
    // První klik dvojkliku právě full režim ukončil; druhý ho nemá vracet.
    lastFullExit = { id: null, at: 0 };
    visible[svc.id] = fullReturnVisible;
    applyVisible();
    return;
  }
  if (fullService !== svc.id) fullReturnVisible = !!visible[svc.id];
  fullService = fullService === svc.id ? null : svc.id;
  hideUsageTooltip();
  applyVisible();
}

function closePane(svc) {
  if (fullService === svc.id) fullService = null;
  visible[svc.id] = false;
  if (settings.pillBehavior === 'tabs' &&
      !SERVICES.some((other) => visible[other.id])) {
    const next = SERVICES.find((other) => other.id !== svc.id && isEnabled(other));
    if (next) visible[next.id] = true;
  }
  applyVisible();
}

function isShown(svc) {
  if (!isEnabled(svc)) return false;
  return fullService ? svc.id === fullService : !!visible[svc.id];
}

// --- Nastavitelná šířka sloupců / výška řádků ---------------------------
// Poměry se pamatují pro každé rozložení a počet panelů zvlášť
// (localStorage layoutSizes), takže poslední rozložení zůstane i po restartu.
let layoutSizes = {};
try { layoutSizes = JSON.parse(localStorage.getItem('layoutSizes') || '{}'); } catch { layoutSizes = {}; }

function fractionsFor(key, count) {
  const saved = layoutSizes[key];
  if (Array.isArray(saved) && saved.length === count &&
      saved.every((v) => typeof v === 'number' && v > 0)) return [...saved];
  return Array(count).fill(1);
}

function saveFractions(key, fractions) {
  layoutSizes[key] = fractions.map((v) => Math.round(v * 1000) / 1000);
  localStorage.setItem('layoutSizes', JSON.stringify(layoutSizes));
}

function trackTemplate(fractions) {
  return fractions.map((f) => `${f}fr`).join(' 6px ');
}

function makeDivider(axis, fractions, index, key, apply) {
  const divider = document.createElement('div');
  divider.className = `divider divider-${axis}`;
  divider.title = t('dragResize');
  divider.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    const startPos = axis === 'x' ? event.clientX : event.clientY;
    const startA = fractions[index];
    const startB = fractions[index + 1];
    const total = fractions.reduce((a, b) => a + b, 0);
    const rect = panesEl.getBoundingClientRect();
    const size = axis === 'x' ? rect.width : rect.height;
    const onMove = (moveEvent) => {
      const pos = axis === 'x' ? moveEvent.clientX : moveEvent.clientY;
      const delta = ((pos - startPos) / size) * total;
      const min = 0.2;
      const clamped = Math.max(min - startA, Math.min(startB - min, delta));
      fractions[index] = startA + clamped;
      fractions[index + 1] = startB - clamped;
      apply();
    };
    const onUp = () => {
      divider.removeEventListener('pointermove', onMove);
      divider.removeEventListener('pointerup', onUp);
      saveFractions(key, fractions);
    };
    divider.addEventListener('pointermove', onMove);
    divider.addEventListener('pointerup', onUp);
  });
  divider.addEventListener('dblclick', () => {
    fractions.fill(1);
    saveFractions(key, fractions);
    apply();
  });
  return divider;
}

// Na mobilu je vidět jeden panel; mobileActiveId říká který, i když
// broadcast/štafeta/arbitr označí víc panelů jako viditelných (běží
// na pozadí pod aktivním).
let mobileActiveId = localStorage.getItem('mobileActiveId') || null;
function showOnMobile(svc) {
  if (!IS_MOBILE || !svc) return;
  mobileActiveId = svc.id;
  localStorage.setItem('mobileActiveId', svc.id);
}

function applyVisible() {
  // Pořadí: AI podle nastavení, GitHub a Azure DevOps za nimi.
  const orderOf = (svc) => settings.order.indexOf(svc.id);
  // Desktop tabs invariant: právě jeden viditelný panel, ať
  // visible nastavil broadcast, štafeta, arbitr, otevření sady
  // z historie nebo přepnutí režimu. Během odesílání frontou má
  // přednost panel, který fronta právě přivedla dopředu.
  if (!IS_MOBILE && settings.pillBehavior === 'tabs' && !fullService) {
    const shownNow = SERVICES.filter((svc) =>
      visible[svc.id] && isEnabled(svc))
      .sort((a, b) => orderOf(a) - orderOf(b));
    const front = sendFrontId
      ? SERVICES.find((svc) => svc.id === sendFrontId && isEnabled(svc))
      : null;
    const pick = front || shownNow[0] ||
      SERVICES.find((svc) => svc.ai && isEnabled(svc)) ||
      SERVICES.find((svc) => isEnabled(svc));
    for (const svc of SERVICES) visible[svc.id] = !!pick && svc.id === pick.id;
  }
  for (const svc of SERVICES) {
    if (isShown(svc)) ensurePane(svc);
    if (!panes[svc.id]) continue;
    panes[svc.id].style.order = orderOf(svc);
    panes[svc.id].classList.toggle('hidden', !isShown(svc));
    if (showBoxes[svc.id]) {
      showBoxes[svc.id].checked = isShown(svc);
      showBoxes[svc.id].closest('.toggle')?.classList.toggle('active', isShown(svc));
    }
  }
  panesEl.className = `layout-${settings.layout}`;
  for (const divider of panesEl.querySelectorAll('.divider')) divider.remove();

  let shown = SERVICES.filter(isShown).sort((a, b) => orderOf(a) - orderOf(b));
  if (IS_MOBILE && shown.length > 1) {
    const active = shown.find((svc) => svc.id === mobileActiveId) || shown[0];
    mobileActiveId = active.id;
    for (const svc of shown) {
      if (svc.id !== active.id) panes[svc.id].classList.add('hidden');
    }
    shown = [active];
  } else if (IS_MOBILE && shown.length === 1) {
    mobileActiveId = shown[0].id;
  }
  const count = Math.max(shown.length, 1);
  panesEl.style.gridTemplateColumns = '';
  panesEl.style.gridTemplateRows = '';
  panesEl.style.gridAutoRows = '';

  if (settings.layout === 'columns') {
    const fractions = fractionsFor(`columns:${count}`, count);
    const apply = () => {
      panesEl.style.gridTemplateColumns = trackTemplate(fractions);
    };
    panesEl.style.gridTemplateRows = '1fr';
    shown.forEach((svc, i) => {
      panes[svc.id].style.gridColumn = String(2 * i + 1);
      panes[svc.id].style.gridRow = '1';
      if (i < shown.length - 1) {
        const divider = makeDivider('x', fractions, i, `columns:${count}`, apply);
        divider.style.gridColumn = String(2 * i + 2);
        divider.style.gridRow = '1';
        panesEl.appendChild(divider);
      }
    });
    apply();
  } else if (settings.layout === 'rows') {
    const fractions = fractionsFor(`rows:${count}`, count);
    const apply = () => {
      panesEl.style.gridTemplateRows = trackTemplate(fractions);
    };
    panesEl.style.gridTemplateColumns = '1fr';
    shown.forEach((svc, i) => {
      panes[svc.id].style.gridColumn = '1';
      panes[svc.id].style.gridRow = String(2 * i + 1);
      if (i < shown.length - 1) {
        const divider = makeDivider('y', fractions, i, `rows:${count}`, apply);
        divider.style.gridColumn = '1';
        divider.style.gridRow = String(2 * i + 2);
        panesEl.appendChild(divider);
      }
    });
    apply();
  } else {
    const cols = Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / cols);
    const colFractions = fractionsFor(`grid:${count}:cols`, cols);
    const rowFractions = fractionsFor(`grid:${count}:rows`, rows);
    const apply = () => {
      panesEl.style.gridTemplateColumns = trackTemplate(colFractions);
      panesEl.style.gridTemplateRows = trackTemplate(rowFractions);
    };
    shown.forEach((svc, i) => {
      panes[svc.id].style.gridColumn = String(2 * (i % cols) + 1);
      panes[svc.id].style.gridRow = String(2 * Math.floor(i / cols) + 1);
    });
    for (let c = 0; c < cols - 1; c++) {
      const divider = makeDivider('x', colFractions, c, `grid:${count}:cols`, apply);
      divider.style.gridColumn = String(2 * c + 2);
      divider.style.gridRow = `1 / ${2 * rows}`;
      panesEl.appendChild(divider);
    }
    for (let r = 0; r < rows - 1; r++) {
      const divider = makeDivider('y', rowFractions, r, `grid:${count}:rows`, apply);
      divider.style.gridRow = String(2 * r + 2);
      divider.style.gridColumn = `1 / ${2 * cols}`;
      panesEl.appendChild(divider);
    }
    apply();
  }
  localStorage.setItem('visible', JSON.stringify(visible));
  if (IS_MOBILE) window.PolyMindMobile.syncBounds();
}

function onShowToggle(svc, checked) {
  showOnMobile(svc);
  if (settings.pillBehavior === 'tabs') {
    // Taby: vždy jen jeden panel; klik na aktivní ho nezavře.
    fullService = null;
    for (const other of SERVICES) visible[other.id] = other.id === svc.id;
  } else if (fullService === svc.id && !checked) {
    fullService = null;
    lastFullExit = { id: svc.id, at: Date.now() };
  } else if (settings.devBehavior === 'full' && !svc.ai) {
    // Přepínač přes celou obrazovku; odškrtnutí vrátí původní panely.
    fullService = checked ? svc.id : null;
    visible[svc.id] = false;
  } else {
    fullService = null;
    visible[svc.id] = checked;
  }
  applyVisible();
  // Zobrazení panelu: marketingová landing se přesměruje na
  // login hned, cooldown z pollu ji nesmí zdržet.
  if (checked) {
    scheduleStatusPoll(svc, true);
    // Usage se na mobilu obnovuje jen pro panel v popředí
    // (refreshUsage), po přepnutí na něj tedy dohnat.
    if (IS_MOBILE && (!usageState[svc.id] ||
        Date.now() - (usageLastRefresh[svc.id] || 0) > 60000)) {
      setTimeout(() => refreshUsage(svc), 1500);
    }
  }
}

// --- Otevřít odkaz v panelu (magic link z e-mailu) ------------------------
// Cursor a další AI posílají přihlašovací odkaz e-mailem a vyžadují
// otevřít ho ve stejném prohlížeči. Panel nemá adresní řádek, takže
// odkaz jde vložit tlačítkem v hlavičce panelu; na Androidu ho navíc
// intent filter umí poslat z e-mailu přímo sem (openExternalLink).

const linkBackdrop = document.getElementById('link-backdrop');
const linkTitle = document.getElementById('link-title');
const linkInput = document.getElementById('link-input');
const linkError = document.getElementById('link-error');
const linkHostEl = document.getElementById('link-host');
let linkService = null;
// Varování pro potvrzení neznámé domény; po ruční úpravě vstupu
// se přepočítá podle skutečného hostu.
let linkWarning = '';
function refreshLinkHost() {
  if (!linkHostEl) return;
  const info = window.PolyMindLink.inspectOpenUrl(linkInput.value);
  const parts = [];
  if (info?.host) parts.push(`⚠ ${info.scheme}//${info.host}`);
  if (linkWarning) parts.push(linkWarning);
  linkHostEl.textContent = parts.join(' · ');
  linkHostEl.hidden = !parts.length;
}

async function readClipboardLink() {
  try {
    if (!navigator.clipboard?.readText) return null;
    const text = await navigator.clipboard.readText();
    return window.PolyMindLink.normalizeOpenUrl(text) ? text.trim() : null;
  } catch {
    // Schránka bez oprávnění (mobilní WebView) – pole zůstane
    // prázdné a uživatel vloží ručně / tlačítkem Vložit.
    return null;
  }
}

async function openLinkDialog(svc) {
  linkService = svc;
  linkWarning = '';
  linkTitle.textContent = t('openLinkTitle', { name: svc.name });
  linkError.hidden = true;
  linkInput.value = '';
  refreshLinkHost();
  linkBackdrop.hidden = false;
  if (IS_MOBILE) window.PolyMindMobile.syncBounds();
  // Předvyplnit ze schránky, když to platforma dovolí bez
  // otravných oprávnění (klik na tlačítko je uživatelské gesto).
  const clipboard = await readClipboardLink();
  if (clipboard && !linkBackdrop.hidden && !linkInput.value) {
    linkInput.value = clipboard;
    refreshLinkHost();
  }
  linkInput.focus();
  linkInput.select();
}

function closeLinkDialog() {
  linkBackdrop.hidden = true;
  linkService = null;
  linkWarning = '';
  linkConfirmedValue = '';
  if (IS_MOBILE) window.PolyMindMobile.syncBounds();
}

let linkConfirmedValue = '';
function confirmLinkDialog() {
  if (window.PolyMindLink.isAppStoreUrl(linkInput.value)) {
    diag('panel-store-blocked', { id: linkService?.id, via: 'open-link' });
    linkError.textContent = t('openLinkInvalid');
    linkError.hidden = false;
    return;
  }
  const info = window.PolyMindLink.inspectOpenUrl(linkInput.value);
  const url = info?.url || null;
  if (!url || !linkService) {
    // Vč. userinfo triku: skutečný host je vidět v link-host.
    refreshLinkHost();
    linkError.textContent = t('openLinkInvalid');
    linkError.hidden = false;
    linkInput.focus();
    return;
  }
  // Host nepatří službě panelu, http nebo localhost: nenačítat
  // tiše do důvěryhodného panelu. První klik ukáže host a
  // varování, druhý (stejná hodnota) teprve otevře.
  const routedId = window.PolyMindLink.serviceIdForUrl(SERVICE_HOSTS, url);
  const needsConfirm = routedId !== linkService.id ||
    info.insecure || info.localhost;
  if (needsConfirm && linkConfirmedValue !== linkInput.value) {
    linkConfirmedValue = linkInput.value;
    linkWarning = t('unknownLinkWarning', { host: info.host });
    refreshLinkHost();
    diag('open-link-confirm', { id: linkService.id, host: info.host,
      routed: routedId, insecure: info.insecure,
      localhost: info.localhost }, 'warn');
    return;
  }
  linkConfirmedValue = '';
  const svc = linkService;
  closeLinkDialog();
  diag('open-link', { id: svc.id, host: info.host });
  const view = ensurePane(svc);
  if (view) view.loadURL(url);
}

document.getElementById('link-close').addEventListener('click', closeLinkDialog);
document.getElementById('link-cancel').addEventListener('click', closeLinkDialog);
document.getElementById('link-open').addEventListener('click', confirmLinkDialog);
document.getElementById('link-paste').addEventListener('click', async () => {
  const clipboard = await readClipboardLink();
  if (clipboard) {
    linkInput.value = clipboard;
    linkError.hidden = true;
    refreshLinkHost();
  }
  linkInput.focus();
});
linkBackdrop.addEventListener('click', (event) => {
  if (event.target === linkBackdrop) closeLinkDialog();
});
linkInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') confirmLinkDialog();
  if (event.key === 'Escape') closeLinkDialog();
});
linkInput.addEventListener('input', () => {
  linkConfirmedValue = '';
  linkWarning = '';
  linkError.hidden = true;
  refreshLinkHost();
});

// Odkaz zvenku (Android intent „Otevřít v PolyMind“ z e-mailu):
// nasměrovat do panelu podle domény, neznámou doménu do aktuálního
// panelu. Cílový panel se ukáže (na mobilu jako aktivní tab).
function openExternalLink(rawUrl) {
  if (window.PolyMindLink.isAppStoreUrl(rawUrl)) {
    diag('panel-store-blocked', { via: 'external-link' });
    return;
  }
  const info = window.PolyMindLink.inspectOpenUrl(rawUrl);
  if (!info?.url) {
    // Odmítnutý odkaz (vč. userinfo triku) se aspoň ukáže
    // s hostem, ne tiše zahodí.
    if (info?.host) {
      const status = document.getElementById('status');
      if (status) {
        status.textContent = `${t('openLinkInvalid')} ⚠ ${info.host}`;
      }
      diag('open-link-rejected', { host: info.host,
        userinfo: !!info.userinfo }, 'warn');
    }
    return;
  }
  const url = info.url;
  const targetId = window.PolyMindLink.serviceIdForUrl(SERVICE_HOSTS, url);
  let svc = SERVICES.find((s) => s.id === targetId) || null;
  if (!svc) {
    svc = SERVICES.find((s) => s.id === mobileActiveId && isShown(s)) ||
      SERVICES.find((s) => isShown(s)) ||
      SERVICES.find((s) => s.ai && isEnabled(s));
  }
  if (!svc) return;
  // Neznámá doména, http nebo localhost z intentu se nenačte
  // tiše do důvěryhodného panelu: dialog ukáže skutečný host a
  // otevře až po potvrzení uživatele.
  if (!targetId || info.insecure || info.localhost) {
    diag('open-link-confirm', { id: svc.id, host: info.host,
      routed: targetId, insecure: info.insecure,
      localhost: info.localhost, via: 'external-link' }, 'warn');
    linkService = svc;
    linkTitle.textContent = t('openLinkTitle', { name: svc.name });
    linkError.hidden = true;
    linkInput.value = url;
    linkWarning = t('unknownLinkWarning', { host: info.host });
    linkConfirmedValue = url;
    refreshLinkHost();
    linkBackdrop.hidden = false;
    if (IS_MOBILE) window.PolyMindMobile.syncBounds();
    document.getElementById('link-open')?.focus();
    return;
  }
  if (!isEnabled(svc)) {
    // Uživatel odkaz výslovně otevřel v PolyMind – panel povolit.
    settings.enabled[svc.id] = true;
    saveSettings();
    renderOrder();
    renderToggles();
    renderArbiterOptions();
  }
  diag('open-link-external',
    { id: svc.id, host: info.host, routed: !!targetId });
  const existed = !!panes[svc.id];
  if (settings.pillBehavior === 'tabs') {
    onShowToggle(svc, true);
  } else {
    fullService = null;
    visible[svc.id] = true;
    showOnMobile(svc);
    applyVisible();
  }
  const view = ensurePane(svc);
  if (!view) return;
  if (existed) {
    view.loadURL(url);
  } else if (IS_MOBILE) {
    view.loadURL(url);
  } else {
    // Čerstvě vytvořený desktop webview ještě není dom-ready;
    // loadURL by hodilo chybu, src atribut funguje vždy.
    view.setAttribute('src', url);
  }
}
if (IS_MOBILE && window.PolyMindMobile.onOpenLink) {
  window.PolyMindMobile.onOpenLink(openExternalLink);
}

// --- Zaškrtávátka ---------------------------------------------------------

function makeToggle(container, svc, state, onChange, withUsage = false) {
  const label = document.createElement('label');
  label.className = 'toggle' + (svc.ai ? '' : ' non-ai');
  label.style.setProperty('--svc', svc.color);
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = !!state[svc.id];
  label.classList.toggle('active', box.checked);
  box.addEventListener('change', () => {
    label.classList.toggle('active', box.checked);
    onChange(box.checked);
  });
  const dot = document.createElement('span');
  dot.className = 'dot';
  const name = document.createElement('span');
  name.className = 'toggle-name';
  name.textContent = svc.name;
  label.append(box, dot, name);
  if (withUsage && svc.ai) {
    label.dataset.svc = svc.id;
    const statusDot = document.createElement('span');
    statusDot.className = 'status-dot';
    statusDot.dataset.state = 'idle';
    const respTime = document.createElement('span');
    respTime.className = 'resp-time';
    label.append(statusDot, respTime);
  }
  if (withUsage) {
    if (svc.ai) attachUsageHover(label, svc);
    label.title = t('pillTitle');
    label.addEventListener('dblclick', (event) => {
      event.preventDefault();
      toggleFullService(svc);
    });
  }
  container.appendChild(label);
  return box;
}

const showToggles = document.getElementById('show-toggles');
const sendToggles = document.getElementById('send-toggles');

// Volby nahoře: všechny povolené panely (AI i GitHub/Azure) v pořadí
// z nastavení; logický oddělovač před prvním dev panelem, jen když je
// před ním aspoň jedna AI a aspoň jeden dev panel je vidět ve volbách.
// V composeru jen AI (dev panely nejsou cíle konverzace).
function makePolymindToggle() {
  const label = document.createElement('label');
  label.className = 'toggle polymind-toggle';
  label.title = `${t('newConversation')} · ${t('history')} (Ctrl+0)`;
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = polymindOpen;
  label.classList.toggle('active', polymindOpen);
  box.addEventListener('change', () => setPolymindOpen(box.checked, true));
  const dot = document.createElement('span');
  dot.className = 'dot polymind-dot';
  const name = document.createElement('span');
  name.className = 'toggle-name';
  name.innerHTML = 'Poly<span>Mind</span>';
  label.append(box, dot, name);
  showToggles.appendChild(label);
}

function renderToggles() {
  showToggles.innerHTML = '';
  makePolymindToggle();
  sendToggles.innerHTML = '';
  for (const key of Object.keys(showBoxes)) delete showBoxes[key];
  for (const key of Object.keys(sendBoxes)) delete sendBoxes[key];
  const ordered = settings.order
    .map((id) => SERVICES.find((svc) => svc.id === id))
    .filter((svc) => svc && isEnabled(svc));
  const separator = document.createElement('span');
  separator.className = 'toggle-separator';
  separator.setAttribute('aria-hidden', 'true');
  separator.innerHTML = '<i></i>';
  let seenAi = false;
  for (const svc of ordered) {
    if (!svc.ai && seenAi && separator.parentNode !== showToggles) {
      showToggles.appendChild(separator);
    }
    if (svc.ai) seenAi = true;
    showBoxes[svc.id] = makeToggle(showToggles, svc, visible,
      (checked) => onShowToggle(svc, checked), true);
  }
  for (const svc of ordered.filter((svc) => svc.ai)) {
    sendBoxes[svc.id] = makeToggle(sendToggles, svc, sendTo, (checked) => {
      sendTo[svc.id] = checked;
      localStorage.setItem('sendTo', JSON.stringify(sendTo));
      if (typeof renderArbiterOptions === 'function') renderArbiterOptions();
    });
  }
}
renderToggles();

// --- Nastavení --------------------------------------------------------------

const settingsBackdrop = document.getElementById('settings-backdrop');
const settingsToggle = document.getElementById('settings-toggle');
let settingsSection = ['general', 'ai', 'dev', 'updates']
  .includes(localStorage.getItem('settingsSection'))
  ? localStorage.getItem('settingsSection') : 'general';
function applySettingsSection() {
  document.querySelectorAll('#settings-nav button').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.section === settingsSection));
  });
  document.querySelectorAll('[data-section-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.sectionPanel !== settingsSection;
  });
  localStorage.setItem('settingsSection', settingsSection);
}
function setSettingsOpen(open) {
  settingsBackdrop.hidden = !open;
  settingsToggle.setAttribute('aria-pressed', String(open));
  if (open) applySettingsSection();
}
settingsToggle.addEventListener('click', () => setSettingsOpen(settingsBackdrop.hidden));
document.getElementById('settings-close')
  .addEventListener('click', () => setSettingsOpen(false));
settingsBackdrop.addEventListener('click', (event) => {
  if (event.target === settingsBackdrop) setSettingsOpen(false);
});
document.querySelectorAll('#settings-nav button').forEach((btn) => {
  btn.addEventListener('click', () => {
    settingsSection = btn.dataset.section;
    applySettingsSection();
  });
});
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const logBackdrop = document.getElementById('log-backdrop');
  const summaryBackdrop = document.getElementById('summary-backdrop');
  if (summaryBackdrop && !summaryBackdrop.hidden) closeLogSummary();
  else if (logBackdrop && !logBackdrop.hidden) closeLogViewer();
  else if (!settingsBackdrop.hidden) setSettingsOpen(false);
});
applySettingsSection();

// --- Diagnostický log: tlačítka -------------------------------------------
// Desktop: otevřít soubor / zobrazit ve složce (Electron bridge).
// Mobil: „Otevřít log“ zobrazí log přímo v aplikaci (prohlížeč
// s hledáním, kopírováním a sdílením), druhé tlačítko log exportuje
// do Stažených (Android) resp. do Souborů přes share sheet (iOS).
// Dřív obě mobilní tlačítka tiše volala shareLog, který na Androidu
// padal na FileProvideru (log ve vnitřním úložišti nebyl v povolených
// cestách) a chyba se spolkla – tlačítka „vůbec nefungovala“.
const logStatusEl = document.getElementById('log-status');
const logViewerStatusEl = document.getElementById('log-viewer-status');
function setLogStatus(el, text) {
  if (!el) return;
  el.textContent = text || '';
  el.hidden = !text;
}
function logActionFailed(action, err, el = logStatusEl) {
  const message = String(err?.message || err || 'unknown error');
  setLogStatus(el, t('logActionFailed', { error: message }));
  diag('log-action', { action, ok: false, error: message }, 'error');
}
function applyLogLabels() {
  if (!IS_MOBILE) return;
  const showBtn = document.getElementById('log-show');
  if (showBtn) {
    showBtn.textContent = t(window.PolyMindMobile?.platform === 'ios'
      ? 'exportLogFiles' : 'exportLogDownloads');
  }
}
applyLogLabels();

let logViewerText = '';
function renderLogViewer() {
  const query = document.getElementById('log-search').value.trim()
    .toLowerCase();
  const contentEl = document.getElementById('log-content');
  if (!logViewerText) {
    contentEl.textContent = t('logEmpty');
    return;
  }
  contentEl.textContent = query
    ? logViewerText.split('\n')
      .filter((line) => line.toLowerCase().includes(query)).join('\n')
    : logViewerText;
  if (!query) contentEl.scrollTop = contentEl.scrollHeight;
}
async function openLogViewer() {
  const backdrop = document.getElementById('log-backdrop');
  backdrop.hidden = false;
  setLogStatus(logViewerStatusEl, '');
  document.getElementById('log-content').textContent = '…';
  try {
    const result = await window.desktop.readLog();
    logViewerText = result?.content || '';
    renderLogViewer();
    if (result?.truncated) {
      setLogStatus(logViewerStatusEl, t('logTruncated'));
    }
    diag('log-action', { action: 'open', ok: true,
      size: result?.size ?? logViewerText.length });
  } catch (err) {
    logViewerText = '';
    document.getElementById('log-content').textContent = '';
    logActionFailed('open', err, logViewerStatusEl);
  }
}
function closeLogViewer() {
  document.getElementById('log-backdrop').hidden = true;
}
document.getElementById('log-close')
  .addEventListener('click', closeLogViewer);
document.getElementById('log-backdrop')
  .addEventListener('click', (event) => {
    if (event.target.id === 'log-backdrop') closeLogViewer();
  });
document.getElementById('log-search')
  .addEventListener('input', renderLogViewer);
document.getElementById('log-copy')
  .addEventListener('click', async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(logViewerText);
      } else {
        const area = document.createElement('textarea');
        area.value = logViewerText;
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      setLogStatus(logViewerStatusEl, t('logCopied'));
      diag('log-action', { action: 'copy', ok: true });
    } catch (err) {
      logActionFailed('copy', err, logViewerStatusEl);
    }
  });
document.getElementById('log-share')
  .addEventListener('click', async () => {
    try {
      await window.desktop.shareLog();
      setLogStatus(logViewerStatusEl, '');
      diag('log-action', { action: 'share', ok: true });
    } catch (err) {
      logActionFailed('share', err, logViewerStatusEl);
    }
  });
async function exportLog() {
  setLogStatus(logStatusEl, '');
  try {
    const result = await window.desktop.exportLog();
    setLogStatus(logStatusEl, result?.viaShare
      ? t('logExportShareHint')
      : t('logSavedTo', { path: result?.path || 'polymind.log' }));
    diag('log-action', { action: 'export', ok: true,
      path: result?.path || null });
  } catch (err) {
    logActionFailed('export', err);
  }
}
document.getElementById('log-open')
  .addEventListener('click', async () => {
    if (IS_MOBILE) { openLogViewer(); return; }
    try { await window.desktop?.openLog?.(); }
    catch (err) { logActionFailed('open', err); }
  });
document.getElementById('log-show')
  .addEventListener('click', async () => {
    if (IS_MOBILE) { exportLog(); return; }
    try { await window.desktop?.showLogFolder?.(); }
    catch (err) { logActionFailed('show-folder', err); }
  });
// Diagnostický souhrn: časová osa odesílání a zachycení odpovědí
// sestavená lokálně z logu (renderer/logsummary.js). Bez textů
// promptů a odpovědí, nic se neodesílá automaticky — uživatel si
// souhrn zkopíruje a pošle sám. Zdroj je stejný readLog jako
// prohlížeč logu na mobilu; na desktopu ho nově poskytuje main.js.
let summaryText = '';
const summaryStatusEl = document.getElementById('summary-status');
function summaryLabels() {
  return {
    title: t('logSummaryTitle'),
    noEvents: t('sumNoEvents'),
    appStart: t('sumAppStart'),
    relayStart: t('sumRelayStart'),
    relayDone: t('sumRelayDone'),
    relayCancelled: t('sumRelayCancelled'),
    relayFailed: t('sumRelayFailed'),
    arbiterStart: t('sumArbiterStart'),
    arbiterDone: t('sumArbiterDone'),
    arbiterCancelled: t('sumArbiterCancelled'),
    arbiterBlocked: t('sumArbiterBlocked'),
    arbiterFailed: t('sumArbiterFailed'),
    turn: t('sumTurn'),
    round: t('sumRounds'),
    step: t('sumStep'),
    sendOk: t('sumSent'),
    sendFailed: t('sumSendFailed'),
    injectFailed: t('sumFillFailed'),
    capture: t('sumCapture'),
    captureFailed: t('sumCaptureFailed'),
    headingOnly: t('sumHeadingOnly'),
    blocks: t('sumBlocks'),
    chars: t('sumChars'),
    wait: t('sumWait'),
    promptChars: t('sumPrompt'),
    topicChars: t('sumTopic'),
    taskChars: t('sumTask'),
    handover: t('sumHandover'),
    stuck: t('sumStuck'),
    stuckTurn: t('sumTurn'),
    omitted: t('sumOmitted'),
    truncated: t('sumTruncated'),
    styleChain: t('sumChain'),
    styleDebate: t('sumDebate'),
    panelLoad: t('sumPanelLoad'),
  };
}
async function openLogSummary() {
  const backdrop = document.getElementById('summary-backdrop');
  backdrop.hidden = false;
  setLogStatus(summaryStatusEl, '');
  document.getElementById('summary-content').textContent = '…';
  try {
    if (!window.PolyMindLogSummary?.buildLogSummary) {
      throw new Error('logsummary.js se nenačetl');
    }
    if (!window.desktop?.readLog) {
      throw new Error('čtení logu není na této platformě dostupné');
    }
    const result = await window.desktop.readLog();
    const names = Object.fromEntries(
      SERVICES.map((svc) => [svc.id, svc.name]));
    summaryText = window.PolyMindLogSummary.buildLogSummary(
      result?.content || '',
      { labels: summaryLabels(), names,
        truncated: !!result?.truncated });
    document.getElementById('summary-content').textContent = summaryText;
    diag('log-action', { action: 'summary', ok: true,
      size: result?.size ?? (result?.content || '').length,
      summaryLength: summaryText.length });
  } catch (err) {
    summaryText = '';
    document.getElementById('summary-content').textContent = '';
    logActionFailed('summary', err, summaryStatusEl);
  }
}
function closeLogSummary() {
  document.getElementById('summary-backdrop').hidden = true;
}
document.getElementById('log-summary')
  .addEventListener('click', openLogSummary);
document.getElementById('summary-close')
  .addEventListener('click', closeLogSummary);
document.getElementById('summary-backdrop')
  .addEventListener('click', (event) => {
    if (event.target.id === 'summary-backdrop') closeLogSummary();
  });
document.getElementById('summary-copy')
  .addEventListener('click', async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(summaryText);
      } else {
        const area = document.createElement('textarea');
        area.value = summaryText;
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      setLogStatus(summaryStatusEl, t('logCopied'));
      diag('log-action', { action: 'summary-copy', ok: true });
    } catch (err) {
      logActionFailed('summary-copy', err, summaryStatusEl);
    }
  });
window.desktop?.getLogPath?.().then((logPath) => {
  document.getElementById('log-path').textContent = logPath || '';
}).catch((err) => logActionFailed('path', err));
const autoRefreshMuseBox = document.getElementById('auto-refresh-muse');
autoRefreshMuseBox.checked = settings.autoRefreshMuse !== false;
autoRefreshMuseBox.addEventListener('change', () => {
  settings.autoRefreshMuse = autoRefreshMuseBox.checked;
  saveSettings();
  diag('auto-refresh-muse-setting', { enabled: settings.autoRefreshMuse });
});

const orderLists = {
  ai: document.getElementById('order-list-ai'),
  dev: document.getElementById('order-list-dev'),
};
function renderOrder() {
  for (const [group, listEl] of Object.entries(orderLists)) {
    listEl.innerHTML = '';
    const groupIds = settings.order.filter((id) =>
      group === 'dev' ? DEV_IDS.includes(id) : !DEV_IDS.includes(id));
    groupIds.forEach((id, groupIndex) => {
      const svc = SERVICES.find((s) => s.id === id);
      const row = document.createElement('div');
      row.className = 'order-row' + (settings.enabled[id] === false ? ' disabled-ai' : '');
      const enabledBox = document.createElement('input');
      enabledBox.type = 'checkbox';
      enabledBox.checked = settings.enabled[id] !== false;
      enabledBox.title = t('showInChoices');
      enabledBox.addEventListener('change', () => {
        settings.enabled[id] = enabledBox.checked;
        if (!enabledBox.checked) {
          visible[id] = false;
          if (fullService === id) fullService = null;
          clearPanelRuntimeState(svc);
          removePane(svc);
        }
        saveSettings();
        renderOrder();
        renderToggles();
        renderArbiterOptions();
        applyVisible();
      });
      const name = document.createElement('span');
      name.className = 'order-name';
      name.textContent = `${groupIndex + 1}. ${svc.name}`;
      const up = document.createElement('button');
      up.textContent = '↑';
      up.title = t('moveUp');
      up.disabled = groupIndex === 0;
      const down = document.createElement('button');
      down.textContent = '↓';
      down.title = t('moveDown');
      down.disabled = groupIndex === groupIds.length - 1;
      const move = (delta) => {
        const otherId = groupIds[groupIndex + delta];
        const a = settings.order.indexOf(id);
        const b = settings.order.indexOf(otherId);
        [settings.order[a], settings.order[b]] =
          [settings.order[b], settings.order[a]];
        saveSettings();
        renderOrder();
        renderToggles();
        applyVisible();
      };
      up.addEventListener('click', () => move(-1));
      down.addEventListener('click', () => move(1));
      row.append(enabledBox, name, up, down);
      listEl.appendChild(row);
    });
  }
}
renderOrder();

document.querySelectorAll('input[name="dev-behavior"]').forEach((radio) => {
  radio.checked = radio.value === settings.devBehavior;
  radio.addEventListener('change', () => {
    settings.devBehavior = radio.value;
    if (settings.devBehavior === 'full') {
      // V režimu přepínače nejsou GitHub/Azure běžné panely.
      visible.github = false;
      visible.azure = false;
      fullService = null;
    } else if (fullService) {
      visible[fullService] = true;
      fullService = null;
    }
    saveSettings();
    applyVisible();
  });
});

document.querySelectorAll('input[name="layout"]').forEach((radio) => {
  radio.checked = radio.value === settings.layout;
  radio.addEventListener('change', () => {
    settings.layout = radio.value;
    saveSettings();
    applyVisible();
  });
});

document.querySelectorAll('input[name="pill-behavior"]').forEach((radio) => {
  // Mobilní aplikace se vždy chová jako tabs (jeden panel přes obrazovku).
  if (IS_MOBILE) {
    settings.pillBehavior = 'tabs';
    radio.checked = radio.value === 'tabs';
    radio.disabled = true;
  } else {
    radio.checked = radio.value === settings.pillBehavior;
  }
  radio.addEventListener('change', () => {
    if (IS_MOBILE) return;
    settings.pillBehavior = radio.value;
    if (settings.pillBehavior === 'tabs') {
      // Nechat jen první zobrazený panel (nebo první povolenou AI).
      const current = SERVICES.find((svc) => isShown(svc)) ||
        SERVICES.find((svc) => svc.ai && isEnabled(svc));
      fullService = null;
      for (const svc of SERVICES) visible[svc.id] = !!current && svc.id === current.id;
    }
    saveSettings();
    applyVisible();
  });
});

const languageSelect = document.getElementById('language-select');
function renderLanguageOptions() {
  languageSelect.innerHTML = '';
  const auto = document.createElement('option');
  auto.value = 'auto';
  auto.textContent = t('languageAuto');
  languageSelect.appendChild(auto);
  for (const [code, dict] of Object.entries(LOCALES)) {
    const option = document.createElement('option');
    option.value = code;
    option.textContent = dict.name;
    languageSelect.appendChild(option);
  }
  languageSelect.value = settings.language;
}
renderLanguageOptions();
languageSelect.addEventListener('change', () => {
  settings.language = languageSelect.value;
  saveSettings();
  setLocale(settings.language === 'auto' ? detectLocale() : settings.language);
  applyI18n();
  applyLogLabels();
  renderLanguageOptions();
  renderOrder();
  renderToggles();
  renderArbiterOptions();
  applyVisible();
  applyComposerMode();
  document.querySelectorAll('.continue-btn').forEach((btn) => {
    btn.textContent = `${t('continueButton')} ▴`;
  });
  // Hlavičky existujících panelů a stavové tečky se samy
  // nepřekreslí (renderToggles pilulky vytvoří znovu bez stavu).
  const headTitles = { back: 'back', forward: 'forward',
    reload: 'reload', home: 'home', reset: 'resetPanel',
    link: 'openLink', close: 'closePanel' };
  for (const svc of SERVICES) {
    const pane = panes[svc.id];
    if (pane) {
      pane.querySelectorAll('[data-act]').forEach((btn) => {
        const key = headTitles[btn.dataset.act];
        if (key) {
          btn.title = t(key);
          btn.setAttribute('aria-label', t(key));
        }
      });
    }
    updatePillStatus(svc);
  }
  hideUsageTooltip();
  renderHistory();
  if (updateState) renderUpdate(updateState);
});

// --- Composer -------------------------------------------------------------

const polymindColumn = document.getElementById('polymind-column');
const columnDivider = document.getElementById('column-divider');
const promptEl = document.getElementById('prompt');
const sendBtn = document.getElementById('send');
const statusEl = document.getElementById('status');

function setPolymindOpen(open, focus = false) {
  polymindOpen = !!open;
  polymindColumn.hidden = !polymindOpen;
  columnDivider.hidden = !polymindOpen;
  polymindColumn.style.width = `${polymindWidth}px`;
  localStorage.setItem('polymindOpen', polymindOpen ? '1' : '0');
  const pill = document.querySelector('.polymind-toggle');
  if (pill) {
    pill.classList.toggle('active', polymindOpen);
    const box = pill.querySelector('input');
    if (box) box.checked = polymindOpen;
  }
  if (polymindOpen) {
    renderHistory();
    if (focus) promptEl.focus();
  }
}
document.getElementById('polymind-close')
  .addEventListener('click', () => setPolymindOpen(false));

// Tažení za předěl mění šířku sloupce, dvojklik vrátí výchozí.
columnDivider.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  columnDivider.setPointerCapture(event.pointerId);
  const startX = event.clientX;
  const startWidth = polymindWidth;
  const onMove = (moveEvent) => {
    polymindWidth = Math.min(1100, Math.max(480,
      startWidth + moveEvent.clientX - startX));
    polymindColumn.style.width = `${polymindWidth}px`;
  };
  const onUp = () => {
    columnDivider.removeEventListener('pointermove', onMove);
    columnDivider.removeEventListener('pointerup', onUp);
    localStorage.setItem('polymindWidth', String(polymindWidth));
  };
  columnDivider.addEventListener('pointermove', onMove);
  columnDivider.addEventListener('pointerup', onUp);
});
columnDivider.addEventListener('dblclick', () => {
  polymindWidth = 720;
  polymindColumn.style.width = '720px';
  localStorage.setItem('polymindWidth', '720');
});

document.getElementById('kofi-button').addEventListener('click', () => {
  window.desktop?.openExternal('https://ko-fi.com/hrubymar');
});

// --- Režim odeslání a historie ---------------------------------------------

const modeNewBtn = document.getElementById('mode-new');
const modeContinueBtn = document.getElementById('mode-continue');
const modeRelayBtn = document.getElementById('mode-relay');
const modeArbiterBtn = document.getElementById('mode-arbiter');
const relayConfigEl = document.getElementById('relay-config');
const arbiterConfigEl = document.getElementById('arbiter-config');
const arbiterSelectEl = document.getElementById('arbiter-select');
const relayStyleEl = document.getElementById('relay-style');
const relayRoundsEl = document.getElementById('relay-rounds');
const historyList = document.getElementById('history-list');
const historySearch = document.getElementById('history-search');

function applyComposerMode() {
  modeNewBtn.setAttribute('aria-pressed', String(composerMode === 'new'));
  modeContinueBtn.setAttribute('aria-pressed', String(composerMode === 'continue'));
  modeRelayBtn.setAttribute('aria-pressed', String(composerMode === 'relay'));
  modeArbiterBtn.setAttribute('aria-pressed', String(composerMode === 'arbiter'));
  relayConfigEl.hidden = composerMode !== 'relay';
  arbiterConfigEl.hidden = composerMode !== 'arbiter';
  promptEl.placeholder = t(composerMode === 'continue' ? 'promptPlaceholderContinue'
    : composerMode === 'relay' ? 'promptPlaceholderRelay'
    : composerMode === 'arbiter' ? 'promptPlaceholderArbiter' : 'promptPlaceholder');
  localStorage.setItem('composerMode', composerMode);
}
function setComposerMode(mode) {
  composerMode = ['continue', 'relay', 'arbiter'].includes(mode) ? mode : 'new';
  applyComposerMode();
}
modeNewBtn.addEventListener('click', () => setComposerMode('new'));
modeContinueBtn.addEventListener('click', () => setComposerMode('continue'));
modeRelayBtn.addEventListener('click', () => setComposerMode('relay'));
modeArbiterBtn.addEventListener('click', () => setComposerMode('arbiter'));
function renderArbiterOptions() {
  const ordered = settings.order
    .map((id) => SERVICES.find((svc) => svc.id === id))
    .filter((svc) => svc && svc.ai && isEnabled(svc));
  arbiterSelectEl.innerHTML = '';
  for (const svc of ordered) {
    const option = document.createElement('option');
    option.value = svc.id;
    option.textContent = svc.name;
    arbiterSelectEl.appendChild(option);
  }
  // Výchozí arbitr je poslední zvolený; když není k dispozici
  // (vypnutý v nastavení), vezme se první vybraná AI pro odeslání.
  if (!ordered.some((svc) => svc.id === arbiterId) && ordered.length) {
    const firstSelected = ordered.find((svc) => sendTo[svc.id]);
    arbiterId = (firstSelected || ordered[0]).id;
    localStorage.setItem('arbiterId', arbiterId);
  }
  arbiterSelectEl.value = arbiterId;
}
arbiterSelectEl.addEventListener('change', () => {
  arbiterId = arbiterSelectEl.value;
  localStorage.setItem('arbiterId', arbiterId);
});
renderArbiterOptions();
relayStyleEl.value = relayStyle;
relayRoundsEl.value = String(relayRounds);
relayStyleEl.addEventListener('change', () => {
  relayStyle = relayStyleEl.value === 'debate' ? 'debate' : 'chain';
  localStorage.setItem('relayStyle', relayStyle);
});
relayRoundsEl.addEventListener('change', () => {
  relayRounds = Math.min(10, Math.max(1, parseInt(relayRoundsEl.value, 10) || 1));
  relayRoundsEl.value = String(relayRounds);
  localStorage.setItem('relayRounds', String(relayRounds));
});
applyComposerMode();

function serviceName(id) {
  const svc = SERVICES.find((s) => s.id === id);
  return svc ? svc.name : id;
}

function openHistorySet(entry) {
  fullService = null;
  let opened = 0;
  for (const target of entry.targets) {
    const svc = SERVICES.find((s) => s.id === target.id && s.ai);
    if (!svc || !isEnabled(svc)) continue;
    visible[svc.id] = true;
    sendTo[svc.id] = true;
    if (target.url && isRememberedUrl(svc, target.url)) {
      ensureViewReady(svc).then((view) => view?.loadURL(target.url));
      opened++;
    }
  }
  const firstOpened = entry.targets
    .map((target) => SERVICES.find((svc) => svc.id === target.id))
    .find((svc) => svc && isEnabled(svc));
  showOnMobile(firstOpened);
  // Další prompt má pokračovat v právě otevřené sadě.
  setComposerMode('continue');
  localStorage.setItem('sendTo', JSON.stringify(sendTo));
  renderToggles();
  applyVisible();
  statusEl.textContent = t('setOpened');
  promptEl.focus();
  return opened;
}

function reuseHistoryPrompt(entry) {
  promptEl.value = entry.prompt;
  for (const svc of SERVICES.filter((s) => s.ai)) {
    sendTo[svc.id] = entry.targets.some((target) => target.id === svc.id);
  }
  if (entry.relay) {
    relayStyle = entry.relay.style === 'debate' ? 'debate' : 'chain';
    relayRounds = Math.min(10, Math.max(1, entry.relay.rounds || 2));
    relayStyleEl.value = relayStyle;
    relayRoundsEl.value = String(relayRounds);
  }
  setComposerMode(entry.mode);
  localStorage.setItem('sendTo', JSON.stringify(sendTo));
  renderToggles();
  promptEl.focus();
}

function renderHistory() {
  const query = historySearch.value.trim().toLowerCase();
  const entries = sendHistory.filter((entry) => !query ||
    entry.prompt.toLowerCase().includes(query) ||
    (entry.followUps || []).some((f) => f.prompt.toLowerCase().includes(query)) ||
    entry.targets.some((target) => serviceName(target.id).toLowerCase().includes(query)));
  historyList.innerHTML = '';
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'history-empty';
    empty.textContent = t('historyEmpty');
    historyList.appendChild(empty);
    return;
  }
  for (const entry of entries) {
    const row = document.createElement('div');
    row.className = 'history-row';

    const meta = document.createElement('span');
    meta.className = 'history-meta';
    const when = new Date(entry.at);
    const modeLabel = entry.mode === 'relay'
      ? `${t('modeRelay')} · ${t(entry.relay && entry.relay.style === 'debate' ? 'relayDebate' : 'relayChain')}`
      : entry.mode === 'arbiter'
        ? `${t('modeArbiter')}${entry.arbiter ? ` · ${serviceName(entry.arbiter.id)}` : ''}`
        : t(entry.mode === 'continue' ? 'modeContinue' : 'modeNew');
    const followCount = (entry.followUps || []).length;
    meta.textContent = `${Number.isNaN(when.getTime()) ? '' : when.toLocaleString(currentLocale)} · ${modeLabel}` +
      (followCount ? ` · ${t('followUps', { count: followCount })}` : '');

    const prompt = document.createElement('span');
    prompt.className = 'history-prompt';
    prompt.textContent = entry.prompt.replace(/\s+/g, ' ').slice(0, 160);
    prompt.title = entry.prompt;

    const targets = document.createElement('span');
    targets.className = 'history-targets';
    targets.textContent = entry.targets
      .map((target) => `${serviceName(target.id)} ${target.ok ? '✓' : '✗'}`)
      .join(' · ');

    const openBtn = document.createElement('button');
    openBtn.textContent = t('openSet');
    openBtn.disabled = !entry.targets.some((target) => target.url);
    openBtn.addEventListener('click', () => openHistorySet(entry));

    const resultsBtn = document.createElement('button');
    resultsBtn.textContent = t('historyResults');
    resultsBtn.addEventListener('click', () => showHistoryResults(entry));

    const reuseBtn = document.createElement('button');
    reuseBtn.textContent = t('reusePrompt');
    reuseBtn.addEventListener('click', () => reuseHistoryPrompt(entry));

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'history-delete';
    deleteBtn.textContent = '✕';
    deleteBtn.title = t('clearHistory');
    deleteBtn.addEventListener('click', () => {
      sendHistory = sendHistory.filter((e) => e.id !== entry.id);
      saveHistory();
      renderHistory();
    });

    row.append(meta, prompt);
    // Navazující zprávy spojené konverzace (follow-upy i tahy štafety)
    // jsou výchozí sbalené; rozbalí je tlačítko pod promptem.
    const followUps = entry.followUps || [];
    const expanded = expandedHistory.has(entry.id) || !!query;
    if (followUps.length) {
      const toggleBtn = document.createElement('button');
      toggleBtn.className = 'history-toggle';
      toggleBtn.textContent = `${expanded ? '▾' : '▸'} ${t('followUps', { count: followUps.length })}`;
      toggleBtn.addEventListener('click', () => {
        if (expandedHistory.has(entry.id)) expandedHistory.delete(entry.id);
        else expandedHistory.add(entry.id);
        saveExpandedHistory();
        renderHistory();
      });
      row.appendChild(toggleBtn);
    }
    for (const followUp of expanded ? followUps : []) {
      const sub = document.createElement('div');
      sub.className = 'history-followup';
      const subWhen = new Date(followUp.at);
      const subMeta = document.createElement('span');
      subMeta.className = 'history-followup-meta';
      subMeta.textContent = Number.isNaN(subWhen.getTime())
        ? '↳' : `↳ ${subWhen.toLocaleTimeString(currentLocale)}`;
      const subPrompt = document.createElement('span');
      subPrompt.className = 'history-followup-prompt';
      subPrompt.textContent = followUp.prompt.replace(/\s+/g, ' ').slice(0, 220);
      subPrompt.title = followUp.prompt;
      sub.append(subMeta, subPrompt);
      row.appendChild(sub);
    }
    row.append(targets, resultsBtn, openBtn, reuseBtn, deleteBtn);
    if (entry.id === conversationEntryId) row.classList.add('selected');
    row.addEventListener('click', (event) => {
      if (event.target.closest('button')) return;
      showConversation(entry);
    });
    historyList.appendChild(row);
  }
}

historySearch.addEventListener('input', renderHistory);
document.getElementById('history-clear').addEventListener('click', () => {
  sendHistory = [];
  expandedHistory.clear();
  saveExpandedHistory();
  // Výsledky štafety/arbitra jsou součástí historie; po vymazání
  // nesmí zůstat v úložišti ani v paměti.
  relayResult = null;
  arbiterResult = null;
  try {
    localStorage.removeItem('relayResult');
    localStorage.removeItem('arbiterResult');
  } catch { /* úložiště nedostupné */ }
  if (conversationEntry) hideConversation();
  const note = document.getElementById('history-note');
  if (note) note.hidden = true;
  saveHistory();
  renderHistory();
});
setPolymindOpen(polymindOpen);

// Skript, který se spustí uvnitř stránky AI: najde vstupní pole a vloží
// text (nebo použije předvyplněný z ?q=). Vrací { ok, detail, button }
// kde button jsou souřadnice odesílacího tlačítka pro důvěryhodný klik.
function buildInjectScript(text, serviceId, mode = 'new', options = {}) {
  const inputWaitMs = Math.max(5000,
    Math.min(60000, options.inputWaitMs || 15000));
  return `(async () => {
    const TEXT = ${JSON.stringify(text)};
    const SERVICE = ${JSON.stringify(serviceId || '')};
    const MODE = ${JSON.stringify(mode)};
    const INPUT_WAIT_MS = ${inputWaitMs};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const visibleEl = (el) => {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width > 80 && r.height > 18 &&
        style.visibility !== 'hidden' && style.display !== 'none' &&
        style.opacity !== '0' && !el.disabled && !el.readOnly;
    };
    const visibleButton = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' &&
        style.display !== 'none' && style.opacity !== '0';
    };
    const findInput = () => {
      const candidates = [...document.querySelectorAll(
        'textarea, [contenteditable], div[role="textbox"], input[type="text"]')]
        .filter((el) => el.getAttribute('contenteditable') !== 'false')
        .filter(visibleEl);
      const scored = candidates.map((el) => {
        const hint = ((el.getAttribute('placeholder') || '') + ' ' +
          (el.getAttribute('aria-label') || '') + ' ' +
          (el.getAttribute('data-placeholder') || '')).toLowerCase();
        if (/search|hledat|e-?mail|password|heslo/.test(hint) ||
            el.type === 'search' ||
            el.getAttribute('role') === 'searchbox') {
          return { el, score: -1 };
        }
        const r = el.getBoundingClientRect();
        let score = r.width;
        if (/ask|message|prompt|zpráv|napiš|chat|agent|task|úkol|anything|cokoliv|copilot/.test(hint)) score += 10000;
        if (el.tagName === 'TEXTAREA') score += 1000;
        return { el, score };
      }).filter((c) => c.score >= 0).sort((a, b) => b.score - a.score);
      return scored.length ? scored[0].el : null;
    };
    const valueOf = (el) => (el.value !== undefined ? el.value : el.textContent || '');
    // Některé editory (Kimi) při vložení textu zahodí konce řádků a slova
    // slepí; ověření proto porovnává celý text bez bílých znaků
    // (normalizovaně: NFC, bez zero-width, jednotné uvozovky).
    // Jen prvních 40 znaků nestačí: oříznutý dlouhý prompt ani
    // starý text se stejným začátkem se nesmí odeslat jako nový.
    const squash = (value) => String(value || '')
      .normalize('NFC')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/\\s+/g, '');
    const containsText = (value) =>
      squash(value).includes(squash(TEXT));
    // Pole drží jen začátek promptu (editor ho ořízl na limit).
    const truncatedText = (value) => {
      const held = squash(value);
      const wanted = squash(TEXT);
      return held.length >= 40 && held.length < wanted.length &&
        wanted.startsWith(held);
    };
    // V contenteditable vkládat po odstavcích: prostý insertText v něm
    // konce řádků ztratí, insertParagraph je zachová.
    const insertRichText = (text) => {
      const lines = text.split('\\n');
      let ok = true;
      lines.forEach((line, index) => {
        if (index > 0) {
          // insertParagraph v Kimi editoru řádky stejně slepí; zalomení
          // řádku (Shift+Enter ekvivalent) drží líp.
          if (!document.execCommand('insertLineBreak', false, null) &&
              !document.execCommand('insertParagraph', false, null)) {
            document.execCommand('insertText', false, '\\n');
          }
        }
        if (line && !document.execCommand('insertText', false, line)) ok = false;
      });
      return ok;
    };

    // Muse: v režimu nové konverzace nejdřív otevřít nový postranní
    // chat, ať zadání nejde do hlavního vlákna. Follow-up (continue)
    // zůstává v aktuálním vlákně.
    let museDebug = '';
    if (SERVICE === 'muse' && MODE === 'new') {
      const labelOf = (b) => ((b.getAttribute('aria-label') || '') + ' ' +
        (b.title || '') + ' ' + (b.textContent || '')).trim().toLowerCase();
      // Jen skutečně viditelná tlačítka: skryté (hover-only,
      // zavřené menu) se nekliká – hover řádku výše ho má
      // nejdřív zviditelnit, jinak klik patří jinému prvku.
      const allButtons = () =>
        [...document.querySelectorAll('button, a, [role="button"], [role="menuitem"]')]
          .filter(visibleButton);
      const isAttach = (b) => /příloh|attach|file|soubor|fot|photo|image|obrázek/.test(labelOf(b));
      const clickDirectNewChat = () => {
        // Jen viditelné tlačítko; nadpis „Postranní chaty“ a jeho
        // možnosti vynechat.
        const candidates = allButtons()
          .filter((b) => !isAttach(b))
          .filter((b) => {
            const label = labelOf(b);
            if (/^postranní chaty|^side chats|možnosti|options/.test(label)) return false;
            return /nový postranní chat|new side chat|nový chat|new chat|nová konverzace|new conversation|vytvořit chat|create chat/.test(label);
          });
        const btn = candidates[0];
        if (btn) { btn.click(); return labelOf(btn).slice(0, 40); }
        return '';
      };
      const hoverSideChatsRow = () => {
        const heading = [...document.querySelectorAll('*')].find((el) =>
          el.children.length === 0 &&
          /^(postranní chaty|side chats)$/.test((el.textContent || '').trim().toLowerCase()));
        if (!heading) return;
        let row = heading;
        for (let i = 0; i < 6 && row.parentElement; i++) {
          row = row.parentElement;
          const r = row.getBoundingClientRect();
          if (r.width >= 150 && r.height <= 60) {
            for (const type of ['pointerover', 'mouseover', 'pointerenter', 'mouseenter', 'mousemove']) {
              row.dispatchEvent(new MouseEvent(type, {
                bubbles: true, clientX: r.right - 18, clientY: r.top + r.height / 2,
              }));
            }
            return;
          }
        }
      };
      // Tlačítko + vpravo v řádku „Postranní chaty“ / „Side chats“
      // (ikonové, bez popisku — podle screenshotu z ostrého provozu).
      const clickSideChatsPlus = () => {
        const headings = [...document.querySelectorAll('*')].filter((el) => {
          const text = (el.textContent || '').trim().toLowerCase();
          return (text === 'postranní chaty' || text === 'side chats') &&
            el.children.length === 0;
        });
        for (const heading of headings) {
          let row = heading;
          for (let i = 0; i < 6 && row.parentElement; i++) {
            row = row.parentElement;
            const r = row.getBoundingClientRect();
            if (r.width >= 150 && r.height <= 60) {
              const x = r.right - 18;
              const y = r.top + r.height / 2;
              const target = document.elementFromPoint(x, y);
              if (!target) continue;
              const clickable = target.closest('button, a, [role="button"]') || target;
              for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
                clickable.dispatchEvent(new MouseEvent(type, {
                  bubbles: true, cancelable: true, clientX: x, clientY: y,
                }));
              }
              return 'plus u Postranní chaty';
            }
          }
        }
        return '';
      };
      const clickPlus = (maxLeft) => {
        const plus = allButtons()
          .filter((b) => !isAttach(b))
          .filter((b) => /new|create|nový|vytvořit/.test(labelOf(b)) ||
            (b.textContent || '').trim() === '+')
          .filter((b) => {
            const r = b.getBoundingClientRect();
            return r.left < maxLeft && r.top < window.innerHeight - 180;
          })
          .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
        if (plus) { plus.click(); return labelOf(plus) || '+'; }
        return '';
      };
      const urlBefore = location.href;
      const desktopLayout = window.innerWidth >= 900;
      let clicked = '';
      for (let attempt = 0; attempt < 12 && !clicked; attempt++) {
        hoverSideChatsRow();
        clicked = clickDirectNewChat() || clickSideChatsPlus();
        if (!clicked) await sleep(700);
      }
      if (clicked) {
        await sleep(1200);
        if (!/nový postranní chat|new side chat|nový chat|new chat/.test(clicked)) {
          const menuClicked = clickDirectNewChat();
          if (menuClicked) clicked += ' > ' + menuClicked;
        }
        await sleep(600);
      }
      if (!clicked && desktopLayout) {
        // Široký panel: seznam chatů a + jsou vidět v levém railu.
        clicked = clickPlus(300);
        if (clicked) {
          await sleep(1000);
          const menuClicked = clickDirectNewChat();
          if (menuClicked) clicked += ' > ' + menuClicked;
          await sleep(800);
        }
      }
      if (!clicked) {
        // Seznam chatů je v úzkém panelu schovaný pod tlačítkem vlevo nahoře.
        const drawerBtn = allButtons()
          .filter((b) => {
            const r = b.getBoundingClientRect();
            return r.left < 90 && r.top < 90 && !isAttach(b);
          })
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0];
        if (drawerBtn) {
          drawerBtn.click();
          await sleep(1200);
          clicked = clickDirectNewChat() || clickSideChatsPlus();
          if (!clicked) {
            clicked = clickPlus(360);
          }
          await sleep(1000);
          // Po kliku se mohlo otevřít menu s položkou nového chatu.
          const menuClicked = clickDirectNewChat();
          if (menuClicked) clicked += ' > ' + menuClicked;
          await sleep(800);
        }
      } else {
        await sleep(1200);
      }
      const labels = allButtons()
        .filter((b) => {
          const r = b.getBoundingClientRect();
          return r.left < 360 && r.top < 220;
        })
        .map((b) => labelOf(b).slice(0, 28))
        .filter(Boolean)
        .slice(0, 8)
        .join(' | ');
      museDebug = 'šířka: ' + window.innerWidth + ' (' + (desktopLayout ? 'desktop' : 'mobil') + '); klik: ' + (clicked || 'nic') + '; url: ' + urlBefore + ' -> ' + location.href + '; tlačítka: ' + labels;
    }

    let input = null;
    const inputDeadline = Date.now() + INPUT_WAIT_MS;
    while (!input && Date.now() < inputDeadline) {
      input = findInput();
      if (!input) await sleep(250);
    }
    if (!input) return JSON.stringify({ ok: false, detail: ${JSON.stringify(t('noInput'))} });

    input.focus();
    await sleep(200);
    // Předvyplněno z ?q= (Grok, Claude): text už v poli je, nepřepisovat.
    // Follow-up nesmí smazat rozepsaný koncept v panelu: připojí se za něj.
    const existing = valueOf(input);
    if (!containsText(existing)) {
      const append = MODE === 'continue' && existing.trim().length > 0;
      const fullText = append ? existing.replace(/\\s+$/, '') + '\\n\\n' + TEXT : TEXT;
      if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
        const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        setter.call(input, fullText);
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: TEXT }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (append) {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(input);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
        if (!insertRichText('\\n\\n' + TEXT)) {
          input.textContent = fullText;
          input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: TEXT }));
        }
      } else {
        document.execCommand('selectAll', false, null);
        if (!insertRichText(TEXT)) {
          input.textContent = TEXT;
          input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: TEXT }));
        }
      }
    }
    await sleep(500);
    if (!containsText(valueOf(input))) {
      return JSON.stringify({
        ok: false,
        detail: ${JSON.stringify(t('insertFailed'))},
        truncated: truncatedText(valueOf(input)),
        heldLength: valueOf(input).length,
        wantedLength: TEXT.length,
        valuePreview: valueOf(input).slice(0, 120),
      });
    }
    input.focus();

    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]');
    if (dialog) {
      const confirm = [...dialog.querySelectorAll('button, [role="button"]')]
        .filter(visibleButton)
        .find((b) => {
          const label = ((b.getAttribute('aria-label') || '') + ' ' +
            (b.textContent || '')).trim().toLowerCase();
          return /^(send|odeslat|confirm|potvrdit|continue|pokračovat)\\b/.test(label) &&
            !/new chat|restart|running|prune/.test(label);
        });
      if (confirm && !confirm.disabled) {
        const r = confirm.getBoundingClientRect();
        return JSON.stringify({
          ok: true, filled: true, url: location.href,
          button: { x: Math.round(r.left + r.width / 2),
                    y: Math.round(r.top + r.height / 2) },
        });
      }
    }

    const inputRect = input.getBoundingClientRect();
    // Kandidát musí být viditelný a blízko vstupu: vzdálené
    // „Create new chat“ v postranním panelu nesmí vyhrát nad
    // rohovou ikonou composeru jen kvůli podřetězci v popisku.
    const nearInput = (r) =>
      r.left < inputRect.right + 90 && r.right > inputRect.left - 90 &&
      r.top < inputRect.bottom + 110 && r.bottom > inputRect.top - 90;
    const excludedLabel = (label) =>
      /new chat|new conversation|nový chat|nová konverzace|restart|running|prune|stop|zastavit|cancel|zrušit|attach|příloh|upload|microphone|mikrofon|voice|hlas|model|search|hledat|settings|nastavení|sign in|log in|download|feedback|zpětná vazba/
        .test(label);
    const buttons = [...document.querySelectorAll('button, [role="button"]')]
      .filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 10 && r.height > 10 && r.width < 220 &&
          !b.disabled && b.getAttribute('aria-disabled') !== 'true' &&
          visibleButton(b) && nearInput(r);
      });
    const scored = buttons.map((b) => {
      const label = ((b.getAttribute('aria-label') || '') + ' ' + (b.title || '') + ' ' +
        (b.textContent || '')).toLowerCase().replace(/\\s+/g, ' ').trim();
      const r = b.getBoundingClientRect();
      let score = -1;
      if (label && excludedLabel(label)) score = -1;
      else if (/^(send|odeslat|submit|send message|odeslat zprávu|ask|zeptat se|spustit|start|run|start agent|run agent)$/.test(label)) score = 100;
      else if (/^(create|vytvořit)( agent| task| úkol)?$/.test(label)) score = 80;
      else if (/^(send|odeslat)\\b/.test(label)) score = 85;
      else if (!label && r.left > inputRect.left + inputRect.width / 2 &&
               r.top > inputRect.top - 40 && r.top < inputRect.bottom + 80) score = 70;
      else if (b.type === 'submit') score = 60;
      if (score >= 0) {
        // Odesílací tlačítko bývá v pravém dolním rohu vstupu (DeepSeek:
        // modrý kruh vpravo dole); příloha a přepínače jsou dál od rohu.
        score -= Math.hypot(r.right - inputRect.right, r.bottom - inputRect.bottom) / 8;
      }
      return { b, score, r, label };
    }).filter((c) => c.score >= 0).sort((a, b) => b.score - a.score);
    const best = scored[0];
    return JSON.stringify({
      ok: true,
      filled: true,
      url: location.href,
      debug: museDebug || undefined,
      button: best ? {
        x: Math.round(best.r.left + best.r.width / 2),
        y: Math.round(best.r.top + best.r.height / 2),
        label: best.label.slice(0, 60),
      } : null,
    });
  })()`;
}

// Ověří, jestli zadání z pole zmizelo (odeslalo se). Porovnává
// se celý text normalizovaně; oříznutý zbytek promptu v poli
// znamená „neodesláno“, ne úspěch.
function buildCheckSentScript(text, urlBefore) {
  return `(() => {
    const done = (v) => JSON.stringify(v);
    const TEXT = ${JSON.stringify(text)};
    const inputs = [...document.querySelectorAll(
      'textarea, [contenteditable], div[role="textbox"], input[type="text"]')];
    const squash = (value) => String(value || '')
      .normalize('NFC')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/\\s+/g, '');
    const needle = squash(TEXT);
    return done(!inputs.some((el) => {
      const value = el.value !== undefined ? el.value : el.textContent || '';
      const held = squash(value);
      return held.includes(needle) ||
        (held.length >= 40 && held.length < needle.length &&
         needle.startsWith(held));
    }));
  })()`;
}

// Čekání na načtení po loadURL: did-finish-load předchozí
// navigace nesmí čekání ukončit dřív, než nová navigace vůbec
// začne. Finish platí až po startu (did-start-loading /
// did-navigate; mobilní adapter start hlásí jako did-navigate).
function waitForLoad(view, timeoutMs = 20000, targetUrl = '') {
  return new Promise((resolve) => {
    let started = false;
    const done = () => { cleanup(); resolve(); };
    const timer = setTimeout(done, timeoutMs);
    // Navigace bez start události (stejná stránka / in-page):
    // když už view ukazuje cílovou URL, nečekat celý timeout.
    const fallback = setTimeout(() => {
      try {
        if (targetUrl && view.getURL() === targetUrl) done();
      } catch { /* view mezitím zmizel */ }
    }, 3500);
    const onStart = () => { started = true; };
    const onFinish = () => { if (started) done(); };
    const onInPage = () => { started = true; done(); };
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(fallback);
      view.removeEventListener('did-start-loading', onStart);
      view.removeEventListener('did-navigate', onStart);
      view.removeEventListener('did-navigate-in-page', onInPage);
      view.removeEventListener('did-finish-load', onFinish);
      view.removeEventListener('did-fail-load', onFinish);
    };
    view.addEventListener('did-start-loading', onStart);
    view.addEventListener('did-navigate', onStart);
    view.addEventListener('did-navigate-in-page', onInPage);
    view.addEventListener('did-finish-load', onFinish);
    view.addEventListener('did-fail-load', onFinish);
  });
}

function newChatUrl(svc, text) {
  // Grok a Claude umí prompt předvyplnit z URL (?q=), ale jen
  // krátký (QUERY_PROMPT_MAX_LENGTH); dlouhý prompt jde
  // navigací na novou konverzaci + injekcí jako u ostatních.
  const queryUrl = queryPromptUrl(svc, text);
  if (queryUrl) return queryUrl;
  // Copilot bez jistého přihlášení: nová konverzace přes login
  // vstup, ne přes marketingovou landing stránku.
  if (svc.signInUrl && homeUrl(svc) === svc.signInUrl) {
    return svc.signInUrl;
  }
  return svc.newChat;
}

// Záložní odeslání uvnitř stránky: klik jen na viditelné
// tlačítko blízko vstupu s přesným popiskem (ne první tlačítko
// s podřetězcem send/start/run kdekoli na stránce), jinak rohová
// ikona composeru, jinak syntetický Enter do vstupu.
function buildSendScript() {
  return `(() => {
    const visibleButton = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' &&
        style.display !== 'none' && style.opacity !== '0';
    };
    const field = [...document.querySelectorAll(
      'textarea, [contenteditable], div[role="textbox"]')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const hint = ((el.getAttribute('placeholder') || '') + ' ' +
          (el.getAttribute('aria-label') || '')).toLowerCase();
        return r.width > 80 && r.height > 18 && visibleButton(el) &&
          el.getAttribute('contenteditable') !== 'false' &&
          el.type !== 'search' &&
          el.getAttribute('role') !== 'searchbox' &&
          !/search|hledat|e-?mail|password|heslo/.test(hint);
      })
      .sort((a, b) => b.getBoundingClientRect().width -
        a.getBoundingClientRect().width)[0];
    if (!field) return JSON.stringify('no-input');
    const fr = field.getBoundingClientRect();
    const nearInput = (r) =>
      r.left < fr.right + 90 && r.right > fr.left - 90 &&
      r.top < fr.bottom + 110 && r.bottom > fr.top - 90;
    const labelOf = (b) => ((b.getAttribute('aria-label') || '') + ' ' +
      (b.title || '') + ' ' + (b.textContent || ''))
      .toLowerCase().replace(/\\s+/g, ' ').trim();
    const excluded = (label) =>
      /new chat|new conversation|nový chat|nová konverzace|restart|running|prune|stop|zastavit|cancel|zrušit|attach|příloh|upload|microphone|mikrofon|voice|hlas|model|search|hledat|settings|nastavení|sign in|log in|download|feedback|zpětná vazba/
        .test(label);
    const buttons = [...document.querySelectorAll('button, [role="button"]')]
      .filter((b) => !b.disabled &&
        b.getAttribute('aria-disabled') !== 'true' &&
        visibleButton(b) && nearInput(b.getBoundingClientRect()));
    const scored = buttons.map((b) => {
      const label = labelOf(b);
      const r = b.getBoundingClientRect();
      let score = -1;
      if (label && excluded(label)) score = -1;
      else if (/^(send|odeslat|submit|send message|odeslat zprávu|ask|zeptat se|spustit|start|run|start agent|run agent)$/.test(label)) score = 100;
      else if (/^(create|vytvořit)( agent| task| úkol)?$/.test(label)) score = 80;
      else if (/^(send|odeslat)\\b/.test(label)) score = 85;
      else if (!label && r.width < 80 && r.height < 80 &&
               r.left > fr.left + fr.width / 2 &&
               r.top > fr.top - 40 && r.top < fr.bottom + 80) score = 70;
      else if (b.type === 'submit') score = 60;
      if (score >= 0) {
        score -= Math.hypot(r.right - fr.right, r.bottom - fr.bottom) / 8;
      }
      return { b, score, label };
    }).filter((c) => c.score >= 0).sort((a, b) => b.score - a.score);
    if (scored.length) {
      scored[0].b.click();
      return JSON.stringify(scored[0].label ? 'click' : 'corner-click');
    }
    field.focus();
    for (const type of ['keydown', 'keypress', 'keyup']) {
      field.dispatchEvent(new KeyboardEvent(type, {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
        bubbles: true, cancelable: true,
      }));
    }
    return JSON.stringify('enter');
  })()`;
}

async function sendToServiceNow(svc, text, mode = 'new') {
  const generation = paneGeneration[svc.id] || 0;
  const view = await ensureViewReady(svc);
  if (!view) return { ok: false, detail: t('pickAi'), url: '' };
  // Reset/vypnutí panelu během odesílání: staré view už neplatí.
  const stale = () => (paneGeneration[svc.id] || 0) !== generation ||
    views[svc.id] !== view;
  const resetResult = () => ({ ok: false, detail: t('resetPanel'), url: '' });
  if (stale()) return resetResult();
  const currentUrl = () => {
    try {
      const url = view.getURL();
      return isRememberedUrl(svc, url) ? stripPromptQuery(url) : '';
    } catch { return ''; }
  };
  // Copilot přes login vstup: po přihlášení se chat objeví až
  // po přesměrování, injekce na composer čeká déle než obvykle.
  const viaSignIn = mode === 'new' && svc.signInUrl &&
    homeUrl(svc) === svc.signInUrl;
  if (mode === 'new') {
    const targetUrl = newChatUrl(svc, text);
    const loaded = waitForLoad(view, viaSignIn ? 30000 : 20000, targetUrl);
    view.loadURL(targetUrl);
    await loaded;
    if (stale()) return resetResult();
  }
  // Follow-up: žádná navigace, prompt jde do aktuálního vlákna panelu.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let filled;
  const inputWaitMs = viaSignIn ? 45000 : 15000;
  const runFill = async () => {
    try {
      const raw = await execInView(view,
        buildInjectScript(text, svc.id, mode, { inputWaitMs }),
        inputWaitMs + 20000, 'inject');
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (err) {
      if (err.code === 'exec-timeout') {
        return { ok: false, detail: t('timeout') };
      }
      throw err;
    }
  };
  try {
    try {
      filled = await runFill();
    } catch {
      // Stránka mezitím navigovala; po ustálení zkus vyplnění znovu.
      await sleep(1500);
      filled = await runFill();
    }
  } catch (err) {
    // Stránka během injekce navigovala (auto-submit, nový chat) a
    // výsledek nešel přenést; ověř, jestli se zadání odeslalo.
    await sleep(1200);
    if (stale()) return resetResult();
    try {
      const sent = await execInView(view,
        buildCheckSentScript(text, newChatUrl(svc, text)), 8000,
        'check-sent');
      if (sent === true || sent === 'true') return { ok: true, detail: t('sent'), url: currentUrl() };
    } catch { /* stránka se ještě načítá */ }
    return { ok: false, detail: `fill: ${err.message || err}`, url: currentUrl() };
  }
  if (stale()) return resetResult();
  if (!filled.ok && filled.detail === t('timeout')) {
    // Injekce se do 30 s nevrátila — typicky stránka, která se
    // při prvním pokusu teprve donačítala na pozadí. Panel je
    // teď v popředí (sendToService fronta), takže jeden čerstvý
    // pokus má reálnou šanci; další opakování už by jen zdržovalo.
    diag('inject-retry', { service: svc.id, mode }, 'warn');
    await sleep(1000);
    try {
      filled = await runFill();
    } catch { /* zůstává původní timeout výsledek */ }
  }
  if (filled.ok) markGenerating(svc);
  if (!filled.ok) {
    diag('inject-failed', {
      service: svc.id, mode, detail: filled.detail,
      truncated: !!filled.truncated,
      heldLength: filled.heldLength, wantedLength: filled.wantedLength,
      valuePreview: filled.valuePreview,
    }, 'warn');
    return { ...filled, url: currentUrl() };
  }

  const checkSent = async () => {
    try {
      const sent = await execInView(view,
        buildCheckSentScript(text, filled.url), 8000, 'check-sent');
      return sent === true || sent === 'true';
    } catch { return false; }
  };
  // Grok/Claude můžou ?q= odeslat samy.
  await sleep(600);
  if (await checkSent()) return { ok: true, detail: t('sent') + (filled.debug ? ` (${filled.debug})` : ''), url: currentUrl() };

  // Enter jako první pokus a po refokusu vstupu: klik na špatné tlačítko
  // (příloha, přepínač) jinak sebere fokus a Enter pak nikam nejde —
  // přesně tak se zasekla debata u DeepSeeku.
  const attempts = [];
  attempts.push(['enter', async () => {
    try {
      await execInView(view, `(() => {
        const field = [...document.querySelectorAll(
          'textarea, [contenteditable], div[role="textbox"]')]
          .filter((el) => el.getBoundingClientRect().width > 80)
          .sort((a, b) => b.getBoundingClientRect().width -
            a.getBoundingClientRect().width)[0];
        if (field) field.focus();
        return true;
      })()`, 8000, 'focus-input');
    } catch { /* fokus zkusíme i tak */ }
    view.focus();
    view.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    view.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  }]);
  if (filled.button) {
    attempts.push(['click', () => {
      view.focus();
      view.sendInputEvent({ type: 'mouseDown', x: filled.button.x,
        y: filled.button.y, button: 'left', clickCount: 1 });
      view.sendInputEvent({ type: 'mouseUp', x: filled.button.x,
        y: filled.button.y, button: 'left', clickCount: 1 });
    }]);
  }
  attempts.push(['script', async () => {
    await execInView(view, buildSendScript(), 8000, 'send-script');
  }]);
  attempts.push(['ctrl-enter', () => {
    view.focus();
    view.sendInputEvent({ type: 'keyDown', keyCode: 'Enter',
      modifiers: ['control'] });
    view.sendInputEvent({ type: 'keyUp', keyCode: 'Enter',
      modifiers: ['control'] });
  }]);
  let lastError = null;
  const tried = [];
  for (const [name, attempt] of attempts) {
    if (stale()) return resetResult();
    try {
      await attempt();
    } catch (err) {
      lastError = `${name}: ${err.message || err}`;
      tried.push(`${name}:error`);
      continue;
    }
    await sleep(900);
    const sentNow = await checkSent();
    tried.push(`${name}:${sentNow ? 'ok' : 'no'}`);
    if (sentNow) {
      diag('send-attempts', {
        service: svc.id, mode, tried,
        button: filled.button || null,
      });
      return { ok: true, detail: t('sent') + (filled.debug ? ` (${filled.debug})` : ''), url: currentUrl() };
    }
  }
  diag('send-attempts', {
    service: svc.id, mode, tried, button: filled.button || null,
  }, 'warn');
  return {
    ok: false,
    detail: t('filledNotSent') + (lastError ? ` (${lastError})` : ''),
    url: currentUrl(),
  };
}

// Odesílání přes frontu (sendqueue.js): na mobilu a v desktop
// režimu tabs je vidět jeden panel, ostatní běží na pozadí, kde
// injekce i syntetické vstupy selhávají (log 1.5.15: broadcast
// do 9 AI, odeslaly se 2). Tam se odesílá sekvenčně a každý
// cílový panel jde před odesláním dopředu; broadcast, štafeta,
// arbitr i Pokračuj tím těží stejně, protože všechny volají
// sendToService. Čtení odpovědí (waitForAnswer/extractBlocks)
// frontou neprochází, takže capture frontu neblokuje. Desktop
// s více viditelnými panely posílá dál paralelně.
const enqueueSend = window.PolyMindSendQueue.createSendQueue({
  needsFront: () => IS_MOBILE || settings.pillBehavior === 'tabs',
  bringToFront: (svc) => {
    sendFrontId = svc.id;
    fullService = null;
    if (!IS_MOBILE && settings.pillBehavior === 'tabs') {
      for (const other of SERVICES) visible[other.id] = other.id === svc.id;
    } else {
      visible[svc.id] = true;
    }
    showOnMobile(svc);
    applyVisible();
    // Composer overlay na mobilu jinak nativní panely skrývá;
    // po dobu odesílání má cílový panel popředí i přes něj.
    if (IS_MOBILE) window.PolyMindMobile.setSendFront?.(svc.id);
    diag('send-front', { service: svc.id, mobile: IS_MOBILE });
  },
  clearFront: () => {
    sendFrontId = null;
    if (IS_MOBILE) window.PolyMindMobile.setSendFront?.(null);
    // Po uvolnění fronty tabs invariant znovu srovná panely.
    if (!IS_MOBILE && settings.pillBehavior === 'tabs') applyVisible();
  },
  // Krátké ustálení po přepnutí dopředu, ať nativní vrstva
  // panel skutečně zobrazí a timery stránky běží naplno.
  settle: () => new Promise((resolve) =>
    setTimeout(resolve, IS_MOBILE ? 350 : 50)),
});

function sendToService(svc, text, mode = 'new') {
  return enqueueSend(svc, () => sendToServiceNow(svc, text, mode));
}

// URL konverzací se po pár sekundách dočtou, protože nová vlákna
// dostanou vlastní adresu až po odeslání.
function refreshEntryUrls(entry) {
  setTimeout(() => {
    let changed = false;
    for (const target of entry.targets) {
      if (!target.ok) continue;
      const svc = SERVICES.find((svc2) => svc2.id === target.id);
      try {
        const url = views[target.id] ? views[target.id].getURL() : '';
        const cleanUrl = stripPromptQuery(url);
        if (svc && isRememberedUrl(svc, cleanUrl) &&
            cleanUrl !== target.url) {
          target.url = cleanUrl;
          changed = true;
        }
      } catch { /* panel mezitím zmizel */ }
    }
    if (changed) { saveHistory(); renderHistory(); }
  }, 4000);
}

// Záznam do historie. Pokračovat se stejnými AI není nová historie:
// navazující zpráva se zařadí pod spojenou konverzaci (nejnovější
// záznam se stejnou sadou AI) a ten se posune nahoru.
function recordHistory(mode, text, outcomes, extra = {}) {
  const ids = outcomes.map((o) => o.svc.id);
  if (mode === 'continue') {
    const existing = findContinueEntry(sendHistory, ids);
    if (existing) {
      existing.followUps = existing.followUps || [];
      existing.followUps.push({
        at: new Date().toISOString(), mode, prompt: text,
      });
      existing.updatedAt = new Date().toISOString();
      for (const outcome of outcomes) {
        const target = existing.targets.find((t2) => t2.id === outcome.svc.id);
        if (target) {
          target.ok = outcome.ok;
          if (outcome.url) target.url = stripPromptQuery(outcome.url);
        }
      }
      sendHistory = [existing, ...sendHistory.filter((e) => e !== existing)];
      saveHistory();
      renderHistory();
      refreshEntryUrls(existing);
      return existing;
    }
  }
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    at: new Date().toISOString(),
    mode,
    prompt: text,
    targets: outcomes.map((o) => ({
      id: o.svc.id, ok: o.ok,
      url: o.url ? stripPromptQuery(o.url) : '',
    })),
    followUps: [],
    ...extra,
  };
  sendHistory.unshift(entry);
  saveHistory();
  renderHistory();
  refreshEntryUrls(entry);
  return entry;
}


// --- Štafeta / debata -------------------------------------------------------
//
// Odpověď AI se zachytí z panelu bez API: před odesláním se nasnímají
// textové bloky stránky, po odeslání se čeká, až přibudou nové bloky
// a text se ustálí (a zmizí tlačítko Stop). Nové bloky = odpověď.

function buildExtractScript() {
  return `(() => {
    const blocks = [];
    const seen = new Set();
    let els = [...document.querySelectorAll(
      'main p, main li, main pre, main h1, main h2, main h3, main h4, ' +
      'main blockquote, main td, main th, [role="main"] p, [role="main"] li, ' +
      '[role="main"] pre')];
    if (!els.length) {
      els = [...document.querySelectorAll('p, li, pre, h1, h2, h3, h4, blockquote, td, th')];
    }
    // Některé weby (Kimi) mají odstavce v div/span, ne v <p>: přidat
    // listové textové bloky, jinak zachycení vidí jen nadpisy.
    const inlineTags = new Set(['A', 'STRONG', 'EM', 'CODE', 'SPAN', 'BR', 'B', 'I', 'SUP', 'SUB']);
    // Kimi nemá odpověď v <main> — z logu: snapshotBlocks 1–4 a zachycen
    // jen nadpis odpovědi. Listové bloky proto hledat v celém dokumentu,
    // jen vynechat navigaci, postranní panel a ovládací prvky.
    const leaf = [...document.querySelectorAll('div, span')]
      .filter((el) => {
        if (el.closest('nav, aside, header, footer, button, [role="navigation"], [role="menu"], [role="complementary"]')) return false;
        if (el.querySelector('textarea, [contenteditable], input, button')) return false;
        if ([...el.children].some((child) => !inlineTags.has(child.tagName))) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 180 || r.height === 0) return false;
        const text = (el.innerText || el.textContent || '').trim();
        return text.length >= 40;
      });
    els = [...els, ...leaf]
      .sort((a, b) => (a.compareDocumentPosition(b) &
        Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
    let lastBlockEl = null;
    for (const el of els) {
      if (el.closest('nav, aside, header, footer, button, [role="navigation"]')) continue;
      if (el.tagName === 'LI' && el.querySelector('p')) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const text = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ');
      if (!text || seen.has(text)) continue;
      // Blok obsažený v už zařazeném (nebo naopak) nepřidávat dvakrát.
      if (blocks.some((kept) => kept.includes(text) || text.includes(kept))) continue;
      seen.add(text);
      blocks.push(text.slice(0, 6000));
      lastBlockEl = el;
    }
    // Generování = viditelné Stop jen v blízkosti composeru nebo
    // poslední odpovědi. Cizí Stop tlačítko jinde na stránce
    // (jiná konverzace, přehrávač, nastavení) capture neblokuje.
    const composer = [...document.querySelectorAll(
      'textarea, [contenteditable], div[role="textbox"]')]
      .filter((el) => el.getBoundingClientRect().width > 80)
      .sort((a, b) => b.getBoundingClientRect().width -
        a.getBoundingClientRect().width)[0];
    const anchors = [composer, lastBlockEl]
      .filter(Boolean)
      .map((el) => el.getBoundingClientRect());
    const nearAnchor = (r) => anchors.some((a) =>
      r.left < a.right + 120 && r.right > a.left - 120 &&
      r.top < a.bottom + 160 && r.bottom > a.top - 160);
    const generating = anchors.length > 0 &&
      [...document.querySelectorAll('button, [role="button"]')]
      .some((b) => {
        const r = b.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || !nearAnchor(r)) {
          return false;
        }
        const style = getComputedStyle(b);
        if (style.visibility === 'hidden' ||
            style.display === 'none' || style.opacity === '0') {
          return false;
        }
        const label = ((b.getAttribute('aria-label') || '') + ' ' +
          (b.title || '') + ' ' + (b.textContent || ''))
          .toLowerCase().replace(/\\s+/g, ' ').trim();
        if (/^(stop|zastavit|přerušit|arrêter|detener|parar|остановить)\\b/.test(label)) {
          return true;
        }
        // Ikonové Stop bez popisku: třída se stop tokenem.
        return !label && typeof b.className === 'string' &&
          /(^|[\\s_-])stop([\\s_-]|$)/i.test(b.className);
      });
    return JSON.stringify({ blocks: blocks.slice(-160), generating });
  })()`;
}

async function extractBlocks(svc) {
  const view = await ensureViewReady(svc);
  if (!view) return { blocks: [] };
  const raw = await execInView(view, buildExtractScript(), 10000,
    'extract');
  return typeof raw === 'string' ? JSON.parse(raw) : raw;
}

async function waitForAnswer(svc, promptText, before, token) {
  const normalizedPrompt = promptText.replace(/\s+/g, ' ');
  const started = Date.now();
  const generation = paneGeneration[svc.id] || 0;
  let lastText = '';
  let stable = 0;
  let sawGenerating = false;
  // Zrušení (Stop relay/arbitr) i reset panelu musí čekání
  // ukončit hned, ne až po dalším pollu / timeoutu skriptu.
  const checkCancelled = () => {
    if (token?.cancelled) throw { cancelled: true };
    if ((paneGeneration[svc.id] || 0) !== generation) {
      throw new Error(t('resetPanel'));
    }
  };
  const sleepCancellable = async (ms) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      checkCancelled();
      await new Promise((r) =>
        setTimeout(r, Math.min(100, until - Date.now())));
    }
    checkCancelled();
  };
  while (Date.now() - started < 300000) {
    checkCancelled();
    await sleepCancellable(1500);
    let data;
    try {
      data = await extractBlocks(svc);
    } catch (err) {
      checkCancelled();
      continue; // stránka naviguje / extract timeout, zkus znovu
    }
    checkCancelled();
    if (data.generating) sawGenerating = true;
    // Stavové texty panelu (Thought for…, Working…, Searching…
    // vč. lokalizací) nejsou odpověď; heading-only capture
    // (1 blok ≤160 znaků) se nepřijme jako hotová odpověď.
    const fresh = (data.blocks || []).filter((block) =>
      !before.has(block) && !isStatusBlock(block) &&
      !(block.length >= 12 && normalizedPrompt.includes(block.slice(0, 60))));
    const text = fresh.join('\n\n').trim();
    if (text && text === lastText && !data.generating) {
      stable++;
    } else {
      stable = 0;
      if (text) lastText = text;
    }
    if (captureReady({ blocks: fresh.length, text,
        generating: !!data.generating, stablePolls: stable,
        sawGenerating })) {
      diag('relay-capture', {
        service: svc.id,
        waitMs: Date.now() - started,
        blocks: fresh.length,
        length: text.length,
        preview: text.slice(0, 400),
      });
      return text;
    }
    if (!text && !data.generating && Date.now() - started > 120000) break;
  }
  checkCancelled();
  diag('relay-capture-failed', {
    service: svc.id,
    waitMs: Date.now() - started,
    lastLength: lastText.length,
    lastPreview: lastText.slice(0, 400),
  }, 'warn');
  throw new Error(t('timeout'));
}

function relayTemplates() {
  if (currentLocale === 'cs') {
    return {
      steps: { answer: 'odpověď', critique: 'kritika', fix: 'oprava', argument: 'příspěvek' },
      critique: (topic, answer) =>
        `Původní zadání:\n${topic}\n\nOdpověď jiného AI:\n${answer}\n\n` +
        'Zkritizuj tuto odpověď: najdi chyby, slabá místa a co v ní chybí. ' +
        'Buď konkrétní a stručný, odpověď zatím nepřepisuj.',
      fix: (critique) =>
        `Kritika tvé předchozí odpovědi:\n${critique}\n\n` +
        'Oprav svou odpověď podle kritiky a napiš finální verzi. ' +
        'Na začátku stručně shrň, co jsi změnil.',
      stance: (topic) =>
        `${topic}\n\nZaujmi k tématu jasné stanovisko a obhaj ho konkrétními argumenty.`,
      opposite: (topic, prev) =>
        `Téma:\n${topic}\n\nPředchozí příspěvek oponenta:\n${prev}\n\n` +
        'Zaujmi opačné stanovisko, vyvrať oponentovy argumenty a obhaj svou pozici. Buď konkrétní.',
      rebut: (topic, prev) =>
        `Téma:\n${topic}\n\nPředchozí příspěvek oponenta:\n${prev}\n\n` +
        'Reaguj na oponenta: vyvrať jeho argumenty a dál obhaj své původní stanovisko. Neopakuj se.',
    };
  }
  return {
    steps: { answer: 'answer', critique: 'critique', fix: 'fix', argument: 'argument' },
    critique: (topic, answer) =>
      `Original task:\n${topic}\n\nAnother AI's answer:\n${answer}\n\n` +
      'Critique this answer: find errors, weak points and what is missing. ' +
      'Be specific and concise, do not rewrite the answer yet.',
    fix: (critique) =>
      `Critique of your previous answer:\n${critique}\n\n` +
      'Fix your answer according to the critique and write the final version. ' +
      'Start with a brief summary of what you changed.',
    stance: (topic) =>
      `${topic}\n\nTake a clear stance on the topic and defend it with concrete arguments.`,
    opposite: (topic, prev) =>
      `Topic:\n${topic}\n\nYour opponent's previous argument:\n${prev}\n\n` +
      'Take the opposite stance, refute the opponent\'s arguments and defend your position. Be specific.',
    rebut: (topic, prev) =>
      `Topic:\n${topic}\n\nYour opponent's previous argument:\n${prev}\n\n` +
      'Respond to your opponent: refute their arguments and keep defending your original stance. Do not repeat yourself.',
  };
}

const relayStopBtn = document.getElementById('relay-stop');
let relayToken = null;
relayStopBtn.addEventListener('click', () => {
  if (relayToken) relayToken.cancelled = true;
});

async function runRelay(topic, targets) {
  const style = relayStyle;
  const rounds = relayRounds;
  const tpl = relayTemplates();
  const token = { cancelled: false };
  relayToken = token;
  fullService = null;
  for (const svc of targets) visible[svc.id] = true;
  showOnMobile(targets[0]);
  applyVisible();
  sendBtn.disabled = true;
  relayStopBtn.hidden = false;

  diag('relay-start', {
    style, rounds, services: targets.map((svc) => svc.id),
    topicLength: topic.length, topicPreview: topic.slice(0, 200),
  });
  const relayResultData = {
    at: new Date().toISOString(), topic, style, rounds, turns: [],
  };
  saveRelayResult(relayResultData);
  const entry = recordHistory('relay', topic,
    targets.map((svc) => ({ svc, ok: false, url: '' })),
    { relay: { style, rounds } });
  const used = new Set();
  const truncate = (text) => text.length > 10000
    ? `${text.slice(0, 10000)}\n…` : text;

  const turn = async (svc, step, prompt) => {
    if (token.cancelled) throw { cancelled: true };
    statusEl.textContent = t('relayTurn', { name: svc.name, step: tpl.steps[step] });
    let before = new Set();
    try {
      before = new Set((await extractBlocks(svc)).blocks || []);
    } catch { /* snímek se nepovedl, diff bude od prázdna */ }
    const mode = used.has(svc.id) ? 'continue' : 'new';
    used.add(svc.id);
    diag('relay-turn', {
      service: svc.id, step, mode, promptLength: prompt.length,
      snapshotBlocks: before.size,
    });
    const result = await sendToService(svc, prompt, mode);
    diag('send-result', {
      service: svc.id, mode, ok: !!result.ok,
      detail: result.detail, url: result.url, via: 'relay',
    }, result.ok ? 'info' : 'warn');
    const target = entry.targets.find((t2) => t2.id === svc.id);
    if (target) {
      target.ok = !!result.ok;
      if (result.url) target.url = result.url;
    }
    if (!result.ok) {
      const err = new Error(result.detail || '');
      err.svc = svc;
      throw err;
    }
    statusEl.textContent = t('relayWaiting', { name: svc.name });
    const turnStart = Date.now();
    let answer;
    try {
      answer = await waitForAnswer(svc, prompt, before, token);
    } catch (err) {
      if (!err.cancelled) err.svc = svc;
      throw err;
    }
    relayResultData.turns.push({
      name: svc.name, step: tpl.steps[step],
      ms: Date.now() - turnStart, answer,
    });
    saveRelayResult(relayResultData);
    entry.result = relayResultData;
    // Plná odpověď je jednou v entry.result; follow-up nese jen
    // popisek tahu, ne druhou kopii textu.
    entry.followUps.push({
      at: new Date().toISOString(),
      mode: 'relay',
      prompt: `${svc.name} · ${tpl.steps[step]}`,
    });
    entry.updatedAt = new Date().toISOString();
    saveHistory();
    renderHistory();
    return answer;
  };

  try {
    if (style === 'chain') {
      const author = targets[0];
      const critics = targets.slice(1);
      let answer = await turn(author, 'answer', topic);
      for (let round = 0; round < rounds; round++) {
        const critic = critics[round % critics.length];
        const critique = await turn(critic, 'critique',
          tpl.critique(topic, truncate(answer)));
        answer = await turn(author, 'fix', tpl.fix(truncate(critique)));
      }
    } else {
      // Strop tahů debaty = kola × počet AI (max 10 × 9), ne
      // tichých 20: uživatel kola nastavil, počet tahů se loguje
      // a ukáže v závěrečném statusu.
      const totalTurns = rounds * targets.length;
      diag('relay-debate-turns', { totalTurns, rounds,
        targets: targets.length });
      let prev = '';
      for (let i = 0; i < totalTurns; i++) {
        const svc = targets[i % targets.length];
        const prompt = i === 0 ? tpl.stance(topic)
          : i === 1 ? tpl.opposite(topic, truncate(prev))
            : tpl.rebut(topic, truncate(prev));
        prev = await turn(svc, 'argument', prompt);
      }
    }
    diag('relay-done', { style, rounds });
    statusEl.textContent = t('relayDone') + (style === 'debate'
      ? ` (${rounds * targets.length})` : '');
    // Koncept v composeru mazat jen když se během běhu nezměnil.
    if (promptEl.value.trim() === topic) promptEl.value = '';
  } catch (err) {
    if (err && err.cancelled) {
      diag('relay-cancelled', { style });
      statusEl.textContent = t('relayCancelled');
    } else {
      diag('relay-failed', {
        style, service: err && err.svc ? err.svc.id : null,
        detail: (err && err.message) || String(err),
      }, 'warn');
      statusEl.textContent = t('relayFailed', {
        name: err && err.svc ? err.svc.name : '?',
        detail: (err && err.message) || String(err),
      });
    }
  } finally {
    relayToken = null;
    relayStopBtn.hidden = true;
    sendBtn.disabled = false;
    refreshEntryUrls(entry);
    setTimeout(() => targets.forEach(refreshUsage), 3000);
  }
}


// --- Pokračuj: přenos celé konverzace do jiné AI ----------------------------

function buildContinueMenu(source, menu, btn) {
  menu.innerHTML = '';
  const targets = settings.order
    .map((id) => SERVICES.find((s) => s.id === id))
    .filter((s) => s && s.ai && s.id !== source.id && isEnabled(s));
  for (const target of targets) {
    const item = document.createElement('button');
    item.setAttribute('role', 'menuitem');
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.setProperty('--svc', target.color);
    const name = document.createElement('span');
    name.textContent = target.name;
    item.append(dot, name);
    item.addEventListener('click', () => continueConversation(source, target, btn));
    menu.appendChild(item);
  }
}

// Celá konverzace z otevřené obrazovky panelu: nejdřív známé kontejnery
// zpráv (s rolí), jinak textové bloky jako u štafety, jen všechny.
function buildTranscriptScript() {
  const userLabel = currentLocale === 'cs' ? 'Uživatel' : 'User';
  const assistantLabel = currentLocale === 'cs' ? 'Asistent' : 'Assistant';
  return `(() => {
    const USER = ${JSON.stringify(userLabel)};
    const ASSISTANT = ${JSON.stringify(assistantLabel)};
    const clean = (el) => (el.innerText || el.textContent || '')
      .replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
    const visibleEl = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    let messages = [...document.querySelectorAll(
      '[data-message-author-role], [data-testid="user-message"], ' +
      '[data-testid="assistant-message"], [data-content="user-message"], ' +
      '[data-content="ai-message"], message-content, .message-bubble')];
    messages = messages.filter((el) => visibleEl(el) &&
      !el.closest('nav, aside, header, footer') &&
      !messages.some((other) => other !== el && el.contains(other)));
    if (messages.length >= 2) {
      const parts = [];
      for (const el of messages) {
        const text = clean(el);
        if (!text) continue;
        const role = el.getAttribute('data-message-author-role') ||
          el.getAttribute('data-testid') || el.getAttribute('data-content') || '';
        const label = /user/.test(role) ? USER
          : /assistant|ai-message/.test(role) ? ASSISTANT : '';
        parts.push(label ? label + ': ' + text : text);
      }
      if (parts.join('').length >= 20) {
        return JSON.stringify({ text: parts.join('\\n\\n') });
      }
    }
    const blocks = [];
    const seen = new Set();
    let els = [...document.querySelectorAll(
      'main p, main li, main pre, main h1, main h2, main h3, main h4, ' +
      'main blockquote, main td, main th, [role="main"] p, [role="main"] li, ' +
      '[role="main"] pre')];
    if (!els.length) {
      els = [...document.querySelectorAll('p, li, pre, h1, h2, h3, h4, blockquote, td, th')];
    }
    // Fallback jako u capture: odstavce v div/span (Kimi) jinak
    // transcript vidí jen nadpisy nebo nic.
    const inlineTags = new Set(['A', 'STRONG', 'EM', 'CODE', 'SPAN', 'BR', 'B', 'I', 'SUP', 'SUB']);
    const leaf = [...document.querySelectorAll('div, span')]
      .filter((el) => {
        if (el.closest('nav, aside, header, footer, button, [role="navigation"], [role="menu"], [role="complementary"]')) return false;
        if (el.querySelector('textarea, [contenteditable], input, button')) return false;
        if ([...el.children].some((child) => !inlineTags.has(child.tagName))) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 180 || r.height === 0) return false;
        return clean(el).length >= 20;
      });
    els = [...els, ...leaf]
      .sort((a, b) => (a.compareDocumentPosition(b) &
        Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
    for (const el of els) {
      if (el.closest('nav, aside, header, footer, button, [role="navigation"]')) continue;
      if (el.tagName === 'LI' && el.querySelector('p')) continue;
      if (!visibleEl(el)) continue;
      const text = clean(el);
      if (!text || seen.has(text)) continue;
      if (blocks.some((kept) => kept.includes(text) || text.includes(kept))) continue;
      seen.add(text);
      blocks.push(text);
    }
    return JSON.stringify({ text: blocks.join('\\n\\n') });
  })()`;
}

async function continueConversation(source, target, btn) {
  if (IS_MOBILE) document.activeElement?.blur();
  const originalLabel = `${t('continueButton')} ▴`;
  btn.disabled = true;
  btn.textContent = '…';
  statusEl.textContent = t('continueSending', { from: source.name, to: target.name });
  try {
    const sourceView = await ensureViewReady(source);
    const raw = await execInView(sourceView, buildTranscriptScript(),
      15000, 'transcript');
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    let transcript = ((data && data.text) || '').trim();
    diag('continue-extract', {
      from: source.id, to: target.id, length: transcript.length,
      preview: transcript.slice(0, 400),
    });
    if (transcript.length < 20) {
      statusEl.textContent = t('conversationEmpty', { from: source.name });
      btn.textContent = originalLabel;
      return;
    }
    if (transcript.length > 24000) {
      transcript = `${transcript.slice(0, 8000)}\n\n[…]\n\n${transcript.slice(-16000)}`;
    }
    const prompt = currentLocale === 'cs'
      ? `Následující konverzace proběhla s AI asistentem ${source.name}. ` +
        'Převezmi ji a pokračuj v ní jako bys ji vedl ty: stručně shrň, ' +
        'kde jsme skončili, a navrhni další krok.\n\n' +
        `--- Začátek konverzace ---\n${transcript}\n--- Konec konverzace ---`
      : `The following conversation took place with the AI assistant ${source.name}. ` +
        'Take it over and continue it as if you had led it: briefly summarize ' +
        'where we left off and suggest the next step.\n\n' +
        `--- Conversation start ---\n${transcript}\n--- Conversation end ---`;
    fullService = null;
    visible[target.id] = true;
    showOnMobile(target);
    applyVisible();
    const result = await sendToService(target, prompt, 'new');
    diag('send-result', {
      service: target.id, mode: 'new', ok: !!result.ok,
      detail: result.detail, url: result.url, via: 'continue',
      from: source.id,
    }, result.ok ? 'info' : 'warn');
    recordHistory('new',
      `${t('continueButton')}: ${source.name} → ${target.name}`,
      [{ svc: target, ok: !!result.ok, url: result.url || '' }]);
    if (result.ok) {
      statusEl.textContent = t('continueSent', { to: target.name });
      btn.textContent = `${target.name} ✓`;
    } else {
      statusEl.textContent = t('continueFailed',
        { to: target.name, detail: result.detail || '' });
      btn.textContent = originalLabel;
    }
    setTimeout(() => refreshUsage(target), 3000);
  } catch (err) {
    statusEl.textContent = t('continueFailed',
      { to: target.name, detail: (err && err.message) || String(err) });
    btn.textContent = originalLabel;
  } finally {
    btn.disabled = false;
    setTimeout(() => { btn.textContent = originalLabel; }, 3000);
  }
}

let sendPromptRunning = false;
async function sendPrompt() {
  // Guard běhu: Ctrl+Enter / klik během odesílání (vč. štafety a
  // arbitra, kde je tlačítko disabled, ale zkratka ne) nesmí
  // spustit druhé odeslání téhož promptu.
  if (sendPromptRunning) return;
  sendPromptRunning = true;
  try {
    await sendPromptNow();
  } finally {
    sendPromptRunning = false;
    sendBtn.disabled = false;
  }
}
async function sendPromptNow() {
  const submittedValue = promptEl.value;
  const text = submittedValue.trim();
  const targets = settings.order
    .map((id) => SERVICES.find((s) => s.id === id))
    .filter((s) => s && s.ai && isEnabled(s) && sendTo[s.id]);
  if (!text) { statusEl.textContent = t('writePromptFirst'); promptEl.focus(); return; }
  if (!targets.length) { statusEl.textContent = t('pickAi'); return; }
  if (composerMode === 'relay') {
    if (targets.length < 2) { statusEl.textContent = t('relayNeedTwo'); return; }
    await runRelay(text, targets);
    return;
  }
  if (composerMode === 'arbiter') {
    await runArbiter(text, targets);
    return;
  }

  // Cílové AI musí být vidět, ať je vidět, co se v nich děje.
  fullService = null;
  for (const svc of targets) visible[svc.id] = true;
  showOnMobile(targets[0]);
  applyVisible();

  const mode = composerMode;
  sendBtn.disabled = true;
  statusEl.textContent = t('sendingTo', { names: targets.map((s) => s.name).join(', ') });
  const outcomes = await Promise.all(targets.map(async (svc) => {
    try {
      const r = await sendToService(svc, text, mode);
      return { svc, ok: !!r.ok, detail: r.detail, url: r.url || '' };
    } catch (err) {
      return { svc, ok: false, detail: err.message || String(err), url: '' };
    }
  }));
  for (const outcome of outcomes) {
    diag('send-result', {
      service: outcome.svc.id, mode, ok: outcome.ok,
      detail: outcome.detail, url: outcome.url, via: 'broadcast',
      promptLength: text.length, promptPreview: text.slice(0, 200),
    }, outcome.ok ? 'info' : 'warn');
  }
  const results = outcomes.map((o) => `${o.svc.name} ${o.ok ? '✓' : '✗'} ${o.detail}`);
  statusEl.textContent = results.join(' · ');
  // Po sekvenčním odesílání (mobil/tabs) nech v popředí poslední
  // úspěšný panel, jinak první cíl; s otevřeným composerem se
  // ukáže, až ho uživatel zavře.
  if (IS_MOBILE || settings.pillBehavior === 'tabs') {
    const lastOk = [...outcomes].reverse().find((o) => o.ok);
    const frontSvc = lastOk ? lastOk.svc : targets[0];
    if (!IS_MOBILE) {
      for (const other of SERVICES) visible[other.id] = other.id === frontSvc.id;
    }
    showOnMobile(frontSvc);
    applyVisible();
  }

  recordHistory(mode, text, outcomes);
  watchAllDone(outcomes.filter((o) => o.ok).map((o) => o.svc));

  setTimeout(() => targets.forEach(refreshUsage), 3000);
  sendBtn.disabled = false;
  // Mazat jen nezměněný koncept; co uživatel mezitím napsal, zůstává.
  if (outcomes.every((o) => o.ok) &&
      promptEl.value === submittedValue) {
    promptEl.value = '';
  }
}

sendBtn.addEventListener('click', sendPrompt);
promptEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    sendPrompt();
  }
});

// --- Zkratky --------------------------------------------------------------

function toggleService(index) {
  const orderedAi = settings.order
    .map((id) => SERVICES.find((s) => s.id === id))
    .filter((svc) => svc && svc.ai && isEnabled(svc));
  const svc = orderedAi[index];
  if (!svc) return;
  onShowToggle(svc, !isShown(svc));
}

window.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey)) return;
  if (event.key === '0') { setPolymindOpen(!polymindOpen, true); return; }
  const index = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].indexOf(event.key);
  if (index >= 0) toggleService(index);
});

// Zkratky zachycené v hlavním procesu, když je fokus uvnitř webview.
window.desktop?.onToggleService(toggleService);
window.desktop?.onTogglePolymind?.(() => setPolymindOpen(!polymindOpen, true));

// --- Využití limitů (bublina po najetí) -----------------------------------
//
// Procenta se nezobrazují přímo v tlačítkách; po najetí na pilulku AI
// (nebo název panelu) se ukáže bublina s využitím a časem obnovení.
// Data čteme uvnitř panelu služby, stejným endpointem jako její vlastní
// webové UI, s přihlášením uživatele — nikam neodcházejí. Kde endpoint
// neznáme, hledáme procenta v textu stránky (třeba v nastavení služby).

function fmtPercent(value) {
  if (!Number.isFinite(value)) return '– %';
  const v = Math.max(0, Math.min(100, value));
  const formatted = new Intl.NumberFormat(currentLocale, {
    maximumFractionDigits: v > 0 && v < 10 ? 1 : 0,
  }).format(v);
  return `${formatted} %`;
}

function fmtReset(reset) {
  if (!reset) return null;
  if (typeof reset === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(reset)) return reset;
  const date = new Date(reset);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(currentLocale, {
    weekday: 'short', day: 'numeric', month: 'numeric',
    hour: '2-digit', minute: '2-digit',
  }).format(date);
}

function setUsage(id, usage) {
  usageState[id] = usage && usage.at ? usage
    : { ...usage, at: Date.now() };
  if (tooltipServiceId === id && tooltipVisible) renderUsageTooltip();
}
// Zastaralé usage číslo se označí, po hodině skryje: starý údaj
// bez označení vypadá jako aktuální limit.
const USAGE_STALE_MS = 10 * 60 * 1000;
const USAGE_HIDE_MS = 60 * 60 * 1000;

// --- Bublina ---------------------------------------------------------------

let tooltipServiceId = null;
let tooltipAnchor = null;
let tooltipVisible = false;
let tooltipShowTimer = null;
let tooltipHideTimer = null;

function renderUsageTooltip() {
  const svc = SERVICES.find((s) => s.id === tooltipServiceId);
  if (!svc || !tooltipAnchor || !window.desktop?.usageTooltipShow) return;
  const usage = usageState[svc.id];
  const ageMs = usage?.at ? Date.now() - usage.at : Infinity;
  const hideStale = ageMs > USAGE_HIDE_MS;
  const stale = !!usage?.stale || ageMs > USAGE_STALE_MS;
  const note = hideStale ? null
    : stale ? [usage?.note, t('usageStale')].filter(Boolean).join(' · ')
    : usage?.note || null;
  const lines = (!hideStale && usage && Array.isArray(usage.lines)
    ? usage.lines : []).map((line) => ({
    label: line.label,
    percent: line.percent,
    percentText: fmtPercent(line.percent),
    resetText: line.reset ? t('resetsAt', { time: fmtReset(line.reset) }) : null,
  }));
  const rect = tooltipAnchor.getBoundingClientRect();
  const height = 84 + (lines.length
    ? lines.reduce((sum, line) => sum + (line.resetText ? 58 : 42), 0) +
      (note ? 22 : 0)
    : 62);
  tooltipVisible = true;
  window.desktop.usageTooltipShow({
    name: svc.name,
    color: svc.color,
    lines,
    note,
    emptyText: t('usageUnknown'),
    x: rect.left - 10,
    y: rect.bottom + 2,
    height,
  });
}

function hideUsageTooltip() {
  tooltipVisible = false;
  tooltipServiceId = null;
  tooltipAnchor = null;
  window.desktop?.usageTooltipHide?.();
}

const usageLastRefresh = {};
function attachUsageHover(el, svc) {
  el.addEventListener('mouseenter', () => {
    clearTimeout(tooltipHideTimer);
    tooltipServiceId = svc.id;
    tooltipAnchor = el;
    const last = usageLastRefresh[svc.id] || 0;
    if (!usageState[svc.id] || Date.now() - last > 60000) {
      refreshUsage(svc);
    }
    // Když už bublina svítí, jen přepneme obsah; jinak krátká prodleva,
    // aby při přejetí přes pilulky neblikala.
    clearTimeout(tooltipShowTimer);
    if (tooltipVisible) renderUsageTooltip();
    else tooltipShowTimer = setTimeout(renderUsageTooltip, 280);
  });
  el.addEventListener('mouseleave', () => {
    clearTimeout(tooltipShowTimer);
    clearTimeout(tooltipHideTimer);
    tooltipHideTimer = setTimeout(hideUsageTooltip, 180);
  });
}

// Skript spuštěný uvnitř stránky služby;
// vrací { lines: [{ label, percent, reset }], note } nebo null.
function buildUsageScript(svc) {
  const providers = {
    claude: `
      if (location.hostname.endsWith('claude.ai')) {
        const orgs = await (await fetch('/api/organizations', { credentials: 'include' })).json();
        const org = Array.isArray(orgs) ? orgs[0] : null;
        if (org && org.uuid) {
          const u = await (await fetch('/api/organizations/' + org.uuid + '/usage',
            { credentials: 'include' })).json();
          const pct = (w) => {
            const v = w && w.utilization;
            return Number.isFinite(v) ? (v < 1 ? v * 100 : v) : null;
          };
          const lines = [];
          const five = pct(u.five_hour), week = pct(u.seven_day);
          if (five !== null) lines.push({ label: ${JSON.stringify(t('fiveHour'))}, percent: five,
            reset: u.five_hour.resets_at || null });
          if (week !== null) lines.push({ label: ${JSON.stringify(t('weeklyLimit'))}, percent: week,
            reset: u.seven_day.resets_at || null });
          if (lines.length) return { lines };
        }
      }`,
    chatgpt: `
      if (location.hostname.endsWith('chatgpt.com')) {
        const session = await (await fetch('/api/auth/session', { credentials: 'include' })).json();
        if (session && session.accessToken) {
          for (const path of ['/backend-api/wham/usage', '/backend-api/codex/usage']) {
            const res = await fetch(path, {
              credentials: 'include',
              headers: { Authorization: 'Bearer ' + session.accessToken },
            });
            if (!res.ok) continue;
            const u = await res.json();
            const lines = [];
            const win = (w, label) => {
              if (w && Number.isFinite(w.used_percent)) {
                lines.push({ label, percent: w.used_percent,
                  reset: w.reset_at ? w.reset_at * 1000 : null });
              }
            };
            win(u.rate_limit && u.rate_limit.primary_window, ${JSON.stringify(t('fiveHour'))});
            win(u.rate_limit && u.rate_limit.secondary_window, ${JSON.stringify(t('weeklyLimit'))});
            if (lines.length) return { lines, note: ${JSON.stringify(t('chatgptNote'))} };
          }
        }
      }`,
    cursor: `
      if (location.hostname.endsWith('cursor.com')) {
        const res = await fetch('/api/usage-summary', { credentials: 'include' });
        if (res.ok) {
          const u = await res.json();
          const plan = u.individualUsage && u.individualUsage.plan;
          const overall = u.individualUsage && u.individualUsage.overall;
          const reset = u.billingCycleEnd || (plan && plan.billingCycleEnd) || null;
          const lines = [];
          if (plan && Number.isFinite(plan.totalPercentUsed)) {
            lines.push({ label: ${JSON.stringify(t('planTotal'))}, percent: plan.totalPercentUsed, reset });
            if (Number.isFinite(plan.autoPercentUsed)) {
              lines.push({ label: ${JSON.stringify(t('cursorModels'))}, percent: plan.autoPercentUsed, reset });
            }
            if (Number.isFinite(plan.apiPercentUsed)) {
              lines.push({ label: ${JSON.stringify(t('otherModels'))}, percent: plan.apiPercentUsed, reset });
            }
            return { lines, note: ${JSON.stringify(t('billingPeriod'))} };
          }
          if (overall && overall.limit > 0) {
            return { lines: [{ label: ${JSON.stringify(t('planTotal'))},
              percent: (overall.used / overall.limit) * 100, reset }] };
          }
        }
      }`,
    grok: `
      if (location.hostname.endsWith('grok.com')) {
        const lines = [];
        // Týdenní limit Premium: stejný gRPC-web endpoint jako Nastavení → Využití.
        try {
          const frame = new Uint8Array([0, 0, 0, 0, 0]);
          const res = await fetch('/grok_api_v2.GrokBuildBilling/GetGrokCreditsConfig', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/grpc-web+proto', 'X-Grpc-Web': '1' },
            body: frame,
          });
          if (res.ok) {
            const buf = new Uint8Array(await res.arrayBuffer());
            const readVarint = (b, pos) => {
              let value = 0n, shift = 0n;
              while (pos < b.length) {
                const byte = b[pos++];
                value |= BigInt(byte & 0x7f) << shift;
                if (!(byte & 0x80)) break;
                shift += 7n;
              }
              return [value, pos];
            };
            const fields = (b) => {
              const out = [];
              let pos = 0;
              while (pos < b.length) {
                let tag; [tag, pos] = readVarint(b, pos);
                const num = Number(tag >> 3n), wire = Number(tag & 7n);
                if (wire === 0) { let v; [v, pos] = readVarint(b, pos); out.push([num, wire, v]); }
                else if (wire === 5) { out.push([num, wire, b.slice(pos, pos + 4)]); pos += 4; }
                else if (wire === 1) { out.push([num, wire, b.slice(pos, pos + 8)]); pos += 8; }
                else if (wire === 2) {
                  let len; [len, pos] = readVarint(b, pos);
                  out.push([num, wire, b.slice(pos, pos + Number(len))]);
                  pos += Number(len);
                } else break;
              }
              return out;
            };
            // gRPC-web rámce: 1 B příznak + 4 B délka; příznak 0x80 = trailer.
            let pos = 0, message = null;
            while (pos + 5 <= buf.length) {
              const flag = buf[pos];
              const len = (buf[pos + 1] << 24) | (buf[pos + 2] << 16) |
                (buf[pos + 3] << 8) | buf[pos + 4];
              if (!(flag & 0x80)) message = buf.slice(pos + 5, pos + 5 + len);
              pos += 5 + len;
            }
            if (message) {
              const top = fields(message);
              const configField = top.find(([n, w]) => n === 1 && w === 2);
              if (configField) {
                const config = fields(configField[2]);
                let percent = null, reset = null;
                for (const [num, wire, value] of config) {
                  if (num === 1 && wire === 5) {
                    percent = new DataView(value.buffer, value.byteOffset, 4).getFloat32(0, true);
                  }
                  if ((num === 5 || num === 8) && wire === 2) {
                    const inner = fields(value);
                    const tsField = num === 5
                      ? inner.find(([n, w]) => n === 1 && w === 0)
                      : null;
                    const endField = num === 8
                      ? inner.find(([n, w]) => n === 3 && w === 2)
                      : null;
                    const ts = tsField || (endField
                      ? fields(endField[2]).find(([n, w]) => n === 1 && w === 0)
                      : null);
                    if (ts) reset = Number(ts[2]) * 1000;
                  }
                }
                if (Number.isFinite(percent)) {
                  lines.push({ label: ${JSON.stringify(t('weeklyLimit'))}, percent, reset });
                }
              }
            }
          }
        } catch (e) { /* zkusíme aspoň dotazy */ }
        // Dotazy v krátkém okně.
        try {
          const res = await fetch('/rest/rate-limits', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requestKind: 'DEFAULT', modelName: 'grok-4' }),
          });
          if (res.ok) {
            const u = await res.json();
            if (u.totalQueries > 0 && Number.isFinite(u.remainingQueries)) {
              const hours = u.windowSizeSeconds ? Math.round(u.windowSizeSeconds / 3600) : null;
              lines.push({
                label: ${JSON.stringify(t('queries'))} +
                  (hours ? ' (' + ${JSON.stringify(t('hourWindow', { hours: '__H__' }))}.replace('__H__', hours) + ')' : '') +
                  ' — ' + ${JSON.stringify(t('remaining'))} + ' ' +
                  u.remainingQueries + '/' + u.totalQueries,
                percent: ((u.totalQueries - u.remainingQueries) / u.totalQueries) * 100,
                reset: null,
              });
            }
          }
        } catch (e) { /* nic */ }
        if (lines.length) return { lines };
      }`,
  };
  return `(async () => {
    try {
      ${providers[svc.id] || ''}
    } catch (e) { /* zkusíme ještě text stránky */ }
    try {
      const text = (document.body && document.body.innerText || '').slice(0, 60000);
      const patterns = [
        /(\\d{1,3}(?:[.,]\\d+)?)\\s*%\\s*(?:využito|used|of your limit|z limitu|of limit)/i,
        /(?:využito|used)\\s*:?\\s*(\\d{1,3}(?:[.,]\\d+)?)\\s*%/i,
        /(?:usage|využití|limit|quota|kvóta)[^%]{0,80}?(\\d{1,3}(?:[.,]\\d+)?)\\s*%/i,
      ];
      for (const pattern of patterns) {
        const re = new RegExp(pattern.source, 'gi');
        let m;
        while ((m = re.exec(text)) !== null) {
        const percent = parseFloat(m[1].replace(',', '.'));
        if (!(percent >= 0 && percent <= 100)) continue;
        // „20 % remaining / zbývá“ je zbytek, ne využití; takový
        // nález přeskočit a hledat další, ne ho zobrazit obráceně.
        const around = text.slice(Math.max(0, m.index - 30),
          m.index + m[0].length + 30);
        if (/remaining|left|zbývá|zůstává|verbleibend|restant|restante/i
            .test(around) &&
            !/used|využito/i.test(m[0])) continue;
        const resetMatch = text.match(/obnoví\\s+(?:se\\s+)?([^\\n]{0,42})/i) ||
          text.match(/resets?\\s+(?:at\\s+|on\\s+)?([^\\n]{0,42})/i);
        return { lines: [{ label: ${JSON.stringify(t('usageLimit'))}, percent,
          reset: resetMatch ? resetMatch[1].trim().replace(/\\.$/, '') : null }],
          note: ${JSON.stringify(t('accordingToPage'))} };
        }
      }
    } catch (e) { /* nic */ }
    return null;
  })()`;
}

const usageRefreshing = new Set();
const usageRefreshSeq = {}; // id -> pořadové číslo posledního refreshu
async function refreshUsage(svc) {
  if (!svc.ai || !isEnabled(svc) || usageRefreshing.has(svc.id)) return;
  // Na mobilu usage dotazy jen do panelu v popředí; panely na
  // pozadí se doženou při přepnutí na ně (onShowToggle).
  if (IS_MOBILE && svc.id !== mobileActiveId) return;
  const view = views[svc.id];
  if (!view || typeof view.executeJavaScript !== 'function') return;
  if (view.isCreated && !view.isCreated()) return;
  usageRefreshing.add(svc.id);
  usageLastRefresh[svc.id] = Date.now();
  // Souběžný/starší refresh nesmí přepsat novější výsledek ani
  // stav po resetu panelu.
  const seq = (usageRefreshSeq[svc.id] || 0) + 1;
  usageRefreshSeq[svc.id] = seq;
  const generation = paneGeneration[svc.id] || 0;
  const current = () => usageRefreshSeq[svc.id] === seq &&
    (paneGeneration[svc.id] || 0) === generation &&
    views[svc.id] === view;
  try {
    const result = await execInView(view, buildUsageScript(svc),
      15000, 'usage').catch(() => null);
    if (!current()) return;
    if (result && Array.isArray(result.lines) && result.lines.length) {
      setUsage(svc.id, { ...result, at: Date.now(), stale: false });
    } else if (usageState[svc.id]?.lines?.length) {
      // Selhání refreshu: staré číslo označit jako zastaralé,
      // ne ho dál ukazovat jako aktuální.
      setUsage(svc.id, { ...usageState[svc.id], stale: true });
    }
  } finally {
    usageRefreshing.delete(svc.id);
  }
}

function refreshAllUsage() {
  for (const svc of SERVICES) refreshUsage(svc);
}

// Usage se obnovuje po načtení panelu (v createPane), pak každých
// 5 minut a při najetí na pilulku. Nevytvořené panely se nevolají.
setInterval(refreshAllUsage, 5 * 60 * 1000);

// --- Aktualizace ----------------------------------------------------------

const updateBanner = document.getElementById('update-banner');
const updateText = document.getElementById('update-text');
const updateAction = document.getElementById('update-action');
const updateDismiss = document.getElementById('update-dismiss');
const updateCheckBtn = document.getElementById('update-check');
const updateInstallBtn = document.getElementById('update-install');
const updateStatusEl = document.getElementById('update-status');
let updateState = null;
let updateDismissedFor = null;

// Verze zapéčená v buildu (version.js) se ukáže hned a vždy –
// i když Electron/Capacitor bridge neodpoví. Bridge ji pak jen
// potvrdí/přepíše skutečnou verzí nainstalovaného balíčku.
function showAppVersion(v) {
  if (!v) return;
  document.getElementById('app-version').textContent = v;
  const badge = document.getElementById('toolbar-version');
  if (badge) badge.textContent = `v${v}`;
}
showAppVersion(window.PolyMindVersion);
window.desktop?.getVersion().then(showAppVersion).catch(() => {});

function formatUpdateMessage(status) {
  const key = {
    checking: 'updateChecking',
    'no-release': 'updateNoRelease',
    'check-failed': 'updateCheckFailed',
    'invalid-version': 'updateInvalidVersion',
    'up-to-date': 'updateUpToDate',
    'available-manual': 'updateNoInstaller',
    available: 'updateAvailable',
    downloading: 'updateDownloading',
    installing: status.params?.password
      ? 'updateInstallingPassword' : 'updateStartingInstaller',
    'ready-restart': 'updateInstalledRestart',
    'manual-finish': 'updateManualFinish',
    'manual-platform': 'updateManualPlatform',
    'needs-permission': 'updateNeedsPermission',
    'installer-opened': 'updateInstallerOpened',
    error: 'updateFailed',
  }[status.phase];
  return key ? t(key, status.params || {}) : (status.message || '');
}

function renderUpdate(status) {
  updateState = status;
  updateStatusEl.textContent = formatUpdateMessage(status);
  const actionable = ['available', 'available-manual', 'downloading',
    'installing', 'ready-restart', 'manual-finish',
    'manual-platform', 'needs-permission', 'installer-opened',
    'error'].includes(status.phase);
  const dismissed = status.phase === 'available' &&
    updateDismissedFor === status.latest;
  updateBanner.hidden = !actionable || dismissed;
  updateText.textContent = formatUpdateMessage(status);
  updateAction.hidden = status.phase === 'downloading' ||
    status.phase === 'installing';
  updateAction.disabled = false;
  updateAction.textContent =
    status.phase === 'ready-restart' ? t('restartNow') :
    status.phase === 'needs-permission' ? t('openInstallSettings') :
    status.phase === 'installer-opened' ? t('installDownloaded') :
    ['available-manual', 'manual-finish', 'manual-platform']
      .includes(status.phase) ? t('openReleasesPage') :
    t('downloadInstall');
  updateCheckBtn.disabled = status.phase === 'checking' ||
    status.phase === 'downloading' || status.phase === 'installing';
  // Stažení a instalace jde i z Nastavení → Aktualizace, ne jen z lišty.
  updateInstallBtn.hidden = !actionable;
  updateInstallBtn.disabled = status.phase === 'downloading' ||
    status.phase === 'installing';
  updateInstallBtn.textContent = updateAction.textContent;
}

window.desktop?.onUpdateStatus(renderUpdate);

updateCheckBtn.addEventListener('click', async () => {
  updateDismissedFor = null;
  const status = await window.desktop?.checkForUpdates();
  if (status) renderUpdate(status);
});

async function runUpdateAction() {
  if (!updateState) return;
  if (updateState.phase === 'ready-restart') {
    window.desktop?.restartForUpdate();
  } else if (['available-manual', 'manual-finish', 'manual-platform']
    .includes(updateState.phase)) {
    window.desktop?.openReleases(updateState.releaseUrl);
  } else {
    updateAction.disabled = true;
    updateInstallBtn.disabled = true;
    const status = await window.desktop?.installUpdate();
    if (status) renderUpdate(status);
  }
}
updateAction.addEventListener('click', runUpdateAction);
updateInstallBtn.addEventListener('click', runUpdateAction);

// Mobil nemá main proces, který by aktualizace hlídal jako desktop,
// proto se nová verze kontroluje sama po startu a pak každých 6 hodin;
// banner se ukáže stejně jako na desktopu.
if (IS_MOBILE) {
  const autoCheck = async () => {
    const status = await window.desktop?.checkForUpdates();
    if (status && status.phase === 'available') renderUpdate(status);
  };
  setTimeout(autoCheck, 3000);
  setInterval(autoCheck, 6 * 60 * 60 * 1000);
}

updateDismiss.addEventListener('click', () => {
  updateDismissedFor = updateState?.latest || null;
  updateBanner.hidden = true;
});

// Pro testy.
window.PolyMind = { SERVICES, buildInjectScript, buildUsageScript, setUsage, refreshUsage };

applyVisible();

// --- Živost Muse panelu ----------------------------------------------------
// Realtime spojení Muse webu v panelu občas utichne a notifikace i
// žádosti o schválení se objeví až po ručním refreshi. Nečinný panel
// (bez konceptu, bez běžící odpovědi, bez fokusu) proto po 5 minutách
// sami obnovíme. Syntetické keepalive události jsme odstranili —
// mohly web mást ohledně viditelnosti stránky.
setInterval(async () => {
  const view = views.muse;
  if (!view || (view.isCreated && !view.isCreated())) return;
  if (settings.autoRefreshMuse === false) return;
  if (Date.now() - lastMuseLoadAt < 5 * 60 * 1000) return;
  if (document.activeElement === view) return;
  try {
    const raw = await execInView(view, `(() => {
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
          return /stop|zastavit|přerušit/.test(label);
        });
      return JSON.stringify({ draft, generating });
    })()`, 8000, 'muse-idle-check');
    const state = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (state.draft || state.generating) return;
  } catch {
    return; // stav nejde ověřit, neriskovat obnovení
  }
  diag('muse-auto-refresh', {
    idleMinutes: Math.round((Date.now() - lastMuseLoadAt) / 60000),
  });
  lastMuseLoadAt = Date.now();
  view.reload();
}, 60 * 1000);

// --- Stav panelů ------------------------------------------------------------
// Tečka na pilulce: generuje (oranžová, pulzuje) / hotovo (zelená) /
// čeká na přihlášení (modrá) / chyba (červená). U hotového panelu je
// vidět čas poslední odpovědi. Stav se zjišťuje dotazem do panelu
// každé 2,5 s (tlačítko Stop, přihlašovací pole/tlačítko, chybový text).
function setPanelState(svc, state) {
  const entry = panelState[svc.id] || (panelState[svc.id] = { state: 'idle' });
  if (state === 'generating' && entry.state !== 'generating') {
    entry.generatingSince = entry.generatingSince || Date.now();
  }
  if (state !== 'generating' && entry.state === 'generating' &&
      entry.generatingSince) {
    entry.lastMs = Date.now() - entry.generatingSince;
    entry.generatingSince = null;
    if (state === 'idle') state = 'done';
    diag('panel-done', { service: svc.id, ms: entry.lastMs });
  }
  entry.state = state;
  updatePillStatus(svc);
}
function markGenerating(svc) {
  const entry = panelState[svc.id] || (panelState[svc.id] = { state: 'idle' });
  entry.generatingSince = Date.now();
  entry.state = 'generating';
  updatePillStatus(svc);
}
function updatePillStatus(svc) {
  const entry = panelState[svc.id];
  if (!entry) return;
  const pill = showToggles.querySelector(`.toggle[data-svc="${svc.id}"]`);
  if (!pill) return;
  const dot = pill.querySelector('.status-dot');
  const time = pill.querySelector('.resp-time');
  if (dot) {
    dot.dataset.state = entry.state;
    const label = t(entry.state === 'generating' ? 'statusGenerating'
      : entry.state === 'done' ? 'statusDone'
      : entry.state === 'login' ? 'statusLogin'
      : entry.state === 'error' ? 'statusError' : 'statusIdle');
    dot.title = entry.lastMs ? `${label} · ${formatMs(entry.lastMs)}` : label;
  }
  if (time) {
    time.textContent = entry.state === 'done' && entry.lastMs
      ? formatMs(entry.lastMs) : '';
  }
}
function buildStatusScript() {
  // Signály pro stav panelu i detekci přihlášení (auth.js).
  // Jen čtení DOM, žádná interakce se stránkou.
  return `(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' &&
        style.display !== 'none' && style.opacity !== '0';
    };
    const buttons = [...document.querySelectorAll('button, [role="button"], a')]
      .filter(visible);
    const labelOf = (b) => ((b.getAttribute('aria-label') || '') + ' ' +
      (b.title || '') + ' ' + (b.textContent || '') + ' ' +
      (typeof b.className === 'string' ? b.className : '')).toLowerCase();
    // Composer: skutečné vstupní pole chatu, ne search box
    // (textarea s placeholderem Search composer není).
    const composerEl = [...document.querySelectorAll(
      'textarea, [contenteditable="true"], [contenteditable=""]')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const hint = ((el.getAttribute('placeholder') || '') + ' ' +
          (el.getAttribute('aria-label') || '') + ' ' +
          (el.getAttribute('data-placeholder') || '')).toLowerCase();
        return r.width > 80 && r.height > 18 && visible(el) &&
          !el.disabled && !el.readOnly && el.type !== 'search' &&
          el.getAttribute('role') !== 'searchbox' &&
          !/search|hledat|e-?mail|password|heslo/.test(hint);
      })
      .sort((a, b) => b.getBoundingClientRect().width -
        a.getBoundingClientRect().width)[0];
    const composer = !!composerEl;
    // Generování: viditelné Stop jen u composeru; cizí Stop
    // jinde na stránce stav panelu neurčuje.
    const composerRect = composerEl
      ? composerEl.getBoundingClientRect() : null;
    const generating = !!composerRect && buttons.some((b) => {
      const r = b.getBoundingClientRect();
      const near = r.left < composerRect.right + 120 &&
        r.right > composerRect.left - 120 &&
        r.top < composerRect.bottom + 160 &&
        r.bottom > composerRect.top - 160;
      return near &&
        /^(stop|zastavit|přerušit|arrêter|detener|parar|остановить)\\b/
          .test(labelOf(b).trim());
    });
    const password = [...document.querySelectorAll('input[type="password"]')]
      .some(visible);
    const emailForm = [...document.querySelectorAll(
      'input[type="email"], input[autocomplete="email"], ' +
      'input[autocomplete="username"]')].some(visible);
    const loginButton = buttons.some((b) =>
      /^(sign in|log in|login|přihlásit|přihlášení|anmelden|se connecter|iniciar sesión)/.test(
        labelOf(b).trim()));
    // Segment cesty, ne podřetězec: /login-help login není.
    const loginUrl = /(^|\\/)(login|signin|sign-in|auth|oauth)(\\/|$)/i
      .test(location.pathname);
    // Omezený text stránky: celé document.body.innerText každých
    // 2,5 s do každého panelu nutí layout celé stránky. Magic
    // link / download / chyba bývají v nadpisech, tlačítkách a
    // alertech; stačí omezený vzorek.
    const bodyText = [
      document.title || '',
      ...[...document.querySelectorAll(
        'h1, h2, h3, button, a, [role="alert"], p')]
        .slice(0, 200)
        .map((el) => (el.textContent || '').slice(0, 200)),
    ].join('\\n').slice(0, 8000);
    const magicLink = /check your email|we sent (you )?a link|sent a link to|zkontrolujte (svůj )?e-?mail|poslali jsme (vám )?odkaz|ověřte (svůj )?e-?mail/i
      .test(bodyText);
    // Účet/avatar: aria popisky účtu/profilu, avatar obrázky,
    // GitHub meta user-login.
    const accountEls = [...document.querySelectorAll(
      '[aria-label*="account" i], [aria-label*="profile" i], ' +
      '[aria-label*="user menu" i], [aria-label*="účet" i], ' +
      '[aria-label*="profil" i], [data-testid*="avatar" i], ' +
      '[data-testid*="profile" i], img[alt*="avatar" i], ' +
      'img[alt*="profile" i]')].filter(visible);
    const ghUser = document.querySelector('meta[name="user-login"]');
    const account = accountEls.length > 0 ||
      !!(ghUser && ghUser.getAttribute('content'));
    // Jen viditelné odhlášení: skryté „Sign out“ v zavřeném menu
    // přihlášení nedokazuje (může být v DOM i odhlášenému).
    const signOut = [...document.querySelectorAll(
      'button, [role="button"], a, [role="menuitem"]')]
      .filter(visible)
      .some((b) =>
        /^(sign out|log out|logout|odhlásit|odhlášení|abmelden|se déconnecter|cerrar sesión)/.test(
          labelOf(b).trim()));
    const errorText = /something went wrong|an error occurred|něco se pokazilo|došlo k chybě/i
      .test(bodyText);
    // Marketingová landing stránka místo chatu (Copilot na mobilu:
    // „Sign into Copilot“ + „Download the app“, žádný composer).
    const downloadApp = /download the app|stáhnout aplikaci/i
      .test(bodyText);
    return JSON.stringify({
      generating, password, emailForm, loginButton, loginUrl,
      magicLink, composer, account, signOut, downloadApp,
      url: location.href,
      error: errorText && !generating,
    });
  })()`;
}
const statusPollLastAt = {};
const statusPollInFlight = new Set();
const statusPollSeq = {}; // id -> pořadí posledního spuštěného pollu
const statusPollPendingForce = {}; // id -> force čekajícího rerunu
async function pollPanelStatus(svc, forceSignIn = false) {
  if (!isEnabled(svc) || !views[svc.id]) return;
  if (views[svc.id].isCreated && !views[svc.id].isCreated()) return;
  if (statusPollInFlight.has(svc.id)) {
    // Běžící poll se nepřekrývá; požadavek se nezahodí, ale
    // doběhne jako rerun (force se nesmí ztratit v debounce).
    statusPollPendingForce[svc.id] =
      !!statusPollPendingForce[svc.id] || !!forceSignIn;
    return;
  }
  statusPollInFlight.add(svc.id);
  statusPollLastAt[svc.id] = Date.now();
  const view = views[svc.id];
  const seq = (statusPollSeq[svc.id] || 0) + 1;
  statusPollSeq[svc.id] = seq;
  const generation = paneGeneration[svc.id] || 0;
  try {
    const raw = await execInView(view, buildStatusScript(), 8000,
      'status');
    // Výsledek mimo pořadí / po resetu panelu nepřepíše novější stav.
    if (statusPollSeq[svc.id] !== seq ||
        (paneGeneration[svc.id] || 0) !== generation ||
        views[svc.id] !== view) return;
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const auth = window.PolyMindAuth.classifyAuth(svc.id, data);
    setAuthState(svc, auth.state, auth.reason);
    // Služba se signInUrl (Copilot): nepřihlášená landing stránka
    // bez chatu se sama přesměruje na přihlášení, jinak na mobilu
    // zbývá jen „Download the app“. Jen viditelný panel a s
    // cooldownem, ať se po odhlášení/zrušení login flow netočí
    // dokola; po přihlášení login vrátí zpět na chat.
    // Rozhodnutí se loguje (host, stav, důvod) při každé změně,
    // ať příští log ukáže, proč redirect (ne)proběhl – dřív se
    // podmínka tiše nesplnila a nebylo co číst.
    const decision = window.PolyMindAuth.signInRedirectDecision(
      svc, auth, data);
    let host = '';
    let path = '';
    try {
      const parsed = new URL(data.url || '');
      host = parsed.hostname;
      path = parsed.pathname;
    } catch { /* bez URL */ }
    const visiblePane = panes[svc.id] &&
      !panes[svc.id].classList.contains('hidden');
    // Cooldown nesmí panel uvěznit na landing stránce: dřív
    // 5 minut po login redirectu, který se vrátil na „Download
    // the app“, nešlo znovu přesměrovat a zbýval jen shop.
    // Teď krátký cooldown + strop 3 přesměrování za 10 minut;
    // po jeho překročení se to ukáže uživateli, ne tiše visí.
    const now = Date.now();
    const history = (signInRedirectHistory[svc.id] || [])
      .filter((at) => now - at < 10 * 60 * 1000);
    signInRedirectHistory[svc.id] = history;
    const cooldown = now - (signInRedirectAt[svc.id] || 0) <
      (forceSignIn ? 10000 : 60 * 1000);
    const outcome = !decision.url ? decision.decision
      : !visiblePane ? 'pane-hidden'
      : history.length >= 3 ? 'redirect-loop'
      : cooldown ? 'cooldown' : 'redirect';
    const logKey = [host, path, auth.state, auth.reason, outcome]
      .join('|');
    if (svc.signInUrl && signInDecisionLog[svc.id] !== logKey) {
      signInDecisionLog[svc.id] = logKey;
      diag('signin-redirect-decision', { service: svc.id, host,
        path, state: auth.state, reason: auth.reason,
        decision: outcome, force: !!forceSignIn });
    }
    if (outcome === 'redirect-loop') {
      statusEl.textContent = currentLocale === 'cs'
        ? `${svc.name}: přihlášení se vrací na stránku bez chatu – ` +
          'pošli mi log z Nastavení → Obecné → Diagnostika.'
        : `${svc.name}: sign-in keeps returning to a page without ` +
          'chat – send the log from Settings → General → Diagnostics.';
    }
    if (outcome === 'redirect') {
      signInRedirectAt[svc.id] = Date.now();
      history.push(signInRedirectAt[svc.id]);
      diag('signin-redirect', { service: svc.id, reason: auth.reason,
        host, path });
      views[svc.id].loadURL(decision.url);
    }
    if (auth.state === 'in') {
      signInRedirectAt[svc.id] = 0;
      signInRedirectHistory[svc.id] = [];
    }
    if (!svc.ai) return; // dev panely: jen přihlášení, ne tečka stavu
    const entry = panelState[svc.id];
    if (data.generating) setPanelState(svc, 'generating');
    else if (auth.state === 'out') setPanelState(svc, 'login');
    else if (data.error) setPanelState(svc, 'error');
    else if (entry && entry.state === 'generating') setPanelState(svc, 'done');
    else if (entry && ['login', 'error'].includes(entry.state)) {
      setPanelState(svc, 'idle');
    }
  } catch { /* panel se načítá / status timeout */ } finally {
    statusPollInFlight.delete(svc.id);
    if (svc.id in statusPollPendingForce) {
      const pendingForce = statusPollPendingForce[svc.id];
      delete statusPollPendingForce[svc.id];
      scheduleStatusPoll(svc, pendingForce);
    }
  }
}
// Okamžitá re-evaluace po navigaci (debounce, stránka se musí
// nejdřív vykreslit), jinak pravidelný poll níže.
function scheduleStatusPoll(svc, forceSignIn = false) {
  // Debounce nesmí přepsat force=true pozdějším force=false.
  statusPollScheduledForce[svc.id] =
    !!statusPollScheduledForce[svc.id] || !!forceSignIn;
  clearTimeout(statusPollTimers[svc.id]);
  statusPollTimers[svc.id] = setTimeout(() => {
    const force = !!statusPollScheduledForce[svc.id];
    delete statusPollScheduledForce[svc.id];
    pollPanelStatus(svc, force);
  }, 900);
}
setInterval(() => {
  for (const svc of SERVICES) {
    // Status skript do panelů na pozadí jen jednou za 15 s
    // (mobil i desktop): načítání panelu v popředí nemá
    // soutěžit s pollingem ostatních. Viditelné panely a panely,
    // které právě generují (stavová tečka + all-done), dál 2,5 s.
    // Jednorázový poll po navigaci (scheduleStatusPoll) běží vždy,
    // takže přihlášení/signin redirect se nezpozdí.
    const inFront = IS_MOBILE
      ? svc.id === mobileActiveId
      : isShown(svc) && panes[svc.id] &&
        !panes[svc.id].classList.contains('hidden');
    if (!inFront &&
        panelState[svc.id]?.state !== 'generating' &&
        Date.now() - (statusPollLastAt[svc.id] || 0) < 15000) {
      continue;
    }
    pollPanelStatus(svc);
  }
}, 2500);

// Po odeslání hlídat, až všechny vybrané AI doběhnou, a poslat
// desktopovou notifikaci s časy odpovědí.
function watchAllDone(services) {
  if (!services.length) return;
  const started = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - started > 15 * 60 * 1000) { clearInterval(timer); return; }
    const states = services.map((svc) => panelState[svc.id]);
    const anyGenerating = states.some((e) => e && e.state === 'generating');
    const allDone = states.every((e) => e && e.state === 'done');
    if (!anyGenerating && allDone) {
      clearInterval(timer);
      const times = services
        .map((svc) => `${svc.name} ${formatMs(panelState[svc.id].lastMs)}`)
        .join(' · ');
      diag('all-done', { services: services.map((s) => s.id), times });
      window.desktop?.notify?.(t('notifyAllDoneTitle'),
        t('notifyAllDoneBody', {
          names: services.map((s) => s.name).join(', '), times,
        }));
    }
  }, 2000);
}

// --- Arbitr -----------------------------------------------------------------
// Zadání jde vybraným AI (arbitr může být i vybraná AI), PolyMind počká na odpovědi
// a arbitr je porovná a zhodnotí v nové konverzaci.
function arbiterTemplate(task, answers) {
  const list = answers.map((a, i) =>
    `--- ${i + 1}. ${a.svc.name} ---\n${a.answer}`).join('\n\n');
  if (currentLocale === 'cs') {
    return `Jsi arbitr. Níže je zadání a odpovědi několika AI na něj.\n\n` +
      `Zadání:\n${task}\n\nOdpovědi:\n${list}\n\n` +
      'Porovnej odpovědi: správnost, úplnost, jasnost a praktickou použitelnost. ' +
      'Začni markdown tabulkou shrnutí se sloupci AI | Pořadí | Silné stránky | Slabé stránky, ' +
      'pak vyber vítěze a na závěr napiš vlastní finální odpověď, která spojí to nejlepší.';
  }
  return `You are the arbiter. Below is a task and several AIs' answers to it.\n\n` +
    `Task:\n${task}\n\nAnswers:\n${list}\n\n` +
    'Compare the answers: correctness, completeness, clarity and practical ' +
    'usefulness. Start with a markdown summary table with columns ' +
    'AI | Rank | Strengths | Weaknesses, then pick a winner and finish ' +
    'with your own final answer combining the best parts.';
}

async function runArbiter(task, targets) {
  // Arbitr je komparátor výstupů, ne soutěžící o vítězství: může to
  // být jakákoliv povolená AI, klidně i jedna z vybraných.
  const arbiter = SERVICES.find(
    (svc) => svc.id === arbiterId && svc.ai && isEnabled(svc));
  const contestants = targets;
  if (!arbiter || contestants.length < 2) {
    diag('arbiter-blocked', {
      arbiter: arbiterId,
      targets: targets.map((svc) => svc.id),
      contestants: contestants.map((svc) => svc.id),
    }, 'warn');
    statusEl.textContent = t('arbiterNeedTwo');
    return;
  }
  const token = { cancelled: false };
  relayToken = token;
  fullService = null;
  for (const svc of new Set([...contestants, arbiter])) visible[svc.id] = true;
  showOnMobile(contestants[0]);
  applyVisible();
  sendBtn.disabled = true;
  relayStopBtn.hidden = false;
  diag('arbiter-start', {
    arbiter: arbiter.id, contestants: contestants.map((s) => s.id),
    taskLength: task.length, taskPreview: task.slice(0, 200),
  });
  const entry = recordHistory('arbiter', task,
    [...new Set([...contestants, arbiter])]
      .map((svc) => ({ svc, ok: false, url: '' })),
    { arbiter: { id: arbiter.id } });
  const truncate = (text) => text.length > 10000 ? `${text.slice(0, 10000)}\n…` : text;
  const askOne = async (svc, prompt) => {
    let before = new Set();
    try {
      before = new Set((await extractBlocks(svc)).blocks || []);
    } catch { /* diff od prázdna */ }
    const started = Date.now();
    const result = await sendToService(svc, prompt, 'new');
    diag('send-result', {
      service: svc.id, mode: 'new', ok: !!result.ok,
      detail: result.detail, url: result.url, via: 'arbiter',
    }, result.ok ? 'info' : 'warn');
    const target = entry.targets.find((t2) => t2.id === svc.id);
    if (target) {
      target.ok = !!result.ok;
      if (result.url) target.url = result.url;
    }
    if (!result.ok) {
      const err = new Error(result.detail || '');
      err.svc = svc;
      throw err;
    }
    const answer = await waitForAnswer(svc, prompt, before, token);
    return { svc, answer, ms: Date.now() - started };
  };
  try {
    statusEl.textContent = t('arbiterWaiting', {
      names: contestants.map((s) => s.name).join(', '),
    });
    const settled = await Promise.allSettled(
      contestants.map((svc) => askOne(svc, task)));
    if (token.cancelled) throw { cancelled: true };
    const answers = [];
    for (const result of settled) {
      if (result.status === 'fulfilled') {
        answers.push(result.value);
        entry.followUps.push({
          at: new Date().toISOString(), mode: 'arbiter',
          prompt: `${result.value.svc.name} · ${formatMs(result.value.ms)}`,
        });
      }
    }
    if (answers.length < 2) {
      const failed = settled.find((r) => r.status === 'rejected');
      throw failed ? failed.reason : new Error(t('arbiterNeedTwo'));
    }
    saveHistory();
    renderHistory();
    statusEl.textContent = t('arbiterJudging', { name: arbiter.name });
    const verdict = await askOne(arbiter, arbiterTemplate(task,
      answers.map((a) => ({ svc: a.svc, answer: truncate(a.answer) }))));
    entry.followUps.push({
      at: new Date().toISOString(), mode: 'arbiter',
      prompt: `${arbiter.name} · ${t('modeArbiter')} · ${formatMs(verdict.ms)}`,
    });
    entry.updatedAt = new Date().toISOString();
    saveHistory();
    renderHistory();
    const arbiterResultData = {
      at: new Date().toISOString(),
      task,
      arbiterName: arbiter.name,
      answers: answers.map((a) => ({
        name: a.svc.name, ms: a.ms, answer: a.answer,
      })),
      verdict: verdict.answer,
      verdictMs: verdict.ms,
    };
    saveArbiterResult(arbiterResultData);
    entry.result = arbiterResultData;
    saveHistory();
    diag('arbiter-done', {
      arbiter: arbiter.id,
      times: answers.map((a) => `${a.svc.id}:${Math.round(a.ms / 1000)}s`),
      verdictMs: verdict.ms,
    });
    statusEl.textContent = t('arbiterDone', { name: arbiter.name });
    if (promptEl.value.trim() === task) promptEl.value = '';
    window.desktop?.notify?.(t('notifyAllDoneTitle'),
      t('arbiterDone', { name: arbiter.name }));
  } catch (err) {
    if (err && err.cancelled) {
      diag('arbiter-cancelled', {});
      statusEl.textContent = t('relayCancelled');
    } else {
      diag('arbiter-failed', {
        service: err && err.svc ? err.svc.id : null,
        detail: (err && err.message) || String(err),
      }, 'warn');
      statusEl.textContent = t('arbiterFailed', {
        name: err && err.svc ? err.svc.name : '?',
        detail: (err && err.message) || String(err),
      });
    }
  } finally {
    relayToken = null;
    relayStopBtn.hidden = true;
    sendBtn.disabled = false;
    refreshEntryUrls(entry);
    setTimeout(() => [...contestants, arbiter].forEach(refreshUsage), 3000);
  }
}

// --- Stránka výsledků arbitra ----------------------------------------------
// Poslední běh arbitra se ukládá, tlačítko Zobrazit výsledky otevře
// stránku: zadaný prompt, tabulka odpovědí a shrnutí arbitra.
let arbiterResult = null;
try {
  // Plné odpovědi se ukládají jednou, v položce historie
  // (entry.result); samostatný klíč je jen legacy záloha.
  arbiterResult = sendHistory.find((entry) =>
    entry.mode === 'arbiter' && entry.result)?.result ||
    JSON.parse(localStorage.getItem('arbiterResult') || 'null');
} catch { arbiterResult = null; }
function saveArbiterResult(result) {
  arbiterResult = result;
}
const escapeHtml = (text) => String(text || '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
// Jednoduchý markdown: odstavce, nadpisy, tučné, odrážky a tabulky.
function renderMarkdownLite(text) {
  const lines = String(text || '').split('\n');
  const html = [];
  let table = null;
  const flushTable = () => {
    if (!table) return;
    const [head, ...rows] = table;
    html.push('<table class="arbiter-table"><thead><tr>' +
      head.map((c) => `<th>${c}</th>`).join('') + '</tr></thead><tbody>' +
      rows.map((r) => '<tr>' + r.map((c) => `<td>${c}</td>`).join('') + '</tr>').join('') +
      '</tbody></table>');
    table = null;
  };
  const inline = (line) => escapeHtml(line)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  for (const raw of lines) {
    const line = raw.trim();
    if (/^\|.*\|$/.test(line)) {
      if (/^\|[\s:|-]+\|$/.test(line)) continue;
      const cells = line.slice(1, -1).split('|').map((c) => inline(c.trim()));
      (table = table || []).push(cells);
      continue;
    }
    flushTable();
    if (!line) continue;
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) html.push(`<h4>${inline(heading[1])}</h4>`);
    else if (/^[-*]\s+/.test(line)) html.push(`<p>• ${inline(line.replace(/^[-*]\s+/, ''))}</p>`);
    else html.push(`<p>${inline(line)}</p>`);
  }
  flushTable();
  return html.join('');
}
function showArbiterResults() {
  const backdrop = document.getElementById('arbiter-backdrop');
  document.getElementById('arbiter-results-title').textContent =
    t('arbiterResults');
  const body = document.getElementById('arbiter-results-body');
  if (!arbiterResult) {
    body.innerHTML = `<p>${escapeHtml(t('arbiterNoResults'))}</p>`;
  } else {
    const r = arbiterResult;
    const rows = (r.answers || []).map((a) =>
      `<tr><td><strong>${escapeHtml(a.name)}</strong></td>` +
      `<td>${escapeHtml(formatMs(a.ms))}</td>` +
      `<td class="answer">${escapeHtml(a.answer)}</td></tr>`).join('');
    body.innerHTML =
      `<h3>${escapeHtml(t('arbiterPrompt'))}</h3>` +
      `<div class="arbiter-prompt">${escapeHtml(r.task)}</div>` +
      `<h3>${escapeHtml(t('arbiterAnswers'))}</h3>` +
      `<table class="arbiter-table"><thead><tr>` +
      `<th>${escapeHtml(t('arbiterColAi'))}</th>` +
      `<th>${escapeHtml(t('arbiterColTime'))}</th>` +
      `<th>${escapeHtml(t('arbiterColAnswer'))}</th></tr></thead>` +
      `<tbody>${rows}</tbody></table>` +
      `<h3>${escapeHtml(t('arbiterSummary'))} (${escapeHtml(r.arbiterName || '')})</h3>` +
      `<div class="arbiter-summary">${renderMarkdownLite(r.verdict || '')}</div>`;
  }
  backdrop.hidden = false;
}
document.getElementById('arbiter-show')
  .addEventListener('click', showArbiterResults);
document.getElementById('arbiter-results-close')
  .addEventListener('click', () => {
    document.getElementById('arbiter-backdrop').hidden = true;
  });
document.getElementById('arbiter-backdrop')
  .addEventListener('click', (event) => {
    if (event.target.id === 'arbiter-backdrop') event.target.hidden = true;
  });

// --- Stránka výsledků štafety ----------------------------------------------
// Tahy se ukládají průběžně, takže tabulka ukazuje konverzaci i po
// zastavení nebo chybě uprostřed.
let relayResult = null;
try {
  relayResult = sendHistory.find((entry) =>
    entry.mode === 'relay' && entry.result)?.result ||
    JSON.parse(localStorage.getItem('relayResult') || 'null');
} catch { relayResult = null; }
function saveRelayResult(result) {
  relayResult = result;
}
function showRelayResults() {
  const backdrop = document.getElementById('arbiter-backdrop');
  const body = document.getElementById('arbiter-results-body');
  document.getElementById('arbiter-results-title').textContent =
    t('relayResults');
  if (!relayResult || !relayResult.turns || !relayResult.turns.length) {
    body.innerHTML = `<p>${escapeHtml(t('relayNoResults'))}</p>`;
  } else {
    const r = relayResult;
    const rows = r.turns.map((turn, i) =>
      `<tr><td>${i + 1}</td>` +
      `<td><strong>${escapeHtml(turn.name)}</strong></td>` +
      `<td>${escapeHtml(turn.step)}</td>` +
      `<td>${escapeHtml(formatMs(turn.ms))}</td>` +
      `<td class="answer">${escapeHtml(turn.answer)}</td></tr>`).join('');
    body.innerHTML =
      `<h3>${escapeHtml(t('arbiterPrompt'))}</h3>` +
      `<div class="arbiter-prompt">${escapeHtml(r.topic)}</div>` +
      `<h3>${escapeHtml(t('relayConversation'))}</h3>` +
      `<table class="arbiter-table"><thead><tr>` +
      `<th>${escapeHtml(t('relayColTurn'))}</th>` +
      `<th>${escapeHtml(t('arbiterColAi'))}</th>` +
      `<th>${escapeHtml(t('relayColStep'))}</th>` +
      `<th>${escapeHtml(t('arbiterColTime'))}</th>` +
      `<th>${escapeHtml(t('arbiterColAnswer'))}</th></tr></thead>` +
      `<tbody>${rows}</tbody></table>`;
  }
  backdrop.hidden = false;
}
document.getElementById('relay-show')
  .addEventListener('click', showRelayResults);

// --- Výsledky položky historie ---------------------------------------------
// Tlačítko Výsledky u každé položky historie otevře stejnou stránku jako
// u arbitra/štafety. Nové běhy mají v položce uložený celý výsledek,
// starší se složí z úryvků v navazujících zprávách.
function showHistoryResults(entry) {
  const backdrop = document.getElementById('arbiter-backdrop');
  const body = document.getElementById('arbiter-results-body');
  const title = document.getElementById('arbiter-results-title');
  const promptHtml =
    `<h3>${escapeHtml(t('arbiterPrompt'))}</h3>` +
    `<div class="arbiter-prompt">${escapeHtml(entry.prompt)}</div>`;
  if (entry.mode === 'arbiter' && entry.result) {
    const r = entry.result;
    title.textContent = t('arbiterResults');
    const rows = (r.answers || []).map((a) =>
      `<tr><td><strong>${escapeHtml(a.name)}</strong></td>` +
      `<td>${escapeHtml(formatMs(a.ms))}</td>` +
      `<td class="answer">${escapeHtml(a.answer)}</td></tr>`).join('');
    body.innerHTML = promptHtml +
      `<h3>${escapeHtml(t('arbiterAnswers'))}</h3>` +
      `<table class="arbiter-table"><thead><tr>` +
      `<th>${escapeHtml(t('arbiterColAi'))}</th>` +
      `<th>${escapeHtml(t('arbiterColTime'))}</th>` +
      `<th>${escapeHtml(t('arbiterColAnswer'))}</th></tr></thead>` +
      `<tbody>${rows}</tbody></table>` +
      `<h3>${escapeHtml(t('arbiterSummary'))} (${escapeHtml(r.arbiterName || '')})</h3>` +
      `<div class="arbiter-summary">${renderMarkdownLite(r.verdict || '')}</div>`;
  } else if (entry.mode === 'relay' && entry.result) {
    title.textContent = t('relayResults');
    const rows = (entry.result.turns || []).map((turn, i) =>
      `<tr><td>${i + 1}</td>` +
      `<td><strong>${escapeHtml(turn.name)}</strong></td>` +
      `<td>${escapeHtml(turn.step)}</td>` +
      `<td>${escapeHtml(formatMs(turn.ms))}</td>` +
      `<td class="answer">${escapeHtml(turn.answer)}</td></tr>`).join('');
    body.innerHTML = promptHtml +
      `<h3>${escapeHtml(t('relayConversation'))}</h3>` +
      `<table class="arbiter-table"><thead><tr>` +
      `<th>${escapeHtml(t('relayColTurn'))}</th>` +
      `<th>${escapeHtml(t('arbiterColAi'))}</th>` +
      `<th>${escapeHtml(t('relayColStep'))}</th>` +
      `<th>${escapeHtml(t('arbiterColTime'))}</th>` +
      `<th>${escapeHtml(t('arbiterColAnswer'))}</th></tr></thead>` +
      `<tbody>${rows}</tbody></table>`;
  } else {
    // Broadcast / pokračování / starší položky bez uloženého výsledku:
    // prompt, tabulka cílových AI a navazující zprávy.
    title.textContent = t('historyResults');
    const rows = (entry.targets || []).map((target) =>
      `<tr><td><strong>${escapeHtml(serviceName(target.id))}</strong></td>` +
      `<td>${target.ok ? '✓' : '✗'}</td>` +
      `<td class="answer">${escapeHtml(target.url || '')}</td></tr>`).join('');
    const followRows = (entry.followUps || []).map((f, i) =>
      `<tr><td>${i + 1}</td>` +
      `<td>${escapeHtml(new Date(f.at).toLocaleString(currentLocale))}</td>` +
      `<td class="answer">${escapeHtml(f.prompt)}</td></tr>`).join('');
    body.innerHTML = promptHtml +
      `<h3>${escapeHtml(t('sendTo'))}</h3>` +
      `<table class="arbiter-table"><thead><tr>` +
      `<th>${escapeHtml(t('arbiterColAi'))}</th><th>✓/✗</th><th>URL</th>` +
      `</tr></thead><tbody>${rows}</tbody></table>` +
      (followRows
        ? `<h3>${escapeHtml(t('followUps', { count: entry.followUps.length }))}</h3>` +
          `<table class="arbiter-table"><tbody>${followRows}</tbody></table>`
        : '');
  }
  backdrop.hidden = false;
}

// --- Konverzace z historie v bublinách -------------------------------------
// Klik na položku historie nahradí zadávání konverzací v bublinách;
// tlačítko Výsledky dál ukazuje tabulku.
let conversationEntry = null;
function bubbleHtml(kind, who, text) {
  return `<div class="bubble ${kind}">` +
    (who ? `<span class="bubble-who">${escapeHtml(who)}</span>` : '') +
    `<div>${renderMarkdownLite(text)}</div></div>`;
}
function showConversation(entry) {
  conversationEntry = entry;
  conversationEntryId = entry.id;
  const bubbles = [bubbleHtml('me', '', entry.prompt)];
  if (entry.mode === 'arbiter' && entry.result) {
    for (const a of entry.result.answers || []) {
      bubbles.push(bubbleHtml('ai',
        `${a.name} · ${formatMs(a.ms)}`, a.answer));
    }
    bubbles.push(bubbleHtml('verdict',
      `${t('modeArbiter')} · ${entry.result.arbiterName || ''}`,
      entry.result.verdict || ''));
  } else if (entry.mode === 'relay' && entry.result) {
    for (const turn of entry.result.turns || []) {
      bubbles.push(bubbleHtml('ai',
        `${turn.name} · ${turn.step} · ${formatMs(turn.ms)}`,
        turn.answer));
    }
  } else {
    for (const f of entry.followUps || []) {
      bubbles.push(bubbleHtml(
        f.mode === 'continue' ? 'me' : 'ai', '', f.prompt));
    }
  }
  document.getElementById('conversation-bubbles').innerHTML =
    bubbles.join('');
  document.getElementById('composer').hidden = true;
  document.getElementById('conversation').hidden = false;
  renderHistory();
}
function hideConversation() {
  conversationEntry = null;
  conversationEntryId = null;
  document.getElementById('conversation').hidden = true;
  document.getElementById('composer').hidden = false;
  renderHistory();
}
document.getElementById('conversation-back')
  .addEventListener('click', hideConversation);
document.getElementById('conversation-results')
  .addEventListener('click', () => {
    if (conversationEntry) showHistoryResults(conversationEntry);
  });
