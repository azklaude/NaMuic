/**
 * PETAL — centralized configuration.
 *
 * Every shared constant lives here. Other modules import from this file
 * instead of hardcoding paths or names.
 */

/**
 * Optional manual base path. Leave empty to detect it automatically.
 * Set it only if the app is served from a fixed subpath that detection
 * cannot find, for example '/petal/'. It must start and end with '/'.
 */
const BASE_PATH_OVERRIDE = '';

/**
 * Detect the app root from this module's own URL (js/config.js -> app root).
 * This works at the domain root (http://localhost:8000/) and on a GitHub
 * Pages project subpath (https://user.github.io/petal/).
 */
function resolveBasePath() {
  if (BASE_PATH_OVERRIDE) {
    if (!BASE_PATH_OVERRIDE.startsWith('/') || !BASE_PATH_OVERRIDE.endsWith('/')) {
      throw new Error('BASE_PATH_OVERRIDE must start and end with "/".');
    }
    return BASE_PATH_OVERRIDE;
  }
  return new URL('../', import.meta.url).pathname;
}

export const CONFIG = Object.freeze({
  appName: 'NaMuic',
  basePath: resolveBasePath(),
  manifestPath: 'music/manifest.json',
  databaseName: 'petal-db',
  cacheVersion: 'v2',
  cachePrefix: 'petal',
});

/**
 * Build an app-relative path (for example CONFIG.manifestPath) into a path
 * that includes the base path. Rejects external URLs.
 */
export function resolvePath(relativePath) {
  if (typeof relativePath !== 'string' || relativePath === '') {
    throw new TypeError('resolvePath expects a non-empty string.');
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(relativePath) || relativePath.startsWith('//')) {
    throw new Error('resolvePath only accepts paths inside the app.');
  }
  return CONFIG.basePath + relativePath.replace(/^(\.\/|\/)+/, '');
}

/**
 * Name of one of the app's caches: "shell" (the app itself) or "media" (music,
 * artwork, lyrics and the manifest). sw.js builds the same names from its own
 * PREFIX and VERSION constants; tests/bump_cache_version.py keeps both in step
 * and a test fails if they ever differ.
 */
export function cacheName(kind) {
  return `${CONFIG.cachePrefix}-${kind}-${CONFIG.cacheVersion}`;
}
