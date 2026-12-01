/**
 * PETAL — a small repository on top of localStorage.
 *
 * It has the same shape as the IndexedDB repositories in database.js, so a
 * feature does not care which one it gets. It is used when IndexedDB is not
 * available (some private modes), and it is where data lived before the
 * IndexedDB migration. Reads never throw; writes throw so callers can react.
 */

export function createLocalRepository(storageKey, keyPath) {
  async function read() {
    let raw = null;
    try {
      raw = window.localStorage.getItem(storageKey);
      if (!raw) return [];
      const data = JSON.parse(raw);
      return Array.isArray(data) ? data : [];
    } catch {
      // Unreadable data: keep a copy instead of silently overwriting it on the next save.
      try { if (raw) window.localStorage.setItem(`${storageKey}:unreadable`, raw); } catch { /* nothing more to do */ }
      return [];
    }
  }

  function write(records) {
    window.localStorage.setItem(storageKey, JSON.stringify(records));
  }

  return {
    kind: 'localStorage',
    getAll: read,
    async put(record) {
      const all = await read();
      const at = all.findIndex((existing) => existing?.[keyPath] === record[keyPath]);
      if (at === -1) all.push(record);
      else all[at] = record;
      write(all);
    },
    async remove(key) {
      const all = await read();
      write(all.filter((existing) => existing?.[keyPath] !== key));
    },
    async clear() {
      window.localStorage.removeItem(storageKey);
    },
  };
}
