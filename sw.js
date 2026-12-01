/**
 * PETAL — service worker (a classic script: it is registered from js/app.js).
 *
 * Two caches, named like cacheName() in js/config.js:
 *   <prefix>-shell-<version>   the app itself, downloaded in full at install
 *   <prefix>-media-<version>   music, artwork, lyrics and the music manifest
 *
 * Rules that keep updates safe:
 *   - install downloads every shell file into a staging cache first. If any
 *     file fails, nothing active is touched and the old version keeps working.
 *   - a new worker waits; the page offers an "Update" button, so a page never
 *     ends up with files from two versions.
 *   - old caches are deleted only when the new worker activates. Downloaded
 *     music from an older media cache is copied across first.
 *
 * To release a change run  python3 tests/bump_cache_version.py <new version>
 * It raises the version here AND in js/config.js (a test fails if they differ).
 * A browser only notices a new worker when THIS file's bytes change, which is
 * why the version lives here. If files were added or removed, edit the list
 * below too (tests/test_service_worker.py checks it against the files on disk).
 */
'use strict';

const PREFIX = 'petal';
const VERSION = 'v2';
const SHELL_CACHE = `${PREFIX}-shell-${VERSION}`;
const MEDIA_CACHE = `${PREFIX}-media-${VERSION}`;
const STAGING_CACHE = `${PREFIX}-staging-${VERSION}`;
const SCOPE = self.registration.scope; // always ends with "/"
const MEDIA_FOLDER = 'music/';
const MANIFEST_PATH = 'music/manifest.json';
const MANIFEST_TIMEOUT_MS = 4000;

// Paths are relative to the scope, so the app works on any GitHub Pages subpath.
const SHELL_FILES = [
  'index.html',
  'manifest.webmanifest',
  'css/animations.css',
  'css/base.css',
  'css/components.css',
  'css/layout.css',
  'css/player.css',
  'css/reset.css',
  'css/responsive.css',
  'css/tokens.css',
  'js/app.js',
  'js/config.js',
  'js/data/database.js',
  'js/data/local-store.js',
  'js/data/manifest-loader.js',
  'js/dom.js',
  'js/features/entrance.js',
  'js/features/favorites.js',
  'js/features/history.js',
  'js/features/home.js',
  'js/features/library.js',
  'js/features/lyrics.js',
  'js/features/media-session.js',
  'js/features/now-playing.js',
  'js/features/offline-manager.js',
  'js/features/playlists.js',
  'js/features/search.js',
  'js/features/settings.js',
  'js/icons.js',
  'js/player/audio-engine.js',
  'js/player/playback-controls.js',
  'js/player/queue.js',
  'js/router.js',
  'js/ui.js',
  'assets/icons/apple-touch-icon.png',
  'assets/icons/favicon-32.png',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'assets/icons/icon-maskable-512.png',
  'assets/icons/icon-maskable.svg',
  'assets/icons/icon.svg'
];

const urlFor = (path) => new URL(path, SCOPE).href;
const shellUrls = ['./', ...SHELL_FILES].map(urlFor);
const INDEX_URL = urlFor('index.html');

/* ---------- Install: stage everything, then publish ---------- */

async function install() {
  await caches.delete(STAGING_CACHE);
  const staging = await caches.open(STAGING_CACHE);
  try {
    await Promise.all(shellUrls.map(async (url) => {
      const response = await fetch(new Request(url, { cache: 'reload' }));
      if (!response.ok) throw new Error(`${url} returned ${response.status}`);
      await staging.put(url, response);
    }));
    const shell = await caches.open(SHELL_CACHE);
    for (const request of await staging.keys()) {
      await shell.put(request, await staging.match(request));
    }
    await caches.open(MEDIA_CACHE); // so it exists from the start
  } finally {
    await caches.delete(STAGING_CACHE);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(install());
});

/* ---------- Activate: tidy up, keeping music the person downloaded ---------- */

async function copyMedia(from, to) {
  const source = await caches.open(from);
  const target = await caches.open(to);
  for (const request of await source.keys()) {
    if (!(await target.match(request))) await target.put(request, await source.match(request));
  }
}

async function activate() {
  const names = await caches.keys();
  const ours = names.filter((name) => name.startsWith(`${PREFIX}-`));
  for (const name of ours.filter((n) => n.startsWith(`${PREFIX}-media-`) && n !== MEDIA_CACHE)) {
    try {
      await copyMedia(name, MEDIA_CACHE);
    } catch {
      return; // could not preserve the music: keep every old cache rather than lose it
    }
  }
  await Promise.all(ours.filter((name) => name !== SHELL_CACHE && name !== MEDIA_CACHE).map((name) => caches.delete(name)));
  await self.clients.claim();
}

self.addEventListener('activate', (event) => {
  event.waitUntil(activate());
});

/** The app files that are missing from the shell cache (an empty list means the whole app is saved). */
async function missingShellFiles() {
  const cache = await caches.open(SHELL_CACHE);
  const missing = [];
  for (const url of shellUrls) {
    if (!(await cache.match(url))) missing.push(url.slice(SCOPE.length) || './');
  }
  return missing;
}

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data?.type === 'GET_CACHE_NAMES') event.source?.postMessage({ type: 'CACHE_NAMES', shell: SHELL_CACHE, media: MEDIA_CACHE });
  if (event.data?.type === 'VERIFY_SHELL') {
    // The page's offline manager asks this before it will say "Ready offline".
    const reply = event.ports?.[0] ?? event.source;
    event.waitUntil(missingShellFiles().then(
      (missing) => reply?.postMessage({ type: 'SHELL_STATUS', ok: missing.length === 0, missing }),
      () => reply?.postMessage({ type: 'SHELL_STATUS', ok: false, missing: [] }),
    ));
  }
});

/* ---------- Fetch ---------- */

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' && request.method !== 'HEAD') return;
  if (!request.url.startsWith(SCOPE)) return; // other sites and other apps are not ours
  const path = request.url.slice(SCOPE.length).split(/[?#]/)[0];
  if (path.startsWith(MEDIA_FOLDER)) {
    event.respondWith(path === MANIFEST_PATH ? manifestResponse(request) : mediaResponse(request));
  } else if (request.mode === 'navigate') {
    event.respondWith(navigationResponse(request));
  } else {
    event.respondWith(shellResponse(request));
  }
});

/** The app itself: from the cache, always the version this worker installed. */
async function shellResponse(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true, ignoreMethod: true });
  return cached ?? fetch(request);
}

/** Any page address inside the app opens the app. */
async function navigationResponse(request) {
  const cache = await caches.open(SHELL_CACHE);
  return (await cache.match(INDEX_URL)) ?? fetch(request);
}

/** The music manifest: fresh when online, the last good copy when not. */
async function manifestResponse(request) {
  const cache = await caches.open(MEDIA_CACHE);
  const key = urlFor(MANIFEST_PATH);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MANIFEST_TIMEOUT_MS);
  try {
    const response = await fetch(new Request(key, { cache: 'no-cache', signal: controller.signal }));
    if (response.ok) await cache.put(key, response.clone());
    return response;
  } catch {
    const cached = await cache.match(key);
    return cached ?? Response.error();
  } finally {
    clearTimeout(timer);
  }
}

/** Music, artwork and lyrics: from the media cache when downloaded, otherwise straight from the network. */
async function mediaResponse(request) {
  const cache = await caches.open(MEDIA_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true, ignoreMethod: true });
  if (!cached) return fetch(request);
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers: await headersFor(cached) });
  }
  const range = request.headers.get('range');
  return range ? rangeResponse(range, cached) : cached;
}

async function headersFor(response) {
  const blob = await response.clone().blob();
  return {
    'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream',
    'Content-Length': String(blob.size),
    'Accept-Ranges': 'bytes',
  };
}

/** Audio elements ask for byte ranges (to seek); a cached response must answer them. */
async function rangeResponse(header, cached) {
  const blob = await cached.clone().blob();
  const size = blob.size;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  const unsatisfiable = () => new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  if (!match || (match[1] === '' && match[2] === '')) return unsatisfiable();
  let start;
  let end;
  if (match[1] === '') {
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start > end || start >= size) return unsatisfiable();
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': cached.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}
