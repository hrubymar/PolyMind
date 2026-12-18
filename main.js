const { app, BrowserWindow, shell } = require('electron');
const path = require('node:path');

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
  'github.com',
  'dev.azure.com',
  'visualstudio.com',
  'login.microsoftonline.com',
  'login.live.com',
  'account.microsoft.com',
];

function isInternal(url) {
  try {
    const { hostname, protocol } = new URL(url);
    if (protocol !== 'https:' && protocol !== 'http:') return false;
    return INTERNAL_HOSTS.some(
      (host) => hostname === host || hostname.endsWith(`.${host}`),
    );
  } catch {
    return false;
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 800,
    minHeight: 560,
    autoHideMenuBar: true,
    backgroundColor: '#111318',
    title: 'MyAIClient – Grok + Muse + Cursor',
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

  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;

    // Bez tokenu "Electron/…" v User-Agentu se weby chovají jako v Chromu
    // a přihlašování méně často naráží na blokaci vložených prohlížečů.
    contents.setUserAgent(
      contents.getUserAgent().replace(/\sElectron\/[\d.]+/, ''),
    );

    contents.setWindowOpenHandler(({ url }) => {
      if (isInternal(url)) {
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
      if (mod && ['1', '2', '3', '4', '5'].includes(input.key)) {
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
