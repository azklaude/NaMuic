/**
 * PETAL — IndexedDB storage for user data (favorites, playlists, history).
 *
 * - One database, versioned. Upgrades only ever ADD stores and indexes; they
 *   never remove or rewrite existing data.
 * - Every operation is a transaction and every failure becomes a DatabaseError
 *   with a code a caller can act on.
 * - createRepository(store) hands features a { getAll, put, remove, clear }
 *   object, or null when IndexedDB is unavailable (they then fall back to localStorage).
 * - init() moves data written by the earlier localStorage-only versions into
 *   IndexedDB once, without overwriting anything already there.
 */
import { CONFIG } from '../config.js';

export const DB_VERSION = 1;

export const STORES = Object.freeze({
  FAVORITES: 'favorites',
  PLAYLISTS: 'playlists',
  HISTORY: 'history',
  META: 'meta',
});

/**
 * Migration n takes the database from version n to n+1. Add new entries to the
 * end and raise DB_VERSION; never edit or remove an old one.
 */
export const MIGRATIONS = [
  (db) => {
    db.createObjectStore(STORES.FAVORITES, { keyPath: 'trackId' });
    db.createObjectStore(STORES.PLAYLISTS, { keyPath: 'id' });
    const history = db.createObjectStore(STORES.HISTORY, { keyPath: 'id', autoIncrement: true });
    history.createIndex('playedAt', 'playedAt');
    db.createObjectStore(STORES.META, { keyPath: 'key' });
  },
];

export class DatabaseError extends Error {
  /** code: UNAVAILABLE | BLOCKED | QUOTA | CONSTRAINT | TRANSACTION | UPGRADE */
  constructor(code, message, cause) {
    super(message);
    this.name = 'DatabaseError';
    this.code = code;
    this.cause = cause;
  }
}

function toDatabaseError(error, fallbackCode = 'TRANSACTION') {
  if (error instanceof DatabaseError) return error;
  const name = error?.name;
  if (name === 'QuotaExceededError') return new DatabaseError('QUOTA', 'The browser has no storage space left for your data.', error);
  if (name === 'ConstraintError') return new DatabaseError('CONSTRAINT', 'That item already exists.', error);
  if (name === 'VersionError' || name === 'InvalidStateError' || name === 'SecurityError') {
    return new DatabaseError('UNAVAILABLE', 'Your data could not be opened in this browser.', error);
  }
  return new DatabaseError(fallbackCode, error?.message ?? 'The database operation failed.', error);
}

export const isSupported = () => typeof indexedDB !== 'undefined' && indexedDB !== null;

const settle = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/**
 * Build a database handle. The app uses one (below); tests build extra ones
 * with other names and migrations.
 */
export function createDatabase({ name = CONFIG.databaseName, version = DB_VERSION, migrations = MIGRATIONS } = {}) {
  let opening = null;

  function open() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      if (!isSupported()) {
        reject(new DatabaseError('UNAVAILABLE', 'IndexedDB is not available in this browser.'));
        return;
      }
      let request;
      try {
        request = indexedDB.open(name, version);
      } catch (error) {
        reject(toDatabaseError(error, 'UNAVAILABLE'));
        return;
      }
      request.onupgradeneeded = (event) => {
        try {
          for (let from = event.oldVersion; from < version; from += 1) migrations[from](request.result, request.transaction);
        } catch (error) {
          request.transaction.abort(); // an upgrade that fails leaves the old data exactly as it was
          reject(new DatabaseError('UPGRADE', 'The database could not be upgraded.', error));
        }
      };
      request.onblocked = () => { /* another tab still has an older version open; it will close it, then this continues */ };
      request.onsuccess = () => {
        const db = request.result;
        // If a newer version of the app opens elsewhere, step aside instead of blocking it.
        db.onversionchange = () => { db.close(); opening = null; };
        db.onclose = () => { opening = null; };
        resolve(db);
      };
      request.onerror = () => reject(toDatabaseError(request.error, 'UNAVAILABLE'));
    }).catch((error) => {
      opening = null; // allow a later retry
      throw toDatabaseError(error, 'UNAVAILABLE');
    });
    return opening;
  }

  /**
   * Run work(...stores) inside one transaction. work may return a request, a
   * promise of requests, or a plain value. It must only await IndexedDB
   * requests: a transaction closes as soon as the browser has nothing queued.
   * Resolves after the transaction has committed; rejects (and rolls back
   * everything) if any step fails.
   */
  async function run(storeNames, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      let result;
      let tx;
      try {
        tx = db.transaction(storeNames, mode);
      } catch (error) {
        reject(toDatabaseError(error));
        return;
      }
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(toDatabaseError(tx.error ?? new Error('The transaction was aborted.')));
      tx.onerror = () => { /* onabort follows and reports it */ };
      try {
        const stores = (Array.isArray(storeNames) ? storeNames : [storeNames]).map((n) => tx.objectStore(n));
        Promise.resolve(work(...stores)).then(
          async (value) => { result = value instanceof IDBRequest ? await settle(value) : value; },
          (error) => { try { tx.abort(); } catch { /* already finished */ } reject(toDatabaseError(error)); },
        );
      } catch (error) {
        try { tx.abort(); } catch { /* already finished */ }
        reject(toDatabaseError(error));
      }
    });
  }

  const api = {
    name,
    version,
    open,
    run,
    close: async () => { try { (await open()).close(); } catch { /* nothing to close */ } opening = null; },
    getAll: (store) => run(store, 'readonly', (s) => settle(s.getAll())),
    get: (store, key) => run(store, 'readonly', (s) => settle(s.get(key))),
    count: (store) => run(store, 'readonly', (s) => settle(s.count())),
    put: (store, value) => run(store, 'readwrite', (s) => settle(s.put(value))),
    /** Insert; fails with CONSTRAINT if the key exists. */
    add: (store, value) => run(store, 'readwrite', (s) => settle(s.add(value))),
    /** All or nothing. */
    putMany: (store, values) => run(store, 'readwrite', async (s) => { for (const value of values) await settle(s.put(value)); return values.length; }),
    remove: (store, key) => run(store, 'readwrite', (s) => settle(s.delete(key))),
    clear: (store) => run(store, 'readwrite', (s) => settle(s.clear())),
    /** A { getAll, put, remove, clear } view of one store, or null if the database cannot be opened. */
    async createRepository(store) {
      try {
        await open();
      } catch {
        return null;
      }
      return {
        kind: 'indexedDB',
        getAll: () => api.getAll(store),
        put: (record) => api.put(store, record),
        remove: (key) => api.remove(store, key),
        clear: () => api.clear(store),
      };
    },
  };
  return api;
}

/* ---------- The app's database ---------- */

const appDatabase = createDatabase();

export const openDatabase = appDatabase.open;
export const getAll = appDatabase.getAll;
export const get = appDatabase.get;
export const count = appDatabase.count;
export const put = appDatabase.put;
export const add = appDatabase.add;
export const putMany = appDatabase.putMany;
export const remove = appDatabase.remove;
export const clear = appDatabase.clear;
export const transaction = appDatabase.run;

export async function getMeta(key) {
  return (await appDatabase.get(STORES.META, key))?.value;
}

export function setMeta(key, value) {
  return appDatabase.put(STORES.META, { key, value });
}

/* ---------- Data from the localStorage-only versions ---------- */

const LEGACY = [
  { storageKey: 'petal:favorites', store: STORES.FAVORITES, keyPath: 'trackId' },
  { storageKey: 'petal:playlists', store: STORES.PLAYLISTS, keyPath: 'id' },
];

async function migrateOne({ storageKey, store, keyPath }) {
  const flag = `legacy-migrated:${storageKey}`;
  if (await getMeta(flag)) return;
  let raw = null;
  try { raw = window.localStorage.getItem(storageKey); } catch { return; }
  if (!raw) return;
  let legacy;
  try { legacy = JSON.parse(raw); } catch { return; } // unreadable: leave it exactly where it is
  if (!Array.isArray(legacy)) return;

  const existing = new Set((await appDatabase.getAll(store)).map((record) => record[keyPath]));
  const incoming = legacy.filter((record) => record && typeof record[keyPath] === 'string' && record[keyPath] !== '' && !existing.has(record[keyPath]));
  if (incoming.length) await appDatabase.putMany(store, incoming);

  // Only after every legacy record is confirmed present do we move the original aside.
  const now = new Set((await appDatabase.getAll(store)).map((record) => record[keyPath]));
  const complete = legacy.every((record) => !record || typeof record[keyPath] !== 'string' || record[keyPath] === '' || now.has(record[keyPath]));
  if (!complete) return;
  await setMeta(flag, Date.now());
  try {
    window.localStorage.setItem(`${storageKey}:migrated-backup`, raw);
    window.localStorage.removeItem(storageKey);
  } catch { /* the data is safe in IndexedDB either way */ }
}

let migration = null;

/** Runs once per page load; safe to call from anywhere. Never rejects. */
export function migrateLegacyData() {
  if (!migration) {
    migration = (async () => {
      try {
        await appDatabase.open();
      } catch {
        return;
      }
      for (const entry of LEGACY) {
        try { await migrateOne(entry); } catch (error) { console.error('Could not move older data into IndexedDB', error); }
      }
    })();
  }
  return migration;
}

/** Features get their storage here. Waits for the one-time migration so they never read a half-moved store. */
export async function createRepository(store) {
  await migrateLegacyData();
  return appDatabase.createRepository(store);
}

export function init() {
  return migrateLegacyData();
}
