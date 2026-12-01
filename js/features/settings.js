/**
 * PETAL — Settings.
 *
 * Preferences (volume, repeat, theme) are small, so they live in localStorage
 * under one key, are validated on every read, and never stop the app if
 * storage is blocked. Volume and repeat are applied to the player and saved
 * whenever the player changes them, from any screen.
 */
import { CONFIG, cacheName } from '../config.js';
import { el } from '../dom.js';
import * as history from './history.js';
import * as offline from './offline-manager.js';
import { button, confirmDialog, toast } from '../ui.js';

// Mirrored by the inline script in index.html.
export const PREFS_KEY = 'petal:prefs';
export const DEFAULT_PREFS = Object.freeze({ volume: 1, repeat: 'off', theme: 'light' }); // light soft-pink is the primary look; dark and system are choices

export const prefsEvents = new EventTarget();

const REPEAT_VALUES = ['off', 'all', 'one'];
const THEME_VALUES = ['system', 'light', 'dark'];
const SAVE_DELAY_MS = 250;

let prefs = { ...DEFAULT_PREFS };
let player = null;
let started = false;
let saveTimer = null;
let warnedUnsaved = false;
let darkQuery = null;

/* ---------- Reading and writing preferences ---------- */

/** Whatever is stored, made safe. Anything odd falls back to the default for that one setting. */
export function sanitizePrefs(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    volume: Number.isFinite(source.volume) ? Math.min(1, Math.max(0, source.volume)) : DEFAULT_PREFS.volume,
    repeat: REPEAT_VALUES.includes(source.repeat) ? source.repeat : DEFAULT_PREFS.repeat,
    theme: THEME_VALUES.includes(source.theme) ? source.theme : DEFAULT_PREFS.theme,
  };
}

function load() {
  try {
    return sanitizePrefs(JSON.parse(window.localStorage.getItem(PREFS_KEY)));
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function save() {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    if (!warnedUnsaved) {
      warnedUnsaved = true;
      toast('Your settings could not be saved in this browser, so they will reset next time.', { type: 'error' });
    }
  }
}

export const getPrefs = () => ({ ...prefs });

/** Change one preference. Returns false (and changes nothing) if the value is not allowed. */
export function setPref(key, value) {
  if (!(key in DEFAULT_PREFS)) return false;
  const next = sanitizePrefs({ ...prefs, [key]: value });
  if (next[key] !== value && !(key === 'volume' && Number.isFinite(value))) return false;
  if (next[key] === prefs[key]) return true;
  prefs = next;
  clearTimeout(saveTimer);
  // A slider fires many times a second, so volume is saved once it settles; everything else at once,
  // so a choice made just before a refresh is never lost.
  if (key === 'volume') saveTimer = setTimeout(save, SAVE_DELAY_MS);
  else save();
  if (key === 'theme') applyTheme();
  prefsEvents.dispatchEvent(new Event('change'));
  return true;
}

/* ---------- Theme ---------- */

export function resolveTheme(theme = prefs.theme) {
  if (theme === 'dark') return 'dark';
  if (theme === 'light') return 'light';
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme() {
  const root = document.documentElement;
  root.setAttribute('data-theme', resolveTheme());
  const bar = document.querySelector('meta[name="theme-color"]');
  const background = getComputedStyle(root).getPropertyValue('--color-bg').trim();
  if (bar && background) bar.setAttribute('content', background);
}

/* ---------- Player bridge ---------- */

/** Some browsers (iOS Safari) ignore audio.volume; then the slider would lie, so it is hidden. */
function volumeIsAdjustable(engine) {
  const audio = engine.audio;
  const before = audio.volume;
  audio.volume = before === 0.5 ? 0.25 : 0.5;
  const worked = audio.volume !== before;
  audio.volume = before;
  return worked;
}

let volumeAdjustable = true;

export async function init() {
  if (started) return;
  started = true;
  prefs = load();
  // A volume change still waiting for its timer is written as the page goes away.
  const flush = () => { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; save(); } };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  darkQuery = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
  darkQuery?.addEventListener('change', () => { if (prefs.theme === 'system') applyTheme(); });
  applyTheme();

  player = await import('../player/playback-controls.js');
  player.init();
  const { getAudioEngine } = await import('../player/audio-engine.js');
  volumeAdjustable = volumeIsAdjustable(getAudioEngine());
  if (volumeAdjustable) player.setVolume(prefs.volume);
  player.setRepeat(prefs.repeat);

  // Whatever the player ends up doing (a slider anywhere, the repeat button) is remembered.
  player.playerEvents.addEventListener('change', (event) => {
    const state = event.detail;
    if (volumeAdjustable && !state.muted && Math.abs(state.volume - prefs.volume) > 0.004) setPref('volume', state.volume);
    if (state.repeat !== prefs.repeat) setPref('repeat', state.repeat);
  });
}

/* ---------- Storage ---------- */

const formatBytes = (bytes) => {
  if (!Number.isFinite(bytes)) return 'unknown';
  if (bytes < 1024 * 1024) return `${Math.max(bytes > 0 ? 1 : 0, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
};

async function cacheSize(name) {
  const cache = await caches.open(name);
  let bytes = 0;
  let files = 0;
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    const declared = Number(response?.headers.get('Content-Length'));
    bytes += declared > 0 ? declared : (await response.clone().blob()).size;
    files += 1;
  }
  return { bytes, files };
}

export async function getStorageReport() {
  const report = { usage: null, quota: null, persisted: null, canPersist: typeof navigator.storage?.persist === 'function', music: null, app: null };
  try {
    const estimate = await navigator.storage?.estimate?.();
    report.usage = estimate?.usage ?? null;
    report.quota = estimate?.quota ?? null;
    report.persisted = (await navigator.storage?.persisted?.()) ?? null;
  } catch { /* the browser does not say */ }
  if (typeof caches !== 'undefined') {
    const names = await caches.keys();
    if (names.includes(cacheName('media'))) report.music = await cacheSize(cacheName('media'));
    if (names.includes(cacheName('shell'))) report.app = await cacheSize(cacheName('shell'));
  }
  return report;
}

/**
 * Remove the saved copy of the app itself (never music, playlists, favorites
 * or anything that is not PETAL's) and reload to fetch it fresh.
 */
export async function resetAppFiles() {
  if (typeof caches !== 'undefined') {
    const ours = (await caches.keys()).filter((name) => name.startsWith(`${CONFIG.cachePrefix}-shell-`) || name.startsWith(`${CONFIG.cachePrefix}-staging-`));
    await Promise.all(ours.map((name) => caches.delete(name)));
  }
  const registrations = (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
  const here = new URL(CONFIG.basePath, window.location.origin).href;
  await Promise.all(registrations.filter((registration) => registration.scope === here).map((registration) => registration.unregister()));
  window.location.reload();
}

/* ---------- Screen ---------- */

function choiceGroup({ legend, name, options, value, onChange }) {
  const inputs = options.map(([optionValue, text]) => el('input', { type: 'radio', name, value: optionValue, checked: optionValue === value }));
  inputs.forEach((input) => input.addEventListener('change', () => { if (input.checked) onChange(input.value); }));
  const element = el('fieldset', { class: 'segmented-field' },
    el('legend', {}, legend),
    el('div', { class: 'segmented' }, options.map(([optionValue, text], index) => el('label', { class: 'segmented__option' }, inputs[index], el('span', {}, text)))));
  return { element, set: (next) => inputs.forEach((input) => { input.checked = input.value === next; }) };
}

function playbackSection() {
  const volume = el('input', { class: 'slider', id: 'settings-volume', type: 'range', min: '0', max: '100', step: '1', value: String(Math.round(prefs.volume * 100)), 'data-player-volume': true, 'aria-label': 'Volume' });
  const repeat = choiceGroup({
    legend: 'Repeat',
    name: 'repeat',
    value: prefs.repeat,
    options: [['off', 'Off'], ['all', 'All'], ['one', 'One']],
    onChange: (value) => { player?.setRepeat(value); setPref('repeat', value); },
  });
  const sync = () => repeat.set(prefs.repeat);
  prefsEvents.addEventListener('change', sync);
  const volumeField = volumeAdjustable
    ? el('div', { class: 'field' }, el('label', { class: 'field__label', for: 'settings-volume' }, 'Volume'), volume)
    : el('p', { class: 'settings-section__note' }, 'Your device controls the volume. Use its volume buttons.');
  return {
    element: el('section', { class: 'card settings-section', 'aria-labelledby': 'playback-title' },
      el('h2', { class: 'settings-section__title', id: 'playback-title' }, 'Playback'), volumeField, repeat.element),
    destroy: () => prefsEvents.removeEventListener('change', sync),
  };
}

function appearanceSection() {
  const theme = choiceGroup({
    legend: 'Theme',
    name: 'theme',
    value: prefs.theme,
    options: [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']],
    onChange: (value) => setPref('theme', value),
  });
  return {
    element: el('section', { class: 'card settings-section', 'aria-labelledby': 'appearance-title' },
      el('h2', { class: 'settings-section__title', id: 'appearance-title' }, 'Appearance'), theme.element,
      el('p', { class: 'settings-section__note' }, 'System follows your device’s light or dark setting.')),
    destroy: () => {},
  };
}

function storageSection(offlinePanel) {
  const list = el('dl', { class: 'settings-list' });
  const actions = el('div', { class: 'settings-actions' });
  const note = el('p', { class: 'settings-section__note' });
  const element = el('section', { class: 'card settings-section', 'aria-labelledby': 'storage-title' },
    el('h2', { class: 'settings-section__title', id: 'storage-title' }, 'Storage'), list, note, actions);
  let disposed = false;
  let refreshing = false;

  const row = (term, detail) => el('div', {}, el('dt', {}, term), el('dd', {}, detail));

  async function draw() {
    if (refreshing) return;
    refreshing = true;
    try {
      const report = await getStorageReport();
      if (disposed) return;
      list.replaceChildren(
        row('Saved music', report.music?.files ? `${formatBytes(report.music.bytes)} in ${report.music.files} ${report.music.files === 1 ? 'file' : 'files'}` : 'Nothing saved'),
        row('App files', report.app?.files ? formatBytes(report.app.bytes) : 'Not saved yet'),
        row('Total used', report.usage !== null ? `${formatBytes(report.usage)} of about ${formatBytes(report.quota)}` : 'Not reported by this browser'),
        row('Protected from clean-up', report.persisted === null ? 'Not reported' : report.persisted ? 'Yes' : 'No'));
      const online = navigator.onLine !== false;
      const buttons = [];
      if (report.canPersist && report.persisted === false) {
        buttons.push(button({ label: 'Protect my data', variant: 'soft', onClick: async () => {
          const granted = await navigator.storage.persist();
          toast(granted ? 'Your data is now protected from automatic clean-up.' : 'Your browser did not allow that. It usually does once the app is installed or used often.');
          draw();
        } }));
      }
      buttons.push(button({ label: 'Remove downloaded music', icon: 'trash', variant: 'ghost', onClick: removeMusic }));
      const reset = button({ label: 'Reload app files', icon: 'refresh', variant: 'ghost', onClick: reload });
      reset.disabled = !online;
      buttons.push(reset);
      actions.replaceChildren(...buttons);
      note.textContent = online
        ? 'Removing downloads keeps your library, playlists and favorites. Reloading app files keeps your music too.'
        : 'Reloading app files needs a connection, so it is unavailable while you are offline.';
    } finally {
      refreshing = false;
    }
  }

  async function removeMusic() {
    const confirmed = await confirmDialog({
      title: 'Remove downloaded music?',
      message: 'The songs stay in your library, but they will need a connection to play until you download them again. Playlists and favorites are not affected.',
      confirmLabel: 'Remove downloads',
      danger: true,
    });
    if (!confirmed) return;
    try {
      const removed = await offline.clearOfflineMusic();
      toast(removed ? `Removed ${removed} saved ${removed === 1 ? 'file' : 'files'}.` : 'There was nothing to remove.', { type: 'success' });
    } catch {
      toast('The downloads could not be removed.', { type: 'error' });
    }
    draw();
  }

  async function reload() {
    const confirmed = await confirmDialog({
      title: 'Reload app files?',
      message: 'PETAL will delete its saved copy of the app and load it fresh. You need a connection. Your music, playlists and favorites are kept.',
      confirmLabel: 'Reload app files',
    });
    if (confirmed) await resetAppFiles();
  }

  offline.offlineEvents.addEventListener('change', draw);
  window.addEventListener('online', draw);
  window.addEventListener('offline', draw);
  draw();
  return {
    element,
    destroy: () => {
      disposed = true;
      offline.offlineEvents.removeEventListener('change', draw);
      window.removeEventListener('online', draw);
      window.removeEventListener('offline', draw);
    },
  };
}

function dataSection() {
  if (typeof history.clearHistory !== 'function') return null; // the history feature is not installed
  const clear = async () => {
    const confirmed = await confirmDialog({
      title: 'Clear listening history?',
      message: 'Your recently played list will be emptied. Favorites and playlists are not affected.',
      confirmLabel: 'Clear history',
      danger: true,
    });
    if (!confirmed) return;
    await history.clearHistory();
    toast('Listening history cleared.', { type: 'success' });
  };
  return {
    element: el('section', { class: 'card settings-section', 'aria-labelledby': 'data-title' },
      el('h2', { class: 'settings-section__title', id: 'data-title' }, 'Your data'),
      el('p', { class: 'settings-section__note' }, 'Everything PETAL remembers about you stays on this device.'),
      el('div', { class: 'settings-actions' }, button({ label: 'Clear listening history', icon: 'trash', variant: 'ghost', onClick: clear }))),
    destroy: () => {},
  };
}

function shortcutsSection() {
  const rows = [
    ['Space', 'Play or pause'],
    ['Left and Right arrows', 'Back or forward 5 seconds'],
    ['Shift with Left or Right', 'Previous or next song'],
    ['M', 'Mute or unmute'],
    ['Escape', 'Close the player, a panel or a dialog'],
  ];
  return {
    element: el('section', { class: 'card settings-section', 'aria-labelledby': 'shortcuts-title' },
      el('h2', { class: 'settings-section__title', id: 'shortcuts-title' }, 'Keyboard shortcuts'),
      el('dl', { class: 'settings-list' }, rows.map(([keys, does]) => el('div', {}, el('dt', {}, el('kbd', {}, keys)), el('dd', {}, does)))),
      el('p', { class: 'settings-section__note' }, 'Shortcuts work while a song is loaded and you are not typing or using a slider.')),
    destroy: () => {},
  };
}

function aboutSection() {
  return {
    element: el('section', { class: 'card settings-section', 'aria-labelledby': 'about-title' },
      el('h2', { class: 'settings-section__title', id: 'about-title' }, 'About'),
      el('dl', { class: 'settings-list' },
        el('div', {}, el('dt', {}, 'App'), el('dd', {}, `${CONFIG.appName} (${CONFIG.cacheVersion})`))),
      el('p', { class: 'settings-section__note' }, 'PETAL has no account and sends nothing anywhere. Your playlists, favorites and settings never leave this device.')),
    destroy: () => {},
  };
}

export async function render(container) {
  await init();
  const offlinePanel = offline.renderOfflinePanel();
  const sections = [
    { element: offlinePanel.element, destroy: offlinePanel.destroy },
    playbackSection(),
    appearanceSection(),
    storageSection(offlinePanel),
    shortcutsSection(),
    dataSection(),
    aboutSection(),
  ].filter(Boolean);
  container.replaceChildren(el('div', { class: 'settings' },
    el('header', { class: 'page-head' }, el('h1', {}, 'Settings')),
    el('div', { class: 'stack stack--tight' }, sections.map((section) => section.element))));
  return () => sections.forEach((section) => section.destroy());
}
