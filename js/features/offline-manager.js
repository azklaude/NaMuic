/**
 * PETAL — offline manager.
 *
 * Downloads every file the music manifest lists (audio, artwork, lyrics) plus
 * the manifest itself into the media cache, so the library works with no
 * network. It never claims more than it can prove:
 *   - "ready" means every file of every song is in the cache and passes a check,
 *     AND the service worker confirms the app files are saved and it controls the page
 *   - a file that failed is listed by song and name, and can be retried
 *   - running out of space stops the run cleanly and says so
 *
 * First visit: once the manifest is loaded and the service worker controls the
 * page, saving starts by itself (once per device: after a cancel, a failure or
 * "Remove downloaded music" it waits for the person). A banner above every
 * screen shows progress with a Cancel button; playback and navigation stay free.
 * When the manifest later lists new songs, the banner offers to save them.
 *
 * The service worker (sw.js) answers requests from the same cache.
 */
import { CONFIG, cacheName, resolvePath } from '../config.js';
import * as manifest from '../data/manifest-loader.js';
import { el } from '../dom.js';
import { button, formatTime, announce, WORKER_FAILED } from '../ui.js';

export const offlineEvents = new EventTarget();

const CONCURRENCY = 3;
const PROGRESS_THROTTLE_MS = 120;

/* Asset states: pending | downloading | cached | failed */
let items = new Map(); // url -> { url, kind, trackId, label, status, bytes, total, error }
let phase = 'idle'; // idle | checking | running | cancelled | done
let quotaStopped = false;
let controller = null;
let running = null;
let inspected = false;
let lastEmit = 0;
let storage = { usage: null, quota: null, persisted: null };
let shellReady = false; // the service worker confirmed that every app file is saved
let workerWait = 'unknown'; // unknown | waiting | ready | slow | failed | unavailable
let outcome = null; // how the last run ended this visit: done | cancelled | failed | quota
let autoStarted = false;

const SETUP_KEY = 'petal:offline-setup'; // 'done' | 'manual': set once the first automatic save has been dealt with
const WORKER_WAIT_MS = 20000;
const SHELL_CHECK_TIMEOUT_MS = 4000;

export const isSupported = () => typeof caches !== 'undefined' && typeof fetch === 'function';
const mediaCacheName = () => cacheName('media');
const manifestUrl = () => resolvePath(CONFIG.manifestPath);

/* ---------- What needs to be saved ---------- */

function wantedAssets() {
  const state = manifest.getManifestState();
  if (!state.ok) return [];
  const wanted = [{ url: manifestUrl(), kind: 'manifest', trackId: null, label: 'Music list (manifest.json)' }];
  for (const track of state.tracks) {
    for (const asset of manifest.getTrackAssets(track)) {
      wanted.push({ url: asset.url, kind: asset.kind, trackId: track.id, label: `${track.title} (${asset.kind})` });
    }
  }
  return wanted;
}

function syncItems() {
  const next = new Map();
  for (const asset of wantedAssets()) {
    const previous = items.get(asset.url);
    next.set(asset.url, previous ? { ...previous, ...asset } : { ...asset, status: 'pending', bytes: 0, total: null, error: null });
  }
  items = next;
}

/* ---------- Looking at the cache ---------- */

/** 'cached' | 'missing' | 'corrupt'. deep also reads the file to compare its size. */
async function inspect(cache, url, { deep = false } = {}) {
  const response = await cache.match(url);
  if (!response || !response.ok) return 'missing';
  // A response with no Content-Length header (chunked transfer) is normal; only an explicit mismatch is a problem.
  const header = response.headers.get('Content-Length');
  const declared = header === null ? null : Number(header);
  if (deep) {
    const size = (await response.clone().blob()).size;
    if (size === 0 || (declared !== null && declared > 0 && size !== declared)) return 'corrupt';
  } else if (declared === 0) {
    return 'corrupt';
  }
  return 'cached';
}

async function refreshStorage() {
  try {
    const estimate = await navigator.storage?.estimate?.();
    storage = { usage: estimate?.usage ?? null, quota: estimate?.quota ?? null, persisted: (await navigator.storage?.persisted?.()) ?? null };
  } catch {
    storage = { usage: null, quota: null, persisted: null };
  }
}

/** Ask the service worker whether every app file is saved. Only if it cannot answer, look for index.html ourselves. */
async function checkShell() {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return false;
  const answer = await new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), SHELL_CHECK_TIMEOUT_MS);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data?.type === 'SHELL_STATUS' ? event.data.ok === true : null);
    };
    try { worker.postMessage({ type: 'VERIFY_SHELL' }, [channel.port2]); } catch { clearTimeout(timer); resolve(null); }
  });
  if (answer !== null) return answer;
  try { return Boolean(await (await caches.open(cacheName('shell'))).match(resolvePath('index.html'))); } catch { return false; }
}

async function refreshEnvironment() {
  const [, shell] = await Promise.all([refreshStorage(), checkShell()]);
  shellReady = shell;
}

/**
 * Compare the cache with the manifest. deep: read every file (slower, for "Check again").
 * Corrupt entries are removed so they can be downloaded again.
 */
export async function verify({ deep = false } = {}) {
  if (!isSupported()) {
    inspected = true;
    emit(true);
    return;
  }
  if (phase === 'running') return;
  phase = 'checking';
  emit(true);
  syncItems();
  try {
    const cache = await caches.open(mediaCacheName());
    for (const item of items.values()) {
      const result = await inspect(cache, item.url, { deep });
      if (result === 'cached') {
        item.status = 'cached';
        item.error = null;
      } else {
        if (result === 'corrupt') await cache.delete(item.url);
        if (item.status === 'cached' || item.status === 'downloading') item.status = 'pending';
        if (result === 'corrupt') { item.status = 'failed'; item.error = { code: 'CORRUPT', message: 'The saved copy was damaged, so it was removed. Download again to repair it.' }; }
      }
    }
    await refreshEnvironment();
  } finally {
    inspected = true;
    phase = 'idle';
    emit(true);
  }
}

/* ---------- Summary ---------- */

export function getOfflineSummary() {
  const list = [...items.values()];
  const tracks = manifest.getManifestState().tracks;
  const audio = list.filter((item) => item.kind === 'audio');
  const cachedAudio = audio.filter((item) => item.status === 'cached').length;
  const failed = list.filter((item) => item.status === 'failed');
  const cached = list.filter((item) => item.status === 'cached').length;
  const running = list.filter((item) => item.status === 'downloading');
  const filesComplete = tracks.length > 0 && list.length > 0 && cached === list.length;
  const fraction = list.length
    ? (cached + list.reduce((sum, item) => sum + (item.status === 'downloading' && item.total ? Math.min(1, item.bytes / item.total) : 0), 0)) / list.length
    : 0;
  return {
    supported: isSupported(),
    phase,
    inspected,
    trackCount: tracks.length,
    totalFiles: list.length,
    cachedFiles: cached,
    songsCached: cachedAudio,
    songsTotal: audio.length,
    failed,
    current: running[0] ?? null,
    activeCount: running.length,
    fraction,
    quotaStopped,
    // Every listed file is saved (the app files are a separate question, see complete).
    filesComplete,
    // Ready offline: every listed file is saved AND the service worker has the app files and controls this page.
    complete: filesComplete && shellReady && Boolean(navigator.serviceWorker?.controller),
    shellReady,
    outcome,
    workerWait,
    // A first-visit save is about to start, waiting for the service worker.
    preparing: readSetup() === null && !filesComplete && tracks.length > 0 && navigator.onLine !== false && workerWait === 'waiting' && phase !== 'running',
    online: navigator.onLine !== false,
    workerActive: Boolean(navigator.serviceWorker?.controller),
    storage: { ...storage },
  };
}

function emit(force = false) {
  const now = Date.now();
  if (!force && now - lastEmit < PROGRESS_THROTTLE_MS) return;
  lastEmit = now;
  offlineEvents.dispatchEvent(new Event('change'));
}

/* ---------- Has the first automatic save been dealt with? ---------- */

let setupMemory = null;
function readSetup() {
  try { return window.localStorage.getItem(SETUP_KEY) ?? setupMemory; } catch { return setupMemory; }
}
function writeSetup(value) {
  setupMemory = value;
  try { window.localStorage.setItem(SETUP_KEY, value); } catch { /* storage blocked: the choice lasts for this visit only */ }
}

/* ---------- Downloading ---------- */

function describeFailure(error, response, afterResponse = false) {
  if (response && response.status === 404) return { code: 'NOT_FOUND', message: 'The file was not found on the server.' };
  if (response && !response.ok) return { code: 'HTTP', message: `The server answered with an error (${response.status}).` };
  if (error?.name === 'QuotaExceededError') return { code: 'QUOTA', message: 'There is not enough storage space on this device.' };
  if (error?.code === 'INCOMPLETE' || (error?.name === 'TypeError' && afterResponse)) return { code: 'INCOMPLETE', message: 'The download stopped before the whole file arrived.' };
  if (error?.name === 'TypeError') return { code: 'NETWORK', message: 'The file could not be reached. Check your connection.' };
  return { code: 'FAILED', message: error?.message ?? 'The file could not be saved.' };
}

function freeSpace() {
  return storage.quota !== null && storage.usage !== null ? storage.quota - storage.usage : Infinity;
}

async function downloadOne(cache, item, signal) {
  item.status = 'downloading';
  item.bytes = 0;
  item.gotResponse = false;
  item.error = null;
  emit();
  let response;
  try {
    response = await fetch(item.url, { cache: 'no-store', signal });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { response });
    item.gotResponse = true;
    const declared = Number(response.headers.get('Content-Length')) || null;
    item.total = declared;
    if (declared && declared * 1.1 > freeSpace()) throw Object.assign(new Error('No space'), { name: 'QuotaExceededError' });

    const headers = new Headers({ 'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream' });
    if (declared) headers.set('Content-Length', String(declared));
    const [counting, saving] = response.body.tee();
    const writing = cache.put(item.url, new Response(saving, { status: 200, headers }));
    const reader = counting.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      item.bytes += value.byteLength;
      emit();
    }
    await writing;
    if (declared && item.bytes !== declared) throw Object.assign(new Error('size mismatch'), { code: 'INCOMPLETE' });
    if (!(await cache.match(item.url))) throw new Error('The saved file could not be read back.');
    item.status = 'cached';
    item.total = item.bytes;
  } catch (error) {
    await cache.delete(item.url).catch(() => {});
    if (signal.aborted) {
      item.status = 'pending';
    } else {
      const failure = describeFailure(error, error.response ?? response, item.gotResponse === true);
      item.status = failure.code === 'QUOTA' ? 'pending' : 'failed';
      item.error = failure;
      if (failure.code === 'QUOTA') quotaStopped = true;
      if (failure.code === 'NOT_FOUND' && item.trackId && item.kind === 'audio') manifest.markTrackUnavailable(item.trackId, failure.message);
    }
  }
  if (item.status === 'cached' && item.trackId) manifest.clearTrackUnavailable(item.trackId);
  emit(true);
}

async function pruneUnlisted(cache) {
  const keep = new Set(items.keys());
  const prefix = new URL(resolvePath('music/'), location.origin).href;
  for (const request of await cache.keys()) {
    if (request.url.startsWith(prefix) && !keep.has(new URL(request.url).pathname)) await cache.delete(request);
  }
}

/**
 * Save everything that is not saved yet. Safe to call again: files already
 * in the cache are skipped, so this is also "retry".
 */
export function downloadAll() {
  if (running) return running;
  running = (async () => {
    await manifest.loadManifest();
    if (!isSupported() || !manifest.getManifestState().ok) return;
    syncItems();
    quotaStopped = false;
    outcome = null;
    controller = new AbortController();
    const { signal } = controller;
    phase = 'running';
    emit(true);
    try {
      const cache = await caches.open(mediaCacheName());
      await refreshStorage();
      const queue = [];
      for (const item of items.values()) {
        const state = await inspect(cache, item.url);
        if (state === 'cached') { item.status = 'cached'; item.error = null; } else { item.status = 'pending'; item.error = null; queue.push(item); }
      }
      emit(true);
      const worker = async () => {
        while (queue.length && !signal.aborted && !quotaStopped) await downloadOne(cache, queue.shift(), signal);
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
      if (!signal.aborted && !quotaStopped && getOfflineSummary().complete) await pruneUnlisted(cache);
      if (getOfflineSummary().cachedFiles > 0) navigator.storage?.persist?.().catch(() => {});
    } finally {
      const aborted = signal.aborted;
      phase = aborted ? 'cancelled' : 'done';
      controller = null;
      inspected = true;
      await refreshEnvironment();
      const after = getOfflineSummary();
      outcome = aborted ? 'cancelled' : quotaStopped ? 'quota' : after.filesComplete ? 'done' : 'failed';
      // Only a finished save counts as the first one being done; anything else waits for the person to press Retry.
      writeSetup(outcome === 'done' ? 'done' : 'manual');
      running = null;
      emit(true);
    }
  })();
  return running;
}

export function cancelDownload() {
  controller?.abort();
}

/** Remove saved songs, artwork and lyrics. The music list stays so the library still opens. */
export async function clearOfflineMusic() {
  if (!isSupported()) return 0;
  cancelDownload();
  await running;
  outcome = null;
  writeSetup('manual'); // the person removed the music on purpose: never save it again behind their back
  const cache = await caches.open(mediaCacheName());
  const keepUrl = new URL(manifestUrl(), location.origin).href;
  const musicFolder = new URL(resolvePath('music/'), location.origin).href;
  let removed = 0;
  for (const request of await cache.keys()) {
    if (request.url.startsWith(musicFolder) && request.url !== keepUrl && (await cache.delete(request))) removed += 1;
  }
  await verify();
  return removed;
}

/* ---------- Start-up ---------- */

/** Save the music by itself, once, on a first visit that is online with the service worker in control. */
function maybeAutoStart() {
  if (autoStarted || readSetup() !== null || phase === 'running') return;
  const s = getOfflineSummary();
  if (!s.supported || !s.online || !s.workerActive || s.trackCount === 0 || s.filesComplete) return;
  autoStarted = true;
  downloadAll();
}

/** Follow the service worker: saving must not start before it can answer from the cache. */
function watchWorker(refresh) {
  const worker = navigator.serviceWorker;
  if (!worker || !window.isSecureContext) { workerWait = 'unavailable'; return; }
  document.addEventListener(WORKER_FAILED, () => { workerWait = 'failed'; emit(true); });
  if (worker.controller) {
    workerWait = 'ready';
  } else {
    workerWait = 'waiting';
    setTimeout(() => { if (workerWait === 'waiting') { workerWait = 'slow'; emit(true); } }, WORKER_WAIT_MS);
  }
  worker.addEventListener('controllerchange', () => {
    if (!worker.controller) return;
    workerWait = 'ready';
    refresh(); // the app files are saved now: check them and, on a first visit, start saving music
  });
}

export function init() {
  if (!isSupported()) return verify();
  const refresh = async () => {
    if (phase === 'running') return;
    await verify();
    maybeAutoStart();
  };
  manifest.manifestEvents.addEventListener('change', () => { if (manifest.getManifestState().status === 'ready') refresh(); });
  window.addEventListener('online', () => { emit(true); maybeAutoStart(); });
  window.addEventListener('offline', () => emit(true));
  watchWorker(refresh);
  mountBanner(document.getElementById('offline-status'));
  return manifest.loadManifest().then(refresh);
}

/* ---------- Settings panel ---------- */

const formatBytes = (bytes) => {
  if (!Number.isFinite(bytes)) return 'unknown';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
};

/** The "Offline music" card for the Settings screen. Returns { element, destroy }. */
export function renderOfflinePanel() {
  const badge = el('span', { class: 'badge badge--neutral' }, 'Checking');
  const headline = el('p', { class: 'offline__headline' });
  const detail = el('p', { class: 'offline__detail' });
  const progress = el('progress', { class: 'progress', max: '100', value: '0', 'aria-label': 'Download progress', hidden: true });
  const progressText = el('p', { class: 'offline__progress-text', hidden: true });
  const live = el('p', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' });
  const notice = el('p', { class: 'offline__notice', hidden: true });
  const failures = el('details', { class: 'offline__failures', hidden: true });
  const actions = el('div', { class: 'offline__actions' });
  const storageLine = el('p', { class: 'offline__storage' });
  const element = el('section', { class: 'card offline', 'aria-labelledby': 'offline-title' },
    el('div', { class: 'offline__head' }, el('h2', { class: 'offline__title', id: 'offline-title' }, 'Offline music'), badge),
    headline, detail, progress, progressText, notice, failures, actions, storageLine, live);

  let lastAnnounced = '';
  function draw() {
    const s = getOfflineSummary();
    const busy = s.phase === 'running';
    const nothingToSave = s.trackCount === 0;

    badge.className = 'badge';
    if (!s.supported) { badge.textContent = 'Not available'; badge.classList.add('badge--danger'); }
    else if (busy) { badge.textContent = 'Downloading'; }
    else if (!s.inspected || s.phase === 'checking') { badge.textContent = 'Checking'; badge.classList.add('badge--neutral'); }
    else if (nothingToSave) { badge.textContent = 'No songs'; badge.classList.add('badge--neutral'); }
    else if (s.complete) { badge.textContent = 'Ready offline'; badge.classList.add('badge--success'); }
    else if (s.filesComplete) { badge.textContent = 'Almost ready'; badge.classList.add('badge--neutral'); }
    else if (s.failed.length) { badge.textContent = 'Needs attention'; badge.classList.add('badge--danger'); }
    else if (s.cachedFiles > 1) { badge.textContent = 'Partly saved'; badge.classList.add('badge--neutral'); }
    else { badge.textContent = 'Not saved'; badge.classList.add('badge--neutral'); }

    if (!s.supported) {
      headline.textContent = 'Offline downloads are not available here.';
      detail.textContent = 'This browser (or this way of opening the app) does not allow saving files for offline use. Open PETAL over HTTPS or from localhost.';
    } else if (nothingToSave) {
      headline.textContent = 'There are no songs to save.';
      detail.textContent = 'Add songs to the music folder and list them in music/manifest.json.';
    } else if (s.complete) {
      headline.textContent = `All ${s.songsTotal} ${s.songsTotal === 1 ? 'song is' : 'songs are'} saved on this device.`;
      detail.textContent = 'Artwork and lyrics are saved too. You can listen without a connection.';
    } else if (s.filesComplete) {
      headline.textContent = `All ${s.songsTotal} ${s.songsTotal === 1 ? 'song is' : 'songs are'} saved, but the app itself is not ready offline yet.`;
      detail.textContent = s.workerActive ? 'Some app files are missing from storage. Press Check again.' : 'Reload PETAL once so its offline version can take over.';
    } else {
      headline.textContent = `${s.songsCached} of ${s.songsTotal} songs saved.`;
      detail.textContent = `${s.cachedFiles} of ${s.totalFiles} files in total. Songs that are not saved need a connection to play.`;
    }

    progress.hidden = !busy;
    progressText.hidden = !busy;
    if (busy) {
      progress.value = Math.round(s.fraction * 100);
      progressText.textContent = s.current ? `Saving ${s.current.label}. ${s.cachedFiles} of ${s.totalFiles} files done.` : `${s.cachedFiles} of ${s.totalFiles} files done.`;
    }

    const messages = [];
    if (s.quotaStopped) messages.push('Downloading stopped because this device is out of storage space. Free some space or remove other downloads, then press Retry.');
    if (!s.online) messages.push('You are offline right now, so new songs cannot be downloaded.');
    if (s.supported && s.workerActive === false) {
      messages.push(s.workerWait === 'failed' || s.workerWait === 'unavailable'
        ? 'The offline version of PETAL could not start in this browser, so saved songs will not play without a connection.'
        : 'The offline version of the app is not active yet. Reload the page once; until then saved songs will not play without a connection.');
    }
    notice.textContent = messages.join(' ');
    notice.hidden = messages.length === 0;

    failures.hidden = s.failed.length === 0;
    if (s.failed.length) {
      failures.replaceChildren(
        el('summary', {}, `${s.failed.length} ${s.failed.length === 1 ? 'file' : 'files'} could not be saved`),
        el('ul', {}, s.failed.map((item) => el('li', {}, `${item.label}: ${item.error?.message ?? 'Unknown problem.'}`))));
    }

    const buttons = [];
    if (busy) {
      buttons.push(button({ label: 'Cancel', onClick: cancelDownload }));
    } else if (s.supported && !nothingToSave) {
      const checkOnly = s.complete || s.filesComplete; // nothing left to download: the button only re-checks
      const label = s.failed.length || s.quotaStopped ? `Retry${s.failed.length ? ` ${s.failed.length} failed` : ''}` : checkOnly ? 'Check again' : 'Download for offline';
      const primary = button({ label, icon: checkOnly ? 'refresh' : 'download', variant: checkOnly ? 'soft' : 'primary', onClick: () => (checkOnly ? verify({ deep: true }) : downloadAll()) });
      if (!s.online && !checkOnly) primary.disabled = true;
      buttons.push(primary);
      if (!s.complete && !s.filesComplete && s.cachedFiles > 1) buttons.push(button({ label: 'Check saved files', variant: 'ghost', onClick: () => verify({ deep: true }) }));
    }
    actions.replaceChildren(...buttons);

    const { usage, quota, persisted } = s.storage;
    storageLine.textContent = usage !== null && quota !== null
      ? `This app is using ${formatBytes(usage)} of about ${formatBytes(quota)} available.${persisted === true ? ' Storage is protected from automatic clean-up.' : ''}`
      : 'Storage use is not reported by this browser.';

    const spoken = busy ? '' : `${badge.textContent}. ${headline.textContent}`;
    if (spoken !== lastAnnounced) { lastAnnounced = spoken; live.textContent = spoken; }
  }

  draw();
  offlineEvents.addEventListener('change', draw);
  if (!inspected && isSupported()) manifest.loadManifest().then(() => verify());
  return { element, destroy: () => offlineEvents.removeEventListener('change', draw) };
}

/* ---------- The status banner (above every screen) ---------- */

const dismissed = new Set();

/** What the banner says right now, or null for nothing. A new key means a new situation. */
function describeBanner(s) {
  if (!s.supported || s.trackCount === 0 || !s.inspected) return null;
  const songs = (n) => `${n} ${n === 1 ? 'song' : 'songs'}`;
  const saved = `${s.songsCached} of ${songs(s.songsTotal)} saved`;
  const retry = { label: 'Retry', variant: 'primary', run: () => downloadAll() };
  if (s.phase === 'running') {
    return {
      key: 'running', tone: 'info', title: 'Saving your music for offline use', progress: s.fraction,
      text: s.current ? `Saving ${s.current.label}. ${s.cachedFiles} of ${s.totalFiles} files done.` : `${s.cachedFiles} of ${s.totalFiles} files done.`,
      actions: [{ label: 'Cancel', run: cancelDownload }], say: 'Saving your music for offline use. You can keep listening.',
    };
  }
  if (s.preparing) {
    return { key: 'preparing', tone: 'info', title: 'Getting ready for offline use', text: 'PETAL is setting up its offline copy. Your music will start saving in a moment.' };
  }
  if (s.complete) {
    return s.outcome === 'done'
      ? { key: 'ready', tone: 'success', title: 'Ready offline', text: `All ${songs(s.songsTotal)} saved on this device. PETAL now works without a connection.`, dismissible: true, autoHideMs: 10000, say: `Ready offline. All ${songs(s.songsTotal)} saved.` }
      : null;
  }
  if (s.filesComplete) {
    return s.workerActive
      ? { key: 'app-incomplete', tone: 'info', title: 'Almost ready for offline use', text: 'Your songs are saved, but some app files are missing from storage. Open Settings and press Check again.', dismissible: true }
      : { key: 'needs-reload', tone: 'info', title: 'Almost ready for offline use', text: 'Your songs are saved. Reload PETAL once so its offline version can take over.', actions: [{ label: 'Reload', variant: 'primary', run: () => window.location.reload() }], dismissible: true, say: 'Almost ready for offline use. Reload PETAL once.' };
  }
  if (!s.online) return null;
  if (s.outcome === 'quota') {
    return { key: 'quota', tone: 'warning', title: 'Not enough storage space', text: `${saved}. Free some space on this device, then retry.`, actions: [retry], dismissible: true, say: 'Saving stopped: not enough storage space.' };
  }
  if (s.outcome === 'failed' && s.failed.length) {
    return { key: 'failed', tone: 'warning', title: `${s.failed.length === 1 ? 'A file' : `${s.failed.length} files`} could not be saved`, text: `${saved}. Open Settings to see which files.`, actions: [retry], dismissible: true, say: 'Some files could not be saved for offline use.' };
  }
  if (s.outcome === 'cancelled') {
    return { key: 'cancelled', tone: 'neutral', title: 'Offline copy is incomplete', text: `You stopped saving. ${saved}; the rest need a connection to play.`, actions: [{ ...retry, label: 'Resume' }], dismissible: true, say: 'Saving stopped. The offline copy is incomplete.' };
  }
  if (s.cachedFiles > 1) { // some songs are saved but not all: an interrupted save, or songs added to the library since
    return { key: 'partial', tone: 'neutral', title: 'Some music is not saved offline yet', text: `${saved}. The rest need a connection to play.`, actions: [{ ...retry, label: 'Save the rest' }], dismissible: true };
  }
  return null;
}

/** Fill host (the #offline-status section) and keep it in step with the offline manager. */
function mountBanner(host) {
  if (!host) return;
  const title = el('p', { class: 'offline-banner__title', tabindex: '-1' });
  const text = el('p', { class: 'offline-banner__text' });
  const progress = el('progress', { class: 'progress offline-banner__progress', max: '100', value: '0', 'aria-label': 'Offline preparation progress', hidden: true });
  const actions = el('div', { class: 'offline-banner__actions' });
  host.replaceChildren(el('div', { class: 'offline-banner__body' }, title, text, progress), actions);

  let lastKey = null;
  let hideTimer = null;
  const dismiss = (key) => { dismissed.add(key); draw(); };

  function draw() {
    const state = describeBanner(getOfflineSummary());
    const visible = state && !dismissed.has(state.key);
    const hadFocus = host.contains(document.activeElement);
    if (!visible) {
      host.hidden = true;
      host.removeAttribute('data-state');
      clearTimeout(hideTimer);
      if (hadFocus) document.getElementById('main')?.focus();
      lastKey = null;
      return;
    }
    host.hidden = false;
    host.dataset.tone = state.tone;
    host.dataset.state = state.key;
    title.textContent = state.title;
    text.textContent = state.text;
    progress.hidden = state.progress === undefined;
    if (state.progress !== undefined) progress.value = Math.round(state.progress * 100);
    if (state.key === lastKey) return; // same situation: only the numbers changed, so keep the buttons (and focus) as they are

    lastKey = state.key;
    clearTimeout(hideTimer);
    if (state.autoHideMs) hideTimer = setTimeout(() => dismiss(state.key), state.autoHideMs);
    const buttons = (state.actions ?? []).map((a) => button({ label: a.label, variant: a.variant ?? '', onClick: a.run }));
    if (state.dismissible) buttons.push(button({ label: 'Dismiss', variant: 'ghost', onClick: () => dismiss(state.key) }));
    actions.replaceChildren(...buttons);
    if (hadFocus) (buttons[0] ?? title).focus(); // the button that was pressed is gone: keep keyboard focus inside the banner
    if (state.say) announce(state.say);
  }

  offlineEvents.addEventListener('change', draw);
  draw();
}
