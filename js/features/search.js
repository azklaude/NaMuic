/**
 * PETAL — search and sort for track lists.
 * Matching ignores case and accents, and every word typed must match
 * somewhere in the title, artist or album.
 */
import { el, uid } from '../dom.js';
import { icon } from '../icons.js';

/** "Café Crème" -> "cafe creme" */
export function normalize(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function filterTracks(tracks, query) {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (!words.length) return tracks.slice();
  return tracks.filter((track) => {
    const haystack = normalize(`${track.title} ${track.artist} ${track.album ?? ''}`);
    return words.every((word) => haystack.includes(word));
  });
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const compare = (a, b) => collator.compare(a ?? '', b ?? '');
// Tracks without an album sort after the ones that have one.
const compareAlbum = (a, b) => (!a.album && b.album ? 1 : a.album && !b.album ? -1 : compare(a.album, b.album));

export const SORTS = [
  { key: 'title', label: 'Title', compare: (a, b) => compare(a.title, b.title) || compare(a.artist, b.artist) },
  { key: 'artist', label: 'Artist', compare: (a, b) => compare(a.artist, b.artist) || compareAlbum(a, b) || compare(a.title, b.title) },
  { key: 'album', label: 'Album', compare: (a, b) => compareAlbum(a, b) || compare(a.title, b.title) },
  { key: 'order', label: 'Order in manifest', compare: null },
];

/** Returns a new array. "order" keeps the manifest's own order. */
export function sortTracks(tracks, key = 'title') {
  const sort = SORTS.find((candidate) => candidate.key === key) ?? SORTS[0];
  const copy = tracks.slice();
  return sort.compare ? copy.sort(sort.compare) : copy;
}

/**
 * A labelled search box with a clear button.
 * onInput(value) is called shortly after typing stops.
 */
export function createSearchField({ value = '', onInput, label = 'Search songs', delay = 120 }) {
  const id = uid('search');
  const input = el('input', { class: 'input', id, type: 'search', placeholder: label, autocomplete: 'off', spellcheck: 'false', value });
  const clearButton = el('button', { type: 'button', class: 'btn btn--icon btn--quiet search__clear', 'aria-label': 'Clear search', title: 'Clear search', hidden: !value }, icon('close'));
  const element = el('div', { class: 'search', role: 'search' },
    el('label', { class: 'visually-hidden', for: id }, label),
    icon('search', { className: 'icon search__icon' }),
    input,
    clearButton);

  let timer;
  const emit = () => {
    clearButton.hidden = input.value === '';
    onInput(input.value);
  };
  input.addEventListener('input', () => {
    clearButton.hidden = input.value === '';
    clearTimeout(timer);
    timer = setTimeout(emit, delay);
  });
  clearButton.addEventListener('click', () => {
    input.value = '';
    clearTimeout(timer);
    emit();
    input.focus();
  });
  return { element, input, destroy: () => clearTimeout(timer) };
}
