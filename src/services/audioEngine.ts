/**
 * audioEngine.ts — sample playback.
 *
 * Lives entirely outside React. Decoded AudioBuffers are started directly, so
 * an audition costs no render cycle and no IPC round-trip: the UI follows the
 * audio rather than the other way around.
 *
 * This file is only the playing. The rest of the engine is beside it, split
 * out because each piece failed on its own and each is easier to reason about
 * alone:
 *
 *  - `audio/contextKeeper.ts`  the output context and everything that keeps
 *                              it alive: interruption, recovery, the clock
 *                              check that catches a context lying about being
 *                              alive. Most of the hard-won code is here.
 *  - `audio/bufferCache.ts`    decoding and the buffer cache, with their own
 *                              offline context, deliberately independent of
 *                              the output.
 *  - `audio/outputWitness.ts`  the tap that reads the signal, the device
 *                              fingerprint and the idle re-arm — everything
 *                              the clock cannot see.
 *  - `audio/webkit.ts`         the WKWebView-specific tests and guards.
 *  - `audio/diagnostics.ts`    the always-on event ring behind Settings →
 *                              Audio diagnostics → Copy log.
 *  - `audio/constants.ts`      the tuning numbers, each with the failure that
 *                              chose it.
 */

import { invoke } from '@tauri-apps/api/core';
import {
  INPUT_ATTRIBUTION_MS,
  LOG_DUMP_THROTTLE_MS,
  NO_SOUND_MS,
  PREFETCH_MAX_SECONDS,
  SAMPLE_GAIN_BOOST,
  SLOW_START_MS,
} from './audio/constants';
import { lastInput } from './audio/inputClock';
import { alog, clearLog as clearLogRing, formatLog } from './audio/diagnostics';
import { clearOutputPrefs, isRunning, startOffsetFor, userActivationActive } from './audio/webkit';
import { BufferCache } from './audio/bufferCache';
import { ContextKeeper } from './audio/contextKeeper';
import { isTauri } from '../lib/tauri-core';
import { BackendEngine } from './audio/backendEngine';

// An output preference set by an older build would still be in force with
// nothing in the interface admitting it exists.
clearOutputPrefs();

class AudioEngine {
  // Bumped by every call that changes what should be audible. Anything that
  // awaits must re-check it before starting a source, or it will start a
  // sample the user has already moved on from.
  private intent = 0;
  // When sound was last asked for, and for what. Everything audible is timed
  // against this, because "it feels delayed" is not something anyone can act
  // on and a number is.
  private requestedAt = 0;
  private requestedPath: string | null = null;
  /** Has anything made a sound for `requestedPath` yet? */
  private answered = false;
  private silenceTimer: number | null = null;
  private lastDumpAt = 0;
  // Told when a dead context has been replaced, so the player can decide for
  // itself whether anything should now be playing.
  onContextRestored: (() => void) | null = null;
  /** A source started but was not heard — the player should route it elsewhere. */
  onStartFailed: ((path: string) => void) | null = null;
  private currentSource: AudioBufferSourceNode | null = null;
  // Decoded samples. Owns its own decoder, deliberately independent of the
  // output context — see audio/bufferCache.ts.
  private buffers = new BufferCache();
  private volume = 0.8;
  /**
   * Repeat the sample instead of ending it.
   *
   * `AudioBufferSourceNode.loop` does the work, which also means `onended`
   * never fires while it is on — so nothing upstream has to suppress the
   * end-of-track handling.
   */
  private looping = false;
  // The output context and its life support — see audio/contextKeeper.ts.
  // Everything it needs from here is passed in, so it can be reasoned about
  // (and repaired) without knowing anything about playback.
  private keeper = new ContextKeeper(this.buffers, {
    stopSource: () => this.stopCurrentSource(),
    currentPath: () => this.currentPath,
    isCurrentTicket: (ticket) => ticket === this.intent,
    onRestored: () => this.onContextRestored?.(),
    onStartFailed: (path) => this.onStartFailed?.(path),
    onSilentOutput: (path, peak, expected) => this.handleSilentOutput(path, peak, expected),
    expectedPeak: (path, since, windowSec) => this.bufferPeak(path, since, windowSec),
    gainValue: () => this.volume * SAMPLE_GAIN_BOOST,
  });

  // Callbacks wired up by usePlayer
  onTimeUpdate: ((time: number) => void) | null = null;
  onDuration: ((duration: number) => void) | null = null;
  onEnded: (() => void) | null = null;

  private tickerRef: number | null = null;
  private startedAt = 0;   // ctx.currentTime when playback started
  private startOffset = 0; // where in the buffer we started from

  // ─── Buffer cache ────────────────────────────────────────────────────────
  // Thin pass-throughs. The decoding itself lives in audio/bufferCache.ts.

  /** Is this sample already decoded and in memory? */
  hasBuffer(path: string): boolean {
    return this.buffers.has(path);
  }

  getBuffer(path: string): AudioBuffer | null {
    return this.buffers.get(path);
  }

  /** Kick off a background decode (no-op if already cached or decoding). */
  prefetch(path: string, durationMs?: number | null): void {
    // Same contract as the backend engine: a speculative warm passes its
    // length and gets judged against PREFETCH_MAX_SECONDS, a deliberate one
    // does not. Both engines must agree or the hover cap silently stops
    // applying in browser mode.
    if (durationMs != null && durationMs > PREFETCH_MAX_SECONDS * 1000) return;
    this.buffers.prefetch(path);
  }

  /** Ensure a buffer is ready, decoding now if needed. */
  ensureBuffer(path: string): Promise<AudioBuffer | null> {
    return this.buffers.ensure(path);
  }

  // ─── Playback ────────────────────────────────────────────────────────────

  private stopTicker() {
    if (this.tickerRef !== null) {
      window.clearInterval(this.tickerRef);
      this.tickerRef = null;
    }
  }

  private stopCurrentSource() {
    this.stopTicker();
    const src = this.currentSource;
    if (src) {
      // Null out first so the onended handler is a no-op if it fires after stop()
      this.currentSource = null;
      this.currentPath = null; // Clear path
      src.onended = null;
      try { 
        src.stop(); 
      } catch (error) { 
        // Already stopped or invalid state - this is normal during rapid navigation
      }
      try {
        src.disconnect();
      } catch (error) {
        // Already disconnected - this is normal during rapid navigation
      }
    }
  }

  private currentPath: string | null = null; // Track which path is currently playing

  // Dispatch a custom event when playback starts so UI can react immediately
  private notifyPlaybackStart(path: string) {
    window.dispatchEvent(new CustomEvent('audioEnginePlaybackStart', { 
      detail: { path } 
    }));
  }

  /**
   * Play a buffer immediately. Awaits AudioContext resume so the context is
   * guaranteed to be running before the source starts.
   * Returns true if playback started, false if buffer not cached.
   */
  async playBufferAsync(
    path: string,
    offsetSec = 0,
    stillWanted?: () => boolean,
  ): Promise<boolean> {
    const buffer = this.getBuffer(path);
    if (!buffer) {
      alog('playAsync:buffer-miss', { path });
      return false;
    }

    // Claim the output before awaiting anything, and check the claim still
    // holds afterwards. Getting a context can take hundreds of milliseconds
    // when it has to be rebuilt, which is ample time for the user to pick a
    // different sample — and starting this one then is how the wrong sample
    // gets heard.
    // Only if nothing has claimed this one already — the usual route here is
    // a sync play that bailed, and that is the instant the user actually
    // clicked, so overwriting it would hide the very delay being measured.
    if (this.requestedPath !== path) this.noteRequest(path);
    const ticket = ++this.intent;
    const ctx = await this.keeper.getCtxAsync();
    if (ticket !== this.intent) {
      alog('playAsync:superseded', { path });
      return false;
    }
    // The ticket alone was not enough. It is bumped by a *successful* start,
    // by `pause` and by `stop` — not by a click the engine refused, and not
    // by one that went to the element instead. So after a Space switch, where
    // every play parks on a resume, the user could click three more samples
    // without the ticket moving once; when the context finally came back the
    // oldest parked start was still the newest ticket and it played over the
    // top of what was on screen. The store knows what is wanted; ask it.
    if (stillWanted && !stillWanted()) {
      alog('playAsync:no-longer-wanted', { path });
      return false;
    }
    if (!isRunning(ctx)) {
      // Nothing to start into. Say so rather than starting a source that
      // cannot be heard, so the caller can route this somewhere audible.
      alog('playAsync:ctx-not-running', { path, ctxState: ctx.state });
      return false;
    }
    this.stopCurrentSource();
    alog('playAsync:start', {
      path,
      ctxState: ctx.state,
      gainValue: this.keeper.gain?.gain.value,
    });

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = this.looping;
    source.connect(this.keeper.gain!);

    this.startedAt = ctx.currentTime;
    this.startOffset = startOffsetFor(offsetSec, buffer.duration);
    this.currentPath = path; // Track the path
    this.notifyPlaybackStart(path); // Notify UI immediately

    source.start(0, this.startOffset);
    this.currentSource = source;
    this.keeper.verifyStarted(ctx, ticket);
    this.noteAudible(path, 'async');

    // Notify duration immediately
    this.onDuration?.(buffer.duration);

    // Start time ticker
    this.tickerRef = window.setInterval(() => {
      const ctx = this.keeper.getCtxSync();
      if (!ctx || !this.currentSource) return;
      const elapsed = ctx.currentTime - this.startedAt;
      const played = this.startOffset + elapsed;
      // A looping source runs past the end of the buffer, so the playhead
      // has to wrap with it rather than sticking at the right-hand edge.
      const current =
        this.looping && buffer.duration > 0
          ? played % buffer.duration
          : Math.min(buffer.duration, played);
      this.onTimeUpdate?.(current);
    }, 50);

    source.onended = () => {
      // Guard: only fire if this source is still the active one
      if (this.currentSource !== source) return;
      this.stopTicker();
      this.currentSource = null;
      this.currentPath = null; // Clear path
      this.onEnded?.();
    };

    return true;
  }

  /**
   * Synchronous play — only works if the AudioContext is already running.
   * Used by the arrow-key handler for zero-latency playback on the hot path.
   * Returns false if context isn't ready or buffer isn't cached.
   */
  playBuffer(path: string, offsetSec = 0): boolean {
    // Claimed first, before anything can bail. Every early return below used
    // to leave the ticket untouched, which let a start parked on a resume
    // from several clicks ago still look current when it finally woke up.
    const ticket = ++this.intent;
    this.noteRequest(path);
    const buffer = this.getBuffer(path);
    if (!buffer) {
      alog('playSync:buffer-miss', { path, userActivationActive: userActivationActive() });
      // The decode that follows runs outside this gesture, so it needs a live
      // context to land in — but only if there is not one already. `heal()`
      // on a healthy context goes through `recoverOutput`, which costs a
      // 120ms clock probe, and scrolling a list of uncached samples misses
      // the buffer several times a second: the capture shows `recovery:skipped`
      // every ~160ms, each one a probe of a context that was never in doubt.
      // The cost is bearable; burying the one recovery that means something
      // under dozens that do not is the real damage.
      if (!this.keeper.getCtxSync()) this.keeper.heal();
      // Buffer not cached — sync fast path can't play. Critically, if a
      // DIFFERENT asset is currently playing through this engine, stop it
      // now. Otherwise the engine reports `isActive() === true` while the
      // caller's store has switched to a new asset, and the React effect
      // in usePlayer will incorrectly "trust the engine" and never start
      // the new asset. (The "click play → nothing happens until Stop" bug.)
      if (this.currentSource && this.currentPath !== path) {
        this.stopCurrentSource();
      }
      return false;
    }

    const ctx = this.keeper.getCtxSync();
    if (!ctx) {
      // The sync path can't run when the context isn't already 'running'. This is
      // the suspected Tahoe failure point: the gesture click lands here, bails, and
      // the context only ever gets resumed later from a non-gesture async path.
      alog('playSync:ctx-not-ready', {
        path,
        ctxState: this.keeper.ctx?.state ?? 'none',
        userActivationActive: userActivationActive(),
      });
      // This click is lost to the HTML-audio fallback, but the next one need
      // not be. A click is also the context's best chance of coming back —
      // every account of this WebKit bug ends with "resume it from a gesture
      // handler" — so take it.
      this.keeper.heal();
      // Same reasoning as above — keep the engine's state honest.
      if (this.currentSource && this.currentPath !== path) {
        this.stopCurrentSource();
      }
      return false;
    }

    this.stopCurrentSource();

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = this.looping;
    source.connect(this.keeper.gain!);

    this.startedAt = ctx.currentTime;
    this.startOffset = startOffsetFor(offsetSec, buffer.duration);
    this.currentPath = path; // Track the path
    this.notifyPlaybackStart(path); // Notify UI immediately

    source.start(0, this.startOffset);
    this.currentSource = source;
    this.keeper.verifyStarted(ctx, ticket);
    this.noteAudible(path, 'sync');
    alog('playSync:start', {
      path,
      ctxState: ctx.state,
      gainValue: this.keeper.gain?.gain.value,
    });

    this.onDuration?.(buffer.duration);

    this.tickerRef = window.setInterval(() => {
      const ctx = this.keeper.getCtxSync();
      if (!ctx || !this.currentSource) return;
      const elapsed = ctx.currentTime - this.startedAt;
      const played = this.startOffset + elapsed;
      // A looping source runs past the end of the buffer, so the playhead
      // has to wrap with it rather than sticking at the right-hand edge.
      const current =
        this.looping && buffer.duration > 0
          ? played % buffer.duration
          : Math.min(buffer.duration, played);
      this.onTimeUpdate?.(current);
    }, 50);

    source.onended = () => {
      if (this.currentSource !== source) return;
      this.stopTicker();
      this.currentSource = null;
      this.currentPath = null; // Clear path
      this.onEnded?.();
    };

    return true;
  }

  pause(): number {
    this.intent += 1;
    const ctx = this.keeper.getCtxSync();
    const elapsed = ctx ? Math.max(0, ctx.currentTime - this.startedAt) : 0;
    const pausedAt = Math.max(0, this.startOffset + elapsed);
    this.stopCurrentSource();
    return pausedAt;
  }

  stop() {
    this.intent += 1;
    this.stopCurrentSource();
    this.startOffset = 0;
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.keeper.gain) this.keeper.gain.gain.value = v * SAMPLE_GAIN_BOOST;
  }

  /** Repeat what is playing, and everything started after it. */
  setLoop(on: boolean) {
    this.looping = on;
    // Takes effect on the sounding source too, so the toggle is audible
    // without restarting what the user is listening to.
    if (this.currentSource) this.currentSource.loop = on;
  }

  getCurrentTime(): number {
    const ctx = this.keeper.getCtxSync();
    if (!ctx || !this.currentSource) return 0;
    return Math.max(0, this.startOffset + (ctx.currentTime - this.startedAt));
  }

  /**
   * Is the output live *right now* — context running and its clock moving?
   *
   * The player asks before deciding where a click goes. Waiting for the
   * engine to come back is what the delay after a desktop switch actually
   * is: a rebuild, two bounded resumes and a probe, all before the first
   * sound. If the answer here is no, the element can have it immediately.
   */
  isOutputLive(): boolean {
    return this.keeper.getCtxSync() !== null;
  }

  /**
   * Note that the user has asked for a sample, now.
   *
   * Called at the top of both play paths, and by the player before it starts
   * the element, so every route to sound is measured from the same instant.
   */
  noteRequest(path: string): void {
    const now = performance.now();
    // Measure from the press, not from the moment this line finally ran.
    // Otherwise a start that the user waited a third of a second for is
    // recorded as 0ms, because by the engine's reckoning it was instant — it
    // was asked late. That gap is the one part of "it feels delayed" the
    // instrumentation could not see, and it is logged separately so the two
    // halves of the wait can be told apart.
    const pressedAt = lastInput();
    const queued = now - pressedAt;
    const attributable = pressedAt > 0 && queued >= 0 && queued < INPUT_ATTRIBUTION_MS;
    this.requestedAt = attributable ? pressedAt : now;
    if (attributable && queued >= 1) alog('start:queued', { path, ms: Math.round(queued) });
    this.requestedPath = path;
    this.answered = false;
    if (this.silenceTimer !== null) clearTimeout(this.silenceTimer);
    // Silence used to be the one failure that left nothing behind. Every
    // other outcome logs itself: a start is timed, a slow one dumps the ring.
    // A click that simply produced no sound reached none of that code, so the
    // report "I clicked a sample and nothing played, the next one was fine"
    // had no evidence at all behind it. Now it does.
    this.silenceTimer = window.setTimeout(() => {
      this.silenceTimer = null;
      if (this.answered || this.requestedPath !== path) return;
      alog('start:silent', { path, ms: Math.round(performance.now() - this.requestedAt) });
      this.dumpLog('no sound');
    }, NO_SOUND_MS);
  }

  /**
   * Note that sound actually began, and how it got there.
   *
   * `via` is the whole point: 'sync' is the instant path, 'async' means the
   * context had to be woken first, 'element' means the engine could not take
   * it at all. A delay complaint is one of those three with a number on it.
   */
  noteAudible(path: string, via: 'sync' | 'async' | 'element'): void {
    // A second start for a request that has already been answered is a new
    // sound, not a late one. Scrubbing a waveform restarts the same path
    // several times a second through `registerSeek`, and measuring every one
    // of those from the original click reported `start:audible ms:4486` for a
    // sample nobody waited four seconds for — and dumped the ring as a slow
    // start while it was at it. Re-arm the clock instead of inventing a delay.
    if (this.answered && this.requestedPath === path) this.requestedAt = performance.now();
    if (this.requestedPath === path) this.answered = true;
    const ms = this.requestedPath === path ? Math.round(performance.now() - this.requestedAt) : -1;
    // The one segment none of this can see is everything after `start()`.
    // When the press-to-start path measures 0ms and the user still hears a
    // delay, the remaining suspect is the device, and these two are the only
    // numbers the platform offers about it.
    //
    // They are worth logging on every start because a figure that cannot be
    // true is itself the evidence. A USB interface reporting 0.29ms of output
    // latency is not a fast interface, it is a context that has not measured
    // real hardware — the same reading the context in the silent capture
    // carried while every other instrument called it healthy. Earlier logs
    // from this machine show 15.8ms, which is what a real one looks like.
    const ctx = this.keeper.ctx;
    alog('start:audible', {
      path,
      via,
      ms,
      outLatMs: ctx ? Number((ctx.outputLatency * 1000).toFixed(2)) : null,
      baseLatMs: ctx ? Number((ctx.baseLatency * 1000).toFixed(2)) : null,
    });
    if (ms >= SLOW_START_MS) this.dumpLog(`slow-start ${via} ${ms}ms`);
  }

  /**
   * Loudest sample in the decoded buffer over the span one tap read covers.
   *
   * Read from `startOffset` rather than from zero, because a click into a
   * waveform starts partway in and comparing the tap against the top of the
   * file would call every such start a failure.
   */
  private bufferPeak(path: string, sinceStartSec: number, windowSec: number): number | null {
    const buffer = this.getBuffer(path);
    if (!buffer) return null;
    // Past the end of the sample nothing should be coming out, so nothing is
    // missing when nothing does. Holding an arrow key parks the playhead just
    // before the end and restarts there, which is a run of starts that are
    // over before the first read — every one of them a false silence if the
    // expected level were clamped to the last frames instead of saying zero.
    if (this.startOffset + sinceStartSec > buffer.duration) return 0;
    const rate = buffer.sampleRate;
    const to = Math.min(buffer.length, Math.ceil((this.startOffset + sinceStartSec) * rate));
    const from = Math.max(0, to - Math.ceil(windowSec * rate));
    if (to <= from) return 0;
    let peak = 0;
    for (let c = 0; c < buffer.numberOfChannels; c += 1) {
      const data = buffer.getChannelData(c);
      for (let i = from; i < to; i += 1) {
        const v = data[i] < 0 ? -data[i] : data[i];
        if (v > peak) peak = v;
      }
    }
    return peak;
  }

  /**
   * A source started, the clock moved, and nothing came out.
   *
   * This event could not happen before the output tap existed: by every
   * measure the engine had, such a click was a success, and it is the exact
   * shape of the report that survived four releases of recovery work.
   *
   * Deliberately not re-routed to the element from here. The witness answers
   * two thirds of a second after the click, and restarting the sample then
   * would be a jarring second attack on the quiet intro that is the obvious
   * false positive. A re-check is the honest response: `recoverOutput`
   * compares the device fingerprint, and if the default output moved while
   * the app was away it rebuilds on the right one — after which the player
   * replays a request this recent of its own accord.
   */
  private handleSilentOutput(path: string, peak: number, expected: number): void {
    alog('output:silent', {
      path,
      peak: Number(peak.toFixed(5)),
      expected: Number(expected.toFixed(5)),
    });
    this.dumpLog('silent output');
    void this.keeper.recoverOutput();
  }

  /**
   * Write the event ring to `<app data>/audio-log.txt`.
   *
   * Throttled, and deliberately automatic: asking someone to reproduce a bug
   * and then copy a log before they restart is asking them to be a debugger
   * while they are trying to make music.
   */
  private dumpLog(reason: string): void {
    const now = performance.now();
    if (now - this.lastDumpAt < LOG_DUMP_THROTTLE_MS) return;
    this.lastDumpAt = now;
    const text = `\n===== ${new Date().toISOString()} ${reason}\n${this.recentLog()}`;
    invoke('append_audio_log', { text }).catch(() => {
      // Browser mode, or the command is missing — the in-memory ring and the
      // Copy log button still work.
    });
  }

  isActive(): boolean {
    return this.currentSource !== null;
  }

  /** Check if the engine is currently playing a specific path */
  isPlayingPath(path: string): boolean {
    return this.currentSource !== null && this.currentPath === path;
  }

  /** Get the path currently being played, or null if nothing is playing */
  getCurrentPath(): string | null {
    return this.currentPath;
  }

  /** Pre-decode the surrounding tracks so they're ready before the user gets there */
  prefetchAround(
    assets: { path: string; type: string; durationMs?: number | null }[],
    currentIndex: number,
  ): void {
    this.buffers.prefetchAround(assets, currentIndex);
  }

  /** Check if a buffer is already cached and ready for immediate playback */
  /**
   * Declines MIDI, so the caller falls back to its own Web Audio synth.
   *
   * The boolean is the same contract `playBuffer` uses: false means this
   * engine did not take it and somebody else must.
   */
  playMidi(): boolean {
    return false;
  }

  /** This engine can hand a sample it cannot start to the HTML element. */
  readonly elementFallback = true;

  isBufferCached(path: string): boolean {
    return this.buffers.has(path);
  }

  /** Get cache statistics for debugging */
  getCacheStats(): { size: number; maxSize: number; paths: string[] } {
    return this.buffers.stats();
  }

  /**
   * One-shot snapshot of the engine's audio state. Surfaced in Settings →
   * Audio diagnostics so an affected user can report it without devtools.
   * `ctxState: 'running'` + a non-zero gain on a machine with no sound is the
   * fingerprint of the "context muted despite running" hypothesis.
   */
  /**
   * Record an event in the ring from outside the engine.
   *
   * The player knows something the engine cannot: which sample the interface
   * is actually showing. A start that disagrees with it is the wrong-sample
   * bug happening, and this is what makes it visible in the log rather than
   * only to the user's ears.
   */
  note(event: string, data?: Record<string, unknown>): void {
    alog(event, data);
  }

  /** The recent audio event ring, oldest first, as plain text. */
  recentLog(): string {
    return formatLog(`# stack audio\n# ${JSON.stringify(this.debugSnapshot())}\n`);
  }

  /** Drop every recorded event, so the next reproduction starts from nothing. */
  clearLog(): void {
    clearLogRing();
    alog('log:cleared');
  }

  debugSnapshot(): {
    ctxExists: boolean;
    ctxState: AudioContextState | 'none';
    sampleRate: number | null;
    baseLatency: number | null;
    outputLatency: number | null;
    gainValue: number | null;
    volume: number;
    currentPath: string | null;
    cacheSize: number;
    /** What those buffers weigh. The count says nothing about the cost. */
    cacheBytes: number;
    userActivationActive: boolean | null;
    /** How long since the clock was last seen to advance; null if never. */
    clockAgeMs: number | null;
    /** Loudest sample crossing the output tap right now; null without one. */
    outputPeak: number | null;
    /** The device the context proved itself on; null until a start was heard. */
    outputDevice: string | null;
    recovering: boolean;
    /** Which engine produced this. The rows worth showing differ. */
    backend: boolean;
  } {
    const ctx = this.keeper.ctx;
    return {
      ctxExists: !!ctx,
      ctxState: ctx ? ctx.state : 'none',
      sampleRate: ctx ? ctx.sampleRate : null,
      baseLatency: ctx ? ctx.baseLatency ?? null : null,
      outputLatency:
        ctx && 'outputLatency' in ctx
          ? (ctx as AudioContext & { outputLatency: number }).outputLatency
          : null,
      gainValue: this.keeper.gain ? this.keeper.gain.gain.value : null,
      volume: this.volume,
      currentPath: this.currentPath,
      cacheSize: this.buffers.size,
      cacheBytes: this.buffers.byteSize,
      userActivationActive: userActivationActive(),
      clockAgeMs: this.keeper.clockAgeMs(),
      outputPeak: this.keeper.outputPeak(),
      outputDevice: this.keeper.outputDevice(),
      recovering: this.keeper.repairing,
      backend: false,
    };
  }

  /**
   * Play a 1s 440Hz test tone straight to the destination, bypassing the buffer
   * cache and decode path. Isolates the output layer: if this is silent too, the
   * AudioContext itself is muted; if audible, the problem is upstream (decode/gain).
   * Returns the context state so the caller can display it.
   */
  async playTestTone(): Promise<AudioContextState> {
    const ctx = await this.keeper.getCtxAsync();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 440;
    gain.gain.value = 0.2;
    osc.connect(gain);
    gain.connect(ctx.destination);
    const now = ctx.currentTime;
    osc.start(now);
    osc.stop(now + 1);
    alog('testTone', { ctxState: ctx.state, userActivationActive: userActivationActive() });
    return ctx.state;
  }

  /** Clear all cached buffers - used when folders are deleted */
  clearCache(): void {
    this.buffers.clear();
    alog('cache:cleared');
  }

  /** Clear cached buffers for specific paths — for files that left the disk. */
  clearCacheForPaths(paths: string[]): void {
    const cleared = this.buffers.clearPaths(paths);
    if (cleared > 0) alog('cache:cleared-paths', { cleared });
  }

  /** Ensure AudioContext is ready for immediate playback - call this during rapid navigation */
  async ensureContextReady(): Promise<void> {
    try {
      await this.keeper.getCtxAsync();
    } catch (error) {
      console.warn('Failed to prepare AudioContext:', error);
    }
  }
}

// Singleton — one engine for the whole app
/**
 * One of two engines, chosen once.
 *
 * In the desktop app the output device belongs to Rust. On WKWebView an
 * `AudioContext` will sit in `running`, keep its clock honest, report an
 * unchanged device and show signal on a tap inside its own graph while
 * rendering to nothing, and the analyser that would catch it is before the
 * destination by construction — so nothing measurable from in here separates
 * that state from health. Four releases of detection and rebuild logic were
 * written against it and each was routed around.
 *
 * Browser mode keeps the Web Audio engine, and must: the library is served
 * over the network there, and the speakers attached to the machine running
 * this process are not the ones the listener is sitting in front of.
 */
export const audioEngine: AudioEngine | BackendEngine = isTauri
  ? new BackendEngine()
  : new AudioEngine();
