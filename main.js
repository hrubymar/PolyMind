const { app, BrowserWindow, ipcMain, shell, screen } = require('electron');
const path = require('node:path');
const { createUpdater } = require('./updater');

// Přejmenování na PolyMind nesmí zahodit přihlášení a nastavení:
// userData zůstává v původním adresáři MyAIClient.
app.setPath('userData', path.join(app.getPath('appData'), 'MyAIClient'));
const { windowOpenAction } = require('./nav');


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
    },
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  return win;
}

app.whenReady().then(() => {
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
        url.startsWith('https://github.com/hrubymar/MyAIClient/releases')) {
      return shell.openExternal(url);
    }
    return shell.openExternal('https://github.com/hrubymar/MyAIClient/releases');
  });
  if (app.isPackaged) {
    setTimeout(() => updater.check(), 5000);
    setInterval(() => updater.check(), 4 * 60 * 60 * 1000);
  }

  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;

    // Bez tokenu "Electron/…" v User-Agentu se weby chovají jako v Chromu
    // a přihlašování méně často naráží na blokaci vložených prohlížečů.
    contents.setUserAgent(
      contents.getUserAgent().replace(/\sElectron\/[\d.]+/, ''),
    );

    contents.setWindowOpenHandler(({ url }) => {
      const action = windowOpenAction(url);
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
      if (mod && ['1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(input.key)) {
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
