/**
 * PETAL — Home screen.
 * Greeting, today's pick, recently played, favorites and playlists.
 * Everything shown comes from the application's real state; a section with
 * nothing to show says so instead of inventing content.
 *
 * Data providers (manifest, favorites, playlists, history) are separate
 * modules. A provider that is not available simply yields an empty section.
 */
import * as manifest from '../data/manifest-loader.js';
import * as favorites from './favorites.js';
import * as playlists from './playlists.js';
import * as history from './history.js';
import { el } from '../dom.js';
import { artwork, button, emptyState, errorState, loadingState, requestPlay, trackRow } from '../ui.js';

const PREVIEW_COUNT = 4;
const RECENT_COUNT = 10;

/** Call mod[name](...args) if that provider exists. */
const provide = (mod, name, ...args) => (typeof mod[name] === 'function' ? mod[name](...args) : undefined);

export function greeting(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** Same pick all day, a different one tomorrow. */
export function pickOfTheDay(tracks, date = new Date()) {
  if (!tracks.length) return null;
  const dayNumber = Math.floor(new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() / 86400000);
  return dayNumber % tracks.length;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function sectionHead(title, link) {
  return el('div', { class: 'section-head' },
    el('h2', { class: 'section-head__title' }, title),
    link ? el('a', { class: 'btn btn--quiet btn--sm', href: link.href, 'aria-label': `${link.label} ${title.toLowerCase()}` }, link.label) : null);
}

function playIds(tracks, index, context) {
  requestPlay({ trackIds: tracks.map((track) => track.id), index, context });
}

function featuredSection(tracks) {
  const playable = tracks.filter((track) => !provide(manifest, 'isTrackUnavailable', track.id));
  const pool = playable.length ? playable : tracks;
  const track = pool[pickOfTheDay(pool)];
  const index = tracks.indexOf(track);
  return el('section', { class: 'featured', 'aria-labelledby': 'featured-title' },
    artwork(track, { size: 'md' }),
    el('div', { class: 'featured__body' },
      el('p', { class: 'featured__eyebrow' }, 'Today’s pick'),
      el('h2', { class: 'featured__title', id: 'featured-title' }, track.title),
      el('p', { class: 'featured__meta' }, track.album ? `${track.artist}, ${track.album}` : track.artist),
      el('div', { class: 'featured__actions' },
        button({ label: 'Play', icon: 'play', variant: 'primary', onClick: () => playIds(tracks, index, 'Home') }))));
}

function recentSection() {
  const recent = (provide(history, 'getRecentTracks', RECENT_COUNT) ?? []).filter(Boolean);
  const body = recent.length
    ? el('div', { class: 'shelf' }, recent.map((track, index) => el('button', {
      type: 'button',
      class: 'shelf-card',
      'aria-label': `Play ${track.title} by ${track.artist}`,
      on: { click: () => playIds(recent, index, 'Recently played') },
    },
    artwork(track, { size: 'lg' }),
    el('span', { class: 'shelf-card__title' }, track.title),
    el('span', { class: 'shelf-card__sub' }, track.artist))))
    : el('p', { class: 'section__hint' }, 'Songs you play will show up here.');
  return el('section', { class: 'section', 'aria-labelledby': 'recent-title' },
    withId(sectionHead('Recently played'), 'recent-title'), body);
}

function favoritesSection() {
  const all = provide(favorites, 'getFavoriteTracks') ?? [];
  const shown = all.slice(0, PREVIEW_COUNT);
  const body = shown.length
    ? el('ul', { class: 'track-list', role: 'list' }, shown.map((track, index) => trackRow(track, {
      unavailable: Boolean(provide(manifest, 'isTrackUnavailable', track.id)),
      onPlay: () => playIds(all, index, 'Favorites'),
    })))
    : el('p', { class: 'section__hint' }, 'Tap the heart on any song to keep it here.');
  return el('section', { class: 'section', 'aria-labelledby': 'favorites-title' },
    withId(sectionHead('Favorites', all.length ? { href: '#/favorites', label: 'See all' } : null), 'favorites-title'), body);
}

function playlistsSection() {
  const all = provide(playlists, 'getPlaylists') ?? [];
  const shown = all.slice(0, PREVIEW_COUNT);
  const body = shown.length
    ? el('ul', { class: 'playlist-grid', role: 'list' }, shown.map((playlist) => {
      const first = provide(manifest, 'getTrackById', playlist.trackIds[0]);
      return el('li', {}, el('a', {
        class: 'card card--interactive playlist-card',
        href: `#/playlists/${encodeURIComponent(playlist.id)}`,
      },
      artwork(first, { size: 'lg' }),
      el('span', { class: 'playlist-card__text' },
        el('span', { class: 'card__title' }, playlist.name),
        el('span', { class: 'card__meta' }, plural(playlist.trackIds.length, 'song')))));
    }))
    : el('p', { class: 'section__hint' }, 'Make a playlist from the Playlists tab to group songs your way.');
  return el('section', { class: 'section', 'aria-labelledby': 'playlists-title' },
    withId(sectionHead('Playlists', all.length ? { href: '#/playlists', label: 'See all' } : null), 'playlists-title'), body);
}

/** Give a section heading's h2 an id so the section can be labelled by it. */
function withId(head, id) {
  head.querySelector('h2').id = id;
  return head;
}

export async function render(container) {
  const page = el('div', { class: 'home' });
  const head = el('header', { class: 'page-head' }, el('h1', {}, greeting()));
  const body = el('div', { class: 'stack' }, loadingState('Loading your library'));
  page.append(head, body);
  container.replaceChildren(page);

  let disposed = false;

  const draw = async () => {
    const loaded = await provide(manifest, 'loadManifest');
    if (disposed) return;
    if (loaded && loaded.ok === false) {
      body.replaceChildren(errorState({
        title: 'Your library could not load',
        text: loaded.errors?.[0]?.message ?? 'The music manifest could not be read.',
        onRetry: async () => {
          body.replaceChildren(loadingState('Loading your library'));
          await provide(manifest, 'loadManifest', { force: true });
          draw();
        },
      }));
      head.querySelector('.page-head__sub')?.remove();
      return;
    }
    const tracks = provide(manifest, 'getTracks') ?? [];
    head.querySelector('.page-head__sub')?.remove();
    if (!tracks.length) {
      body.replaceChildren(emptyState({
        title: 'Your library is empty',
        text: 'Put audio files in the music folder and list them in music/manifest.json. They will appear here.',
      }));
      return;
    }
    head.append(el('p', { class: 'page-head__sub' }, `${plural(tracks.length, 'song')} in your library`));
    body.replaceChildren(featuredSection(tracks), recentSection(), favoritesSection(), playlistsSection());
  };

  await draw();

  // Redraw when the underlying data changes.
  let queued = false;
  const redraw = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; if (!disposed) draw(); });
  };
  const sources = [manifest.manifestEvents, favorites.favoritesEvents, playlists.playlistsEvents, history.historyEvents].filter(Boolean);
  sources.forEach((source) => source.addEventListener('change', redraw));

  return () => {
    disposed = true;
    sources.forEach((source) => source.removeEventListener('change', redraw));
  };
}
