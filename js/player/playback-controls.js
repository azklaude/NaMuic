/**
 * PETAL — playback controls.
 *
 * Joins the audio engine and the queue to the interface:
 *   - answers play / queue requests from views (see ui.js)
 *   - advances to the next track when one ends, exactly once
 *   - skips tracks that cannot play and tells the person why
 *   - keeps every control on the page in step with what the audio element is
 *     really doing. Controls are found by data attributes, so any screen can
 *     add a player control without importing this module:
 *       data-action="play-pause | prev | next | shuffle | repeat | mute | open-now-playing"
 *       data-player-seek, data-player-volume                  <input type="range">
 *       data-player-title, -artist, -art, -time-current, -time-total, -progress
 */
import * as manifest from '../data/manifest-loader.js';
import { icon } from '../icons.js';
import { PLAY_REQUEST, QUEUE_ADD_REQUEST, announce, formatTime, toast, updateArtwork } from '../ui.js';
import { ERROR_CODES, STATUS, getAudioEngine } from './audio-engine.js';
import { Queue, REPEAT } from './queue.js';

const RESTART_THRESHOLD_SECONDS = 3;
const IDLE_TITLE = 'Nothing playing';
const IDLE_ARTIST = 'Choose a song to begin';

export const playerEvents = new EventTarget();

let engine = null;
let queue = null;
let context = '';
let started = false;
let advancing = false;
let seeking = false;
let skipBudget = 0;
let renderQueued = false;
let lastTrackId = null;
let observer = null;

const isAvailable = (id) => Boolean(manifest.getTrackById(id)) && !manifest.isTrackUnavailable(id);

/* ---------- State ---------- */

function hasNext() {
  if (!queue || queue.current() === null) return false;
  if (queue.repeat !== REPEAT.OFF) return queue.order.some(isAvailable);
  return queue.upNext().some(isAvailable);
}

function hasPrevious() {
  if (!queue || queue.current() === null) return false;
  return queue.pos > 0 || queue.repeat === REPEAT.ALL;
}

/** Everything the interface needs to know, in one object. */
export function getPlayerState() {
  const state = engine.state;
  const q = queue.snapshot();
  return {
    ...state,
    playing: engine.playing,
    shuffle: q.shuffle,
    repeat: q.repeat,
    queueIds: q.ids,
    queueIndex: q.index,
    hasNext: hasNext(),
    hasPrevious: hasPrevious(),
    context,
  };
}

function notify() {
  scheduleRender();
  playerEvents.dispatchEvent(new CustomEvent('change', { detail: getPlayerState() }));
}

/* ---------- Actions ---------- */

async function startCurrent() {
  const id = queue.current();
  const track = id === null ? null : manifest.getTrackById(id);
  if (!track) return { ok: false };
  return engine.load(track, { autoplay: true });
}

/** Play ids[index] and use ids as the queue. Unknown tracks are ignored. */
export async function playQueue(ids, index = 0, label = '') {
  const startId = ids[index];
  const known = ids.filter((id) => manifest.getTrackById(id));
  if (!known.length) return { ok: false };
  context = label;
  skipBudget = known.length;
  queue.setQueue(known, Math.max(0, known.indexOf(startId)));
  if (!isAvailable(queue.current())) {
    const id = queue.next();
    if (id === null) return { ok: false };
  }
  return startCurrent();
}

export function playTrack(id) {
  return playQueue([id], 0, '');
}

export async function togglePlay() {
  if (engine.state.track === null) return { ok: false };
  skipBudget = queue.length;
  return engine.toggle();
}

export async function next() {
  const id = queue.next();
  if (id === null) return { ok: false };
  skipBudget = queue.length;
  return startCurrent();
}

/** Restarts the track if it has been playing for a few seconds, otherwise goes back one. */
export async function previous() {
  if (engine.state.track === null) return { ok: false };
  if (engine.currentTime > RESTART_THRESHOLD_SECONDS) {
    engine.seek(0);
    return { ok: true };
  }
  const id = queue.previous();
  if (id === null) {
    engine.seek(0);
    return { ok: true };
  }
  skipBudget = queue.length;
  return startCurrent();
}

export const seekTo = (seconds) => engine.seek(seconds);
export const seekBy = (delta) => engine.seek(engine.currentTime + delta);

export function setVolume(value) {
  engine.setVolume(value);
  if (value > 0 && engine.state.muted) engine.setMuted(false);
}

export const setMuted = (muted) => engine.setMuted(muted);
export const toggleMute = () => engine.setMuted(!engine.state.muted);
export const setShuffle = (on) => queue.setShuffle(on);
export const toggleShuffle = () => queue.setShuffle(!queue.shuffle);
export const setRepeat = (mode) => queue.setRepeat(mode);
export const cycleRepeat = () => queue.cycleRepeat();

/* Queue editing (used by the Now Playing queue list) */
export function addToQueue(id, options) {
  if (!manifest.getTrackById(id)) return false;
  return queue.add(id, options);
}
export const removeFromQueue = (id) => queue.remove(id);
export const moveInQueue = (from, to) => queue.move(from, to);
export function jumpToQueueItem(id) {
  if (queue.jumpTo(id) === null) return Promise.resolve({ ok: false });
  skipBudget = queue.length;
  return startCurrent();
}
export const clearQueue = () => { queue.clear(); engine.unload(); };

/* ---------- Engine events ---------- */

async function onEnded() {
  if (advancing) return; // never advance twice for one ending
  advancing = true;
  try {
    const before = queue.current();
    const id = queue.next({ auto: true });
    if (id === null) return;
    if (id === before) {
      engine.seek(0);
      await engine.play();
    } else {
      await startCurrent();
    }
  } finally {
    advancing = false;
  }
}

function onError(event) {
  const error = event.detail;
  const track = error.track;
  if (error.code === ERROR_CODES.AUTOPLAY_BLOCKED) {
    toast('Your browser blocked automatic playback. Press play to start.');
    return;
  }
  if (error.code === ERROR_CODES.NO_TRACK) return;
  const name = track ? `“${track.title}”` : 'This song';
  if (error.code === ERROR_CODES.NETWORK_ERROR) {
    toast(`${name} could not be reached. Check your connection.`, { type: 'error', action: { label: 'Retry', onClick: () => startCurrent() } });
    return;
  }
  // The file itself is the problem: remember that, say so, and move on.
  if (track) manifest.markTrackUnavailable(track.id, error.message);
  toast(`${name} can’t be played. ${error.message}`, { type: 'error' });
  if (skipBudget > 0) {
    skipBudget -= 1;
    if (queue.next() !== null) startCurrent();
  }
}

/* ---------- Interface binding ---------- */

function setIcon(button, name) {
  if (button.dataset.iconName === name) return;
  const current = button.querySelector('svg');
  if (!current) return;
  current.replaceWith(icon(name));
  button.dataset.iconName = name;
}

function label(button, text) {
  if (button.getAttribute('aria-label') === text) return;
  button.setAttribute('aria-label', text);
  button.setAttribute('title', text);
}

/** Set the text of every match, only where it differs. */
function setText(selector, text) {
  document.querySelectorAll(selector).forEach((node) => {
    if (node.textContent !== text) node.textContent = text;
  });
}

function renderControls(state) {
  const idle = state.track === null;
  document.querySelectorAll('[data-action]').forEach((button) => {
    switch (button.dataset.action) {
      case 'play-pause':
        setIcon(button, state.playing ? 'pause' : 'play');
        label(button, state.playing ? 'Pause' : 'Play');
        button.disabled = idle;
        break;
      case 'prev':
        button.disabled = idle;
        break;
      case 'next':
        button.disabled = !state.hasNext;
        break;
      case 'shuffle':
        button.setAttribute('aria-pressed', String(state.shuffle));
        label(button, state.shuffle ? 'Shuffle on' : 'Shuffle off');
        button.disabled = state.queueIds.length < 2;
        break;
      case 'repeat':
        setIcon(button, state.repeat === REPEAT.ONE ? 'repeat-one' : 'repeat');
        button.setAttribute('aria-pressed', String(state.repeat !== REPEAT.OFF));
        label(button, `Repeat ${state.repeat}`);
        break;
      case 'mute':
        setIcon(button, state.muted || state.volume === 0 ? 'mute' : 'volume');
        button.setAttribute('aria-pressed', String(state.muted));
        label(button, state.muted ? 'Unmute' : 'Mute');
        break;
      case 'open-now-playing':
        button.disabled = idle;
        break;
      default:
    }
  });
  document.querySelectorAll('[data-player-volume]').forEach((input) => {
    input.value = String(Math.round(state.volume * 100));
    input.style.setProperty('--progress', String(state.muted ? 0 : state.volume));
    input.setAttribute('aria-valuetext', state.muted ? 'Muted' : `${Math.round(state.volume * 100)} percent`);
  });
}

function renderTrack(state) {
  const { track } = state;
  const title = track ? track.title : IDLE_TITLE;
  const artist = state.error && state.status === STATUS.ERROR ? state.error.message : (track ? track.artist : IDLE_ARTIST);
  setText('[data-player-title]', title);
  setText('[data-player-artist]', artist);
  const artKey = track ? track.id : 'none';
  document.querySelectorAll('[data-player-art]').forEach((box) => {
    if (box.dataset.artFor === artKey) return;
    box.dataset.artFor = artKey;
    updateArtwork(box, track);
  });
  if (track && track.id !== lastTrackId) announce(`Now playing ${track.title} by ${track.artist}`);
  lastTrackId = track ? track.id : null;
}

function renderTime(state) {
  const duration = state.duration || 0;
  const ratio = duration > 0 ? Math.min(1, state.currentTime / duration) : 0;
  document.querySelectorAll('[data-player-progress]').forEach((node) => node.style.setProperty('--progress', String(ratio)));
  document.querySelectorAll('[data-player-seek]').forEach((input) => {
    const known = duration > 0;
    input.disabled = !known || state.track === null;
    input.max = String(known ? duration : 0);
    if (!seeking) {
      input.value = String(known ? state.currentTime : 0);
      input.style.setProperty('--progress', String(ratio));
    }
    input.setAttribute('aria-valuetext', `${formatTime(Number(input.value))} of ${formatTime(duration)}`);
  });
  if (!seeking) {
    setText('[data-player-time-current]', formatTime(state.currentTime));
  }
  setText('[data-player-time-total]', formatTime(duration));
}

function markCurrentRows(state) {
  const currentId = state.track?.id;
  document.querySelectorAll('.track-row[data-track-id]').forEach((row) => {
    const main = row.querySelector('.track-row__main');
    if (row.dataset.trackId === currentId) {
      row.dataset.current = 'true';
      main?.setAttribute('aria-current', 'true');
    } else {
      delete row.dataset.current;
      main?.removeAttribute('aria-current');
    }
  });
}

function renderAll() {
  renderQueued = false;
  const state = getPlayerState();
  renderControls(state);
  renderTrack(state);
  renderTime(state);
  markCurrentRows(state);
  document.documentElement.dataset.playerStatus = state.status;
  observer?.takeRecords(); // our own changes are not news
}

function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(renderAll);
}

function onClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  switch (button.dataset.action) {
    case 'play-pause': togglePlay(); break;
    case 'prev': previous(); break;
    case 'next': next(); break;
    case 'shuffle': toggleShuffle(); break;
    case 'repeat': cycleRepeat(); break;
    case 'mute': toggleMute(); break;
    case 'open-now-playing': document.dispatchEvent(new CustomEvent('petal:open-now-playing')); break;
    default:
  }
}

/**
 * Keyboard shortcuts for the player, active whenever a song is loaded:
 *   Space  play or pause        Left / Right  back or forward 5 seconds
 *   Shift+Left / Shift+Right  previous or next song        M  mute
 * They stand aside when the person is typing, using a slider or radio
 * choice, has a dialog open, or presses Space on a button or link (which
 * has its own meaning there).
 */
const SHORTCUT_SEEK_SECONDS = 5;

function onKeydown(event) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target;
  if (target.closest?.('input, textarea, select, [contenteditable="true"], dialog.modal')) return;
  if (!engine || engine.state.track === null) return;
  const onControl = Boolean(target.closest?.('button, a[href], summary, [role="button"]'));
  switch (event.key) {
    case ' ':
      if (onControl) return;
      togglePlay();
      break;
    case 'ArrowRight':
      if (event.shiftKey) next(); else seekBy(SHORTCUT_SEEK_SECONDS);
      break;
    case 'ArrowLeft':
      if (event.shiftKey) previous(); else seekBy(-SHORTCUT_SEEK_SECONDS);
      break;
    case 'm':
    case 'M':
      toggleMute();
      break;
    default:
      return;
  }
  event.preventDefault();
}

function onInput(event) {
  const target = event.target;
  if (target.matches?.('[data-player-seek]')) {
    seeking = true;
    document.querySelectorAll('[data-player-time-current]').forEach((node) => { node.textContent = formatTime(Number(target.value)); });
  } else if (target.matches?.('[data-player-volume]')) {
    setVolume(Number(target.value) / 100);
  }
}

function onChange(event) {
  if (!event.target.matches?.('[data-player-seek]')) return;
  seeking = false;
  seekTo(Number(event.target.value));
}

/* ---------- Start-up ---------- */

export function init() {
  if (started) return;
  started = true;
  engine = getAudioEngine();
  queue = new Queue({ isAvailable });

  for (const type of ['statechange', 'metadata', 'volumechange']) engine.addEventListener(type, notify);
  engine.addEventListener('timeupdate', () => { scheduleRender(); });
  engine.addEventListener('ended', onEnded);
  engine.addEventListener('error', onError);
  queue.addEventListener('change', notify);
  manifest.manifestEvents.addEventListener('change', notify);

  document.addEventListener(PLAY_REQUEST, (event) => {
    const { trackIds, index, context: label } = event.detail;
    playQueue(trackIds, index, label);
  });
  document.addEventListener(QUEUE_ADD_REQUEST, (event) => {
    const added = addToQueue(event.detail.trackId);
    toast(added ? 'Added to the queue.' : 'That song is already in the queue.');
  });
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  document.addEventListener('pointerup', () => { if (seeking) { seeking = false; scheduleRender(); } });

  // Controls and rows added to the page later (a screen opening, the full player) get brought up to date.
  observer = new MutationObserver(scheduleRender);
  observer.observe(document.body, { childList: true, subtree: true });

  renderAll();
}
