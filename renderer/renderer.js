const SERVICES = [
  { id: 'grok', name: 'Grok', ai: true, home: 'https://grok.com', newChat: 'https://grok.com/' },
  { id: 'muse', name: 'Muse', ai: true, home: 'https://muse.ai', newChat: 'https://muse.ai/' },
  { id: 'cursor', name: 'Cursor', ai: true, home: 'https://cursor.com/agents', newChat: 'https://cursor.com/agents' },
  { id: 'claude', name: 'Claude', ai: true, home: 'https://claude.ai/', newChat: 'https://claude.ai/new' },
  { id: 'chatgpt', name: 'ChatGPT', ai: true, home: 'https://chatgpt.com/', newChat: 'https://chatgpt.com/' },
  { id: 'kimi', name: 'Kimi K3', ai: true, home: 'https://www.kimi.ai/', newChat: 'https://www.kimi.ai/' },
  { id: 'deepseek', name: 'DeepSeek', ai: true, home: 'https://chat.deepseek.com/', newChat: 'https://chat.deepseek.com/' },
  { id: 'gemini', name: 'Gemini', ai: true, home: 'https://gemini.google.com/app', newChat: 'https://gemini.google.com/app' },
  { id: 'copilot', name: 'Copilot', ai: true, home: 'https://copilot.microsoft.com/', newChat: 'https://copilot.microsoft.com/' },
  { id: 'github', name: 'GitHub', ai: false, home: 'https://github.com/' },
  // Přímo přihlašovací vstup Azure DevOps: nepřihlášeného pošle na
  // Microsoft login a po přihlášení vrátí na https://dev.azure.com/
  // (samotné dev.azure.com nepřihlášeného přesměruje na marketingovou
  // stránku azure.microsoft.com, kde Přihlásit se otevíralo prohlížeč).
  { id: 'azure', name: 'Azure DevOps', ai: false,
    home: 'https://app.vssps.visualstudio.com/_signin?realm=dev.azure.com&reply_to=https%3A%2F%2Fdev.azure.com%2F' },
];

const DEFAULT_VISIBLE = { grok: true, muse: true, cursor: true, github: false, azure: false }; // nové AI se zapnou zaškrtávátkem nahoře
const DEFAULT_SEND = { grok: true, muse: true, cursor: true }; // ostatní AI si uživatel zaškrtne v composeru

function loadState(key, defaults) {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(key) || '{}') };
  } catch {
    return { ...defaults };
  }
}

const visible = loadState('visible', DEFAULT_VISIBLE);
const sendTo = loadState('sendTo', DEFAULT_SEND);
let composerOpen = localStorage.getItem('composerOpen') === '1';

const AI_IDS = SERVICES.filter((s) => s.ai).map((s) => s.id);
const settings = loadState('settings', {
  order: [...AI_IDS],
  enabled: {}, // id -> false znamená: AI se vůbec nenabízí ve volbách
  devBehavior: 'panel', // 'panel' = část obrazovky, 'full' = přes celou obrazovku
  layout: 'columns', // 'columns' | 'rows' | 'grid'
});
// Migrace pořadí: uložené pořadí zachovat, nové AI přidat na konec.
const savedOrder = Array.isArray(settings.order)
  ? settings.order.filter((id) => AI_IDS.includes(id)) : [];
settings.order = [...savedOrder, ...AI_IDS.filter((id) => !savedOrder.includes(id))];
if (!settings.enabled || typeof settings.enabled !== 'object') settings.enabled = {};
for (const id of AI_IDS) {
  if (settings.enabled[id] === undefined) settings.enabled[id] = true;
}

function isEnabled(svc) {
  return !svc.ai || settings.enabled[svc.id] !== false;
}
// GitHub/Azure zobrazené přes celou obrazovku (jen v režimu 'full').
let fullService = null;

function saveSettings() {
  localStorage.setItem('settings', JSON.stringify(settings));
}

const panesEl = document.getElementById('panes');
const views = {};
const panes = {};
const showBoxes = {};
const sendBoxes = {};

// --- Panely ---------------------------------------------------------------

for (const svc of SERVICES) {
  const pane = document.createElement('section');
  pane.className = 'pane';
  pane.id = `pane-${svc.id}`;
  pane.innerHTML = `
    <div class="pane-head">
      <strong>${svc.name}</strong>
      <span class="spacer"></span>
      <button data-act="back" title="Zpět">←</button>
      <button data-act="forward" title="Vpřed">→</button>
      <button data-act="reload" title="Obnovit">⟳</button>
      <button data-act="home" title="Domů">⌂</button>
    </div>`;
  const view = document.createElement('webview');
  view.id = `view-${svc.id}`;
  view.setAttribute('src', svc.home);
  view.setAttribute('partition', `persist:${svc.id}`);
  view.setAttribute('allowpopups', '');
  pane.appendChild(view);
  panesEl.appendChild(pane);
  panes[svc.id] = pane;
  views[svc.id] = view;

  pane.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      if (act === 'back' && view.canGoBack()) view.goBack();
      if (act === 'forward' && view.canGoForward()) view.goForward();
      if (act === 'reload') view.reload();
      if (act === 'home') view.loadURL(svc.home);
    });
  });
}

function isShown(svc) {
  if (!isEnabled(svc)) return false;
  return fullService ? svc.id === fullService : !!visible[svc.id];
}

function applyVisible() {
  // Pořadí: AI podle nastavení, GitHub a Azure DevOps za nimi.
  const orderOf = (svc) => svc.ai
    ? settings.order.indexOf(svc.id)
    : AI_IDS.length + SERVICES.indexOf(svc);
  for (const svc of SERVICES) {
    panes[svc.id].style.order = orderOf(svc);
    panes[svc.id].classList.toggle('hidden', !isShown(svc));
    if (showBoxes[svc.id]) showBoxes[svc.id].checked = isShown(svc);
  }
  panesEl.className = `layout-${settings.layout}`;
  if (settings.layout === 'grid') {
    const count = SERVICES.filter(isShown).length || 1;
    const cols = Math.ceil(Math.sqrt(count));
    panesEl.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    panesEl.style.gridAutoRows = '1fr';
  } else {
    panesEl.style.gridTemplateColumns = '';
    panesEl.style.gridAutoRows = '';
  }
  localStorage.setItem('visible', JSON.stringify(visible));
}

function onShowToggle(svc, checked) {
  if (settings.devBehavior === 'full' && !svc.ai) {
    // Přepínač přes celou obrazovku; odškrtnutí vrátí původní panely.
    fullService = checked ? svc.id : null;
    visible[svc.id] = false;
  } else {
    fullService = null;
    visible[svc.id] = checked;
  }
  applyVisible();
}

// --- Zaškrtávátka ---------------------------------------------------------

function makeToggle(container, svc, state, onChange) {
  const label = document.createElement('label');
  label.className = 'toggle' + (svc.ai ? '' : ' non-ai');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = !!state[svc.id];
  box.addEventListener('change', () => onChange(box.checked));
  label.append(box, document.createTextNode(svc.name));
  container.appendChild(label);
  return box;
}

const showToggles = document.getElementById('show-toggles');
const sendToggles = document.getElementById('send-toggles');

// Volby nahoře i v composeru: jen povolené AI, v pořadí z nastavení;
// GitHub a Azure DevOps za nimi (jen nahoře, nejsou cíle konverzace).
function renderToggles() {
  showToggles.innerHTML = '';
  sendToggles.innerHTML = '';
  for (const key of Object.keys(showBoxes)) delete showBoxes[key];
  for (const key of Object.keys(sendBoxes)) delete sendBoxes[key];
  const orderedAi = settings.order
    .map((id) => SERVICES.find((s) => s.id === id))
    .filter((svc) => svc && isEnabled(svc));
  for (const svc of [...orderedAi, ...SERVICES.filter((s) => !s.ai)]) {
    showBoxes[svc.id] = makeToggle(showToggles, svc, visible,
      (checked) => onShowToggle(svc, checked));
  }
  for (const svc of orderedAi) {
    sendBoxes[svc.id] = makeToggle(sendToggles, svc, sendTo, (checked) => {
      sendTo[svc.id] = checked;
      localStorage.setItem('sendTo', JSON.stringify(sendTo));
    });
  }
}
renderToggles();

// --- Nastavení --------------------------------------------------------------

const settingsEl = document.getElementById('settings');
const settingsToggle = document.getElementById('settings-toggle');
settingsToggle.addEventListener('click', () => {
  settingsEl.hidden = !settingsEl.hidden;
  settingsToggle.setAttribute('aria-pressed', String(!settingsEl.hidden));
});

const orderList = document.getElementById('order-list');
function renderOrder() {
  orderList.innerHTML = '';
  settings.order.forEach((id, index) => {
    const svc = SERVICES.find((s) => s.id === id);
    const row = document.createElement('div');
    row.className = 'order-row' + (settings.enabled[id] === false ? ' disabled-ai' : '');
    const enabledBox = document.createElement('input');
    enabledBox.type = 'checkbox';
    enabledBox.checked = settings.enabled[id] !== false;
    enabledBox.title = 'Zobrazovat ve volbách (nahoře a v nové konverzaci)';
    enabledBox.addEventListener('change', () => {
      settings.enabled[id] = enabledBox.checked;
      if (!enabledBox.checked) visible[id] = false;
      saveSettings();
      renderOrder();
      renderToggles();
      applyVisible();
    });
    const name = document.createElement('span');
    name.className = 'order-name';
    name.textContent = `${index + 1}. ${svc.name}`;
    const up = document.createElement('button');
    up.textContent = '↑';
    up.title = 'Posunout výš';
    up.disabled = index === 0;
    const down = document.createElement('button');
    down.textContent = '↓';
    down.title = 'Posunout níž';
    down.disabled = index === settings.order.length - 1;
    const move = (delta) => {
      const other = index + delta;
      [settings.order[index], settings.order[other]] =
        [settings.order[other], settings.order[index]];
      saveSettings();
      renderOrder();
      renderToggles();
      applyVisible();
    };
    up.addEventListener('click', () => move(-1));
    down.addEventListener('click', () => move(1));
    row.append(enabledBox, name, up, down);
    orderList.appendChild(row);
  });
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

// --- Composer -------------------------------------------------------------

const composerEl = document.getElementById('composer');
const composerToggle = document.getElementById('composer-toggle');
const promptEl = document.getElementById('prompt');
const sendBtn = document.getElementById('send');
const statusEl = document.getElementById('status');

function applyComposer() {
  composerEl.hidden = !composerOpen;
  composerToggle.setAttribute('aria-pressed', String(composerOpen));
  localStorage.setItem('composerOpen', composerOpen ? '1' : '0');
  if (composerOpen) promptEl.focus();
}

composerToggle.addEventListener('click', () => {
  composerOpen = !composerOpen;
  applyComposer();
});

// Skript, který se spustí uvnitř stránky AI: najde vstupní pole, vloží text
// a odešle (tlačítkem, jinak Enterem). Vrací { ok, detail }.
function buildInjectScript(text) {
  return `(async () => {
    const TEXT = ${JSON.stringify(text)};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const visibleEl = (el) => {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width > 80 && r.height > 18 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const findInput = () => {
      const candidates = [...document.querySelectorAll(
        'textarea, [contenteditable="true"], div[role="textbox"]')].filter(visibleEl);
      const scored = candidates.map((el) => {
        const hint = ((el.getAttribute('placeholder') || '') + ' ' +
          (el.getAttribute('aria-label') || '')).toLowerCase();
        if (/search|hledat|e-?mail|password|heslo/.test(hint)) return { el, score: -1 };
        const r = el.getBoundingClientRect();
        let score = r.width;
        if (/ask|message|prompt|zpráv|napiš|chat|agent|task|úkol/.test(hint)) score += 10000;
        if (el.tagName === 'TEXTAREA') score += 1000;
        return { el, score };
      }).filter((c) => c.score >= 0).sort((a, b) => b.score - a.score);
      return scored.length ? scored[0].el : null;
    };

    let input = null;
    for (let i = 0; i < 60 && !input; i++) { input = findInput(); if (!input) await sleep(250); }
    if (!input) return { ok: false, detail: 'nenašla jsem vstupní pole (přihlášení?)' };

    input.focus();
    await sleep(150);
    if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
      const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(input, TEXT);
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: TEXT }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      document.execCommand('selectAll', false, null);
      if (!document.execCommand('insertText', false, TEXT)) {
        input.textContent = TEXT;
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: TEXT }));
      }
    }
    await sleep(400);

    const valueNow = () => (input.value !== undefined ? input.value : input.textContent || '');
    if (!valueNow().includes(TEXT.slice(0, 20))) {
      return { ok: false, detail: 'text se nepodařilo vložit do pole' };
    }

    const inputRect = input.getBoundingClientRect();
    const buttons = [...document.querySelectorAll('button, [role="button"]')]
      .filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 10 && r.height > 10 && !b.disabled &&
          b.getAttribute('aria-disabled') !== 'true';
      });
    const sendBtn = buttons
      .map((b) => {
        const label = ((b.getAttribute('aria-label') || '') + ' ' + (b.title || '') + ' ' +
          (b.textContent || '')).toLowerCase().trim();
        let score = -1;
        if (/^(send|odeslat|submit|spustit|start|run|create|vytvořit)/.test(label)) score = 100;
        else if (/send|odeslat|submit/.test(label)) score = 50;
        else if (b.type === 'submit') score = 40;
        if (score >= 0) {
          const r = b.getBoundingClientRect();
          score -= Math.hypot(r.left - inputRect.right, r.top - inputRect.top) / 100;
        }
        return { b, score };
      })
      .filter((c) => c.score >= 0)
      .sort((a, b) => b.score - a.score)[0];

    const urlBefore = location.href;
    if (sendBtn) {
      sendBtn.b.click();
    } else {
      for (const type of ['keydown', 'keypress', 'keyup']) {
        input.dispatchEvent(new KeyboardEvent(type, {
          key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
        }));
      }
    }

    for (let i = 0; i < 20; i++) {
      await sleep(300);
      if (!valueNow().includes(TEXT.slice(0, 20)) || location.href !== urlBefore) {
        return { ok: true, detail: 'odesláno' };
      }
    }
    return { ok: true, detail: 'odesláno (neověřeno)' };
  })()`;
}

function waitForLoad(view, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const done = () => { cleanup(); resolve(); };
    const timer = setTimeout(done, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      view.removeEventListener('did-finish-load', done);
      view.removeEventListener('did-fail-load', done);
    };
    view.addEventListener('did-finish-load', done);
    view.addEventListener('did-fail-load', done);
  });
}

async function sendToService(svc, text) {
  const view = views[svc.id];
  const loaded = waitForLoad(view);
  view.loadURL(svc.newChat);
  await loaded;
  const result = await Promise.race([
    view.executeJavaScript(buildInjectScript(text)),
    new Promise((resolve) => setTimeout(
      () => resolve({ ok: false, detail: 'vypršel časový limit' }), 30000)),
  ]);
  return result;
}

async function sendPrompt() {
  const text = promptEl.value.trim();
  const targets = SERVICES.filter((s) => s.ai && isEnabled(s) && sendTo[s.id]);
  if (!text) { statusEl.textContent = 'Nejdřív napiš zadání.'; promptEl.focus(); return; }
  if (!targets.length) { statusEl.textContent = 'Vyber aspoň jednu AI.'; return; }

  // Cílové AI musí být vidět, ať je vidět, co se v nich děje.
  fullService = null;
  for (const svc of targets) visible[svc.id] = true;
  applyVisible();

  sendBtn.disabled = true;
  statusEl.textContent = `Odesílám do: ${targets.map((s) => s.name).join(', ')}…`;
  const results = await Promise.all(targets.map(async (svc) => {
    try {
      const r = await sendToService(svc, text);
      return `${svc.name} ${r.ok ? '✓' : '✗'} ${r.detail}`;
    } catch (err) {
      return `${svc.name} ✗ ${err.message || err}`;
    }
  }));
  statusEl.textContent = results.join(' · ');
  sendBtn.disabled = false;
  if (results.every((r) => r.includes('✓'))) promptEl.value = '';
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
    .filter((svc) => svc && isEnabled(svc));
  const svc = orderedAi[index];
  if (!svc) return;
  onShowToggle(svc, !isShown(svc));
}

window.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey)) return;
  const index = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].indexOf(event.key);
  if (index >= 0) toggleService(index);
});

// Zkratky zachycené v hlavním procesu, když je fokus uvnitř webview.
window.desktop?.onToggleService(toggleService);

// --- Aktualizace ----------------------------------------------------------

const updateBanner = document.getElementById('update-banner');
const updateText = document.getElementById('update-text');
const updateAction = document.getElementById('update-action');
const updateDismiss = document.getElementById('update-dismiss');
const updateCheckBtn = document.getElementById('update-check');
const updateStatusEl = document.getElementById('update-status');
let updateState = null;
let updateDismissedFor = null;

window.desktop?.getVersion().then((v) => {
  document.getElementById('app-version').textContent = v;
}).catch(() => {});

function renderUpdate(status) {
  updateState = status;
  updateStatusEl.textContent = status.message || '';
  const actionable = ['available', 'available-manual', 'downloading',
    'installing', 'ready-restart'].includes(status.phase);
  const dismissed = status.phase === 'available' &&
    updateDismissedFor === status.latest;
  updateBanner.hidden = !actionable || dismissed;
  updateText.textContent = status.message || '';
  updateAction.hidden = status.phase === 'downloading' ||
    status.phase === 'installing';
  updateAction.disabled = false;
  updateAction.textContent =
    status.phase === 'ready-restart' ? 'Restartovat teď' :
    status.phase === 'available-manual' ? 'Otevřít stránku verzí' :
    'Stáhnout a nainstalovat';
  updateCheckBtn.disabled = status.phase === 'checking' ||
    status.phase === 'downloading' || status.phase === 'installing';
}

window.desktop?.onUpdateStatus(renderUpdate);

updateCheckBtn.addEventListener('click', async () => {
  updateDismissedFor = null;
  const status = await window.desktop?.checkForUpdates();
  if (status) renderUpdate(status);
});

updateAction.addEventListener('click', async () => {
  if (!updateState) return;
  if (updateState.phase === 'ready-restart') {
    window.desktop?.restartForUpdate();
  } else if (updateState.phase === 'available-manual') {
    window.desktop?.openReleases(updateState.releaseUrl);
  } else {
    updateAction.disabled = true;
    const status = await window.desktop?.installUpdate();
    if (status) renderUpdate(status);
  }
});

updateDismiss.addEventListener('click', () => {
  updateDismissedFor = updateState?.latest || null;
  updateBanner.hidden = true;
});

// Pro testy.
window.MyAIClient = { SERVICES, buildInjectScript };

applyVisible();
applyComposer();
