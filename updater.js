'use strict';

// Autoupdate přes GitHub Releases repozitáře hrubymar/PolyMind.
//
// Proč vlastní řešení a ne electron-updater: ten na Linuxu umí sám
// nainstalovat jen AppImage, ne .deb (a Martin jede na .deb z Mintu).
// Tady aplikace najde poslední release, stáhne instalátor pro danou
// platformu a nainstaluje ho:
//   Windows      -> spustí NSIS instalátor a ukončí se
//   Linux .deb   -> pkexec apt-get install (zeptá se na heslo)
//   Linux AppImage -> přepíše sama sebe a restartuje se
//
// Čistá logika (porovnání verzí, výběr souboru) je oddělená od Electronu,
// aby šla otestovat i v obyčejném Node.
//
// Bezpečnost (audit 1.5.18): stažený soubor se nikdy nenainstaluje
// bez ověření – sha256 digest z GitHubu (když je), přesná velikost
// podle assetu (když je známá) a vždy magic bytes formátu. HTML
// stránka místo instalátoru tak skončí chybou, ne „ready-restart“.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const REPO = 'hrubymar/PolyMind';
const LATEST_RELEASE_API =
  `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;

const CHECK_TIMEOUT_MS = 15000;
// Stažení: timeout na nečinnost (žádný chunk), ne na celou dobu –
// pomalé připojení smí stahovat dlouho, zaseknuté ne.
const DOWNLOAD_IDLE_TIMEOUT_MS = 60000;
// Tvrdý strop velikosti instalátoru, i kdyby asset tvrdil víc.
const MAX_ASSET_BYTES = 1536 * 1024 * 1024;
// Reálný instalátor má desítky MB; menší soubor je chybová stránka.
const MIN_ASSET_BYTES = 1024 * 1024;

// Jen stabilní X.Y.Z. Prerelease (1.6.0-beta) ani build metadata
// se nesmí tvářit jako stabilní verze.
function parseVersion(v) {
  const m = String(v || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/i);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// >0 když je a novější než b, <0 když starší, 0 když stejné.
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

// Jaký instalátor pro tuhle platformu stáhnout.
function assetKind(platform, env = process.env) {
  if (platform === 'win32') return 'exe';
  if (platform === 'linux') return env.APPIMAGE ? 'AppImage' : 'deb';
  return null;
}

// Jméno assetu smí být jen prostý název souboru. Cokoli s cestou
// (../escaped.deb, /abs, zpětné lomítko) je pokus o traversal.
function safeAssetName(name) {
  if (typeof name !== 'string') return null;
  const base = name.trim();
  if (!base || base !== path.basename(base) ||
      base.includes('/') || base.includes('\\') ||
      base === '.' || base === '..' || base.startsWith('.') ||
      /[\0-\x1f\x7f]/.test(base)) {
    return null;
  }
  return base;
}

// Architektura z názvu souboru: 'x64' | 'arm64' | 'ia32' | 'arm' | null
// (null = v názvu není, bere se jako univerzální/naše výchozí).
function assetArch(name) {
  const n = String(name || '').toLowerCase();
  if (/(^|[^a-z0-9])(arm64|aarch64)([^a-z0-9]|$)/.test(n)) return 'arm64';
  if (/(^|[^a-z0-9])(x64|x86_64|amd64)([^a-z0-9]|$)/.test(n)) return 'x64';
  if (/(^|[^a-z0-9])(ia32|i386|i686|x86)([^a-z0-9]|$)/.test(n)) return 'ia32';
  if (/(^|[^a-z0-9])(armv7l|armhf|arm)([^a-z0-9]|$)/.test(n)) return 'arm';
  return null;
}

function pickAsset(assets, kind, arch = process.arch) {
  if (!kind || !Array.isArray(assets)) return null;
  const suffix = `.${kind.toLowerCase()}`;
  const candidates = assets.filter((a) => {
    if (!a || !safeAssetName(a.name)) return false;
    const name = a.name.toLowerCase();
    if (!name.endsWith(suffix)) return false;
    // Odinstalátor ani pomocné soubory nejsou instalátor.
    if (/uninstall|unins\d|setup-uninstall/.test(name)) return false;
    const aArch = assetArch(a.name);
    return aArch === null || aArch === arch;
  });
  if (!candidates.length) return null;
  // Přesná architektura má přednost před názvem bez architektury.
  return candidates.find((a) => assetArch(a.name) === arch) ||
    candidates[0];
}

function isTrustedAssetUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    return parsed.protocol === 'https:' &&
      parsed.hostname === 'github.com' &&
      !parsed.username && !parsed.password &&
      parsed.pathname.startsWith(`/${REPO}/releases/download/`);
  } catch {
    return false;
  }
}

// Odkaz na release smí vést jen na naše releases; cokoli jiného
// (podvržené html_url z API odpovědi) nahradí výchozí stránka.
function validateReleaseUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    if (parsed.protocol === 'https:' &&
        parsed.hostname === 'github.com' &&
        !parsed.username && !parsed.password &&
        (parsed.pathname === `/${REPO}/releases` ||
         parsed.pathname.startsWith(`/${REPO}/releases/`))) {
      return parsed.href;
    }
  } catch { /* neplatná adresa */ }
  return RELEASES_PAGE;
}

function isValidDigest(digest) {
  return typeof digest === 'string' &&
    /^sha256:[0-9a-f]{64}$/i.test(digest);
}

// Magic bytes formátu instalátoru. HTML chybová stránka jimi
// nikdy neprojde.
function magicMatches(kind, head) {
  if (!head || head.length < 4) return false;
  if (kind === 'exe') return head[0] === 0x4d && head[1] === 0x5a; // MZ
  if (kind === 'deb') {
    return head.subarray(0, 8).toString('latin1') === '!<arch>\n';
  }
  if (kind === 'AppImage') {
    return head[0] === 0x7f && head[1] === 0x45 && // \x7fELF
      head[2] === 0x4c && head[3] === 0x46;
  }
  return false;
}

// deps: { app, shell, onStatus(status), fetchImpl?, apiUrl?,
//         platform?, arch?, env?, minAssetBytes?, timeouts? }
// apiUrl/env/platform jdou přepsat jen pro testy a vývoj; v zabalené
// aplikaci se vždy používá oficiální GitHub API (dřív šlo adresu
// přesměrovat proměnnou MYAICLIENT_UPDATE_API i v produkci).
function createUpdater(deps) {
  const { app, shell, onStatus } = deps;
  const fetchImpl = deps.fetchImpl || fetch;
  const platform = deps.platform || process.platform;
  const arch = deps.arch || process.arch;
  const env = deps.env || process.env;
  const minAssetBytes = deps.minAssetBytes ?? MIN_ASSET_BYTES;
  const checkTimeoutMs = deps.checkTimeoutMs ?? CHECK_TIMEOUT_MS;
  const downloadIdleTimeoutMs =
    deps.downloadIdleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS;
  const apiUrl = (!app.isPackaged && deps.apiUrl) || LATEST_RELEASE_API;
  const log = typeof deps.log === 'function' ? deps.log : () => {};

  let state = { phase: 'idle', current: app.getVersion() };
  let busy = false; // stahování/instalace běží
  let checking = false; // kontrola nové verze běží

  function emit(patch) {
    state = { ...state, ...patch, current: app.getVersion() };
    onStatus({ ...state });
    return { ...state };
  }

  async function fetchWithTimeout(url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function doCheck() {
    emit({ phase: 'checking', params: {} });
    let release;
    try {
      const res = await fetchWithTimeout(apiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `PolyMind/${app.getVersion()}`,
        },
      }, checkTimeoutMs);
      if (res.status === 404) {
        return emit({ phase: 'no-release', params: {} });
      }
      if (!res.ok) throw new Error(`GitHub API odpovědělo ${res.status}`);
      release = await res.json();
    } catch (err) {
      return emit({
        phase: 'check-failed',
        params: { error: String(err?.message || err) },
      });
    }

    // API může vrátit null/pole/prerelease – nic z toho nesmí
    // shodit kontrolu unhandled rejection ani nabídnout instalaci.
    if (!release || typeof release !== 'object' || Array.isArray(release) ||
        release.draft || release.prerelease) {
      return emit({ phase: 'no-release', params: {} });
    }
    const latest = String(release.tag_name || '').replace(/^v/i, '');
    if (!parseVersion(latest)) {
      return emit({ phase: 'invalid-version', params: {} });
    }
    if (compareVersions(latest, app.getVersion()) <= 0) {
      return emit({
        phase: 'up-to-date',
        latest,
        params: { version: app.getVersion() },
      });
    }

    const releaseUrl = validateReleaseUrl(release.html_url);
    const kind = assetKind(platform, env);
    const asset = pickAsset(release.assets, kind, arch);
    const assetSize = Number(asset?.size);
    const digestOk = !asset?.digest || isValidDigest(asset.digest);
    if (!asset || !isTrustedAssetUrl(asset.browser_download_url) ||
        !digestOk ||
        (asset.size != null &&
         (!Number.isFinite(assetSize) || assetSize <= 0 ||
          assetSize > MAX_ASSET_BYTES))) {
      return emit({
        phase: 'available-manual',
        latest,
        releaseUrl,
        params: { latest },
      });
    }
    return emit({
      phase: 'available',
      latest,
      assetName: safeAssetName(asset.name),
      assetSize: Number.isFinite(assetSize) ? assetSize : 0,
      assetUrl: asset.browser_download_url,
      assetDigest: asset.digest || null,
      releaseUrl,
      params: { latest, version: app.getVersion() },
    });
  }

  async function check() {
    if (busy || checking) return { ...state };
    checking = true;
    try {
      return await doCheck();
    } finally {
      checking = false;
    }
  }

  // Stáhne a ověří instalátor. Jakékoli selhání ověření = výjimka
  // a soubor se smaže; nevalidní soubor se nikdy nedostane dál.
  async function download(url, dest, { digest, expectedSize, kind }) {
    if (!isTrustedAssetUrl(url)) {
      throw new Error('adresa instalátoru není důvěryhodná');
    }
    const controller = new AbortController();
    let idleTimer = setTimeout(() => controller.abort(),
      downloadIdleTimeoutMs);
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller.abort(),
        downloadIdleTimeoutMs);
    };
    let out = null;
    try {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': `PolyMind/${app.getVersion()}` },
        redirect: 'follow',
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error(`stažení selhalo (${res.status})`);
      }
      const contentType = String(
        res.headers?.get?.('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        throw new Error('server místo instalátoru vrátil HTML stránku');
      }
      const total = Number(res.headers?.get?.('content-length')) ||
        expectedSize || 0;
      const cap = Math.min(MAX_ASSET_BYTES,
        expectedSize > 0 ? expectedSize : MAX_ASSET_BYTES);
      const hash = crypto.createHash('sha256');
      // O_EXCL: předem podstrčený soubor/symlink v cíli se nepřepíše.
      out = fs.createWriteStream(dest, { flags: 'wx', mode: 0o600 });
      let received = 0;
      let head = Buffer.alloc(0);
      let lastPercent = -1;
      for await (const chunk of res.body) {
        armIdle();
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        received += buf.length;
        if (received > cap) {
          throw new Error('stažený soubor je větší, než má být');
        }
        if (head.length < 16) {
          head = Buffer.concat([head, buf]).subarray(0, 16);
        }
        hash.update(buf);
        if (!out.write(buf)) {
          await new Promise((resolve, reject) => {
            out.once('drain', resolve);
            out.once('error', reject);
          });
        }
        const percent = total
          ? Math.min(100, Math.floor((received / total) * 100)) : 0;
        if (percent !== lastPercent) {
          lastPercent = percent;
          emit({ phase: 'downloading', percent,
            params: { latest: state.latest, percent } });
        }
      }
      await new Promise((resolve, reject) => {
        out.once('error', reject);
        out.end(resolve);
      });
      out = null;

      if (received < minAssetBytes) {
        throw new Error(
          `stažený soubor je podezřele malý (${received} B)`);
      }
      if (expectedSize > 0 && received !== expectedSize) {
        throw new Error(
          `velikost staženého souboru nesedí (${received} ≠ ${expectedSize})`);
      }
      if (!magicMatches(kind, head)) {
        throw new Error('stažený soubor není instalátor daného formátu');
      }
      if (digest) {
        if (!isValidDigest(digest)) {
          throw new Error('otisk instalátoru z GitHubu má špatný formát');
        }
        const actual = `sha256:${hash.digest('hex')}`;
        if (actual.toLowerCase() !== digest.toLowerCase()) {
          throw new Error(
            'stažený soubor nesedí s otiskem na GitHubu, instalaci ruším');
        }
      }
      return received;
    } catch (err) {
      if (out) out.destroy();
      try { fs.rmSync(dest, { force: true }); } catch { /* už pryč */ }
      throw err;
    } finally {
      clearTimeout(idleTimer);
    }
  }

  function run(command, args) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(command, args, { stdio: 'ignore' });
      } catch {
        resolve(-1);
        return;
      }
      child.on('error', () => resolve(-1));
      child.on('close', (code) => resolve(code));
    });
  }

  // Spustí odpojený proces a počká, jestli vůbec nastartoval.
  // Bez error listeneru by selhání spawnu (chybějící práva, poškozený
  // soubor) aplikaci tiše ukončilo bez instalátoru.
  function spawnDetached(command, args = []) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(command, args, { detached: true, stdio: 'ignore' });
      } catch (err) {
        reject(err);
        return;
      }
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve(child);
      });
    });
  }

  async function downloadAndInstall() {
    if (busy || checking) return { ...state };
    // Guard nastavit synchronně před prvním await, jinak dvě
    // kliknutí spustí dvě stahování najednou.
    busy = true;
    let tmpDir = null;
    try {
      if (state.phase !== 'available') {
        checking = true;
        try {
          const checked = await doCheck();
          if (checked.phase !== 'available') return checked;
        } finally {
          checking = false;
        }
      }
      const kind = assetKind(platform, env);
      const name = safeAssetName(state.assetName);
      if (!kind || !name) {
        throw new Error('pro tuhle platformu není instalátor');
      }
      // Náhodný adresář místo předvídatelné cesty v /tmp: nikdo
      // nemůže předem podstrčit symlink na cílový soubor.
      tmpDir = fs.mkdtempSync(
        path.join(app.getPath('temp'), 'polymind-update-'));
      const dest = path.join(tmpDir, name);
      emit({ phase: 'downloading', percent: 0,
        params: { latest: state.latest, percent: 0 } });
      await download(state.assetUrl, dest, {
        digest: state.assetDigest,
        expectedSize: state.assetSize || 0,
        kind,
      });

      if (platform === 'win32') {
        emit({ phase: 'installing', params: {} });
        await spawnDetached(dest);
        setTimeout(() => app.quit(), 800);
        return { ...state };
      }

      if (platform === 'linux' && kind === 'AppImage') {
        const target = env.APPIMAGE;
        if (!target) throw new Error('chybí cesta k AppImage');
        // Záloha současné verze vedle ní; když přepsání selže
        // uprostřed, původní soubor se vrátí zpět.
        const backup = `${target}.bak`;
        fs.copyFileSync(target, backup);
        const staged = `${target}.new-${process.pid}`;
        try {
          fs.copyFileSync(dest, staged);
          fs.chmodSync(staged, 0o755);
          fs.renameSync(staged, target);
        } catch (err) {
          try { fs.rmSync(staged, { force: true }); } catch { /* */ }
          try { fs.copyFileSync(backup, target); } catch { /* */ }
          throw err;
        }
        log('info', 'update-appimage-replaced',
          { latest: state.latest, backup });
        emit({ phase: 'ready-restart', params: { latest: state.latest } });
        return { ...state };
      }

      if (platform === 'linux' && kind === 'deb') {
        emit({ phase: 'installing', params: { password: true } });
        const code = await run('pkexec',
          ['apt-get', 'install', '-y', dest]);
        if (code === 0) {
          return emit({ phase: 'ready-restart',
            params: { latest: state.latest } });
        }
        // pkexec: 126 = uživatel zrušil zadání hesla, 127 = chyba
        // autorizace. Po zrušení se grafický instalátor neotevírá –
        // uživatel instalaci právě odmítl.
        if (code === 126 || code === 127) {
          log('info', 'update-install-cancelled', { code });
          return emit({ phase: 'error',
            params: { error: 'instalace byla zrušena' } });
        }
        // Bez pkexec otevři balíček v grafickém instalátoru.
        const openError = await shell.openPath(dest);
        if (openError) {
          return emit({ phase: 'error',
            params: { error: String(openError) } });
        }
        return emit({ phase: 'manual-finish', params: {} });
      }

      await shell.openExternal(validateReleaseUrl(state.releaseUrl));
      return emit({ phase: 'manual-platform', params: {} });
    } catch (err) {
      log('error', 'update-failed',
        { error: String(err?.message || err) });
      return emit({ phase: 'error',
        params: { error: String(err?.message || err) } });
    } finally {
      busy = false;
      // Stažený soubor po úspěšné instalaci/ready-restart už není
      // potřeba; při manual-finish ho drží grafický instalátor a
      // na Windows běží instalátor přímo z něj, takže adresář
      // necháváme systému na úklid tmp.
      if (tmpDir && state.phase !== 'manual-finish' &&
          state.phase !== 'installing') {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); }
        catch { /* úklid tmp není kritický */ }
      }
    }
  }

  async function restart() {
    // Restartovat smí jen po skutečně nainstalované aktualizaci,
    // ne kdykoli renderer zavolá.
    if (state.phase !== 'ready-restart') return { ...state };
    try {
      if (platform === 'linux' && env.APPIMAGE) {
        await spawnDetached(env.APPIMAGE);
      } else {
        app.relaunch();
      }
    } catch (err) {
      return emit({ phase: 'error',
        params: { error: String(err?.message || err) } });
    }
    app.quit();
    return { ...state };
  }

  return { check, downloadAndInstall, restart,
    getState: () => ({ ...state }) };
}

module.exports = {
  REPO,
  RELEASES_PAGE,
  LATEST_RELEASE_API,
  parseVersion,
  compareVersions,
  assetKind,
  pickAsset,
  assetArch,
  safeAssetName,
  isTrustedAssetUrl,
  validateReleaseUrl,
  isValidDigest,
  magicMatches,
  createUpdater,
};
