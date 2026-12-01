/**
 * PETAL — shared UI building blocks.
 * Buttons, artwork, empty/loading/error states, toasts, dialogs, track rows,
 * and the small event contract views use to ask the player to do things.
 * All dynamic text goes through el(), so nothing is inserted as HTML.
 */
import { el, uid } from './dom.js';
import { icon, petalMark } from './icons.js';

/* ---------- Formatting ---------- */

/** 125 -> "2:05", 3725 -> "1:02:05". Invalid values read as "0:00". */
export function formatTime(seconds) {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/* ---------- Buttons ---------- */

/** Icon-only button. label is required: it becomes the accessible name. */
export function iconButton({ icon: iconName, label, onClick, variant = '', pressed, className = '', type = 'button' }) {
  const button = el('button', {
    type,
    class: ['btn', 'btn--icon', variant && `btn--${variant}`, className].filter(Boolean).join(' '),
    'aria-label': label,
    title: label,
  }, icon(iconName));
  if (pressed !== undefined) button.setAttribute('aria-pressed', String(Boolean(pressed)));
  if (onClick) button.addEventListener('click', onClick);
  return button;
}

/** Text button, optionally with a leading icon. */
export function button({ label, icon: iconName, onClick, variant = '', type = 'button', className = '' }) {
  const node = el('button', {
    type,
    class: ['btn', variant && `btn--${variant}`, className].filter(Boolean).join(' '),
  }, iconName ? icon(iconName) : null, label);
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

/* ---------- Artwork ---------- */

/** Show a track's artwork, or the petal fallback when it is missing or fails to load. */
export function updateArtwork(box, track) {
  const showFallback = () => {
    box.classList.add('artwork--fallback');
    box.replaceChildren(petalMark());
  };
  box.classList.remove('artwork--fallback');
  if (track?.artworkUrl) {
    // The image stays invisible until it has loaded, then fades in (see animations.css).
    const img = el('img', { alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('load', () => { img.dataset.loaded = 'true'; }, { once: true });
    img.addEventListener('error', showFallback, { once: true });
    img.src = track.artworkUrl;
    box.replaceChildren(img);
  } else {
    showFallback();
  }
  return box;
}

export function artwork(track, { size = 'md', className = '' } = {}) {
  return updateArtwork(el('div', { class: `artwork artwork--${size} ${className}`.trim() }), track);
}

/* ---------- Empty, loading and error states ---------- */

export function emptyState({ title, text, actions = [], iconName } = {}) {
  return el('div', { class: 'empty-state' },
    el('div', { class: 'empty-state__art' }, iconName ? icon(iconName, { className: 'icon icon--lg' }) : petalMark()),
    el('h2', { class: 'empty-state__title' }, title),
    text ? el('p', { class: 'empty-state__text' }, text) : null,
    actions.length ? el('div', { class: 'empty-state__actions' }, actions) : null);
}

export function loadingState(text = 'Loading') {
  return el('div', { class: 'loading-state', role: 'status' },
    el('span', { class: 'loader', 'aria-hidden': 'true' }),
    el('span', { class: 'loading-state__text' }, text));
}

export function errorState({ title = 'Something went wrong', text, onRetry, retryLabel = 'Try again' } = {}) {
  return el('div', { class: 'empty-state empty-state--error', role: 'alert' },
    el('div', { class: 'empty-state__art' }, icon('alert', { className: 'icon icon--lg' })),
    el('h2', { class: 'empty-state__title' }, title),
    text ? el('p', { class: 'empty-state__text' }, text) : null,
    onRetry ? el('div', { class: 'empty-state__actions' }, button({ label: retryLabel, icon: 'refresh', variant: 'soft', onClick: onRetry })) : null);
}

/* ---------- Screen reader announcements ---------- */

let announcer = null;

/** Say something to screen reader users without showing it. Use for changes that have no visible message. */
export function announce(message) {
  if (!announcer) {
    announcer = el('div', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite', id: 'sr-announcer' });
    document.body.append(announcer);
  }
  announcer.textContent = '';
  // A change of text is what gets announced, so set it on the next tick.
  setTimeout(() => { announcer.textContent = message; }, 50);
}

/* ---------- Toasts ---------- */

const MAX_TOASTS = 3;

function toastRegion() {
  let region = document.getElementById('toast-region');
  if (!region) {
    region = el('div', { id: 'toast-region', class: 'toast-region', 'aria-live': 'polite' });
    document.body.append(region);
  }
  return region;
}

/** Show a short message. type: "info" | "success" | "error". Returns a dismiss function. */
export function toast(message, { type = 'info', duration = 4500, action } = {}) {
  const region = toastRegion();
  const node = el('div', { class: `toast toast--${type}`, role: type === 'error' ? 'alert' : 'status' },
    type === 'success' ? icon('check') : type === 'error' ? icon('alert') : null,
    el('span', { class: 'toast__text' }, message));
  const dismiss = () => node.remove();
  if (action) {
    node.append(el('button', {
      type: 'button',
      class: 'toast__action',
      on: { click: () => { dismiss(); action.onClick(); } },
    }, action.label));
  }
  region.append(node);
  while (region.children.length > MAX_TOASTS) region.firstElementChild.remove();
  if (duration > 0) setTimeout(dismiss, duration);
  return dismiss;
}

/* ---------- Dialogs (native <dialog>: focus trap, Escape and inert background for free) ---------- */

function openDialog(content, { labelledBy, onClose }) {
  const dialog = el('dialog', { class: 'modal', 'aria-labelledby': labelledBy }, content);
  dialog.addEventListener('close', () => {
    onClose(dialog.returnValue);
    dialog.remove();
  });
  // The dialog has no padding of its own, so a click on it itself is a click on the backdrop.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close('cancel');
  });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

/** Ask a yes/no question. Resolves true only when the person confirms. */
export function confirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const titleId = uid('dialog-title');
    let dialog;
    const form = el('form', { method: 'dialog', class: 'modal__form' },
      el('h2', { class: 'modal__title', id: titleId }, title),
      message ? el('p', { class: 'modal__text' }, message) : null,
      el('div', { class: 'modal__actions' },
        button({ label: cancelLabel, onClick: () => dialog.close('cancel') }),
        el('button', { type: 'submit', value: 'confirm', class: `btn ${danger ? 'btn--danger' : 'btn--primary'}` }, confirmLabel)));
    dialog = openDialog(form, { labelledBy: titleId, onClose: (value) => resolve(value === 'confirm') });
  });
}

/**
 * Ask for one line of text. validate(value) returns an error message or "".
 * Resolves with the trimmed text, or null when cancelled.
 */
export function promptDialog({ title, label, value = '', placeholder = '', confirmLabel = 'Save', validate }) {
  return new Promise((resolve) => {
    const titleId = uid('dialog-title');
    const inputId = uid('field');
    const errorId = uid('field-error');
    const input = el('input', { class: 'input', id: inputId, type: 'text', value, placeholder, autocomplete: 'off', maxlength: '80', 'aria-describedby': errorId });
    const error = el('p', { class: 'field__error', id: errorId, hidden: true });
    let dialog;
    const form = el('form', { method: 'dialog', class: 'modal__form' },
      el('h2', { class: 'modal__title', id: titleId }, title),
      el('div', { class: 'field' },
        el('label', { class: 'field__label', for: inputId }, label),
        input,
        error),
      el('div', { class: 'modal__actions' },
        button({ label: 'Cancel', onClick: () => dialog.close('cancel') }),
        el('button', { type: 'submit', value: 'confirm', class: 'btn btn--primary' }, confirmLabel)));
    form.addEventListener('submit', (event) => {
      const message = validate ? validate(input.value.trim()) : '';
      if (message) {
        event.preventDefault();
        error.textContent = message;
        error.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.focus();
      }
    });
    input.addEventListener('input', () => {
      error.hidden = true;
      input.removeAttribute('aria-invalid');
    });
    dialog = openDialog(form, {
      labelledBy: titleId,
      onClose: (returned) => resolve(returned === 'confirm' ? input.value.trim() : null),
    });
    input.focus();
    input.select();
  });
}

/**
 * Pick one of several options. choices: [{ label, value, description?, disabled? }].
 * Resolves with the chosen value, or null when cancelled.
 */
export function choiceDialog({ title, message, choices, cancelLabel = 'Cancel' }) {
  return new Promise((resolve) => {
    const titleId = uid('dialog-title');
    let chosen = null;
    let dialog;
    const list = el('ul', { class: 'choice-list', role: 'list' }, choices.map((choice) => el('li', {},
      el('button', {
        type: 'button',
        class: 'choice',
        disabled: choice.disabled,
        on: { click: () => { chosen = choice.value; dialog.close('choice'); } },
      },
      el('span', { class: 'choice__label' }, choice.label),
      choice.description ? el('span', { class: 'choice__description' }, choice.description) : null))));
    const content = el('div', { class: 'modal__form' },
      el('h2', { class: 'modal__title', id: titleId }, title),
      message ? el('p', { class: 'modal__text' }, message) : null,
      list,
      el('div', { class: 'modal__actions' }, button({ label: cancelLabel, onClick: () => dialog.close('cancel') })));
    dialog = openDialog(content, { labelledBy: titleId, onClose: () => resolve(chosen) });
  });
}

/* ---------- App-wide events ---------- */

/** Fired on document when the service worker could not be registered (the app then cannot work offline). */
export const WORKER_FAILED = 'petal:service-worker-failed';

/* ---------- Player requests ---------- */
// Views never import the player. They announce what they want on the document
// and the playback controls (which own the audio engine and queue) respond.

export const PLAY_REQUEST = 'petal:play-request';
export const QUEUE_ADD_REQUEST = 'petal:queue-add-request';

/** Play trackIds[index] with trackIds as the new queue. */
export function requestPlay({ trackIds, index = 0, context = '' }) {
  document.dispatchEvent(new CustomEvent(PLAY_REQUEST, { detail: { trackIds, index, context } }));
}

/** Append a track to the current queue. */
export function requestQueueAdd(trackId) {
  document.dispatchEvent(new CustomEvent(QUEUE_ADD_REQUEST, { detail: { trackId } }));
}

/* ---------- Track rows ---------- */

const trackActions = [];

/**
 * Let a feature add a button to every track row (favorite, add to playlist...).
 * action: { id, icon(track), label(track), isActive?(track), onClick(track) }
 */
export function registerTrackAction(action) {
  if (!trackActions.some((existing) => existing.id === action.id)) trackActions.push(action);
}

function applyAction(button, action, track) {
  const name = action.icon(track);
  button.replaceChildren(icon(name));
  const label = action.label(track);
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
  if (action.isActive) button.setAttribute('aria-pressed', String(Boolean(action.isActive(track))));
}

export const ACTIONS_CHANGED = 'petal:track-actions-changed';

/** Features call this after their data changes so every visible action button can refresh. */
export function announceActionsChanged() {
  document.dispatchEvent(new CustomEvent(ACTIONS_CHANGED));
}

export const getTrackActions = () => trackActions.slice();

// One listener for the whole page (not one per row): when favorites, playlists or anything else a
// button shows changes, every action button currently on screen brings itself up to date.
document.addEventListener(ACTIONS_CHANGED, () => {
  document.querySelectorAll('[data-refreshable]').forEach((button) => button.refresh?.());
});

/** A button for one registered action on one track. Keeps itself in step after a click. */
export function createActionButton(action, track, { className = 'btn btn--icon btn--quiet' } = {}) {
  const actionButton = el('button', { type: 'button', class: className });
  applyAction(actionButton, action, track);
  actionButton.addEventListener('click', async () => {
    await action.onClick(track, actionButton);
    applyAction(actionButton, action, track);
    if (actionButton.getAttribute('aria-pressed') === 'true') {
      actionButton.classList.add('is-popping');
      actionButton.addEventListener('animationend', () => actionButton.classList.remove('is-popping'), { once: true });
    }
    announceActionsChanged();
  });
  actionButton.refresh = () => applyAction(actionButton, action, track);
  actionButton.dataset.refreshable = 'true';
  return actionButton;
}

/**
 * One row in a track list. onPlay(track) runs when the row is chosen.
 * unavailable: the audio file is known to be missing, so the row cannot play.
 * extraActions: buttons only this list wants, [{ icon, label, onClick }] (for example "Remove from playlist").
 */
export function trackRow(track, { onPlay, unavailable = false, extraActions = [] } = {}) {
  const row = el('li', { class: `track-row${unavailable ? ' track-row--unavailable' : ''}`, dataset: { trackId: track.id } });
  const main = el('button', {
    type: 'button',
    class: 'track-row__main',
    'aria-label': unavailable ? `${track.title} by ${track.artist}, file missing` : `Play ${track.title} by ${track.artist}`,
    disabled: unavailable,
  },
  artwork(track, { size: 'sm' }),
  el('span', { class: 'track-row__text' },
    el('span', { class: 'track-row__title' }, track.title),
    el('span', { class: 'track-row__artist' }, track.artist)),
  track.album ? el('span', { class: 'track-row__album' }, track.album) : null,
  unavailable
    ? el('span', { class: 'badge badge--danger' }, 'File missing')
    : (track.duration ? el('span', { class: 'track-row__duration' }, formatTime(track.duration)) : null));
  main.addEventListener('click', () => onPlay?.(track));

  const actions = el('div', { class: 'track-row__actions' });
  actions.append(...trackActions.map((action) => createActionButton(action, track)));
  actions.prepend(...extraActions.map((extra) => iconButton({ icon: extra.icon, label: extra.label, variant: 'quiet', onClick: extra.onClick })));
  row.append(main, actions);
  return row;
}
