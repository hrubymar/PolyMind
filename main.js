'use strict';

const electron = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { windowOpenAction, isAppStoreUrl, externalAction,
  panelNavigationAllowed } = require('./nav');
const { createUpdater, validateReleaseUrl } = require('./updater');

// --- Diagnostický log (čistá logika, testovatelná bez Electronu) ----------
// JSON řádky v polymind.log, aby šel soubor poslat k analýze, když
// odesílání/štafeta/přenos konverzace nefunguje. Rotace při 2 MB.
// Limity (audit 1.5.18): záznam má strop velikosti, klíče z dat
// nesmí přepsat at/level/event a čtení bere jen konec souboru.
const LOG_MAX_BYTES = 2 * 1024 * 1024;
const LOG_ENTRY_MAX_BYTES = 8192;
const LOG_READ_LIMIT = 512 * 1024;
const LOG_LEVELS = ['debug', 'info', 'warn', 'error'];
const LOG_RESERVED_KEYS = new Set(['at', 'level', 'event']);

function sanitizeLogValue(value, depth = 0) {
  if (typeof value === 'string') return value.slice(0, 1000);
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === 'boolean' || value == null) return value;
  if (depth >= 3) return String(value).slice(0, 200);
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((v) => sanitizeLogValue(v, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, v] of Object.entries(value).slice(0, 30)) {
      if (key === '__proto__' || key === 'constructor' ||
          key === 'prototype') continue;
      out[key.slice(0, 64)] = sanitizeLogValue(v, depth + 1);
    }
    return out;
  }
  return String(value).slice(0, 1000);
}

function buildLogEntry(level, event, data = {}) {
  const entry = {};
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [key, value] of Object.entries(data).slice(0, 40)) {
      if (LOG_RESERVED_KEYS.has(key) || key === '__proto__' ||
          key === 'constructor' || key === 'prototype') continue;
      entry[key.slice(0, 64)] = sanitizeLogValue(value);
    }
  }
  // Rezervované klíče se zapisují až nakonec, data je nepřepíšou.
  entry.at = new Date().toISOString();
  entry.level = LOG_LEVELS.includes(level) ? level : 'info';
  entry.event = String(event || 'unknown')
    .replace(/[\0-\x1f\x7f]/g, ' ').slice(0, 80) || 'unknown';
  // Strop velikosti záznamu: největší hodnoty se zahazují, dokud
  // se řádek nevejde. Diagnostický souhrn tak nikdy nedostane
  // megabajtový řádek z jednoho log:write.
  let line = JSON.stringify(entry);
  while (Buffer.byteLength(line) > LOG_ENTRY_MAX_BYTES) {
    const keys = Object.keys(entry)
      .filter((k) => !LOG_RESERVED_KEYS.has(k));
    if (!keys.length) break;
    keys.sort((a, b) =>
      JSON.stringify(entry[b]).length - JSON.stringify(entry[a]).length);
    delete entry[keys[0]];
    entry.truncated = true;
    line = JSON.stringify(entry);
  }
  return entry;
}

function createLogger(logPath, maxBytes = LOG_MAX_BYTES) {
  function rotateIfNeeded() {
    try {
      if (fs.statSync(logPath).size > maxBytes) {
        try { fs.rmSync(`${logPath}.old`, { force: true }); } catch { /* */ }
        fs.renameSync(logPath, `${logPath}.old`);
      }
    } catch { /* log zatím neexistuje */ }
  }
  function write(level, event, data = {}) {
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      rotateIfNeeded();
      fs.appendFileSync(logPath,
        `${JSON.stringify(buildLogEntry(level, event, data))}\n`);
      // Rotace i po zápisu: soubor nikdy nepřeroste limit o víc
      // než jeden (omezený) záznam. Právě zapsaný záznam pak leží
      // v .old; readLogTail ho umí přečíst zpět.
      rotateIfNeeded();
    } catch { /* logování nesmí shodit aplikaci */ }
  }
  return { write, path: logPath };
}

// Přečte jen posledních `limit` bajtů souboru (ne celý do paměti).
function readFileTail(filePath, limit) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, limit);
    const buffer = Buffer.alloc(length);
    if (length > 0) fs.readSync(fd, buffer, 0, length, size - length);
    return { buffer, size, truncated: size > limit };
  } catch {
    return { buffer: Buffer.alloc(0), size: 0, truncated: false };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* */ }
    }
  }
}

function readLogTail(logPath, limit = LOG_READ_LIMIT) {
  const main = readFileTail(logPath, limit);
  let buffer = main.buffer;
  let size = main.size;
  let truncated = main.truncated;
  if (buffer.length < limit) {
    // Po rotaci může být hlavní soubor skoro prázdný a čerstvé
    // záznamy v .old – doplnit konec z něj.
    const old = readFileTail(`${logPath}.old`, limit - buffer.length);
    if (old.size > 0) {
      buffer = Buffer.concat([old.buffer, buffer]);
      size += old.size;
      truncated = truncated || old.truncated || old.size > old.buffer.length;
    }
  }
  let content = buffer.toString('utf8');
  if (truncated) {
    const nl = content.indexOf('\n');
    // Obří jednořádkový log: bez nového řádku vrátit konec tak,
    // jak je – ne prázdno.
    if (nl >= 0) content = content.slice(nl + 1);
  }
  return { content, path: logPath, size, truncated };
}

// Validace vstupů z rendereru (čisté funkce pro testy).
function sanitizeNotify(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const title = typeof payload.title === 'string'
    ? payload.title.slice(0, 120) : 'PolyMind';
  const body = typeof payload.body === 'string'
    ? payload.body.slice(0, 500) : '';
  return { title: title || 'PolyMind', body };
}

function finiteOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function sanitizeTooltipPayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
  const lines = Array.isArray(payload.lines)
    ? payload.lines.slice(0, 12).map((line) => ({
      label: str(line?.label, 120) || '',
      percent: Number.isFinite(Number(line?.percent))
        ? Math.max(0, Math.min(100, Number(line.percent))) : null,
      percentText: str(line?.percentText, 40) || '',
      resetText: str(line?.resetText, 80),
    }))
    : [];
  return {
    name: str(payload.name, 120) || '',
    color: str(payload.color, 32) || '',
    lines,
    note: str(payload.note, 300),
    emptyText: str(payload.emptyText, 200) || '',
    x: finiteOr(payload.x, 0),
    y: finiteOr(payload.y, 0),
    height: Math.max(90, Math.min(420, finiteOr(payload.height, 180))),
  };
}

// V plain Node (testy) vrací require('electron') cestu k binárce,
// ne API – pak se exportují jen čisté funkce výše.
if (!electron || typeof electron !== 'object' || !electron.app) {
  module.exports = { sanitizeLogValue, buildLogEntry, createLogger,
    readLogTail, sanitizeNotify, sanitizeTooltipPayload,
    LOG_MAX_BYTES, LOG_ENTRY_MAX_BYTES, LOG_READ_LIMIT };
  return;
}

const { app, BrowserWindow, ipcMain, shell, screen, dialog, Menu,
  session, Notification } = electron;

// Data aplikace žijí v adresáři PolyMind. Při prvním spuštění po
// přejmenování se sem přesune původní datový adresář (přihlášení,
// nastavení, historie), aby se nic neztratilo.
{
  const appData = app.getPath('appData');
  const userDataDir = path.join(appData, 'PolyMind');
  const legacyDir = path.join(appData, 'MyAIClient');
  try {
    if (!fs.existsSync(userDataDir) && fs.existsSync(legacyDir)) {
      fs.renameSync(legacyDir, userDataDir);
    }
  } catch {
    // Přesun se nepovedl (jiný disk, práva): zkusit kopii, jinak
    // aplikace nastartuje s prázdným profilem v novém adresáři.
    try { fs.cpSync(legacyDir, userDataDir, { recursive: true }); } catch { /* prázdný profil */ }
  }
  app.setPath('userData', userDataDir);
}

// Jedna instance: druhá by si přepsala log, session i updater.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

// Panely nesmí usínat ani při překrytém/neaktivním okně: jinak se
// realtime spojení (notifikace, žádosti o schválení v Muse) utrhne
// a nové události se objeví až po ručním refreshi panelu.
for (const flag of [
  'disable-background-timer-throttling',
  'disable-backgrounding-occluded-windows',
  'disable-renderer-backgrounding',
]) {
  app.commandLine.appendSwitch(flag);
}
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const logPath = path.join(app.getPath('userData'), 'polymind.log');
const logger = createLogger(logPath);
const writeLog = logger.write;

let mainWindow = null;
let tooltipWin = null;
let tooltipGeneration = 0;
// Počet právě vytvářených vlastních oken (hlavní/tooltip), aby je
// web-contents-created nezaměnilo za popup z panelu.
let internalWindowCreations = 0;
function markInternalWindowCreation() {
  internalWindowCreations += 1;
  // Pojistka: kdyby web-contents-created pro vlastní okno
  // z nějakého důvodu nepřišlo, čítač nesmí zůstat viset a
  // příští popup z panelu by přišel o ochranu.
  setTimeout(() => { internalWindowCreations = 0; }, 1000).unref?.();
}

function isMainSender(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;
  // Jen hlavní frame vlastního UI, ne vložený rámec.
  if (event.senderFrame &&
      event.senderFrame !== mainWindow.webContents.mainFrame) {
    return false;
  }
  return true;
}

// Externí otevření jen přes allowlist z nav.js: http/https do
// prohlížeče, mailto/tel po potvrzení, ostatní schémata nikdy
// (file:, smb:, ms-msdt:, javascript:, data:…).
async function openExternalSafe(url) {
  if (typeof url !== 'string' || url.length > 4096) {
    writeLog('warn', 'external-blocked', { url: String(url).slice(0, 200) });
    return false;
  }
  const action = externalAction(url);
  if (action === 'external') {
    try {
      await shell.openExternal(url);
      return true;
    } catch (err) {
      writeLog('warn', 'external-failed',
        { url, error: String(err?.message || err) });
      return false;
    }
  }
  if (action === 'external-confirm') {
    const options = {
      type: 'question',
      buttons: ['Otevřít', 'Zrušit'],
      defaultId: 1,
      cancelId: 1,
      message: 'Otevřít odkaz v externí aplikaci?',
      detail: url.slice(0, 500),
    };
    const { response } = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options);
    if (response !== 0) return false;
    try {
      await shell.openExternal(url);
      return true;
    } catch {
      return false;
    }
  }
  writeLog('warn', 'external-blocked', { url });
  return false;
}

// Throttle chyb z konzole panelů: stejná chyba webu se nesmí
// opakovat v logu tisíckrát.
const consoleThrottle = new Map();
function logPanelConsole(message, sourceId) {
  const key = `${String(sourceId || '').slice(0, 120)}|${String(message).slice(0, 120)}`;
  const now = Date.now();
  let bucket = consoleThrottle.get(key);
  if (!bucket || now - bucket.windowStart > 60000) {
    bucket = { windowStart: now, count: 0 };
    consoleThrottle.set(key, bucket);
    if (consoleThrottle.size > 200) consoleThrottle.clear();
  }
  bucket.count += 1;
  if (bucket.count > 5) return;
  writeLog('error', 'panel-console', {
    message: String(message).slice(0, 500),
    source: String(sourceId || '').slice(0, 200),
  });
}

// Navigační ochrana panelu/popupu: web ano, obchod a cizí schémata
// ne – včetně subframů a serverových redirectů.
function guardPanelNavigation(contents) {
  const check = (via) => (event, url) => {
    if (!panelNavigationAllowed(url)) {
      event.preventDefault();
      writeLog('warn',
        isAppStoreUrl(url) ? 'panel-store-blocked' : 'panel-nav-blocked',
        { url: String(url).slice(0, 500), via });
    }
  };
  contents.on('will-navigate', check('navigate'));
  contents.on('will-redirect', check('redirect'));
  contents.on('will-frame-navigate', (event) => {
    if (!panelNavigationAllowed(event.url)) {
      event.preventDefault();
      writeLog('warn',
        isAppStoreUrl(event.url)
          ? 'panel-store-blocked' : 'panel-nav-blocked',
        { url: String(event.url).slice(0, 500), via: 'frame' });
    }
  });
}

function panelWindowOpenHandler(contents) {
  return ({ url }) => {
    const action = windowOpenAction(url);
    if (action === 'blocked') {
      writeLog('warn',
        isAppStoreUrl(url) ? 'panel-store-blocked' : 'panel-open-blocked',
        { url: String(url).slice(0, 500) });
      return { action: 'deny' };
    }
    if (action === 'same-panel') {
      // Microsoft/Azure přihlašování přímo v panelu, ne popup ani
      // výchozí prohlížeč.
      contents.loadURL(url).catch((err) => {
        writeLog('warn', 'panel-load-failed',
          { url, error: String(err?.message || err) });
      });
      return { action: 'deny' };
    }
    if (action === 'popup') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 560,
          height: 760,
          autoHideMenuBar: true,
          webPreferences: {
            session: contents.session,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            devTools: !app.isPackaged,
          },
        },
      };
    }
    // external / external-confirm přes allowlist (mailto/tel
    // s potvrzením, ostatní schémata se sem vůbec nedostanou).
    openExternalSafe(url);
    return { action: 'deny' };
  };
}

const panelSessions = new Set();
function guardPanelSession(ses) {
  if (panelSessions.has(ses)) return;
  panelSessions.add(ses);
  // POZOR: 'notifications' záměrně nepovolujeme, aby žádosti
  // o schválení zůstávaly jako karta přímo v chatu. Problém
  // s kartami až po refreshi byl hlášen už před 1.2.1, která
  // notifikace povolila, takže příčina může být na straně
  // Muse webu (postranní chat), ne PolyMind.
  const allowed = ['fullscreen', 'clipboard-sanitized-write'];
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    const grant = allowed.includes(permission);
    writeLog('info', 'permission-request', { permission, grant });
    callback(grant);
  });
  ses.setPermissionCheckHandler((_wc, permission) =>
    allowed.includes(permission));
}

function attachPanelGuards(contents) {
  // Bez tokenů "PolyMind/…" a "Electron/…" v User-Agentu se weby
  // chovají jako v Chromu a přihlašování (Google
  // disallowed_useragent) nenaráží na blokaci vložených
  // prohlížečů. Stejnou identitu drží mobilní panely
  // (renderer/mobile.js + nativní plugin).
  contents.setUserAgent(
    contents.getUserAgent()
      .replace(/\sElectron\/[\d.]+/, '')
      .replace(/\sPolyMind\/[\d.]+/, ''),
  );

  // Panel nesmí na pozadí usínat: notifikace a žádosti o schválení
  // se mají objevit hned, ne až po refreshi.
  contents.setBackgroundThrottling(false);
  guardPanelSession(contents.session);

  contents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (isMainFrame) {
      writeLog('warn', 'panel-load-failed', { code, description, url });
    }
  });
  contents.on('render-process-gone', (_e, details) => {
    writeLog('error', 'panel-gone',
      { reason: details.reason, url: contents.getURL() });
  });
  contents.on('unresponsive', () => {
    writeLog('warn', 'panel-unresponsive', { url: contents.getURL() });
  });
  contents.on('console-message', (_e, level, message, _line, sourceId) => {
    // Jen chyby: varování webů log zaplavila (167 z 172 řádků).
    if (level >= 3) logPanelConsole(message, sourceId);
  });

  guardPanelNavigation(contents);
  contents.setWindowOpenHandler(panelWindowOpenHandler(contents));
  // Panel si nesmí vytvořit vlastní webview.
  contents.on('will-attach-webview', (event) => event.preventDefault());

  // Zkratky musí fungovat i tehdy, když je fokus uvnitř Groku/Muse.
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const mod = input.control || input.meta;
    if (app.isPackaged && (input.key === 'F12' ||
        (mod && input.shift && ['i', 'j', 'c'].includes(
          input.key.toLowerCase())))) {
      event.preventDefault();
      return;
    }
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mod && input.key === '0') {
      event.preventDefault();
      mainWindow.webContents.send('toggle-polymind');
    } else if (mod && ['1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(input.key)) {
      event.preventDefault();
      mainWindow.webContents.send('toggle-service', Number(input.key) - 1);
    } else if (input.key === 'F5' || (mod && input.key.toLowerCase() === 'r')) {
      event.preventDefault();
      contents.reload();
    }
  });
}

// Popup z panelu (přihlašování) má stejnou ochranu jako panel.
function attachPopupGuards(contents) {
  guardPanelSession(contents.session);
  guardPanelNavigation(contents);
  contents.setWindowOpenHandler(panelWindowOpenHandler(contents));
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('console-message', (_e, level, message, _line, sourceId) => {
    if (level >= 3) logPanelConsole(message, sourceId);
  });
}

app.on('web-contents-created', (_event, contents) => {
  const type = contents.getType();
  if (type === 'webview') {
    attachPanelGuards(contents);
  } else if (type === 'window') {
    if (internalWindowCreations > 0) {
      internalWindowCreations -= 1;
      return;
    }
    attachPopupGuards(contents);
  }
});

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function createMainWindow() {
  const indexPath = path.join(__dirname, 'renderer', 'index.html');
  if (!fs.existsSync(indexPath)) {
    writeLog('error', 'missing-index', { indexPath });
    dialog.showErrorBox('PolyMind',
      `Chybí soubor uživatelského rozhraní:\n${indexPath}\n\n` +
      'Instalace je poškozená, nainstalujte PolyMind znovu.');
    app.quit();
    return null;
  }
  markInternalWindowCreation();
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 800,
    minHeight: 560,
    autoHideMenuBar: true,
    backgroundColor: '#111318',
    title: 'PolyMind',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: !app.isPackaged,
      // Bez throttlingu na pozadí: jinak panely v neaktivním okně
      // zpomalují časovače a notifikace i žádosti o schválení
      // (třeba v Muse) se objeví až po ručním refreshi panelu.
      backgroundThrottling: false,
    },
  });
  mainWindow = win;

  // Hlavní okno smí zobrazovat jen vlastní UI. Navigace jinam
  // (vložený odkaz, přesměrování) se blokuje; externí odkazy
  // jdou přes allowlist do prohlížeče.
  const indexUrl = `file://${indexPath.split(path.sep).join('/')}`;
  const guardMainNavigation = (event, url) => {
    if (url === indexUrl || url.startsWith(`${indexUrl}#`) ||
        url.startsWith(`${indexUrl}?`)) return;
    event.preventDefault();
    writeLog('warn', 'main-nav-blocked', { url: String(url).slice(0, 500) });
  };
  win.webContents.on('will-navigate', guardMainNavigation);
  win.webContents.on('will-redirect', guardMainNavigation);
  win.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) guardMainNavigation(event, event.url);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });

  // Webview panely: renderer si nesmí podstrčit preload ani
  // nodeIntegration; vynutit bezpečné webPreferences a známou
  // partition, cizí schémata v src odmítnout.
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    delete params.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.allowRunningInsecureContent = false;
    webPreferences.enableRemoteModule = false;
    webPreferences.devTools = !app.isPackaged;
    if (params.partition &&
        !/^persist:[A-Za-z0-9_-]+$/.test(params.partition)) {
      writeLog('warn', 'webview-partition-blocked',
        { partition: String(params.partition).slice(0, 100) });
      delete params.partition;
    }
    if (params.src && !panelNavigationAllowed(params.src)) {
      event.preventDefault();
      writeLog('warn', 'webview-src-blocked',
        { url: String(params.src).slice(0, 500) });
    }
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !app.isPackaged) return;
    const mod = input.control || input.meta;
    if (input.key === 'F12' ||
        (mod && input.shift && ['i', 'j', 'c'].includes(
          input.key.toLowerCase()))) {
      event.preventDefault();
    }
  });

  win.on('move', hideTooltip);
  win.on('resize', hideTooltip);
  win.on('blur', hideTooltip);
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
    hideTooltip();
  });

  win.loadFile(indexPath).catch((err) => {
    writeLog('error', 'index-load-failed',
      { error: String(err?.message || err) });
    dialog.showErrorBox('PolyMind',
      `Uživatelské rozhraní se nepodařilo načíst:\n${indexPath}`);
  });
  return win;
}

// Bublina s využitím limitu: samostatné průhledné okno nad panely
// (HTML v hlavním okně by webview panely překryly).
function hideTooltip() {
  tooltipGeneration += 1;
  if (tooltipWin && !tooltipWin.isDestroyed()) tooltipWin.hide();
}

function showTooltip(rawPayload) {
  const payload = sanitizeTooltipPayload(rawPayload);
  if (!payload || !mainWindow || mainWindow.isDestroyed()) return;
  const tooltipPath = path.join(__dirname, 'renderer', 'tooltip.html');
  if (!fs.existsSync(tooltipPath)) {
    writeLog('warn', 'missing-tooltip', { tooltipPath });
    return;
  }
  if (!tooltipWin || tooltipWin.isDestroyed()) {
    markInternalWindowCreation();
    tooltipWin = new BrowserWindow({
      width: 292,
      height: 180,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      parent: mainWindow,
      webPreferences: {
        preload: path.join(__dirname, 'preload-tooltip.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        devTools: !app.isPackaged,
      },
    });
    tooltipWin.setIgnoreMouseEvents(true);
    // Tooltip zobrazuje jen vlastní stránku, nic jiného.
    tooltipWin.webContents.on('will-navigate',
      (event) => event.preventDefault());
    tooltipWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    tooltipWin.webContents.on('will-attach-webview',
      (event) => event.preventDefault());
    tooltipWin.on('closed', () => { tooltipWin = null; });
    tooltipWin.loadFile(tooltipPath).catch(() => {});
  }
  const content = mainWindow.getContentBounds();
  const height = payload.height;
  const width = 292;
  let x = Math.round(content.x + payload.x);
  let y = Math.round(content.y + payload.y);
  const area = screen.getDisplayMatching(content).workArea;
  x = Math.max(area.x + 4, Math.min(x, area.x + area.width - width - 4));
  y = Math.max(area.y + 4, Math.min(y, area.y + area.height - height - 4));
  tooltipWin.setBounds({ x, y, width, height });
  // Generace řeší race show-po-hide: odložené zobrazení po načtení
  // se provede jen tehdy, když mezitím nepřišlo hide/novější show.
  const generation = ++tooltipGeneration;
  const send = () => {
    if (generation !== tooltipGeneration) return;
    if (!tooltipWin || tooltipWin.isDestroyed()) return;
    tooltipWin.webContents.send('usage-tooltip:content', payload);
    tooltipWin.showInactive();
  };
  if (tooltipWin.webContents.isLoading()) {
    tooltipWin.webContents.once('did-finish-load', send);
  } else {
    send();
  }
}

function registerIpc(updater) {
  // Všechny kanály smí volat jen hlavní okno (vlastní UI).
  // Webview panel ani popup preload nemají, ale kdyby se nějaký
  // dostal k IPC, sender validace ho zastaví.
  const handle = (channel, fn) => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isMainSender(event)) {
        writeLog('warn', 'ipc-blocked', { channel });
        throw new Error('nepovolený odesílatel IPC');
      }
      return fn(...args);
    });
  };
  const on = (channel, fn) => {
    ipcMain.on(channel, (event, ...args) => {
      if (!isMainSender(event)) {
        writeLog('warn', 'ipc-blocked', { channel });
        return;
      }
      fn(...args);
    });
  };

  on('usage-tooltip:show', showTooltip);
  on('usage-tooltip:hide', hideTooltip);
  handle('app:version', () => app.getVersion());
  on('app:notify', (payload) => {
    const clean = sanitizeNotify(payload);
    if (!clean) return;
    try {
      if (Notification.isSupported()) {
        new Notification(clean).show();
      }
    } catch { /* notifikace nejsou kritické */ }
    writeLog('info', 'desktop-notify', clean);
  });
  on('log:write', (payload) => {
    if (!payload || typeof payload.event !== 'string') return;
    writeLog(payload.level, payload.event, payload.data);
  });
  handle('log:path', () => logPath);
  // Obsah logu pro diagnostický souhrn (jen čtení, soubor se nemění).
  // Vrací se jen konec (512 KB) jako na mobilu; truncated říká UI,
  // že začátek chybí.
  handle('log:read', () => readLogTail(logPath));
  handle('log:open', () => shell.openPath(logPath));
  handle('log:show', () => {
    shell.showItemInFolder(logPath);
  });
  // Desktopové ekvivalenty mobilních shareLog/exportLog, které
  // renderer volá: sdílení = zobrazit ve složce, export = uložit
  // kopii přes dialog. Dřív na desktopu chyběly a tlačítka padala.
  handle('log:share', () => {
    if (!fs.existsSync(logPath)) throw new Error('log zatím neexistuje');
    shell.showItemInFolder(logPath);
    return { path: logPath };
  });
  handle('log:export', async () => {
    if (!fs.existsSync(logPath)) throw new Error('log zatím neexistuje');
    const options = {
      defaultPath: 'polymind.log',
      filters: [{ name: 'Log', extensions: ['log', 'txt'] }],
    };
    const { canceled, filePath } = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options);
    if (canceled || !filePath) throw new Error('export zrušen');
    fs.copyFileSync(logPath, filePath);
    return { path: filePath };
  });
  handle('app:open-external', (url) => openExternalSafe(url));
  handle('update:check', () => updater.check());
  handle('update:install', () => updater.downloadAndInstall());
  handle('update:restart', () => updater.restart());
  handle('update:open-releases', (url) =>
    openExternalSafe(validateReleaseUrl(url)));
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  writeLog('info', 'app-start', {
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
    packaged: app.isPackaged,
  });

  // Výchozí menu v produkci pryč (na macOS zůstává kvůli Cmd+Q).
  if (app.isPackaged && process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
  }

  // Hlavní okno a tooltip jedou na výchozí session: žádná
  // oprávnění. Panely mají vlastní persist: partition a vlastní
  // handler (guardPanelSession).
  const defaultSession = session.defaultSession;
  defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });
  defaultSession.setPermissionCheckHandler(() => false);

  // Autoupdate: po startu a pak každé 4 hodiny zkontroluj GitHub Releases,
  // jestli není novější verze. Instalace až po kliknutí uživatele.
  const updater = createUpdater({
    app,
    shell,
    log: writeLog,
    onStatus: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update:status', status);
      }
    },
  });
  registerIpc(updater);
  createMainWindow();
  if (app.isPackaged) {
    setTimeout(() => updater.check(), 5000);
    setInterval(() => updater.check(), 4 * 60 * 60 * 1000);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
