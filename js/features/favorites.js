/**
 * PETAL — favorites.
 * A favorite is just a track id and the time it was added. The ids are kept
 * even if the track disappears from the manifest, so a temporary manifest
 * problem never deletes someone's favorites; such ids are simply not shown.
 *
 * Storage goes through a repository ({ getAll, put, remove, clear }):
 * IndexedDB when database.js provides one, localStorage otherwise.
 */
import * as database from '../data/database.js';
import { createLocalRepository } from '../data/local-store.js';
import * as manifest from '../data/manifest-loader.js';
import { el } from '../dom.js';
import { announceActionsChanged, button, confirmDialog, emptyState, registerTrackAction, requestPlay, toast, trackRow } from '../ui.js';

export const FAVORITES_STORAGE_KEY = 'petal:favorites';

export const favoritesEvents = new EventTarget();

let repo = null;
let records = new Map(); // trackId -> { trackId, addedAt }
let ready = null;
let writeChain = Promise.resolve();
let warnedUnsaved = false;

const valid = (record) => record && typeof record.trackId === 'string' && record.trackId !== '' && Number.isFinite(record.addedAt);

function changed() {
  favoritesEvents.dispatchEvent(new Event('change'));
  announceActionsChanged(); // heart buttons elsewhere (rows, the full player) refresh themselves
}

/** Run storage writes one after another so they land in the order they were made. */
function persist(task) {
  const run = writeChain.then(task);
  writeChain = run.catch(() => {});
  return run;
}

async function pickRepository() {
  const fromDatabase = await database.createRepository?.('favorites');
  return fromDatabase ?? createLocalRepository(FAVORITES_STORAGE_KEY, 'trackId');
}

/* ---------- Reading ---------- */

export function isFavorite(trackId) {
  return records.has(trackId);
}

/** Newest first. Includes ids whose track is not in the manifest. */
export function getFavoriteIds() {
  return [...records.values()].sort((a, b) => b.addedAt - a.addedAt).map((record) => record.trackId);
}

/** Tracks for the favorites that exist in the manifest, newest first. */
export function getFavoriteTracks(limit = Infinity) {
  return getFavoriteIds().map((id) => manifest.getTrackById(id)).filter(Boolean).slice(0, limit);
}

export function getMissingFavoriteIds() {
  return manifest.getManifestState().ok ? getFavoriteIds().filter((id) => !manifest.getTrackById(id)) : [];
}

/* ---------- Changing ---------- */

async function save(task, rollback) {
  try {
    await persist(task);
    return true;
  } catch (error) {
    rollback();
    changed();
    if (!warnedUnsaved || error?.name === 'QuotaExceededError') {
      warnedUnsaved = true;
      toast('Your favorites could not be saved in this browser right now.', { type: 'error' });
    }
    return false;
  }
}

/** Returns true if it was added, false if it already was (or could not be saved). */
export async function addFavorite(trackId) {
  await ready;
  if (typeof trackId !== 'string' || records.has(trackId)) return false;
  const record = { trackId, addedAt: Date.now() };
  records.set(trackId, record);
  changed();
  return save(() => repo.put(record), () => records.delete(trackId));
}

export async function removeFavorite(trackId) {
  await ready;
  const previous = records.get(trackId);
  if (!previous) return false;
  records.delete(trackId);
  changed();
  return save(() => repo.remove(trackId), () => records.set(trackId, previous));
}

/** Returns whether the track is a favorite afterwards. */
export async function toggleFavorite(trackId) {
  await ready;
  if (records.has(trackId)) await removeFavorite(trackId);
  else await addFavorite(trackId);
  return records.has(trackId);
}

export async function removeMissingFavorites() {
  const ids = getMissingFavoriteIds();
  for (const id of ids) await removeFavorite(id);
  return ids.length;
}

/* ---------- Start-up ---------- */

export function init() {
  registerTrackAction({
    id: 'favorite',
    icon: (track) => (isFavorite(track.id) ? 'heart-filled' : 'heart'),
    label: (track) => (isFavorite(track.id) ? `Remove ${track.title} from favorites` : `Add ${track.title} to favorites`),
    isActive: (track) => isFavorite(track.id),
    async onClick(track) {
      const now = await toggleFavorite(track.id);
      toast(now ? 'Added to favorites.' : 'Removed from favorites.', {
        action: { label: 'Undo', onClick: () => toggleFavorite(track.id) },
        duration: 5000,
      });
    },
  });
  if (!ready) {
    ready = (async () => {
      repo = await pickRepository();
      records = new Map((await repo.getAll()).filter(valid).map((record) => [record.trackId, record]));
      changed();
    })().catch((error) => {
      console.error('Favorites could not be loaded', error);
      repo = createLocalRepository(FAVORITES_STORAGE_KEY, 'trackId');
    });
  }
  return ready;
}

/* ---------- Screen ---------- */

export async function render(container) {
  await init();
  await manifest.loadManifest();
  const page = el('div', { class: 'favorites' });
  container.replaceChildren(page);
  let disposed = false;

  function draw() {
    const tracks = getFavoriteTracks();
    const missing = getMissingFavoriteIds();
    const head = el('header', { class: 'page-head page-head--with-action' },
      el('div', {},
        el('h1', {}, 'Favorites'),
        el('p', { class: 'page-head__sub' }, `${tracks.length} ${tracks.length === 1 ? 'song' : 'songs'}`)),
      el('a', { class: 'btn btn--quiet btn--sm', href: '#/library' }, 'Back to library'));
    const parts = [head];
    if (tracks.length) {
      const ids = tracks.map((track) => track.id);
      parts.push(el('div', { class: 'favorites__actions' },
        button({ label: 'Play all', icon: 'play', variant: 'primary', onClick: () => requestPlay({ trackIds: ids, index: 0, context: 'Favorites' }) })));
      parts.push(el('ul', { class: 'track-list', role: 'list' }, tracks.map((track, index) => trackRow(track, {
        unavailable: manifest.isTrackUnavailable(track.id),
        onPlay: () => requestPlay({ trackIds: ids, index, context: 'Favorites' }),
      }))));
    } else {
      parts.push(emptyState({
        title: 'No favorites yet',
        text: 'Tap the heart on any song to keep it here.',
        actions: [el('a', { class: 'btn btn--soft', href: '#/library' }, 'Browse the library')],
      }));
    }
    if (missing.length) {
      parts.push(el('div', { class: 'card card--tint favorites__missing' },
        el('p', {}, `${missing.length} ${missing.length === 1 ? 'favorite refers' : 'favorites refer'} to songs that are no longer in your library.`),
        button({
          label: 'Remove them',
          variant: 'soft',
          onClick: async () => {
            const confirmed = await confirmDialog({
              title: 'Remove missing favorites?',
              message: 'These songs are not in your library right now. If you add them back later, you will need to favorite them again.',
              confirmLabel: 'Remove',
              danger: true,
            });
            if (confirmed) await removeMissingFavorites();
          },
        })));
    }
    page.replaceChildren(...parts);
  }

  draw();
  const redraw = () => { if (!disposed) draw(); };
  favoritesEvents.addEventListener('change', redraw);
  manifest.manifestEvents.addEventListener('change', redraw);
  return () => {
    disposed = true;
    favoritesEvents.removeEventListener('change', redraw);
    manifest.manifestEvents.removeEventListener('change', redraw);
  };
}
