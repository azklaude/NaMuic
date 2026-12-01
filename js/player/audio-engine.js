/**
 * PETAL — the shared audio engine.
 *
 * One HTMLAudioElement for the whole app. Everything else (queue, controls,
 * media session, history) talks to this class and listens to its events; none
 * of them touch an <audio> element. The UI therefore always reflects what the
 * element is really doing.
 *
 * Events (CustomEvent, detail = a snapshot of the state unless noted):
 *   statechange  status, buffering or track changed
 *   metadata     duration is known
 *   timeupdate   playback position moved
 *   volumechange volume or mute changed
 *   ended        the track played to its end (once per load)
 *   error        detail = { code, message, recoverable, track }
 *
 * Statuses: idle | loading | ready | playing | paused | ended | error
 */

export const STATUS = Object.freeze({
  IDLE: 'idle',
  LOADING: 'loading',
  READY: 'ready',
  PLAYING: 'playing',
  PAUSED: 'paused',
  ENDED: 'ended',
  ERROR: 'error',
});

export const ERROR_CODES = Object.freeze({
  AUTOPLAY_BLOCKED: 'AUTOPLAY_BLOCKED',
  FILE_MISSING: 'FILE_MISSING',
  NETWORK_ERROR: 'NETWORK_ERROR',
  UNSUPPORTED_CODEC: 'UNSUPPORTED_CODEC',
  UNSUPPORTED_FORMAT: 'UNSUPPORTED_FORMAT',
  DECODE_ERROR: 'DECODE_ERROR',
  PLAY_FAILED: 'PLAY_FAILED',
  NO_TRACK: 'NO_TRACK',
});

const MIME_BY_EXTENSION = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg; codecs=opus',
  wav: 'audio/wav',
  flac: 'audio/flac',
  webm: 'audio/webm',
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function extensionOf(track) {
  return (track.extension ?? track.url?.split('?')[0].split('.').pop() ?? '').toLowerCase();
}

export class AudioEngine extends EventTarget {
  /** audioFactory exists so tests can supply a fake; the app uses the default. */
  constructor(audioFactory = () => new Audio()) {
    super();
    this.audio = audioFactory();
    this.audio.preload = 'metadata';
    this.status = STATUS.IDLE;
    this.track = null;
    this.buffering = false;
    this.error = null;
    this.pendingSeek = null;
    this.loadToken = 0;
    this.endedHandled = false;
    this.bindMediaEvents();
  }

  /* ---------- Reading state ---------- */

  get duration() {
    const { duration } = this.audio;
    if (Number.isFinite(duration) && duration > 0) return duration;
    return this.track?.duration ?? 0;
  }

  get currentTime() {
    return this.audio.currentTime || 0;
  }

  /** True while audio is playing or about to (play was requested and it is still loading). */
  get playing() {
    return !this.audio.paused && (this.status === STATUS.PLAYING || this.status === STATUS.LOADING);
  }

  get state() {
    return {
      status: this.status,
      track: this.track,
      currentTime: this.currentTime,
      duration: this.duration,
      volume: this.audio.volume,
      muted: this.audio.muted,
      buffering: this.buffering,
      error: this.error,
    };
  }

  emit(type, detail = this.state) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.emit('statechange');
  }

  /* ---------- Loading and transport ---------- */

  /**
   * Load a track. Resolves once the load has started (or failed); it does not
   * wait for the whole file. With autoplay, playback starts as soon as it can.
   * Returns { ok, error? }.
   */
  async load(track, { autoplay = false, startAt = 0 } = {}) {
    const token = ++this.loadToken;
    this.track = track;
    this.error = null;
    this.endedHandled = false;
    this.buffering = false;
    this.pendingSeek = startAt > 0 ? startAt : null;

    const mime = MIME_BY_EXTENSION[extensionOf(track)];
    if (mime && this.audio.canPlayType(mime) === '') {
      this.audio.removeAttribute('src');
      this.audio.load();
      return this.fail(ERROR_CODES.UNSUPPORTED_CODEC,
        `This browser cannot play .${extensionOf(track)} files. Try a different format such as MP3 or OGG.`, { recoverable: false });
    }

    this.status = STATUS.LOADING;
    this.audio.src = track.url;
    this.audio.load();
    this.emit('statechange'); // one announcement covers the new track and the loading status
    if (!autoplay) return { ok: true };
    const result = await this.play();
    return token === this.loadToken ? result : { ok: true };
  }

  /** Start or resume playback. Returns { ok, error? } and never rejects. */
  async play() {
    if (!this.track) return this.fail(ERROR_CODES.NO_TRACK, 'There is nothing to play yet.', { recoverable: true, keepStatus: true });
    if (this.status === STATUS.ERROR) return { ok: false, error: this.error };
    if (this.status === STATUS.ENDED) this.audio.currentTime = 0;
    const token = this.loadToken;
    try {
      await this.audio.play();
      return { ok: true };
    } catch (error) {
      if (token !== this.loadToken) return { ok: true }; // a newer load took over
      if (error?.name === 'AbortError') return { ok: true }; // interrupted by pause() or load(): not a failure
      if (error?.name === 'NotAllowedError') {
        return this.fail(ERROR_CODES.AUTOPLAY_BLOCKED,
          'Your browser blocked automatic playback. Press play to start.', { recoverable: true, keepStatus: true });
      }
      if (error?.name === 'NotSupportedError') {
        // The media element's own "error" event explains this one better (missing file vs. format).
        return { ok: false, error: this.error };
      }
      return this.fail(ERROR_CODES.PLAY_FAILED, 'This song could not be played.', { recoverable: true, keepStatus: true });
    }
  }

  pause() {
    this.audio.pause();
  }

  async toggle() {
    if (this.status === STATUS.PLAYING || (this.status === STATUS.LOADING && !this.audio.paused)) {
      this.pause();
      return { ok: true };
    }
    return this.play();
  }

  /** Move to a position in seconds. Before metadata has loaded it is applied as soon as it does. */
  seek(seconds) {
    if (!Number.isFinite(seconds)) return;
    if (this.audio.readyState < 1) {
      this.pendingSeek = Math.max(0, seconds);
      return;
    }
    const limit = this.duration || Infinity;
    this.audio.currentTime = clamp(seconds, 0, limit);
    this.endedHandled = false;
    if (this.status === STATUS.ENDED) this.setStatus(this.audio.paused ? STATUS.PAUSED : STATUS.PLAYING);
    this.emit('timeupdate');
  }

  setVolume(value) {
    if (!Number.isFinite(value)) return;
    this.audio.volume = clamp(value, 0, 1);
  }

  setMuted(muted) {
    this.audio.muted = Boolean(muted);
  }

  /** Stop and forget the current track. */
  unload() {
    this.loadToken += 1;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.track = null;
    this.error = null;
    this.buffering = false;
    this.pendingSeek = null;
    this.setStatus(STATUS.IDLE);
  }

  /* ---------- Errors ---------- */

  fail(code, message, { recoverable = false, keepStatus = false } = {}) {
    this.error = { code, message, recoverable, track: this.track };
    this.buffering = false;
    if (!keepStatus) this.status = STATUS.ERROR;
    this.emit('statechange');
    this.emit('error', this.error);
    return { ok: false, error: this.error };
  }

  /** Work out what a failed media element really means. */
  async explainMediaError() {
    const token = this.loadToken;
    const code = this.audio.error?.code;
    const track = this.track;
    if (!track) return;
    if (code === 1) return; // MEDIA_ERR_ABORTED: we changed the source ourselves
    if (code === 3) {
      this.fail(ERROR_CODES.DECODE_ERROR, 'This file seems to be damaged, or it is in a format this browser cannot decode.');
      return;
    }
    // Codes 2 and 4 look the same whether the file is missing, unreachable or unsupported. Ask the server.
    let probe;
    try {
      probe = await fetch(track.url, { method: 'HEAD', cache: 'no-store' });
    } catch {
      if (token === this.loadToken) this.fail(ERROR_CODES.NETWORK_ERROR, 'The song could not be reached. Check your connection and try again.', { recoverable: true });
      return;
    }
    if (token !== this.loadToken) return;
    if (probe.status === 404 || probe.status === 410) {
      this.fail(ERROR_CODES.FILE_MISSING, 'The audio file for this song is missing.');
    } else if (!probe.ok) {
      this.fail(ERROR_CODES.NETWORK_ERROR, `The song could not be loaded (HTTP ${probe.status}).`, { recoverable: true });
    } else {
      this.fail(ERROR_CODES.UNSUPPORTED_FORMAT, 'This browser cannot play this audio file. It may be damaged or in an unsupported format.');
    }
  }

  /* ---------- Media element events ---------- */

  bindMediaEvents() {
    const on = (type, handler) => this.audio.addEventListener(type, handler);

    on('loadedmetadata', () => {
      if (this.pendingSeek !== null) {
        this.audio.currentTime = clamp(this.pendingSeek, 0, this.duration || Infinity);
        this.pendingSeek = null;
      }
      this.emit('metadata');
      if (this.status === STATUS.LOADING) this.setStatus(this.audio.paused ? STATUS.READY : STATUS.PLAYING);
    });
    on('durationchange', () => this.emit('metadata'));
    on('canplay', () => {
      if (this.buffering) {
        this.buffering = false;
        this.emit('statechange');
      }
    });
    on('waiting', () => {
      if (this.status === STATUS.ERROR || !this.track) return;
      this.buffering = true;
      this.emit('statechange');
    });
    on('playing', () => {
      const wasBuffering = this.buffering;
      this.buffering = false;
      this.endedHandled = false;
      if (this.status !== STATUS.PLAYING) this.setStatus(STATUS.PLAYING);
      else if (wasBuffering) this.emit('statechange');
    });
    on('pause', () => {
      if (this.audio.ended || this.status === STATUS.ERROR || this.status === STATUS.IDLE || this.status === STATUS.LOADING) return;
      this.buffering = false;
      this.setStatus(STATUS.PAUSED);
    });
    on('timeupdate', () => this.emit('timeupdate'));
    on('volumechange', () => this.emit('volumechange'));
    on('ended', () => {
      if (this.endedHandled) return;
      this.endedHandled = true;
      this.buffering = false;
      this.setStatus(STATUS.ENDED);
      this.emit('ended');
    });
    on('error', () => { this.explainMediaError(); });
  }
}

/* ---------- The one shared instance ---------- */

let shared = null;

/** The app-wide engine. Created on first use, never twice. */
export function getAudioEngine() {
  if (!shared) shared = new AudioEngine();
  return shared;
}
