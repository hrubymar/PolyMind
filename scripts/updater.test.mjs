// Regresní testy updateru (audit 1.5.18): ověření staženého
// souboru, traversal, výběr assetu, parseVersion, guardy.
// Spuštění: node --test scripts/updater.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const updater = require('../updater.js');

const ASSET_URL = 'https://github.com/hrubymar/PolyMind/releases/' +
  'download/v1.5.19/PolyMind-1.5.19.AppImage';

function elfFixture(size = 4096) {
  const buf = Buffer.alloc(size, 0x41);
  buf[0] = 0x7f; buf[1] = 0x45; buf[2] = 0x4c; buf[3] = 0x46; // \x7fELF
  return buf;
}

function digestOf(buf) {
  return `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}`;
}

function releaseWith(assetOverrides = {}, releaseOverrides = {}) {
  return {
    tag_name: 'v1.5.19',
    html_url: 'https://github.com/hrubymar/PolyMind/releases/tag/v1.5.19',
    assets: [{
      name: 'PolyMind-1.5.19.AppImage',
      size: 4096,
      digest: digestOf(elfFixture()),
      browser_download_url: ASSET_URL,
      ...assetOverrides,
    }],
    ...releaseOverrides,
  };
}

// Updater s mock fetch/fs v tmp: AppImage cíl je dočasný soubor,
// takže „instalace“ jen přepíše ten.
function makeUpdater({ release, assetBody, assetHeaders, appOverrides,
  depsOverrides } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polymind-upd-'));
  const target = path.join(dir, 'PolyMind.AppImage');
  fs.writeFileSync(target, elfFixture(2048));
  const calls = { api: 0, asset: 0, quit: 0, openExternal: [] };
  const fetchImpl = async (url) => {
    if (String(url).includes('api.github.com') ||
        String(url).includes('releases/latest')) {
      calls.api += 1;
      return new Response(JSON.stringify(release === undefined ? releaseWith() : release), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    calls.asset += 1;
    return new Response(assetBody ?? elfFixture(), {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        ...assetHeaders,
      },
    });
  };
  const app = {
    getVersion: () => '1.5.18',
    getPath: () => dir,
    isPackaged: false,
    quit: () => { calls.quit += 1; },
    relaunch: () => {},
    ...appOverrides,
  };
  const shell = {
    openExternal: async (url) => { calls.openExternal.push(url); },
    openPath: async () => '',
  };
  const upd = updater.createUpdater({
    app,
    shell,
    onStatus: () => {},
    fetchImpl,
    platform: 'linux',
    arch: 'x64',
    env: { APPIMAGE: target },
    minAssetBytes: 100,
    ...depsOverrides,
  });
  return { upd, calls, dir, target };
}

test('parseVersion odmítne prerelease jako stabilní', () => {
  assert.deepEqual(updater.parseVersion('v1.5.19'), [1, 5, 19]);
  assert.deepEqual(updater.parseVersion('1.5.19'), [1, 5, 19]);
  for (const v of ['1.6.0-beta', '1.6.0-rc.1', '1.6.0+build', '1.6',
    '1.6.0.1', '', null, 'latest']) {
    assert.equal(updater.parseVersion(v), null, String(v));
  }
});

test('pickAsset podle architektury, bez uninstallu a traversal', () => {
  const assets = [
    { name: 'PolyMind-1.5.19-arm64.deb' },
    { name: 'PolyMind-1.5.19-amd64.deb' },
    { name: 'PolyMind-uninstall.exe' },
    { name: 'PolyMind-Setup-1.5.19.exe' },
    { name: '../escaped.deb' },
    { name: 'a/b.deb' },
  ];
  assert.equal(updater.pickAsset(assets, 'deb', 'x64').name,
    'PolyMind-1.5.19-amd64.deb');
  assert.equal(updater.pickAsset(assets, 'deb', 'arm64').name,
    'PolyMind-1.5.19-arm64.deb');
  assert.equal(updater.pickAsset(assets, 'exe', 'x64').name,
    'PolyMind-Setup-1.5.19.exe');
  // Jen cizí architektura = žádný asset, ne špatný instalátor.
  assert.equal(updater.pickAsset(
    [{ name: 'PolyMind-arm64.deb' }], 'deb', 'x64'), null);
  assert.equal(updater.pickAsset(
    [{ name: '../escaped.deb' }], 'deb', 'x64'), null);
  assert.equal(updater.safeAssetName('../escaped.deb'), null);
  assert.equal(updater.safeAssetName('..\\escaped.deb'), null);
  assert.equal(updater.safeAssetName('/etc/passwd'), null);
  assert.equal(updater.safeAssetName('PolyMind-1.5.19.deb'),
    'PolyMind-1.5.19.deb');
});

test('validateReleaseUrl a isTrustedAssetUrl', () => {
  assert.equal(updater.validateReleaseUrl(
    'https://github.com/hrubymar/PolyMind/releases/tag/v1'),
    'https://github.com/hrubymar/PolyMind/releases/tag/v1');
  for (const url of ['https://evil.com/x', 'file:///etc/passwd',
    'https://github.com@evil.com/hrubymar/PolyMind/releases',
    'https://github.com/other/Repo/releases', null, 42]) {
    assert.equal(updater.validateReleaseUrl(url),
      updater.RELEASES_PAGE, String(url));
  }
  assert.equal(updater.isTrustedAssetUrl(ASSET_URL), true);
  assert.equal(updater.isTrustedAssetUrl(
    'https://evil.com/hrubymar/PolyMind/releases/download/v1/x'), false);
  assert.equal(updater.isTrustedAssetUrl(
    'http://github.com/hrubymar/PolyMind/releases/download/v1/x'), false);
});

test('magicMatches formátů', () => {
  assert.equal(updater.magicMatches('AppImage', elfFixture()), true);
  assert.equal(updater.magicMatches('exe',
    Buffer.from([0x4d, 0x5a, 0, 0])), true);
  assert.equal(updater.magicMatches('deb',
    Buffer.from('!<arch>\nxxxx')), true);
  assert.equal(updater.magicMatches('AppImage',
    Buffer.from('<!DOCTYPE html>')), false);
  assert.equal(updater.magicMatches('deb',
    Buffer.from('<!DOCTYPE html>')), false);
});

test('check: release=null a prerelease bez pádu', async () => {
  const a = makeUpdater({ release: null });
  // JSON.stringify(null) -> "null", res.json() vrátí null.
  assert.equal((await a.upd.check()).phase, 'no-release');

  const b = makeUpdater({
    release: releaseWith({}, { tag_name: 'v1.6.0-beta' }),
  });
  assert.equal((await b.upd.check()).phase, 'invalid-version');

  const c = makeUpdater({
    release: releaseWith({}, { prerelease: true }),
  });
  assert.equal((await c.upd.check()).phase, 'no-release');
});

test('check: podvržené html_url se nahradí oficiální stránkou', async () => {
  const { upd } = makeUpdater({
    release: releaseWith({}, { html_url: 'https://evil.com/phish' }),
  });
  const state = await upd.check();
  assert.equal(state.phase, 'available');
  assert.equal(state.releaseUrl, updater.RELEASES_PAGE);
});

test('check: traversal jméno assetu = jen ruční instalace', async () => {
  const { upd, calls } = makeUpdater({
    release: releaseWith({ name: '../escaped.AppImage' }),
  });
  const state = await upd.check();
  assert.equal(state.phase, 'available-manual');
  assert.equal(calls.asset, 0);
});

test('HTML místo AppImage nikdy není ready-restart', async () => {
  const html = Buffer.from('<!DOCTYPE html><title>Not Found</title>' +
    'x'.repeat(5000));
  const { upd, target } = makeUpdater({
    release: releaseWith({ size: html.length, digest: null }),
    assetBody: html,
  });
  const before = fs.readFileSync(target);
  const state = await upd.downloadAndInstall();
  assert.equal(state.phase, 'error');
  assert.deepEqual(fs.readFileSync(target), before);
});

test('nesedící digest a velikost instalaci zruší', async () => {
  const badDigest = makeUpdater({
    release: releaseWith({ digest: `sha256:${'0'.repeat(64)}` }),
  });
  assert.equal((await badDigest.upd.downloadAndInstall()).phase, 'error');

  const badSize = makeUpdater({
    release: releaseWith({ size: 9999, digest: null }),
  });
  assert.equal((await badSize.upd.downloadAndInstall()).phase, 'error');
});

test('validní AppImage: záloha, přepsání, ready-restart', async () => {
  const { upd, target } = makeUpdater({});
  const state = await upd.downloadAndInstall();
  assert.equal(state.phase, 'ready-restart');
  assert.equal(fs.statSync(target).size, 4096);
  assert.equal(fs.statSync(`${target}.bak`).size, 2048);
});

test('dvojí downloadAndInstall stáhne jen jednou', async () => {
  const { upd, calls } = makeUpdater({});
  await upd.check();
  const [first, second] = await Promise.all([
    upd.downloadAndInstall(),
    upd.downloadAndInstall(),
  ]);
  assert.equal(calls.asset, 1);
  assert.ok([first.phase, second.phase].includes('ready-restart'));
});

test('restart mimo ready-restart nic nedělá', async () => {
  const { upd, calls } = makeUpdater({});
  const state = await upd.restart();
  assert.equal(state.phase, 'idle');
  assert.equal(calls.quit, 0);
});

test('v produkci se apiUrl/env přesměrování ignoruje', async () => {
  process.env.MYAICLIENT_UPDATE_API = 'https://evil.com/latest';
  try {
    let seenUrl = null;
    const { upd } = makeUpdater({
      appOverrides: { isPackaged: true },
      depsOverrides: {
        apiUrl: 'https://evil.com/latest',
        fetchImpl: async (url) => {
          seenUrl = String(url);
          return new Response(JSON.stringify(releaseWith()),
            { status: 200 });
        },
      },
    });
    await upd.check();
    assert.equal(seenUrl, updater.LATEST_RELEASE_API);
  } finally {
    delete process.env.MYAICLIENT_UPDATE_API;
  }
});

test('check má timeout', async () => {
  const { upd } = makeUpdater({
    depsOverrides: {
      checkTimeoutMs: 50,
      fetchImpl: (url, options) => new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort',
          () => reject(new Error('aborted')));
      }),
    },
  });
  assert.equal((await upd.check()).phase, 'check-failed');
});
