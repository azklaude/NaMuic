/**
 * PETAL — playlists.
 * A playlist is { id, name, trackIds, createdAt, updatedAt }. It only lists
 * track ids: deleting a playlist never touches music, and ids whose track left
 * the manifest are kept (and offered for cleanup) rather than silently dropped.
 *
 * Storage goes through a repository ({ getAll, put, remove, clear }): IndexedDB
 * when database.js provides one, localStorage otherwise.
 */
import * as database from '../data/database.js';
import { createLocalRepository } from '../data/local-store.js';
import * as manifest from '../data/manifest-loader.js';
import { el } from '../dom.js';
import { icon } from '../icons.js';
import { navigate } from '../router.js';
import {
  announceActionsChanged, artwork, button, choiceDialog, confirmDialog, emptyState, iconButton,
  promptDialog, registerTrackAction, requestPlay, toast, trackRow,
} from '../ui.js';

export const PLAYLISTS_STORAGE_KEY = 'petal:playlists';
export const MAX_NAME_LENGTH = 60;
export const MAX_PLAYLISTS = 200;

export const playlistsEvents = new EventTarget();

let repo = null;
let playlists = new Map(); // id -> playlist
let ready = null;
let writeChain = Promise.resolve();

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function changed() {
  playlistsEvents.dispatchEvent(new Event('change'));
  announceActionsChanged();
}

function persist(task) {
  const run = writeChain.then(task);
  writeChain = run.catch(() => {});
  return run;
}

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `pl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Turn whatever is in storage into a safe playlist, or null. */
function sanitize(raw) {
  if (!raw || typeof raw.id !== 'string' || raw.id === '' || typeof raw.name !== 'string' || raw.name.trim() === '') return null;
  const trackIds = Array.isArray(raw.trackIds) ? [...new Set(raw.trackIds.filter((id) => typeof id === 'string' && id !== ''))] : [];
  const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : 0;
  return { id: raw.id, name: raw.name.trim().slice(0, MAX_NAME_LENGTH), trackIds, createdAt, updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt };
}

async function pickRepository() {
  const fromDatabase = await database.createRepository?.('playlists');
  return fromDatabase ?? createLocalRepository(PLAYLISTS_STORAGE_KEY, 'id');
}

/* ---------- Names ---------- */

const cleanName = (name) => String(name ?? '').replace(/\s+/g, ' ').trim();

/** Returns "" when the name is fine, otherwise a message to show. */
export function validateName(name, { exceptId = null } = {}) {
  const clean = cleanName(name);
  if (!clean) return 'Enter a name for the playlist.';
  if (clean.length > MAX_NAME_LENGTH) return `Use ${MAX_NAME_LENGTH} characters or fewer.`;
  const taken = [...playlists.values()].some((playlist) => playlist.id !== exceptId && playlist.name.toLowerCase() === clean.toLowerCase());
  return taken ? 'You already have a playlist with that name.' : '';
}

/* ---------- Reading ---------- */

/** Most recently changed first. */
export function getPlaylists() {
  return [...playlists.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
}

export const getPlaylist = (id) => playlists.get(id) ?? null;

/** Tracks of a playlist that exist in the manifest, in playlist order. */
export function getPlaylistTracks(id) {
  return (getPlaylist(id)?.trackIds ?? []).map((trackId) => manifest.getTrackById(trackId)).filter(Boolean);
}

export function getMissingTrackIds(id) {
  return manifest.getManifestState().ok ? (getPlaylist(id)?.trackIds ?? []).filter((trackId) => !manifest.getTrackById(trackId)) : [];
}

/* ---------- Changing ---------- */

/** Apply a change, save it, and undo it if saving fails. Resolves { ok, error? }. */
async function commit(before, after, write) {
  if (after) playlists.set(after.id, after);
  else playlists.delete(before.id);
  changed();
  try {
    await persist(write);
    return { ok: true };
  } catch {
    if (before) playlists.set(before.id, before);
    else playlists.delete(after.id);
    changed();
    const error = 'The playlist could not be saved in this browser right now.';
    toast(error, { type: 'error' });
    return { ok: false, error };
  }
}

export async function createPlaylist(name) {
  await ready;
  const problem = validateName(name);
  if (problem) return { ok: false, error: problem };
  if (playlists.size >= MAX_PLAYLISTS) return { ok: false, error: `You can have up to ${MAX_PLAYLISTS} playlists.` };
  const now = Date.now();
  const playlist = { id: newId(), name: cleanName(name), trackIds: [], createdAt: now, updatedAt: now };
  const result = await commit(null, playlist, () => repo.put(playlist));
  return result.ok ? { ok: true, playlist } : result;
}

export async function renamePlaylist(id, name) {
  await ready;
  const before = playlists.get(id);
  if (!before) return { ok: false, error: 'That playlist no longer exists.' };
  const problem = validateName(name, { exceptId: id });
  if (problem) return { ok: false, error: problem };
  const after = { ...before, name: cleanName(name), updatedAt: Date.now() };
  const result = await commit(before, after, () => repo.put(after));
  return result.ok ? { ok: true, playlist: after } : result;
}

export async function deletePlaylist(id) {
  await ready;
  const before = playlists.get(id);
  if (!before) return { ok: false, error: 'That playlist no longer exists.' };
  return commit(before, null, () => repo.remove(id));
}

/** Resolves { ok, added }. added is false when the track was already in the playlist. */
export async function addTrack(id, trackId) {
  await ready;
  const before = playlists.get(id);
  if (!before) return { ok: false, error: 'That playlist no longer exists.' };
  if (manifest.getManifestState().ok && !manifest.getTrackById(trackId)) return { ok: false, error: 'That song is not in your library.' };
  if (before.trackIds.includes(trackId)) return { ok: true, added: false };
  const after = { ...before, trackIds: [...before.trackIds, trackId], updatedAt: Date.now() };
  const result = await commit(before, after, () => repo.put(after));
  return result.ok ? { ok: true, added: true } : result;
}

export async function removeTrack(id, trackId) {
  await ready;
  const before = playlists.get(id);
  if (!before || !before.trackIds.includes(trackId)) return { ok: false };
  const after = { ...before, trackIds: before.trackIds.filter((existing) => existing !== trackId), updatedAt: Date.now() };
  return commit(before, after, () => repo.put(after));
}

export async function removeMissingTracks(id) {
  const missing = getMissingTrackIds(id);
  for (const trackId of missing) await removeTrack(id, trackId);
  return missing.length;
}

/* ---------- Adding a song to a playlist (the button on every track row) ---------- */

async function chooseAndAdd(track) {
  await ready;
  const choices = getPlaylists().map((playlist) => ({
    label: playlist.name,
    value: playlist.id,
    description: playlist.trackIds.includes(track.id) ? 'Already in this playlist' : plural(playlist.trackIds.length, 'song'),
    disabled: playlist.trackIds.includes(track.id),
  }));
  choices.push({ label: 'New playlist…', value: '__new__', description: 'Start a playlist with this song' });
  const picked = await choiceDialog({ title: 'Add to a playlist', message: `“${track.title}”`, choices });
  if (picked === null) return;

  let id = picked;
  if (picked === '__new__') {
    const name = await promptDialog({ title: 'New playlist', label: 'Name', confirmLabel: 'Create', validate: (value) => validateName(value) });
    if (name === null) return;
    const created = await createPlaylist(name);
    if (!created.ok) { toast(created.error, { type: 'error' }); return; }
    id = created.playlist.id;
  }
  const result = await addTrack(id, track.id);
  if (!result.ok) { toast(result.error, { type: 'error' }); return; }
  toast(`Added to “${getPlaylist(id).name}”.`, { type: 'success' });
}

/* ---------- Start-up ---------- */

export function init() {
  registerTrackAction({
    id: 'playlist',
    icon: () => 'playlist-add',
    label: (track) => `Add ${track.title} to a playlist`,
    onClick: chooseAndAdd,
  });
  if (!ready) {
    ready = (async () => {
      repo = await pickRepository();
      playlists = new Map((await repo.getAll()).map(sanitize).filter(Boolean).map((playlist) => [playlist.id, playlist]));
      changed();
    })().catch((error) => {
      console.error('Playlists could not be loaded', error);
      repo = createLocalRepository(PLAYLISTS_STORAGE_KEY, 'id');
    });
  }
  return ready;
}

/* ---------- Screens ---------- */

async function askNewPlaylist() {
  const name = await promptDialog({ title: 'New playlist', label: 'Name', confirmLabel: 'Create', validate: (value) => validateName(value) });
  if (name === null) return;
  const result = await createPlaylist(name);
  if (!result.ok) { toast(result.error, { type: 'error' }); return; }
  navigate(`/playlists/${encodeURIComponent(result.playlist.id)}`);
}

function listView(page) {
  const all = getPlaylists();
  const head = el('header', { class: 'page-head page-head--with-action' },
    el('div', {}, el('h1', {}, 'Playlists'), el('p', { class: 'page-head__sub' }, plural(all.length, 'playlist'))),
    button({ label: 'New playlist', icon: 'plus', variant: 'primary', onClick: askNewPlaylist }));
  const body = all.length
    ? el('ul', { class: 'playlist-grid', role: 'list' }, all.map((playlist) => el('li', {},
      el('a', { class: 'card card--interactive playlist-card', href: `#/playlists/${encodeURIComponent(playlist.id)}` },
        artwork(manifest.getTrackById(playlist.trackIds.find((id) => manifest.getTrackById(id))), { size: 'lg' }),
        el('span', { class: 'playlist-card__text' },
          el('span', { class: 'card__title' }, playlist.name),
          el('span', { class: 'card__meta' }, plural(playlist.trackIds.length, 'song')))))))
    : emptyState({
      title: 'No playlists yet',
      text: 'Group songs your own way. Make a playlist, then add songs with the playlist button next to any song.',
      actions: [button({ label: 'New playlist', icon: 'plus', variant: 'primary', onClick: askNewPlaylist })],
    });
  page.replaceChildren(head, body);
}

function detailView(page, id) {
  const playlist = getPlaylist(id);
  if (!playlist) {
    page.replaceChildren(emptyState({
      title: 'Playlist not found',
      text: 'It may have been deleted.',
      actions: [el('a', { class: 'btn btn--soft', href: '#/playlists' }, 'Back to playlists')],
    }));
    return;
  }
  const tracks = getPlaylistTracks(id);
  const missing = getMissingTrackIds(id);
  const ids = tracks.map((track) => track.id);

  const rename = async () => {
    const name = await promptDialog({ title: 'Rename playlist', label: 'Name', value: playlist.name, confirmLabel: 'Save', validate: (value) => validateName(value, { exceptId: id }) });
    if (name === null) return;
    const result = await renamePlaylist(id, name);
    if (!result.ok) toast(result.error, { type: 'error' });
  };
  const remove = async () => {
    const confirmed = await confirmDialog({
      title: `Delete “${playlist.name}”?`,
      message: 'The songs stay in your library. Only this playlist is removed.',
      confirmLabel: 'Delete playlist',
      danger: true,
    });
    if (!confirmed) return;
    const result = await deletePlaylist(id);
    if (result.ok) {
      toast('Playlist deleted.');
      navigate('/playlists', { replace: true });
    } else {
      toast(result.error, { type: 'error' });
    }
  };

  const head = el('header', { class: 'page-head' },
    el('a', { class: 'btn btn--quiet btn--sm playlist-detail__back', href: '#/playlists' }, icon('chevron-left'), 'Playlists'),
    el('h1', {}, playlist.name),
    el('p', { class: 'page-head__sub' }, plural(tracks.length, 'song')));
  const actions = el('div', { class: 'playlist-detail__actions' },
    el('button', {
      type: 'button',
      class: 'btn btn--primary',
      disabled: !tracks.length,
      on: { click: () => requestPlay({ trackIds: ids, index: 0, context: playlist.name }) },
    }, icon('play'), 'Play'),
    button({ label: 'Rename', icon: 'edit', onClick: rename }),
    button({ label: 'Delete', icon: 'trash', variant: 'ghost', onClick: remove }));

  const parts = [head, actions];
  if (tracks.length) {
    parts.push(el('ul', { class: 'track-list', role: 'list' }, tracks.map((track, index) => trackRow(track, {
      unavailable: manifest.isTrackUnavailable(track.id),
      onPlay: () => requestPlay({ trackIds: ids, index, context: playlist.name }),
      extraActions: [{ icon: 'close', label: `Remove ${track.title} from ${playlist.name}`, onClick: () => removeTrack(id, track.id) }],
    }))));
  } else if (!missing.length) {
    parts.push(emptyState({
      title: 'This playlist is empty',
      text: 'Add songs with the playlist button next to any song in your library.',
      actions: [el('a', { class: 'btn btn--soft', href: '#/library' }, 'Browse the library')],
    }));
  }
  if (missing.length) {
    parts.push(el('div', { class: 'card card--tint favorites__missing' },
      el('p', {}, `${plural(missing.length, 'song')} in this playlist ${missing.length === 1 ? 'is' : 'are'} no longer in your library.`),
      button({ label: 'Remove them', variant: 'soft', onClick: () => removeMissingTracks(id) })));
  }
  page.replaceChildren(...parts);
}

export async function render(container, params = {}) {
  await init();
  await manifest.loadManifest();
  const page = el('div', { class: 'playlists' });
  container.replaceChildren(page);
  let disposed = false;
  const draw = () => { if (!disposed) (params.id ? detailView(page, params.id) : listView(page)); };
  draw();
  playlistsEvents.addEventListener('change', draw);
  manifest.manifestEvents.addEventListener('change', draw);
  return () => {
    disposed = true;
    playlistsEvents.removeEventListener('change', draw);
    manifest.manifestEvents.removeEventListener('change', draw);
  };
}
