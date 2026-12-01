/**
 * PETAL — application entry point.
 *
 * Builds the shell, starts the router, and initializes feature modules.
 * A feature module opts in by exporting init(); a screen opts in by exporting
 * render(). A module that fails to initialize is logged and skipped, so one
 * broken feature never takes the whole app down.
 */
import { CONFIG } from './config.js';
import { icon, petalMark } from './icons.js';
import { startRouter, defineRoutes } from './router.js';
import { toast, WORKER_FAILED } from './ui.js';

const ROUTES = [
  { name: 'home', path: '/', title: 'Home', module: () => import('./features/home.js') },
  { name: 'library', path: '/library', title: 'Library', module: () => import('./features/library.js') },
  { name: 'favorites', path: '/favorites', title: 'Favorites', nav: 'library', module: () => import('./features/favorites.js') },
  { name: 'playlists', path: '/playlists', title: 'Playlists', module: () => import('./features/playlists.js') },
  { name: 'playlist', path: '/playlists/:id', title: 'Playlist', nav: 'playlists', module: () => import('./features/playlists.js') },
  { name: 'settings', path: '/settings', title: 'Settings', module: () => import('./features/settings.js') },
];

// Order matters. background: true means "start it, but do not wait for it".
const MODULES = [
  { load: () => import('./features/entrance.js'), background: true },
  { load: () => import('./data/database.js') },
  { load: () => import('./data/manifest-loader.js'), background: true },
  { load: () => import('./features/favorites.js') },
  { load: () => import('./features/playlists.js') },
  { load: () => import('./features/history.js') },
  { load: () => import('./features/settings.js') },
  { load: () => import('./player/playback-controls.js') },
  { load: () => import('./features/now-playing.js') },
  { load: () => import('./features/media-session.js') },
  { load: () => import('./features/offline-manager.js'), background: true },
];

/** The skip link points at #main, but this app routes on the hash, so move focus instead of changing the address. */
function wireSkipLink() {
  document.querySelector('.skip-link')?.addEventListener('click', (event) => {
    event.preventDefault();
    const main = document.getElementById('main');
    main?.focus();
    main?.scrollIntoView({ block: 'start' });
  });
}

function decorateShell() {
  document.querySelectorAll('[data-icon]').forEach((slot) => slot.replaceChildren(icon(slot.dataset.icon)));
  document.querySelectorAll('[data-petal-mark]').forEach((slot) => slot.replaceChildren(petalMark()));
}

async function initModule({ load, background }) {
  try {
    const mod = await load();
    if (typeof mod.init !== 'function') return;
    const started = Promise.resolve(mod.init());
    if (background) started.catch((error) => console.error('Module init failed', error));
    else await started;
  } catch (error) {
    console.error('Module init failed', error);
  }
}

/* ---------- Service worker ---------- */

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
let updateRequested = false;

function offerUpdate(worker) {
  toast('A new version of NaMuic is ready.', {
    duration: 0,
    action: {
      label: 'Update',
      onClick: () => {
        updateRequested = true;
        worker.postMessage({ type: 'SKIP_WAITING' });
      },
    },
  });
}

function watchForUpdates(registration) {
  if (!registration) return; // some environments accept register() but provide nothing to watch
  if (registration.waiting && navigator.serviceWorker.controller) offerUpdate(registration.waiting);
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing;
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(worker);
    });
  });
  // Reload exactly once, and only because the person chose to update.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updateRequested) window.location.reload();
  });
  let lastCheck = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck > UPDATE_CHECK_INTERVAL_MS) {
      lastCheck = Date.now();
      registration.update().catch(() => {});
    }
  });
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  try {
    const registration = await navigator.serviceWorker.register(`${CONFIG.basePath}sw.js`, { scope: CONFIG.basePath, updateViaCache: 'none' });
    watchForUpdates(registration);
  } catch (error) {
    console.error('The service worker could not be registered', error);
    document.dispatchEvent(new Event(WORKER_FAILED));
  }
}

async function boot() {
  decorateShell();
  wireSkipLink();
  defineRoutes(ROUTES);
  for (const entry of MODULES) await initModule(entry);
  await startRouter({ outlet: document.getElementById('view') });
  registerServiceWorker();
}

boot();
