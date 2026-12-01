/**
 * PETAL — operating-system media controls (lock screen, notification shade,
 * keyboard media keys, Bluetooth headsets).
 *
 * Everything goes through the shared audio engine and playback controls, so
 * pressing a media key does exactly what pressing the on-screen button does.
 * Browsers without the Media Session API are simply skipped.
 */
import { CONFIG, resolvePath } from '../config.js';
import { getAudioEngine } from '../player/audio-engine.js';
import { getPlayerState, next, playerEvents, previous, seekTo } from '../player/playback-controls.js';

const DEFAULT_SEEK_SECONDS = 10;
const POSITION_THROTTLE_MS = 1000;
const FALLBACK_ARTWORK = { path: 'assets/icons/icon-512.png', sizes: '512x512', type: 'image/png' };
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', svg: 'image/svg+xml' };

let engine = null;
let session = null;
let lastTrackId = null;
let lastPositionAt = 0;
let handlerState = {};

export const isSupported = () => typeof navigator !== 'undefined' && 'mediaSession' in navigator && Boolean(navigator.mediaSession) && typeof MediaMetadata === 'function';

const absolute = (path) => new URL(path, window.location.origin).href;

function artworkFor(track) {
  if (track?.artworkUrl) {
    const extension = track.artworkUrl.split('?')[0].split('.').pop().toLowerCase();
    return [{ src: absolute(track.artworkUrl), type: IMAGE_TYPES[extension] ?? '' }];
  }
  return [{ src: absolute(resolvePath(FALLBACK_ARTWORK.path)), sizes: FALLBACK_ARTWORK.sizes, type: FALLBACK_ARTWORK.type }];
}

function updateMetadata(track) {
  if (!track) {
    session.metadata = null;
    return;
  }
  session.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album || CONFIG.appName,
    artwork: artworkFor(track),
  });
}

function updatePlaybackState(state) {
  let value = 'none';
  if (state.track) value = state.playing ? 'playing' : 'paused';
  if (session.playbackState !== value) session.playbackState = value;
}

/** Position state is optional and picky: invalid values throw, so only pass sane ones. */
function updatePosition(state) {
  try {
    const { duration, currentTime } = state;
    if (!state.track || !Number.isFinite(duration) || duration <= 0) {
      session.setPositionState();
      return;
    }
    session.setPositionState({
      duration,
      playbackRate: engine.audio.playbackRate || 1,
      position: Math.min(Math.max(0, currentTime), duration),
    });
  } catch {
    /* some browsers reject position state; the controls still work without it */
  }
}

/** Register or clear one action. Browsers throw for actions they do not know. */
function setHandler(action, handler) {
  const key = `${action}:${handler ? 'on' : 'off'}`;
  if (handlerState[action] === key) return;
  try {
    session.setActionHandler(action, handler);
    handlerState[action] = key;
  } catch {
    handlerState[action] = key; // unsupported here; do not keep retrying
  }
}

function registerActions() {
  setHandler('play', () => { engine.play(); });
  setHandler('pause', () => { engine.pause(); });
  setHandler('stop', () => { engine.pause(); engine.seek(0); });
  setHandler('seekto', (details) => {
    if (Number.isFinite(details?.seekTime)) seekTo(details.seekTime);
  });
  setHandler('seekbackward', (details) => seekTo(engine.currentTime - (details?.seekOffset || DEFAULT_SEEK_SECONDS)));
  setHandler('seekforward', (details) => seekTo(engine.currentTime + (details?.seekOffset || DEFAULT_SEEK_SECONDS)));
}

/** Next and previous are offered only when they would do something, so the system UI can grey them out. */
function updateTrackActions(state) {
  setHandler('previoustrack', state.track ? () => { previous(); } : null);
  setHandler('nexttrack', state.hasNext ? () => { next(); } : null);
}

function sync() {
  const state = getPlayerState();
  if ((state.track?.id ?? null) !== lastTrackId) {
    lastTrackId = state.track?.id ?? null;
    updateMetadata(state.track);
  }
  updatePlaybackState(state);
  updateTrackActions(state);
  updatePosition(state);
}

export function init() {
  if (!isSupported() || session) return;
  session = navigator.mediaSession;
  engine = getAudioEngine();
  registerActions();
  playerEvents.addEventListener('change', sync);
  engine.addEventListener('timeupdate', () => {
    const now = Date.now();
    if (now - lastPositionAt < POSITION_THROTTLE_MS) return;
    lastPositionAt = now;
    updatePosition(getPlayerState());
  });
  engine.addEventListener('metadata', () => updatePosition(getPlayerState()));
  sync();
}
