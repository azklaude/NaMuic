/**
 * PETAL — Library screen: every song in the manifest, with search and sorting.
 * Nothing here trusts the manifest's text: it is only ever shown as text.
 */
import * as manifest from '../data/manifest-loader.js';
import { el } from '../dom.js';
import { icon } from '../icons.js';
import { button, emptyState, errorState, loadingState, requestPlay, trackRow } from '../ui.js';
import { SORTS, createSearchField, filterTracks, sortTracks } from './search.js';

const FIRST_PAGE = 80;
const NEXT_PAGE = 100;

// Remembered while the app is open, so coming back to the Library finds it as you left it.
const view = { query: '', sort: 'title' };

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function warningsNotice(warnings) {
  if (!warnings.length) return null;
  return el('details', { class: 'card card--tint library__notice' },
    el('summary', {}, `${plural(warnings.length, 'entry')} in manifest.json ${warnings.length === 1 ? 'was' : 'were'} skipped`),
    el('ul', { class: 'library__issues' }, warnings.map((warning) => el('li', {}, `${warning.path}: ${warning.message}`))));
}

export async function render(container) {
  const page = el('div', { class: 'library' });
  const title = el('h1', {}, 'Library');
  const sub = el('p', { class: 'page-head__sub' });
  const head = el('header', { class: 'page-head page-head--with-action' },
    el('div', {}, title, sub),
    el('a', { class: 'btn btn--soft btn--sm', href: '#/favorites' }, icon('heart'), 'Favorites'));
  const controls = el('div', { class: 'library__controls' });
  const status = el('p', { class: 'visually-hidden', role: 'status' });
  const listHost = el('div', { class: 'library__list' });
  const notice = el('div', {});
  page.append(head, notice, controls, status, listHost);
  container.replaceChildren(page);
  listHost.replaceChildren(loadingState('Loading your library'));

  let disposed = false;
  let shown = FIRST_PAGE;
  let search = null;

  const loadAgain = async () => {
    listHost.replaceChildren(loadingState('Loading your library'));
    await manifest.loadManifest({ force: true });
    if (!disposed) build();
  };

  function drawList() {
    const state = manifest.getManifestState();
    const all = state.tracks;
    const matches = sortTracks(filterTracks(all, view.query), view.sort);
    sub.textContent = view.query.trim()
      ? `${plural(matches.length, 'song')} found`
      : `${plural(all.length, 'song')}`;
    status.textContent = sub.textContent;

    if (!matches.length) {
      listHost.replaceChildren(emptyState({
        title: 'No songs match',
        text: `Nothing in your library matches “${view.query.trim()}”. Try a different word.`,
        actions: [button({ label: 'Clear search', variant: 'soft', onClick: () => { search.input.value = ''; search.input.dispatchEvent(new Event('input')); } })],
      }));
      return;
    }
    const ids = matches.map((track) => track.id);
    const makeRow = (track, index) => trackRow(track, {
      unavailable: manifest.isTrackUnavailable(track.id),
      onPlay: () => requestPlay({ trackIds: ids, index, context: 'Library' }),
    });
    const list = el('ul', { class: 'track-list', role: 'list' }, matches.slice(0, shown).map(makeRow));
    const more = el('div', { class: 'library__more-host' });
    const updateMore = () => {
      const left = matches.length - list.children.length;
      more.replaceChildren(...(left > 0 ? [button({
        label: `Show more (${left} left)`,
        variant: 'soft',
        className: 'library__more',
        // Only the new rows are drawn; the ones already on screen are left alone.
        onClick: () => {
          const from = list.children.length;
          shown = from + NEXT_PAGE;
          list.append(...matches.slice(from, shown).map((track, offset) => makeRow(track, from + offset)));
          updateMore();
        },
      })] : []));
    };
    updateMore();
    listHost.replaceChildren(list, more);
  }

  function build() {
    const state = manifest.getManifestState();
    if (!state.ok) {
      controls.replaceChildren();
      sub.textContent = '';
      listHost.replaceChildren(errorState({
        title: 'Your library could not load',
        text: state.errors[0]?.message ?? 'The music manifest could not be read.',
        onRetry: loadAgain,
      }));
      return;
    }
    notice.replaceChildren(...[warningsNotice(state.warnings)].filter(Boolean));
    if (!state.tracks.length) {
      controls.replaceChildren();
      sub.textContent = '0 songs';
      listHost.replaceChildren(emptyState({
        title: 'Your library is empty',
        text: 'Put audio files in the music folder and list them in music/manifest.json. They will appear here.',
      }));
      return;
    }
    search?.destroy();
    search = createSearchField({
      value: view.query,
      onInput: (value) => { view.query = value; shown = FIRST_PAGE; drawList(); },
    });
    const sortSelect = el('select', { class: 'input', id: 'library-sort', 'aria-label': 'Sort songs by' },
      SORTS.map((sort) => el('option', { value: sort.key, selected: sort.key === view.sort }, sort.label)));
    sortSelect.addEventListener('change', () => { view.sort = sortSelect.value; shown = FIRST_PAGE; drawList(); });
    controls.replaceChildren(search.element, el('div', { class: 'select library__sort' }, sortSelect));
    drawList();
  }

  await manifest.loadManifest();
  if (disposed) return undefined;
  build();

  // Rows reflect files that turn out to be missing while you listen.
  const onChange = () => { if (!disposed && manifest.getManifestState().ok && manifest.getTracks().length) drawList(); };
  manifest.manifestEvents.addEventListener('change', onChange);

  return () => {
    disposed = true;
    search?.destroy();
    manifest.manifestEvents.removeEventListener('change', onChange);
  };
}
