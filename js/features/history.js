/**
 * PETAL — listening history ("recently played").
 *
 * What counts as a play: a song is recorded once it has really been listened
 * to for half its length, but never fewer than 5 seconds and never more than
 * 30. Skipping around, seeking and pausing do not count as listening. A song
 * that plays to its end counts if at least half of it was heard.
 *
 * What is not recorded twice: if the newest record is the same song and less
 * than a minute old, a new play of it is ignored (Repeat One on a short song
 * would otherwise fill the list).
 *
 * The list keeps the 500 most recent plays.
 */
import * as database from '../data/database.js';
import { createLocalRepository } from '../data/local-store.js';
import * as manifest from '../data/manifest-loader.js';
import { getAudioEngine } from '../player/audio-engine.js';

export const HISTORY_STORAGE_KEY = 'petal:history';
export const MAX_RECORDS = 500;
export const MIN_LISTEN_SECONDS = 5;
export const MAX_LISTEN_SECONDS = 30;
export const DUPLICATE_WINDOW_MS = 60 * 1000;
const MAX_TIME_STEP = 2; // a jump bigger than this between time updates is a seek, not listening

export const historyEvents = new EventTarget();

let repo = null;
let records = []; // newest first: { id, trackId, playedAt }
let ready = null;
let writeChain = Promise.resolve();
let sequence = 0;

const valid = (record) => record && typeof record.trackId === 'string' && record.trackId !== '' && Number.isFinite(record.playedAt);

function changed() {
  historyEvents.dispatchEvent(new Event('change'));
}

function persist(task) {
  const run = writeChain.then(task);
  writeChain = run.catch(() => {}); // history is nice to have: a failed save never disturbs listening
  return run;
}

/** Ids are time-ordered and unique even for plays recorded in the same millisecond. */
function nextId(playedAt) {
  sequence = (sequence + 1) % 1000;
  return playedAt * 1000 + sequence;
}

/** How long a song has to be listened to before it counts. */
export function listenThreshold(duration) {
  if (!Number.isFinite(duration) || duration <= 0) return MAX_LISTEN_SECONDS;
  return Math.min(MAX_LISTEN_SECONDS, Math.max(MIN_LISTEN_SECONDS, duration / 2));
}

/* ---------- Reading ---------- */

/** All valid records, newest first. */
export const getHistory = () => records.slice();

/** The songs played most recently, each once, newest first. Songs no longer in the library are skipped. */
export function getRecentTracks(limit = 10) {
  const seen = new Set();
  const tracks = [];
  for (const record of records) {
    if (seen.has(record.trackId)) continue;
    seen.add(record.trackId);
    const track = manifest.getTrackById(record.trackId);
    if (track) tracks.push(track);
    if (tracks.length >= limit) break;
  }
  return tracks;
}

/* ---------- Recording ---------- */

/** Add a play. Returns true if it was recorded, false if it was a duplicate or invalid. */
export async function recordPlay(trackId) {
  await ready;
  if (typeof trackId !== 'string' || trackId === '') return false;
  const now = Date.now();
  const newest = records[0];
  if (newest && newest.trackId === trackId && now - newest.playedAt < DUPLICATE_WINDOW_MS) return false;
  const record = { id: nextId(now), trackId, playedAt: now };
  records.unshift(record);
  const excess = records.splice(MAX_RECORDS);
  changed();
  persist(async () => {
    await repo.put(record);
    for (const old of excess) await repo.remove(old.id);
  }).catch(() => {});
  return true;
}

export async function clearHistory() {
  await ready;
  const previous = records;
  records = [];
  changed();
  try {
    await persist(() => repo.clear());
    return true;
  } catch {
    records = previous;
    changed();
    return false;
  }
}

/* ---------- Watching playback ---------- */

function watchPlayback() {
  const engine = getAudioEngine();
  let currentId = null;
  let lastTime = 0;
  let listened = 0;
  let recorded = false;

  const startOver = (time = 0) => {
    listened = 0;
    recorded = false;
    lastTime = time;
  };

  const maybeRecord = (force = false) => {
    if (recorded || !currentId) return;
    const duration = engine.duration;
    const enough = listened >= listenThreshold(duration) || (force && duration > 0 && listened >= duration / 2);
    if (!enough) return;
    recorded = true;
    recordPlay(currentId);
  };

  engine.addEventListener('statechange', () => {
    const id = engine.track?.id ?? null;
    if (id !== currentId) {
      currentId = id;
      startOver(engine.currentTime);
    }
  });
  engine.addEventListener('timeupdate', () => {
    if (!currentId || engine.status !== 'playing') {
      lastTime = engine.currentTime;
      return;
    }
    const delta = engine.currentTime - lastTime;
    lastTime = engine.currentTime;
    if (delta > 0 && delta <= MAX_TIME_STEP) listened += delta;
    maybeRecord();
  });
  engine.addEventListener('ended', () => {
    maybeRecord(true);
    startOver(0); // a repeat or replay is a new play
  });
}

/* ---------- Start-up ---------- */

export function init() {
  if (ready) return ready;
  ready = (async () => {
    repo = (await database.createRepository('history')) ?? createLocalRepository(HISTORY_STORAGE_KEY, 'id');
    records = (await repo.getAll()).filter(valid).sort((a, b) => b.playedAt - a.playedAt || b.id - a.id).slice(0, MAX_RECORDS);
    watchPlayback();
    changed();
  })().catch((error) => {
    console.error('Listening history could not be loaded', error);
    repo = createLocalRepository(HISTORY_STORAGE_KEY, 'id');
  });
  return ready;
}
