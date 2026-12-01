/**
 * PETAL — hash router.
 *
 * Routes look like  #/library  or  #/playlists/abc. A hash router needs no
 * server support, so refreshing, bookmarking and GitHub Pages subpaths all
 * keep working. Views are modules that export
 *     render(container, params, query)  ->  optional cleanup function
 */
import { el } from './dom.js';
import { emptyState, errorState, loadingState } from './ui.js';

const routes = [];
let outlet = null;
let cleanup = null;
let token = 0;
let current = null;

function compile(path) {
  const keys = [];
  const source = path.replace(/:([A-Za-z]+)/g, (_, key) => {
    keys.push(key);
    return '([^/]+)';
  });
  return { regex: new RegExp(`^${source}/?$`), keys };
}

export function addRoute(route) {
  routes.push({ ...route, ...compile(route.path) });
}

export function defineRoutes(list) {
  routes.length = 0;
  list.forEach(addRoute);
}

/** "#/library?sort=title" -> { path: "/library", query: { sort: "title" } } */
export function parseLocation(hash = window.location.hash) {
  const raw = hash.replace(/^#/, '') || '/';
  const [pathPart, queryPart = ''] = raw.split('?');
  return {
    path: pathPart.startsWith('/') ? pathPart : `/${pathPart}`,
    query: Object.fromEntries(new URLSearchParams(queryPart)),
  };
}

export function matchRoute(path) {
  for (const route of routes) {
    const match = route.regex.exec(path);
    if (!match) continue;
    try {
      const params = {};
      route.keys.forEach((key, i) => { params[key] = decodeURIComponent(match[i + 1]); });
      return { route, params };
    } catch {
      return null; // malformed % escape in the URL
    }
  }
  return null;
}

/** Go to a path such as "/library". Back and forward keep working. */
export function navigate(path, { replace = false } = {}) {
  const target = `#${path}`;
  if (replace) window.location.replace(target);
  else window.location.hash = target;
}

export function currentRoute() {
  return current;
}

function setActiveNav(name) {
  document.querySelectorAll('[data-route]').forEach((link) => {
    if (link.dataset.route === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function runCleanup() {
  if (!cleanup) return;
  try { cleanup(); } catch (error) { console.error('View cleanup failed', error); }
  cleanup = null;
}

function focusView(container) {
  const target = container.querySelector('h1, h2') ?? document.getElementById('main');
  if (!target) return;
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
}

async function renderCurrent({ userNavigation }) {
  const myToken = ++token;
  const { path, query } = parseLocation();
  const match = matchRoute(path);
  runCleanup();

  const container = el('div', { class: 'view__content' });
  outlet.replaceChildren(container);
  const slow = setTimeout(() => { if (myToken === token) container.replaceChildren(loadingState()); }, 200);

  let title = 'Not found';
  try {
    if (!match) {
      setActiveNav(null);
      current = { name: 'not-found', path, params: {}, query };
      container.replaceChildren(emptyState({
        title: 'Page not found',
        text: 'That page does not exist in PETAL.',
        actions: [el('a', { class: 'btn btn--soft', href: '#/' }, 'Go home')],
      }));
    } else {
      title = match.route.title ?? match.route.name;
      current = { name: match.route.name, path, params: match.params, query };
      setActiveNav(match.route.nav ?? match.route.name);
      const view = await match.route.module();
      if (myToken !== token) return;
      container.replaceChildren();
      if (typeof view.render === 'function') {
        const result = await view.render(container, match.params, query);
        if (myToken !== token) {
          if (typeof result === 'function') result();
          return;
        }
        cleanup = typeof result === 'function' ? result : null;
      } else {
        container.replaceChildren(emptyState({
          title,
          text: 'This screen is not available yet.',
          actions: [el('a', { class: 'btn btn--soft', href: '#/' }, 'Go home')],
        }));
      }
    }
  } catch (error) {
    if (myToken !== token) return;
    console.error(`Could not show ${path}`, error);
    container.replaceChildren(errorState({
      title: 'This screen could not load',
      text: 'Something went wrong while opening it.',
      onRetry: () => renderCurrent({ userNavigation: false }),
    }));
  } finally {
    clearTimeout(slow);
  }

  if (myToken !== token) return;
  document.title = `${title} — NaMuic`;
  if (userNavigation) {
    window.scrollTo(0, 0);
    focusView(container);
  }
  document.dispatchEvent(new CustomEvent('petal:route-change', { detail: current }));
}

/** Start routing into outlet. Renders the current hash immediately. */
export function startRouter({ outlet: element }) {
  outlet = element;
  window.addEventListener('hashchange', () => renderCurrent({ userNavigation: true }));
  return renderCurrent({ userNavigation: false });
}
