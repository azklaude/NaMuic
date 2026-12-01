/**
 * PETAL — music manifest loader.
 *
 * music/manifest.json is the only place track metadata lives:
 *   { "version": 1, "tracks": [ { id, title, artist, album?, duration?, src, artwork?, lyrics? } ] }
 *
 * validateManifest() is pure and never throws. It returns
 *   { ok, tracks, errors, warnings }
 *   errors   - the manifest as a whole is unusable (fetch, JSON, structure, version)
 *   warnings - one track was skipped (bad field, bad path, external source, duplicate id)
 * Each issue is { code, message, path }. ok means "no errors"; skipped tracks
 * do not stop the rest of the library from loading.
 */
import { CONFIG, resolvePath } from '../config.js';

export const SUPPORTED_VERSION = 1;
export const MAX_TRACKS = 5000;

const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'webm'];
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'svg'];
const LYRICS_EXTENSIONS = ['txt', 'lrc'];
const ASSET_FOLDER = 'music/';
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,99}$/;

export const manifestEvents = new EventTarget();

/* ---------- Validation ---------- */

const issue = (code, message, path) => ({ code, message, path });

/** Returns { value } with the normalized relative path, or { error } as an issue. */
function checkAssetPath(raw, allowedExtensions, label, where) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { error: issue('INVALID_PATH', `${label} must be a non-empty string.`, where) };
  }
  let path = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) {
    return { error: issue('EXTERNAL_SOURCE', `${label} "${path}" points outside the app. Only files inside the music folder are allowed.`, where) };
  }
  if (path.startsWith('./')) path = path.slice(2);
  // eslint-disable-next-line no-control-regex
  if (/[\\?#\u0000-\u001f]/.test(path) || path.startsWith('/') || path.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    return { error: issue('INVALID_PATH', `${label} "${path}" must be a plain relative path inside the music folder.`, where) };
  }
  if (!path.startsWith(ASSET_FOLDER)) {
    return { error: issue('INVALID_PATH', `${label} "${path}" must start with "${ASSET_FOLDER}".`, where) };
  }
  const extension = path.includes('.') ? path.split('.').pop().toLowerCase() : '';
  if (!allowedExtensions.includes(extension)) {
    return { error: issue('INVALID_EXTENSION', `${label} "${path}" must end in one of: ${allowedExtensions.join(', ')}.`, where) };
  }
  return { value: path, extension };
}

/** Encode each path segment so names with spaces or accents work in URLs. */
export function assetUrl(relativePath) {
  return resolvePath(relativePath.split('/').map(encodeURIComponent).join('/'));
}

const text = (value, max = 200) => (typeof value === 'string' && value.trim() !== '' && value.trim().length <= max ? value.trim() : null);

function normalizeTrack(raw, where) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: issue('INVALID_TRACK', 'Each track must be an object.', where) };
  }
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) {
    return { error: issue('INVALID_TRACK', 'Track id must be 1 to 100 characters: letters, digits, dot, dash, underscore or tilde.', `${where}.id`) };
  }
  const title = text(raw.title);
  if (!title) return { error: issue('INVALID_TRACK', `Track "${raw.id}" needs a title (up to 200 characters).`, `${where}.title`) };
  const artist = text(raw.artist);
  if (!artist) return { error: issue('INVALID_TRACK', `Track "${raw.id}" needs an artist (up to 200 characters).`, `${where}.artist`) };
  if (raw.album !== undefined && raw.album !== null && !text(raw.album)) {
    return { error: issue('INVALID_TRACK', `Track "${raw.id}" has an invalid album.`, `${where}.album`) };
  }
  if (raw.duration !== undefined && raw.duration !== null
    && !(typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration > 0 && raw.duration <= 86400)) {
    return { error: issue('INVALID_TRACK', `Track "${raw.id}" has an invalid duration (seconds, greater than 0).`, `${where}.duration`) };
  }

  const audio = checkAssetPath(raw.src, AUDIO_EXTENSIONS, 'Audio file', `${where}.src`);
  if (audio.error) return audio;
  const track = {
    id: raw.id,
    title,
    artist,
    album: raw.album ? text(raw.album) : '',
    duration: raw.duration ?? undefined,
    src: audio.value,
    url: assetUrl(audio.value),
    extension: audio.extension,
  };
  if (raw.artwork !== undefined && raw.artwork !== null) {
    const art = checkAssetPath(raw.artwork, IMAGE_EXTENSIONS, 'Artwork', `${where}.artwork`);
    if (art.error) return art;
    track.artwork = art.value;
    track.artworkUrl = assetUrl(art.value);
  }
  if (raw.lyrics !== undefined && raw.lyrics !== null) {
    const lyrics = checkAssetPath(raw.lyrics, LYRICS_EXTENSIONS, 'Lyrics file', `${where}.lyrics`);
    if (lyrics.error) return lyrics;
    track.lyrics = lyrics.value;
    track.lyricsUrl = assetUrl(lyrics.value);
  }
  return { value: track };
}

/** Check a parsed manifest. Never throws. */
export function validateManifest(data) {
  const errors = [];
  const warnings = [];
  const tracks = [];

  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    errors.push(issue('INVALID_SCHEMA', 'The manifest must be a JSON object with "version" and "tracks".', '$'));
    return { ok: false, tracks, errors, warnings };
  }
  if (data.version !== SUPPORTED_VERSION) {
    errors.push(issue('UNSUPPORTED_VERSION', `Manifest version must be ${SUPPORTED_VERSION}.`, '$.version'));
  }
  if (!Array.isArray(data.tracks)) {
    errors.push(issue('INVALID_SCHEMA', '"tracks" must be an array.', '$.tracks'));
  }
  if (errors.length) return { ok: false, tracks, errors, warnings };

  const seen = new Set();
  data.tracks.slice(0, MAX_TRACKS).forEach((raw, index) => {
    const where = `$.tracks[${index}]`;
    const result = normalizeTrack(raw, where);
    if (result.error) {
      warnings.push(result.error);
    } else if (seen.has(result.value.id)) {
      warnings.push(issue('DUPLICATE_ID', `Track id "${result.value.id}" is used more than once. Only the first one is kept.`, `${where}.id`));
    } else {
      seen.add(result.value.id);
      tracks.push(result.value);
    }
  });
  if (data.tracks.length > MAX_TRACKS) {
    warnings.push(issue('TOO_MANY_TRACKS', `Only the first ${MAX_TRACKS} tracks are loaded.`, '$.tracks'));
  }
  return { ok: true, tracks, errors, warnings };
}

/* ---------- Loading and shared state ---------- */

let state = { status: 'idle', ok: false, tracks: [], errors: [], warnings: [] };
let byId = new Map();
let pending = null;
const unavailable = new Map();

function publish(next) {
  state = next;
  byId = new Map(next.tracks.map((track) => [track.id, track]));
  manifestEvents.dispatchEvent(new Event('change'));
}

async function fetchAndValidate() {
  const url = resolvePath(CONFIG.manifestPath);
  let response;
  try {
    response = await fetch(url, { cache: 'no-cache' });
  } catch {
    return { ok: false, tracks: [], warnings: [], errors: [issue('FETCH_FAILED', 'The music manifest could not be loaded. Check your connection and try again.', url)] };
  }
  if (!response.ok) {
    const message = response.status === 404
      ? 'The music manifest (music/manifest.json) was not found.'
      : `The music manifest could not be loaded (HTTP ${response.status}).`;
    return { ok: false, tracks: [], warnings: [], errors: [issue('HTTP_ERROR', message, url)] };
  }
  let data;
  try {
    data = JSON.parse(await response.text());
  } catch (error) {
    return { ok: false, tracks: [], warnings: [], errors: [issue('MALFORMED_JSON', `music/manifest.json is not valid JSON: ${error.message}`, url)] };
  }
  return validateManifest(data);
}

/** Load (once) and validate the manifest. Pass { force: true } to reload. Never rejects. */
export function loadManifest({ force = false } = {}) {
  if (pending && !force) return pending;
  state = { ...state, status: 'loading' };
  const run = fetchAndValidate().then((result) => {
    publish({ status: result.ok ? 'ready' : 'error', ...result });
    return state;
  }).catch((error) => {
    publish({ status: 'error', ok: false, tracks: [], warnings: [], errors: [issue('UNEXPECTED', error?.message ?? 'Unexpected error.', '$')] });
    return state;
  });
  pending = run;
  return run;
}

export function init() {
  return loadManifest();
}

export const getManifestState = () => state;
export const getTracks = () => state.tracks;
export const getTrackById = (id) => byId.get(id);

/** Files a track needs to work fully offline. */
export function getTrackAssets(track) {
  return [
    { kind: 'audio', url: track.url },
    track.artworkUrl ? { kind: 'artwork', url: track.artworkUrl } : null,
    track.lyricsUrl ? { kind: 'lyrics', url: track.lyricsUrl } : null,
  ].filter(Boolean);
}

/* ---------- Tracks whose audio file could not be played ---------- */

export function markTrackUnavailable(id, reason = 'The audio file could not be loaded.') {
  if (!byId.has(id) || unavailable.has(id)) return;
  unavailable.set(id, reason);
  manifestEvents.dispatchEvent(new Event('change'));
}

export function clearTrackUnavailable(id) {
  if (unavailable.delete(id)) manifestEvents.dispatchEvent(new Event('change'));
}

export const isTrackUnavailable = (id) => unavailable.has(id);
export const getUnavailableReason = (id) => unavailable.get(id);
