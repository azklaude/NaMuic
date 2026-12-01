/**
 * PETAL — welcome screen.
 *
 * The overlay is in index.html and index.html decides before first paint
 * whether this session still needs it (class "is-entering" on <html>).
 * This module only runs the exit: after a short hold, or as soon as the
 * person taps, clicks or presses a key. App start-up is never held back by it.
 */

// Mirrored by the inline script in index.html.
export const SEEN_KEY = 'petal:entrance-seen';

const HOLD_MS = 1700;
const HOLD_REDUCED_MS = 700;
const EXIT_FALLBACK_MS = 600;

function markSeen() {
  try { sessionStorage.setItem(SEEN_KEY, '1'); } catch { /* storage blocked */ }
}

export function init() {
  const root = document.documentElement;
  const overlay = document.getElementById('entrance');
  if (!overlay) return;
  if (!root.classList.contains('is-entering')) {
    overlay.remove();
    return;
  }

  const shell = document.getElementById('app-shell');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let finished = false;
  let holdTimer;

  markSeen(); // Counted as seen from the start, so a refresh mid-animation does not replay it.
  if (shell) shell.inert = true; // Nothing behind the welcome screen is reachable by keyboard.

  const removeListeners = () => {
    window.removeEventListener('pointerdown', finish);
    window.removeEventListener('keydown', finish);
  };

  function done() {
    overlay.remove();
    root.classList.remove('is-entering');
    if (shell) shell.inert = false;
    document.dispatchEvent(new CustomEvent('petal:entrance-done'));
  }

  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(holdTimer);
    removeListeners();
    overlay.classList.add('is-leaving');
    if (reduced) {
      done();
      return;
    }
    overlay.addEventListener('transitionend', done, { once: true });
    setTimeout(done, EXIT_FALLBACK_MS); // in case transitionend never fires
  }

  window.addEventListener('pointerdown', finish);
  window.addEventListener('keydown', finish);
  holdTimer = setTimeout(finish, reduced ? HOLD_REDUCED_MS : HOLD_MS);
}
