/**
 * PETAL — play queue. Pure logic: no DOM, no audio.
 *
 * Two lists are kept:
 *   items  the queue in its own order (what you built or opened)
 *   order  the order tracks will actually play (items, or a shuffled copy)
 * `pos` points into `order`. Without shuffle, order === items, so playback is
 * fully deterministic. Ids are unique within a queue.
 *
 * Tracks that cannot play (file missing, removed from the manifest) are
 * skipped by next()/previous() using the isAvailable(id) callback, and a full
 * pass over the queue is the most any search will do, so nothing can loop forever.
 *
 * Fires "change" with a snapshot (plus { reason, currentRemoved }).
 */

export const REPEAT = Object.freeze({ OFF: 'off', ALL: 'all', ONE: 'one' });

export class Queue extends EventTarget {
  /**
   * random: () => number in [0, 1), injectable so shuffle is testable.
   * isAvailable: (id) => boolean.
   */
  constructor({ random = Math.random, isAvailable = () => true } = {}) {
    super();
    this.random = random;
    this.isAvailable = isAvailable;
    this.items = [];
    this.order = [];
    this.pos = -1;
    this.shuffle = false;
    this.repeat = REPEAT.OFF;
  }

  /* ---------- Reading ---------- */

  get length() {
    return this.order.length;
  }

  current() {
    return this.order[this.pos] ?? null;
  }

  /** What plays after the current track, in play order. */
  upNext() {
    return this.order.slice(this.pos + 1);
  }

  has(id) {
    return this.items.includes(id);
  }

  snapshot(extra = {}) {
    return {
      ids: this.order.slice(),
      index: this.current() === null ? -1 : this.pos,
      currentId: this.current(),
      shuffle: this.shuffle,
      repeat: this.repeat,
      length: this.order.length,
      ...extra,
    };
  }

  emit(reason, extra = {}) {
    this.dispatchEvent(new CustomEvent('change', { detail: this.snapshot({ reason, ...extra }) }));
  }

  /* ---------- Building the queue ---------- */

  /** Replace the queue. startIndex says which entry of ids plays first. */
  setQueue(ids, startIndex = 0) {
    const unique = [...new Set(ids)];
    const startId = ids[startIndex] ?? unique[0] ?? null;
    this.items = unique;
    if (this.shuffle) {
      this.order = startId === null ? [] : [startId, ...this.shuffled(unique.filter((id) => id !== startId))];
      this.pos = startId === null ? -1 : 0;
    } else {
      this.order = unique.slice();
      this.pos = startId === null ? -1 : unique.indexOf(startId);
    }
    this.emit('set');
  }

  /** Add to the end, or right after the current track with { next: true }. Returns false if it was already queued. */
  add(id, { next = false } = {}) {
    if (this.has(id)) {
      if (!next) return false;
      this.moveAfterCurrent(id);
      return true;
    }
    if (next && this.pos >= 0) this.order.splice(this.pos + 1, 0, id);
    else this.order.push(id);
    // Without shuffle the list order IS the play order; with shuffle a new track goes last in the list.
    if (this.shuffle) this.items.push(id);
    else this.items = this.order.slice();
    if (this.pos < 0) this.pos = 0;
    this.emit('add');
    return true;
  }

  moveAfterCurrent(id) {
    const currentId = this.current();
    if (currentId === null || id === currentId) return;
    this.order.splice(this.order.indexOf(id), 1);
    this.order.splice(this.order.indexOf(currentId) + 1, 0, id);
    this.pos = this.order.indexOf(currentId);
    if (!this.shuffle) this.items = this.order.slice();
    this.emit('move');
  }

  /**
   * Remove a track. If it was the current one, currentRemoved is true and
   * pos then points at whatever plays next (or past the end).
   */
  remove(id) {
    const at = this.order.indexOf(id);
    if (at === -1) return false;
    const currentRemoved = at === this.pos;
    this.order.splice(at, 1);
    this.items.splice(this.items.indexOf(id), 1);
    if (at < this.pos) this.pos -= 1;
    if (this.order.length === 0) this.pos = -1;
    this.emit('remove', { currentRemoved });
    return true;
  }

  /** Move an entry of the visible (play-order) queue to another place. */
  move(from, to) {
    const last = this.order.length - 1;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from > last || to > last || from === to) return false;
    const currentId = this.current();
    const [moved] = this.order.splice(from, 1);
    this.order.splice(to, 0, moved);
    this.pos = currentId === null ? -1 : this.order.indexOf(currentId);
    if (!this.shuffle) this.items = this.order.slice();
    this.emit('move');
    return true;
  }

  clear() {
    this.items = [];
    this.order = [];
    this.pos = -1;
    this.emit('clear');
  }

  /** Make an entry of the queue the current one. Returns its id, or null. */
  jumpTo(idOrIndex) {
    const at = typeof idOrIndex === 'number' ? idOrIndex : this.order.indexOf(idOrIndex);
    if (!Number.isInteger(at) || at < 0 || at >= this.order.length) return null;
    this.pos = at;
    this.emit('jump');
    return this.current();
  }

  /* ---------- Moving through it ---------- */

  /**
   * The id to play next, or null when the queue has run out.
   * auto: true when a track ended by itself (Repeat One then replays it).
   */
  next({ auto = false } = {}) {
    if (!this.order.length) return null;
    if (auto && this.repeat === REPEAT.ONE && this.current() !== null && this.isAvailable(this.current())) return this.current();

    for (let at = this.pos + 1; at < this.order.length; at += 1) {
      if (this.isAvailable(this.order[at])) return this.land(at, 'next');
    }
    if (this.repeat !== REPEAT.ALL) return null;

    // Wrap around for Repeat All. A shuffled queue is reshuffled so each pass differs.
    const lastId = this.current();
    if (this.shuffle) {
      this.order = this.shuffled(this.order);
      if (this.order.length > 1 && this.order[0] === lastId) {
        const swap = 1 + Math.floor(this.random() * (this.order.length - 1));
        [this.order[0], this.order[swap]] = [this.order[swap], this.order[0]];
      }
    }
    for (let at = 0; at < this.order.length; at += 1) {
      if (this.isAvailable(this.order[at])) return this.land(at, 'wrap');
    }
    return null;
  }

  /** The id to play before the current one, or null if there is none (the caller restarts the current track). */
  previous() {
    if (!this.order.length) return null;
    for (let at = this.pos - 1; at >= 0; at -= 1) {
      if (this.isAvailable(this.order[at])) return this.land(at, 'previous');
    }
    if (this.repeat !== REPEAT.ALL) return null;
    for (let at = this.order.length - 1; at > this.pos; at -= 1) {
      if (this.isAvailable(this.order[at])) return this.land(at, 'previous');
    }
    return null;
  }

  land(at, reason) {
    this.pos = at;
    this.emit(reason);
    return this.order[at];
  }

  /* ---------- Shuffle and repeat ---------- */

  setShuffle(on) {
    const enable = Boolean(on);
    if (enable === this.shuffle) return;
    const currentId = this.current();
    this.shuffle = enable;
    if (enable) {
      const rest = this.items.filter((id) => id !== currentId);
      this.order = currentId === null ? this.shuffled(this.items) : [currentId, ...this.shuffled(rest)];
      this.pos = this.order.length ? 0 : -1;
    } else {
      this.order = this.items.slice();
      this.pos = currentId === null ? (this.order.length ? 0 : -1) : this.order.indexOf(currentId);
    }
    this.emit('shuffle');
  }

  setRepeat(mode) {
    if (!Object.values(REPEAT).includes(mode) || mode === this.repeat) return;
    this.repeat = mode;
    this.emit('repeat');
  }

  /** Off -> All -> One -> Off */
  cycleRepeat() {
    const modes = [REPEAT.OFF, REPEAT.ALL, REPEAT.ONE];
    this.setRepeat(modes[(modes.indexOf(this.repeat) + 1) % modes.length]);
    return this.repeat;
  }

  /** Fisher–Yates on a copy. */
  shuffled(list) {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(this.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }
}
