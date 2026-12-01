/**
 * PETAL — Now Playing.
 * The full-screen player (a native modal <dialog>), opened from the
 * mini-player. It owns no playback logic: its buttons and sliders carry the
 * data attributes that playback-controls.js keeps in step with the audio.
 * This module builds the screen, the queue list and the per-track actions.
 */
import * as manifest from '../data/manifest-loader.js';
import { el, uid } from '../dom.js';
import { icon, petalMark } from '../icons.js';
import { createLyricsPanel } from './lyrics.js';
import { jumpToQueueItem, moveInQueue, playerEvents, getPlayerState, removeFromQueue } from '../player/playback-controls.js';
import { ACTIONS_CHANGED, announce, artwork, createActionButton, getTrackActions, iconButton } from '../ui.js';

let dialog = null;
let queuePanel = null;
let queueList = null;
let queueToggle = null;
let lyricsToggle = null;
let lyricsSection = null;
let lyricsPanel = null;
let contextText = null;
let actionHost = null;
let queueSignature = '';
let actionsTrackId = null;
let focusAfterRender = null;
const MAX_QUEUE_ROWS = 100; // a queue can hold thousands of songs; the panel shows the next 100

function transportButton(action, name, text, className = 'btn btn--icon btn--quiet') {
  return el('button', { type: 'button', class: className, 'data-action': action, 'aria-label': text, title: text }, icon(name));
}

function build() {
  const titleId = uid('np-title');
  const queueId = uid('np-queue');

  contextText = el('p', { class: 'np__context' });
  const lyricsId = uid('np-lyrics');
  queueToggle = el('button', {
    type: 'button',
    class: 'btn btn--quiet np__toggle np__queue-toggle',
    'aria-expanded': 'false',
    'aria-controls': queueId,
    'aria-label': 'Queue',
    title: 'Queue',
  }, icon('queue'));
  lyricsToggle = el('button', {
    type: 'button',
    class: 'btn btn--quiet np__toggle np__lyrics-toggle',
    'aria-expanded': 'false',
    'aria-controls': lyricsId,
    'aria-label': 'Lyrics',
    title: 'Lyrics',
  }, icon('lyrics'));
  lyricsPanel = createLyricsPanel();
  lyricsSection = el('section', { class: 'np__lyrics', id: lyricsId, 'aria-label': 'Lyrics', hidden: true },
    el('div', { class: 'np__queue-head' },
      el('h2', { class: 'np__queue-title' }, 'Lyrics'),
      iconButton({ icon: 'close', label: 'Close lyrics', variant: 'quiet', onClick: () => setPanel(null) })),
    lyricsPanel.element,
    el('div', { class: 'np__lyrics-bar' },
      el('input', { class: 'slider', type: 'range', min: '0', max: '0', step: '1', value: '0', 'aria-label': 'Seek', 'data-player-seek': true, disabled: true }),
      el('div', { class: 'np__lyrics-controls' },
        transportButton('prev', 'prev', 'Previous song'),
        transportButton('play-pause', 'play', 'Play', 'btn btn--icon btn--primary'),
        transportButton('next', 'next', 'Next song'))));
  actionHost = el('div', { class: 'np__actions' });

  queueList = el('ol', { class: 'queue-list', role: 'list' });
  queuePanel = el('section', { class: 'np__queue', id: queueId, 'aria-label': 'Queue', hidden: true },
    el('div', { class: 'np__queue-head' },
      el('h2', { class: 'np__queue-title' }, 'Queue'),
      iconButton({ icon: 'close', label: 'Close queue', variant: 'quiet', onClick: () => setPanel(null) })),
    queueList);

  const seek = el('input', {
    class: 'slider', type: 'range', min: '0', max: '0', step: '1', value: '0',
    'aria-label': 'Seek', 'data-player-seek': true, disabled: true,
  });
  const volume = el('input', {
    class: 'slider np__volume-slider', type: 'range', min: '0', max: '100', step: '1', value: '100',
    'aria-label': 'Volume', 'data-player-volume': true,
  });

  dialog = el('dialog', { class: 'now-playing', 'aria-labelledby': titleId },
    el('h1', { class: 'visually-hidden', id: titleId }, 'Now playing'),
    el('div', { class: 'np' },
      el('header', { class: 'np__bar' },
        iconButton({ icon: 'chevron-down', label: 'Close player', variant: 'quiet', onClick: close }),
        contextText,
        el('div', { class: 'np__bar-actions' }, lyricsToggle, queueToggle)),
      el('div', { class: 'np__stage' },
        el('div', { class: 'np__art' }, el('div', { class: 'artwork artwork--lg artwork--fallback', 'data-player-art': true }, petalMark())),
        el('div', { class: 'np__main' },
          el('div', { class: 'np__info' },
            el('div', { class: 'np__text' },
              el('p', { class: 'np__title', 'data-player-title': true }, 'Nothing playing'),
              el('p', { class: 'np__artist', 'data-player-artist': true }, 'Choose a song to begin')),
            actionHost),
          el('div', { class: 'np__progress' },
            seek,
            el('div', { class: 'np__times', 'aria-hidden': 'true' },
              el('span', { 'data-player-time-current': true }, '0:00'),
              el('span', { 'data-player-time-total': true }, '0:00'))),
          el('div', { class: 'np__controls', role: 'group', 'aria-label': 'Playback controls' },
            transportButton('shuffle', 'shuffle', 'Shuffle off'),
            transportButton('prev', 'prev', 'Previous song', 'btn btn--icon btn--quiet np__skip'),
            transportButton('play-pause', 'play', 'Play', 'btn btn--icon btn--primary np__play'),
            transportButton('next', 'next', 'Next song', 'btn btn--icon btn--quiet np__skip'),
            transportButton('repeat', 'repeat', 'Repeat off')),
          el('div', { class: 'np__volume' },
            transportButton('mute', 'volume', 'Mute'),
            volume))),
      queuePanel,
      lyricsSection));

  queueToggle.addEventListener('click', () => setPanel(queuePanel.hidden ? 'queue' : null));
  lyricsToggle.addEventListener('click', () => setPanel(lyricsSection.hidden ? 'lyrics' : null));
  dialog.addEventListener('close', () => setPanel(null, { restoreFocus: false }));
  // Escape closes the queue first, then the player.
  dialog.addEventListener('cancel', (event) => {
    if (!queuePanel.hidden || !lyricsSection.hidden) {
      event.preventDefault();
      setPanel(null);
    }
  });
  document.body.append(dialog);
}

/* ---------- Open and close ---------- */

export function open() {
  if (!dialog || dialog.open || getPlayerState().track === null) return;
  dialog.showModal();
  syncAll();
}

export function close() {
  if (dialog?.open) dialog.close();
}

/** Only one side panel is open at a time: 'queue', 'lyrics' or null. */
function setPanel(name, { restoreFocus = true } = {}) {
  const was = !queuePanel.hidden ? queueToggle : (!lyricsSection.hidden ? lyricsToggle : null);
  queuePanel.hidden = name !== 'queue';
  lyricsSection.hidden = name !== 'lyrics';
  queueToggle.setAttribute('aria-expanded', String(name === 'queue'));
  lyricsToggle.setAttribute('aria-expanded', String(name === 'lyrics'));
  lyricsPanel.setActive(name === 'lyrics');
  if (name === 'queue') {
    renderQueue(getPlayerState());
    queuePanel.querySelector('button')?.focus();
  } else if (name === 'lyrics') {
    lyricsPanel.setTrack(getPlayerState().track);
    lyricsSection.querySelector('button')?.focus();
  } else if (restoreFocus && was) {
    was.focus();
  }
}

/* ---------- Queue list ---------- */

function queueItem(track, globalIndex, currentIndex) {
  const isCurrent = globalIndex === currentIndex;
  const unavailable = manifest.isTrackUnavailable(track.id);
  const item = el('li', { class: `queue-item${isCurrent ? ' queue-item--current' : ''}`, dataset: { trackId: track.id } });
  const main = el('button', {
    type: 'button',
    class: 'queue-item__main',
    'aria-label': isCurrent ? `${track.title} by ${track.artist}, playing now` : `Play ${track.title} by ${track.artist}`,
    disabled: isCurrent || unavailable,
    on: { click: () => jumpToQueueItem(track.id) },
  },
  artwork(track, { size: 'sm' }),
  el('span', { class: 'queue-item__text' },
    el('span', { class: 'queue-item__title' }, track.title),
    el('span', { class: 'queue-item__artist' }, track.artist)),
  isCurrent ? el('span', { class: 'badge' }, 'Playing') : null,
  unavailable ? el('span', { class: 'badge badge--danger' }, 'File missing') : null);
  item.append(main);

  if (!isCurrent) {
    const first = globalIndex === currentIndex + 1;
    item.append(el('div', { class: 'queue-item__actions' },
      iconButton({ icon: 'chevron-down', label: `Move ${track.title} up`, variant: 'quiet', className: 'queue-item__up', onClick: () => { focusAfterRender = [track.id, '.queue-item__up']; moveInQueue(globalIndex, globalIndex - 1); announce(`${track.title} moved up to position ${globalIndex - currentIndex} in up next.`); } }),
      iconButton({ icon: 'chevron-down', label: `Move ${track.title} down`, variant: 'quiet', className: 'queue-item__down', onClick: () => { focusAfterRender = [track.id, '.queue-item__down']; moveInQueue(globalIndex, globalIndex + 1); announce(`${track.title} moved down to position ${globalIndex - currentIndex + 2} in up next.`); } }),
      iconButton({ icon: 'close', label: `Remove ${track.title} from the queue`, variant: 'quiet', className: 'queue-item__remove', onClick: () => { removeFromQueue(track.id); announce(`${track.title} removed from the queue.`); } })));
    if (first) item.querySelector('.queue-item__up').disabled = true;
  }
  return item;
}

function renderQueue(state) {
  const { queueIds, queueIndex } = state;
  const visible = queueIndex < 0 ? [] : queueIds.slice(queueIndex);
  const signature = `${queueIndex}|${queueIds.length}|${visible.slice(0, MAX_QUEUE_ROWS + 1).join(',')}|${visible.slice(0, MAX_QUEUE_ROWS + 1).map((id) => manifest.isTrackUnavailable(id)).join('')}`;
  if (signature === queueSignature && !focusAfterRender) return;
  queueSignature = signature;

  const shown = visible.slice(0, MAX_QUEUE_ROWS + 1);
  const hidden = visible.length - shown.length;
  const items = shown
    .map((id, offset) => ({ track: manifest.getTrackById(id), globalIndex: queueIndex + offset }))
    .filter((entry) => entry.track)
    .map(({ track, globalIndex }) => queueItem(track, globalIndex, queueIndex));
  const rows = [...items];
  if (items.length <= 1) {
    rows.push(el('li', { class: 'queue-empty' }, 'Nothing up next. Play a list from the Library or a playlist to fill the queue.'));
  }
  if (hidden > 0) {
    rows.push(el('li', { class: 'queue-empty' }, `…and ${hidden.toLocaleString()} more ${hidden === 1 ? 'song' : 'songs'} after these.`));
  }
  const last = items.at(-1)?.querySelector('.queue-item__down');
  if (last && hidden === 0) last.disabled = true;
  queueList.replaceChildren(...rows);

  if (focusAfterRender) {
    const [id, selector] = focusAfterRender;
    focusAfterRender = null;
    const target = queueList.querySelector(`[data-track-id="${CSS.escape(id)}"] ${selector}`);
    (target && !target.disabled ? target : queueList.querySelector(`[data-track-id="${CSS.escape(id)}"] .queue-item__remove`))?.focus();
  }
}

/* ---------- Per-track actions (favorite, add to playlist...) ---------- */

function renderActions(state) {
  const track = state.track;
  const trackId = track?.id ?? null;
  const known = getTrackActions().length;
  if (trackId === actionsTrackId && actionHost.children.length === known) return;
  actionsTrackId = trackId;
  actionHost.replaceChildren(...(track ? getTrackActions().map((action) => createActionButton(action, track)) : []));
}

function refreshActions() {
  actionHost?.querySelectorAll('button').forEach((button) => button.refresh?.());
}

/* ---------- Keeping the screen in step ---------- */

function syncAll() {
  const state = getPlayerState();
  contextText.textContent = state.context ? `Playing from ${state.context}` : '';
  renderActions(state);
  renderQueue(state);
  queueToggle.disabled = state.track === null;
  lyricsToggle.disabled = state.track === null;
  if (!lyricsSection.hidden) lyricsPanel.setTrack(state.track);
}

function onChange(event) {
  const state = event.detail;
  if (state.track === null) {
    close();
    return;
  }
  if (dialog.open) syncAll();
}

export function init() {
  if (dialog) return;
  build();
  document.addEventListener('petal:open-now-playing', open);
  document.addEventListener(ACTIONS_CHANGED, refreshActions);
  playerEvents.addEventListener('change', onChange);
}
