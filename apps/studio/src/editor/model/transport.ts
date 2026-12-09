import type { EditorSession } from "../session";
import { timelineScrubSeconds, timelineStepSeconds } from "../timeline-transport";
import { tr } from "../i18n";

/** The timeline the playhead belongs to. Only one timeline view binds the transport at a time. */
export interface TransportTarget {
  readonly sceneId: string;
  readonly timelineId: string;
  readonly duration: number;
  readonly frameRate: number;
}

export interface TransportSnapshot {
  readonly previewWidth: number;
  readonly range: { start: number; end?: number; repeat: boolean };
  readonly target: TransportTarget | null;
  /** Playhead position inside `target`. Independent of the selection. */
  readonly seconds: number;
  /** The studio clock is advancing the playhead through sampled frames. */
  readonly scrubbing: boolean;
  /** The runtime is playing the story (manual playback). */
  readonly running: boolean;
  readonly playing: boolean;
  readonly ready: boolean;
  readonly error: string;
}

interface SampleLoop {
  readonly controller: AbortController;
  pending?: number;
  running: boolean;
}

/**
 * Owns the single playhead and every playback request that leaves the editor.
 *
 * Timeline playback runs from the playhead by sampling the stage frame by frame, so it works for any position inside
 * a timeline. Story playback (Run) keeps using the runtime's own command-index navigation.
 */
export class PreviewTransport {
  private state: TransportSnapshot = {
    previewWidth: 640,
    range: { start: 0, repeat: false },
    target: null,
    seconds: 0,
    scrubbing: false,
    running: false,
    playing: false,
    ready: false,
    error: "",
  };
  private readonly listeners = new Set<() => void>();
  private readonly positions = new Map<string, number>();
  private loop: SampleLoop | undefined;
  private sampled = false;
  private readonly sampledTimelines = new Set<string>();
  private frame = 0;
  private clock: { startedAt?: number; origin: number } | undefined;
  private readonly unsubscribe: () => void;

  constructor(private readonly session: EditorSession) {
    this.unsubscribe = session.subscribe(() => this.sync());
  }

  getSnapshot = (): TransportSnapshot => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(patch: Partial<TransportSnapshot>) {
    const next = { ...this.state, ...patch };
    next.playing = next.scrubbing || next.running;
    if (
      Object.keys(next).every(
        (key) => next[key as keyof TransportSnapshot] === this.state[key as keyof TransportSnapshot],
      )
    )
      return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  private sync() {
    const snapshot = this.session.getSnapshot();
    const ready = Boolean(snapshot.preview?.ready && !snapshot.compiling);
    const running = Boolean(snapshot.preview?.playing);
    if (running && this.clock) this.stopClock();
    this.publish({ ready, running });
  }

  get showingTimelineFrame(): boolean {
    return this.sampled && !!this.state.target;
  }

  suspendSampling(): void {
    this.stopClock();
    this.cancelSampling();
    this.publish({ ready: false, error: "" });
  }

  /** Repaint only after the new preview provider has accepted the edited scene. */
  restoreFrame(): boolean {
    if (!this.sampled || !this.state.target) return false;
    if (!this.clock && !this.state.running && this.state.ready) this.sample(this.state.seconds);
    return true;
  }

  /** Binds the playhead to the timeline on screen; pass `null` when no timeline is shown. */
  bind(target: TransportTarget | null): void {
    const current = this.state.target;
    if (
      current &&
      target &&
      current.sceneId === target.sceneId &&
      current.timelineId === target.timelineId &&
      current.duration === target.duration &&
      current.frameRate === target.frameRate
    )
      return;
    if (current && (!target || current.timelineId !== target.timelineId)) {
      this.positions.set(current.timelineId, this.state.seconds);
      this.stopClock();
      this.cancelSampling();
      if (this.sampled) {
        this.sampledTimelines.add(current.timelineId);
        this.session.clearTimelineSample();
      }
      this.sampled = false;
    }
    if (!target) {
      this.publish({ target: null, seconds: 0, scrubbing: false, error: "" });
      return;
    }
    const remembered =
      current?.timelineId === target.timelineId ? this.state.seconds : this.positions.get(target.timelineId);
    const previous = this.state.range;
    const range =
      current?.timelineId !== target.timelineId || previous.start >= target.duration
        ? { start: 0, repeat: false }
        : { ...previous, ...(previous.end === undefined ? {} : { end: Math.min(previous.end, target.duration) }) };
    this.publish({ target, range, seconds: Math.min(target.duration, Math.max(0, remembered ?? 0)) });
    if (current?.timelineId !== target.timelineId && this.sampledTimelines.has(target.timelineId)) {
      this.sampled = true;
      this.restoreFrame();
    }
  }

  /** Moves the playhead and shows that frame. Never changes the selection. */
  seek(seconds: number): void {
    const target = this.state.target;
    if (!target) return;
    this.stopClock();
    const time = timelineScrubSeconds(seconds, target.duration, target.frameRate);
    this.publish({ seconds: time });
    this.sample(time);
  }

  step(direction: -1 | 1, secondsStep?: number): void {
    const target = this.state.target;
    if (!target) return;
    this.seek(
      secondsStep === undefined
        ? timelineStepSeconds(this.state.seconds, direction, target.frameRate)
        : this.state.seconds + direction * secondsStep,
    );
  }

  markRange(action: "in" | "out" | "repeat" | "clear"): void {
    const { target, range, seconds } = this.state;
    if (!target) return;
    if (action === "clear") this.publish({ range: { start: 0, repeat: false } });
    if (action === "repeat") this.publish({ range: { ...range, repeat: !range.repeat } });
    if (action === "in" && seconds < target.duration)
      this.publish({
        range: {
          start: seconds,
          repeat: range.repeat,
          ...(range.end && range.end > seconds ? { end: range.end } : {}),
        },
      });
    if (action === "out" && seconds > 0)
      this.publish({ range: { start: range.start < seconds ? range.start : 0, end: seconds, repeat: range.repeat } });
  }

  setPreviewWidth(previewWidth: number): void {
    if (this.state.previewWidth === previewWidth) return;
    this.publish({ previewWidth });
    if (this.state.target) this.seek(this.state.seconds);
  }

  seekStart(): void {
    this.seek(0);
  }

  seekEnd(): void {
    if (this.state.target) this.seek(this.state.target.duration);
  }

  /** Plays the bound timeline from the playhead; without a timeline, resumes story playback. */
  play(): void {
    const target = this.state.target;
    if (!target) {
      this.resumeStory();
      return;
    }
    if (!this.state.ready || this.clock) return;
    const frame = 1 / target.frameRate;
    const range = this.state.range;
    const origin =
      range.repeat && (this.state.seconds < range.start || this.state.seconds >= (range.end ?? target.duration) - frame)
        ? range.start
        : this.state.seconds >= target.duration - frame
          ? 0
          : this.state.seconds;
    if (this.state.running) void this.session.pausePreview();
    this.clock = { origin };
    this.publish({ scrubbing: true, seconds: origin, error: "" });
    this.sample(origin);
    const tick = (now: number) => {
      const clock = this.clock;
      const bound = this.state.target;
      if (!clock || !bound) return;
      if (clock.startedAt === undefined) {
        this.frame = requestAnimationFrame(tick);
        return;
      }
      const elapsed = Math.max(0, now - clock.startedAt) / 1000;
      const range = this.state.range;
      const end = range.end ?? bound.duration;
      if (range.repeat && end > range.start && clock.origin + elapsed >= end) {
        this.clock = { origin: range.start };
        this.publish({ seconds: range.start });
        this.sample(range.start);
        this.frame = requestAnimationFrame(tick);
        return;
      }
      const seconds = Math.min(bound.duration, clock.origin + elapsed);
      if (seconds >= bound.duration || seconds - this.state.seconds >= 1 / bound.frameRate) {
        this.publish({ seconds });
        this.sample(seconds);
      }
      if (seconds >= bound.duration) this.stopClock();
      else this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  pause(): void {
    const sampling = Boolean(this.clock);
    this.stopClock();
    if (sampling) this.sample(this.state.seconds);
    if (this.state.running) void this.session.pausePreview();
  }

  toggle(): void {
    if (this.state.playing) this.pause();
    else this.play();
  }

  /** Manual story playback from the start of the scene. */
  restartStory(): void {
    this.releaseStage();
    void this.session.restartPreview();
  }

  /** Manual story playback continuing from the runtime's current command. */
  resumeStory(): void {
    this.releaseStage();
    void this.session.resumePreview();
  }

  /** Manual story playback from a statement. */
  runFrom(nodeId: string): void {
    this.releaseStage();
    void this.session.previewAt(nodeId, true);
  }

  /** Shows the runtime state at a statement without starting playback. */
  cue(nodeId: string): void {
    this.releaseStage();
    void this.session.previewAt(nodeId, false);
  }

  /** Shows the runtime state at a command index of the compiled story. */
  cueIndex(index: number): void {
    this.releaseStage();
    void this.session.seekPreview(index);
  }

  dispose(): void {
    this.stopClock();
    this.cancelSampling();
    this.unsubscribe();
    this.listeners.clear();
  }

  releaseStage() {
    if (this.state.target) this.sampledTimelines.delete(this.state.target.timelineId);
    this.stopClock();
    this.cancelSampling();
    if (this.sampled) this.session.clearTimelineSample();
    this.sampled = false;
  }

  private stopClock() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (!this.clock) return;
    this.clock = undefined;
    this.publish({ scrubbing: false });
  }

  private cancelSampling() {
    this.loop?.controller.abort();
    this.loop = undefined;
  }

  /** Coalesces requests: while one frame renders, only the latest requested time is kept. */
  private sample(seconds: number) {
    const target = this.state.target;
    if (!target || !this.state.ready) return;
    const loop = (this.loop ??= { controller: new AbortController(), running: false });
    loop.pending = seconds;
    this.sampled = true;
    if (loop.running) return;
    loop.running = true;
    void (async () => {
      while (loop.pending !== undefined && !loop.controller.signal.aborted) {
        const time = loop.pending;
        loop.pending = undefined;
        try {
          const clock = this.clock;
          await this.session.sampleTimeline(target.timelineId, time, loop.controller.signal, Boolean(clock));
          if (clock && clock === this.clock && clock.startedAt === undefined) clock.startedAt = performance.now();
          if (!loop.controller.signal.aborted && loop.pending === undefined && this.state.error)
            this.publish({ error: "" });
        } catch (error) {
          if (loop.controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) continue;
          this.stopClock();
          this.publish({ error: tr(error instanceof Error ? error.message : String(error)) });
        }
      }
      loop.running = false;
    })();
  }
}
