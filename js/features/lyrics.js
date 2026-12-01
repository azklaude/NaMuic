/**
 * PETAL — lyrics.
 *
 * Lyrics come only from files in the music folder that the manifest lists
 * (`"lyrics": "music/song.lrc"`). There is no lookup of any kind on the
 * internet. A .txt file is shown as plain text. A .lrc file with timestamps
 * is shown synchronized with the song: the current line is highlighted and
 * followed, and a line can be tapped to jump there.
 *
 * Everything is shown with textContent, so a lyrics file can never inject markup.
 */
import { el } from '../dom.js';
import { icon } from '../icons.js';
import { getAudioEngine } from '../player/audio-engine.js';
import { emptyState, loadingState } from '../ui.js';

export const MAX_BYTES = 512 * 1024;
export const MAX_LINES = 5000;
const MAX_LINE_LENGTH = 1000;
const LOOKAHEAD_SECONDS = 0.15;
const MANUAL_SCROLL_PAUSE_MS = 4000;

/* ---------- Parsing ---------- */

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function cleanText(text) {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(CONTROL_CHARACTERS, '');
}

const STAMP = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const TAG = /^\[([a-zA-Z]+):([^\]]*)\]\s*$/;

function stampSeconds(minutes, seconds, fraction) {
  if (Number(seconds) >= 60) return null;
  const fractionSeconds = fraction ? Number(`0.${fraction}`) : 0;
  return Number(minutes) * 60 + Number(seconds) + fractionSeconds;
}

/**
 * Turn the text of a lyrics file into
 *   { kind: 'plain' | 'synced' | 'empty', lines: [{ text, time? }] }
 * A file counts as synced when it has at least one timestamp.
 */
export function parseLyrics(rawText, extension = 'txt') {
  const text = cleanText(String(rawText ?? ''));
  const rawLines = text.split('\n');
  const hasStamps = extension === 'lrc' && rawLines.some((line) => new RegExp(STAMP.source).test(line));

  if (!hasStamps) {
    const lines = rawLines.map((line) => line.replace(/\s+$/g, '').slice(0, MAX_LINE_LENGTH));
    while (lines.length && lines[0] === '') lines.shift();
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    const collapsed = lines.filter((line, index) => !(line === '' && lines[index - 1] === ''));
    if (!collapsed.some((line) => line !== '')) return { kind: 'empty', lines: [] };
    return { kind: 'plain', lines: collapsed.slice(0, MAX_LINES).map((line) => ({ text: line })) };
  }

  let offsetSeconds = 0;
  const timed = [];
  for (const line of rawLines) {
    const tag = TAG.exec(line.trim());
    if (tag && !new RegExp(STAMP.source).test(line)) {
      if (tag[1].toLowerCase() === 'offset' && Number.isFinite(Number(tag[2]))) offsetSeconds = Number(tag[2]) / 1000;
      continue;
    }
    const stamps = [...line.matchAll(STAMP)].map((m) => stampSeconds(m[1], m[2], m[3])).filter((t) => t !== null);
    if (!stamps.length) continue; // a line without a time cannot be placed in a synced file
    const lineText = line.replace(STAMP, '').replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim().slice(0, MAX_LINE_LENGTH);
    for (const time of stamps) timed.push({ text: lineText, time: Math.max(0, time - offsetSeconds) });
  }
  if (!timed.length) return { kind: 'empty', lines: [] };
  // Array.prototype.sort is stable, so lines with equal times keep their file order.
  timed.sort((a, b) => a.time - b.time);
  return { kind: 'synced', lines: timed.slice(0, MAX_LINES) };
}

/** Index of the line being sung at `time`, or -1 before the first line. Lines must be sorted by time. */
export function getActiveLineIndex(lines, time) {
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].time <= time) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/* ---------- Loading ---------- */

const cache = new Map(); // lyrics url -> result

/**
 * Load a track's lyrics. Resolves { status, kind?, lines?, message? } and never rejects.
 * status: ready | none | missing | error | toolarge | empty
 */
export async function loadLyrics(track) {
  if (!track?.lyricsUrl) return { status: 'none', lines: [] };
  if (cache.has(track.lyricsUrl)) return cache.get(track.lyricsUrl);
  let result;
  try {
    const response = await fetch(track.lyricsUrl);
    if (response.status === 404) {
      result = { status: 'missing', lines: [], message: 'The lyrics file for this song could not be found.' };
    } else if (!response.ok) {
      result = { status: 'error', lines: [], message: `The lyrics could not be loaded (HTTP ${response.status}).` };
    } else if (Number(response.headers.get('Content-Length')) > MAX_BYTES) {
      result = { status: 'toolarge', lines: [], message: 'This lyrics file is too large to show.' };
    } else {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > MAX_BYTES) {
        result = { status: 'toolarge', lines: [], message: 'This lyrics file is too large to show.' };
      } else {
        const parsed = parseLyrics(new TextDecoder('utf-8').decode(buffer), track.lyrics.split('.').pop().toLowerCase());
        result = parsed.kind === 'empty'
          ? { status: 'empty', lines: [], message: 'This lyrics file is empty.' }
          : { status: 'ready', kind: parsed.kind, lines: parsed.lines };
      }
    }
  } catch {
    // Offline and not saved, or the connection dropped. Not cached, so it is tried again next time.
    return { status: 'error', lines: [], message: 'The lyrics could not be loaded. If you are offline, they may not have been saved with this song.' };
  }
  cache.set(track.lyricsUrl, result);
  return result;
}

export const forgetLyrics = () => cache.clear();

/* ---------- Panel ---------- */

/**
 * The lyrics view. setTrack(track) loads and shows a track's lyrics;
 * setActive(true) starts following playback (call it while the panel is on screen).
 */
export function createLyricsPanel() {
  const engine = getAudioEngine();
  const body = el('div', { class: 'lyrics__body' });
  const element = el('div', { class: 'lyrics' }, body);
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');

  let token = 0;
  let current = null;
  let lines = [];
  let nodes = [];
  let activeIndex = -2;
  let synced = false;
  let following = false;
  let lastManualScroll = 0;
  let shownTrackId = null;

  function setActiveLine(index, { scroll }) {
    if (index === activeIndex) return;
    nodes[activeIndex]?.removeAttribute('aria-current');
    nodes[activeIndex]?.classList.remove('is-active');
    activeIndex = index;
    const node = nodes[index];
    if (!node) return;
    node.setAttribute('aria-current', 'true');
    node.classList.add('is-active');
    if (scroll && Date.now() - lastManualScroll > MANUAL_SCROLL_PAUSE_MS) {
      node.scrollIntoView({ block: 'center', behavior: reducedMotion?.matches ? 'auto' : 'smooth' });
    }
  }

  function followPlayback({ scroll = true } = {}) {
    if (!synced || !following) return;
    setActiveLine(getActiveLineIndex(lines, engine.currentTime + LOOKAHEAD_SECONDS), { scroll });
  }

  function show(result, track) {
    lines = result.lines;
    synced = result.status === 'ready' && result.kind === 'synced';
    activeIndex = -2;
    nodes = [];
    if (result.status === 'none') {
      body.replaceChildren(emptyState({ iconName: 'lyrics', title: 'No lyrics for this song', text: 'To add them, put a .txt or .lrc file in the music folder and list it as “lyrics” for this song in manifest.json.' }));
    } else if (result.status !== 'ready') {
      body.replaceChildren(emptyState({ iconName: 'lyrics', title: result.status === 'empty' ? 'Lyrics are empty' : 'Lyrics unavailable', text: result.message }));
    } else if (synced) {
      const list = el('ol', { class: 'lyrics__lines lyrics__lines--synced', role: 'list' });
      nodes = lines.map((line) => {
        const item = el('li', {}, line.text
          ? el('button', { type: 'button', class: 'lyrics__line', 'data-time': String(line.time), on: { click: () => { engine.seek(line.time); setActiveLine(lines.indexOf(line), { scroll: false }); } } }, line.text)
          : el('span', { class: 'lyrics__gap', 'aria-hidden': 'true' }, icon('music-note')));
        list.append(item);
        return item.firstElementChild;
      });
      body.replaceChildren(list);
      list.addEventListener('wheel', () => { lastManualScroll = Date.now(); }, { passive: true });
      list.addEventListener('touchmove', () => { lastManualScroll = Date.now(); }, { passive: true });
      followPlayback({ scroll: true });
    } else {
      body.replaceChildren(el('div', { class: 'lyrics__lines lyrics__lines--plain' },
        lines.map((line) => (line.text ? el('p', {}, line.text) : el('p', { class: 'lyrics__break', 'aria-hidden': 'true' })))));
    }
    body.scrollTop = 0;
    shownTrackId = track?.id ?? null;
  }

  async function setTrack(track) {
    if ((track?.id ?? null) === shownTrackId && current === track) return;
    current = track;
    const myToken = ++token;
    if (!track) {
      show({ status: 'none', lines: [] }, null);
      return;
    }
    if (track.lyricsUrl) body.replaceChildren(loadingState('Loading lyrics'));
    const result = await loadLyrics(track);
    if (myToken !== token) return; // a newer track took over
    show(result, track);
  }

  const onTime = () => followPlayback({ scroll: true });
  engine.addEventListener('timeupdate', onTime);

  return {
    element,
    setTrack,
    setActive(on) {
      following = on;
      if (on) {
        lastManualScroll = 0;
        activeIndex = -2;
        followPlayback({ scroll: true });
      }
    },
    destroy() {
      engine.removeEventListener('timeupdate', onTime);
      token += 1;
    },
  };
}
