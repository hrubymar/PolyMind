'use strict';

// Autoupdate přes GitHub Releases repozitáře hrubymar/MyAIClient.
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

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const REPO = 'hrubymar/MyAIClient';
const LATEST_RELEASE_API =
  process.env.MYAICLIENT_UPDATE_API ||
  `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;

function parseVersion(v) {
  const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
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

function pickAsset(assets, kind) {
  if (!kind || !Array.isArray(assets)) return null;
  const suffix = `.${kind.toLowerCase()}`;
  return assets.find((a) => a && typeof a.name === 'string' &&
    a.name.toLowerCase().endsWith(suffix)) || null;
}

function isTrustedAssetUrl(url) {
  return typeof url === 'string' &&
    url.startsWith(`https://github.com/${REPO}/releases/download/`);
}

// deps: { app, shell, onStatus(status), fetchImpl? }
function createUpdater(deps) {
  const { app, shell, onStatus } = deps;
  const fetchImpl = deps.fetchImpl || fetch;
  let state = { phase: 'idle', current: app.getVersion() };
  let busy = false;

  function emit(patch) {
    state = { ...state, ...patch, current: app.getVersion() };
    onStatus({ ...state });
    return { ...state };
  }

  async function check() {
    if (busy) return { ...state };
    emit({ phase: 'checking', message: 'Kontroluju aktualizace…' });
    let release;
    try {
      const res = await fetchImpl(LATEST_RELEASE_API, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `MyAIClient/${app.getVersion()}`,
        },
      });
      if (res.status === 404) {
        return emit({
          phase: 'no-release',
          message: 'Na GitHubu zatím není žádná verze (release) ke stažení.',
        });
      }
      if (!res.ok) throw new Error(`GitHub API odpovědělo ${res.status}`);
      release = await res.json();
    } catch (err) {
      return emit({
        phase: 'error',
        message: `Aktualizace se nepodařilo zkontrolovat: ${err.message || err}`,
      });
    }

    const latest = String(release.tag_name || '').replace(/^v/i, '');
    if (!parseVersion(latest)) {
      return emit({ phase: 'error', message: 'Poslední verze na GitHubu nemá platné číslo.' });
    }
    if (compareVersions(latest, app.getVersion()) <= 0) {
      return emit({
        phase: 'up-to-date',
        latest,
        message: `Máš poslední verzi ${app.getVersion()}.`,
      });
    }

    const kind = assetKind(process.platform);
    const asset = pickAsset(release.assets, kind);
    if (!asset || !isTrustedAssetUrl(asset.browser_download_url)) {
      return emit({
        phase: 'available-manual',
        latest,
        releaseUrl: release.html_url || RELEASES_PAGE,
        message: `Je dostupná verze ${latest}, ale pro tuhle platformu u ní není instalátor.`,
      });
    }
    return emit({
      phase: 'available',
      latest,
      assetName: asset.name,
      assetSize: asset.size || 0,
      assetUrl: asset.browser_download_url,
      assetDigest: asset.digest || null,
      releaseUrl: release.html_url || RELEASES_PAGE,
      message: `Je dostupná nová verze ${latest} (máš ${app.getVersion()}).`,
    });
  }

  async function download(url, dest, digest) {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': `MyAIClient/${app.getVersion()}` },
      redirect: 'follow',
    });
    if (!res.ok || !res.body) throw new Error(`stažení selhalo (${res.status})`);
    const total = Number(res.headers.get('content-length')) || state.assetSize || 0;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(dest);
    let received = 0;
    let lastPercent = -1;
    try {
      for await (const chunk of res.body) {
        hash.update(chunk);
        received += chunk.length;
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        const percent = total ? Math.floor((received / total) * 100) : 0;
        if (percent !== lastPercent) {
          lastPercent = percent;
          emit({ phase: 'downloading', percent,
            message: `Stahuju verzi ${state.latest}… ${percent} %` });
        }
      }
    } finally {
      out.end();
      await new Promise((r) => out.once('finish', r));
    }
    // GitHub u souborů v release uvádí sha256; když je k dispozici, ověř ho.
    if (digest && /^sha256:[0-9a-f]{64}$/i.test(digest)) {
      const actual = `sha256:${hash.digest('hex')}`;
      if (actual.toLowerCase() !== digest.toLowerCase()) {
        fs.rmSync(dest, { force: true });
        throw new Error('stažený soubor nesedí s otiskem na GitHubu, instalaci ruším');
      }
    }
  }

  function run(command, args) {
    return new Promise((resolve) => {
      const child = spawn(command, args, { stdio: 'ignore' });
      child.on('error', () => resolve(-1));
      child.on('close', (code) => resolve(code));
    });
  }

  async function downloadAndInstall() {
    if (busy) return { ...state };
    if (state.phase !== 'available') {
      const checked = await check();
      if (checked.phase !== 'available') return checked;
    }
    busy = true;
    try {
      const kind = assetKind(process.platform);
      const dir = app.getPath('temp');
      const dest = path.join(dir, state.assetName);
      emit({ phase: 'downloading', percent: 0,
        message: `Stahuju verzi ${state.latest}…` });
      await download(state.assetUrl, dest, state.assetDigest);

      if (process.platform === 'win32') {
        emit({ phase: 'installing',
          message: 'Spouštím instalátor, aplikace se ukončí…' });
        const child = spawn(dest, [], { detached: true, stdio: 'ignore' });
        child.unref();
        setTimeout(() => app.quit(), 800);
        return { ...state };
      }

      if (process.platform === 'linux' && kind === 'AppImage') {
        const target = process.env.APPIMAGE;
        const staged = `${target}.new`;
        fs.copyFileSync(dest, staged);
        fs.chmodSync(staged, 0o755);
        fs.renameSync(staged, target);
        emit({ phase: 'ready-restart',
          message: `Verze ${state.latest} je nainstalovaná. Restartuj aplikaci.` });
        return { ...state };
      }

      if (process.platform === 'linux' && kind === 'deb') {
        emit({ phase: 'installing',
          message: 'Instaluju… potvrď prosím heslo správce.' });
        const code = await run('pkexec',
          ['apt-get', 'install', '-y', dest]);
        if (code === 0) {
          return emit({ phase: 'ready-restart',
            message: `Verze ${state.latest} je nainstalovaná. Restartuj aplikaci.` });
        }
        // Bez pkexec (nebo zrušené heslo) otevři balíček v grafickém instalátoru.
        await shell.openPath(dest);
        return emit({ phase: 'install-manual',
          message: 'Automatická instalace neprošla, otevřela jsem stažený balíček — dokonči instalaci v něm a pak aplikaci restartuj.' });
      }

      await shell.openExternal(state.releaseUrl || RELEASES_PAGE);
      return emit({ phase: 'install-manual',
        message: 'Pro tuhle platformu instalaci dokonči ručně ze stránky verzí.' });
    } catch (err) {
      return emit({ phase: 'error',
        message: `Aktualizace selhala: ${err.message || err}` });
    } finally {
      busy = false;
    }
  }

  function restart() {
    if (process.platform === 'linux' && process.env.APPIMAGE) {
      const child = spawn(process.env.APPIMAGE, [], { detached: true, stdio: 'ignore' });
      child.unref();
      app.quit();
    } else {
      app.relaunch();
      app.quit();
    }
  }

  return { check, downloadAndInstall, restart, getState: () => ({ ...state }) };
}

module.exports = {
  REPO,
  RELEASES_PAGE,
  parseVersion,
  compareVersions,
  assetKind,
  pickAsset,
  isTrustedAssetUrl,
  createUpdater,
};
