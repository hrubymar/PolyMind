const { app, BrowserWindow, ipcMain, shell, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createUpdater } = require('./updater');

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
const { windowOpenAction, isAppStoreUrl } = require('./nav');

// --- Diagnostický log -------------------------------------------------------
// JSON řádky v userData/polymind.log, aby šel soubor poslat k analýze,
// když odesílání/štafeta/přenos konverzace nefunguje. Rotace při 2 MB.
const logPath = path.join(app.getPath('userData'), 'polymind.log');
function sanitizeLogValue(value) {
  if (typeof value === 'string') return value.slice(0, 1000);
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) {
    return value;
  }
  try {
    return JSON.parse(JSON.stringify(value).slice(0, 4000));
  } catch {
    return String(value).slice(0, 1000);
  }
}
function writeLog(level, event, data = {}) {
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    try {
      if (fs.statSync(logPath).size > 2 * 1024 * 1024) {
        fs.renameSync(logPath, `${logPath}.old`);
      }
    } catch { /* log zatím neexistuje */ }
    const entry = { at: new Date().toISOString(), level, event };
    if (data && typeof data === 'object') {
      for (const [key, value] of Object.entries(data)) {
        entry[key] = sanitizeLogValue(value);
      }
    }
    fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
  } catch { /* logování nesmí shodit aplikaci */ }
}


function createWindow() {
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
      // Bez throttlingu na pozadí: jinak panely v neaktivním okně
      // zpomalují časovače a notifikace i žádosti o schválení
      // (třeba v Muse) se objeví až po ručním refreshi panelu.
      backgroundThrottling: false,
    },
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  return win;
}

app.whenReady().then(() => {
  writeLog('info', 'app-start', {
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
    packaged: app.isPackaged,
  });
  const win = createWindow();

  // Bublina s využitím limitu: samostatné průhledné okno nad panely
  // (HTML v hlavním okně by webview panely překryly).
  let tooltipWin = null;
  const hideTooltip = () => {
    if (tooltipWin && !tooltipWin.isDestroyed()) tooltipWin.hide();
  };
  ipcMain.on('usage-tooltip:show', (_event, payload) => {
    if (!payload || win.isDestroyed()) return;
    if (!tooltipWin || tooltipWin.isDestroyed()) {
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
        parent: win,
        webPreferences: {
          preload: path.join(__dirname, 'preload-tooltip.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      tooltipWin.setIgnoreMouseEvents(true);
      tooltipWin.loadFile(path.join(__dirname, 'renderer', 'tooltip.html'));
    }
    const content = win.getContentBounds();
    const height = Math.max(90, Math.min(420, payload.height || 180));
    const width = 292;
    let x = Math.round(content.x + (payload.x || 0));
    let y = Math.round(content.y + (payload.y || 0));
    const area = screen.getDisplayMatching(content).workArea;
    x = Math.max(area.x + 4, Math.min(x, area.x + area.width - width - 4));
    y = Math.max(area.y + 4, Math.min(y, area.y + area.height - height - 4));
    tooltipWin.setBounds({ x, y, width, height });
    const send = () => {
      if (!tooltipWin.isDestroyed()) {
        tooltipWin.webContents.send('usage-tooltip:content', payload);
        tooltipWin.showInactive();
      }
    };
    if (tooltipWin.webContents.isLoading()) {
      tooltipWin.webContents.once('did-finish-load', send);
    } else {
      send();
    }
  });
  ipcMain.on('usage-tooltip:hide', hideTooltip);
  win.on('move', hideTooltip);
  win.on('resize', hideTooltip);
  win.on('blur', hideTooltip);

  // Autoupdate: po startu a pak každé 4 hodiny zkontroluj GitHub Releases,
  // jestli není novější verze. Instalace až po kliknutí uživatele.
  const updater = createUpdater({
    app,
    shell,
    onStatus: (status) => {
      if (!win.isDestroyed()) win.webContents.send('update:status', status);
    },
  });
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.on('app:notify', (_e, { title, body } = {}) => {
    try {
      const { Notification } = require('electron');
      if (Notification.isSupported()) {
        new Notification({ title: String(title || 'PolyMind'), body: String(body || '') }).show();
      }
    } catch { /* notifikace nejsou kritické */ }
    writeLog('info', 'desktop-notify', { title, body });
  });
  ipcMain.on('log:write', (_e, payload) => {
    if (!payload || typeof payload.event !== 'string') return;
    writeLog(payload.level || 'info', payload.event.slice(0, 80), payload.data);
  });
  ipcMain.handle('log:path', () => logPath);
  // Obsah logu pro diagnostický souhrn (jen čtení, soubor se nemění).
  // Vrací se jen konec (512 KB) jako na mobilu; truncated říká UI,
  // že začátek chybí.
  ipcMain.handle('log:read', () => {
    let bytes;
    try {
      bytes = fs.readFileSync(logPath);
    } catch {
      return { content: '', path: logPath, size: 0, truncated: false };
    }
    const limit = 512 * 1024;
    const truncated = bytes.length > limit;
    let content = bytes.subarray(truncated ? bytes.length - limit : 0)
      .toString('utf8');
    if (truncated) {
      const nl = content.indexOf('\n');
      if (nl >= 0) content = content.slice(nl + 1);
    }
    return { content, path: logPath, size: bytes.length, truncated };
  });
  ipcMain.handle('log:open', () => shell.openPath(logPath));
  ipcMain.handle('log:show', () => {
    shell.showItemInFolder(logPath);
  });
  ipcMain.handle('app:open-external', (_e, url) => {
    // Jen odkazy, které aplikace sama nabízí.
    if (url === 'https://ko-fi.com/hrubymar') return shell.openExternal(url);
    return undefined;
  });
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:install', () => updater.downloadAndInstall());
  ipcMain.handle('update:restart', () => updater.restart());
  ipcMain.handle('update:open-releases', (_e, url) => {
    if (typeof url === 'string' &&
        url.startsWith('https://github.com/hrubymar/PolyMind/releases')) {
      return shell.openExternal(url);
    }
    return shell.openExternal('https://github.com/hrubymar/PolyMind/releases');
  });
  if (app.isPackaged) {
    setTimeout(() => updater.check(), 5000);
    setInterval(() => updater.check(), 4 * 60 * 60 * 1000);
  }

  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;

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
    const ses = contents.session;
    if (!ses.__polymindPermissions) {
      ses.__polymindPermissions = true;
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
      ses.setPermissionCheckHandler((_wc, permission) => allowed.includes(permission));
    }
    contents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (isMainFrame) {
        writeLog('warn', 'panel-load-failed', { code, description, url });
      }
    });
    contents.on('render-process-gone', (_e, details) => {
      writeLog('error', 'panel-gone', { reason: details.reason, url: contents.getURL() });
    });
    contents.on('unresponsive', () => {
      writeLog('warn', 'panel-unresponsive', { url: contents.getURL() });
    });
    contents.on('console-message', (_e, level, message, _line, sourceId) => {
      // Jen chyby: varování webů log zaplavila (167 z 172 řádků).
      if (level >= 3) {
        writeLog('error', 'panel-console', {
          message: String(message).slice(0, 500),
          source: String(sourceId || '').slice(0, 200),
        });
      }
    });

    // Navigace do obchodu s aplikacemi (Play Store/App Store)
    // v panelu nikdy – stránka zůstane, kde je (Copilot
    // „Download the app“). Stejně mobilní pluginy.
    contents.on('will-navigate', (event, url) => {
      if (isAppStoreUrl(url)) {
        event.preventDefault();
        writeLog('warn', 'panel-store-blocked', { url });
      }
    });
    // Serverový redirect (302) will-navigate nevyvolá – bez
    // will-redirect by obchod prošel i přes blokaci výše.
    contents.on('will-redirect', (event, url) => {
      if (isAppStoreUrl(url)) {
        event.preventDefault();
        writeLog('warn', 'panel-store-blocked', { url, via: 'redirect' });
      }
    });

    contents.setWindowOpenHandler(({ url }) => {
      const action = windowOpenAction(url);
      if (action === 'blocked') {
        writeLog('warn', 'panel-store-blocked', { url });
        return { action: 'deny' };
      }
      if (action === 'same-panel') {
        // Microsoft/Azure přihlašování přímo v panelu, ne popup ani
        // výchozí prohlížeč.
        contents.loadURL(url);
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
            },
          },
        };
      }
      shell.openExternal(url);
      return { action: 'deny' };
    });

    // Zkratky musí fungovat i tehdy, když je fokus uvnitř Groku/Muse.
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const mod = input.control || input.meta;
      if (mod && input.key === '0') {
        event.preventDefault();
        win.webContents.send('toggle-polymind');
      } else if (mod && ['1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(input.key)) {
        event.preventDefault();
        win.webContents.send('toggle-service', Number(input.key) - 1);
      } else if (input.key === 'F5' || (mod && input.key.toLowerCase() === 'r')) {
        event.preventDefault();
        contents.reload();
      }
    });
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
