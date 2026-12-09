import { VEGA_ADV_OPCODE, VEGA_SYSTEM_OPCODE } from "@haneoka/vega-protocol";
import type { VegaPreviewBreakpoint, VegaPreviewEvent } from "@haneoka/altair-preview-client";
import {
  parseAltairProjectDocument,
  type AltairAuthoredNode,
  type JsonObject,
  type JsonValue,
  type StoryProject,
} from "@haneoka/altair";
import type { CompileVegaPreviewStoryResult } from "@haneoka/altair-plugin-vega-preview";
import type { StudioPreviewBridge } from "../preview-bridge";
import type { EditorSession } from "./session";
import type { ExportRoute, RouteAnswer, RoutePrompt } from "./export-route";
import { NATIVE_PROJECT_PATH, nativeStatements } from "./native-project";

/** Vega names the player it loads for `runtime.load` this way; scene sync players carry the scene id. */
const ROUTE_PLAYER_SCENE = "runtime";
const MISSING_VISIT = "The export route is missing a visit";
const UNAVAILABLE_CHOICE = "The saved choice is unavailable";
/** The trace keeps at most this many steps; older ones are dropped and counted in `omitted`. */
export const ROUTE_MONITOR_STEP_LIMIT = 5000;
const STEP_TRIM = 500;
const CHANGE_LIMIT = 12;
const FOLLOW_WINDOW = 512;

export type RouteStepKind = "statement" | "choice" | "input" | "jump" | "call" | "return" | "branch" | "end";
export interface RouteStepSource {
  readonly sceneId: string;
  readonly sceneName: string;
  readonly commandId: string;
  readonly statementNumber: number;
  readonly statementId?: string;
  readonly path?: string;
  readonly line?: number;
  readonly label: string;
}
export interface RouteStep {
  /** Position in the whole run; stays stable when early steps are dropped. */
  readonly ordinal: number;
  readonly commandIndex: number;
  /** How many times Vega has executed this compiled command, including this step. */
  readonly visit: number;
  readonly kind: RouteStepKind;
  readonly source?: RouteStepSource;
  /** Vega reached this step through a jump, choice, branch, call or return. */
  readonly transfer: boolean;
  /** Filled in between two coalesced preview updates; no control flow lies between them. */
  readonly inferred: boolean;
  readonly answer?: RouteAnswer;
  readonly changes?: Readonly<Record<string, JsonValue>>;
}
export interface RouteUnresolved {
  readonly live?: boolean;
  readonly prompt: RoutePrompt;
  readonly visit: number;
  readonly reason: "missing" | "unavailable";
}
export type RouteMonitorPhase =
  "idle" | "preparing" | "running" | "paused" | "seeking" | "finished" | "unresolved" | "failed" | "interrupted";
export interface RouteMonitorSnapshot {
  readonly phase: RouteMonitorPhase;
  readonly route?: ExportRoute;
  /** Appended in place between publishes; `revision` changes whenever it does. */
  readonly steps: readonly RouteStep[];
  readonly revision: number;
  readonly omitted: number;
  readonly cursor?: number;
  readonly variables: Readonly<Record<string, JsonValue>>;
  readonly unresolved?: RouteUnresolved;
  /** A Vega or Studio message; the panel translates it. */
  readonly error?: string;
}

interface Run {
  readonly route: ExportRoute;
  readonly project: StoryProject;
  readonly opcodes: readonly (number | undefined)[];
  readonly mappings: ReadonlyMap<number, CompileVegaPreviewStoryResult["commandMappings"][number]>;
  readonly prompts: ReadonlyMap<number, RoutePrompt>;
  readonly answers: Map<number, readonly RouteAnswer[]>;
  loaded: boolean;
}
interface ReplayTarget {
  readonly ordinal: number;
  readonly commandIndex: number;
  remaining: number;
  readonly play: boolean;
}
/** record: the first resolution builds the trace. replay: running to a breakpoint. follow: moving along it. */
type Mode = "record" | "replay" | "follow";

const record = (value: unknown): JsonObject | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : undefined;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const transferKinds: ReadonlySet<RouteStepKind> = new Set(["choice", "jump", "call", "return", "branch", "end"]);
const promptKind = (kind: RouteStepKind) => kind === "choice" || kind === "input";

function stepKind(opcode: number | undefined): RouteStepKind {
  switch (opcode) {
    case VEGA_ADV_OPCODE.ChoiceShow:
      return "choice";
    case VEGA_SYSTEM_OPCODE.Input:
      return "input";
    case VEGA_ADV_OPCODE.GoTo:
    case VEGA_SYSTEM_OPCODE.JumpScene:
      return "jump";
    case VEGA_SYSTEM_OPCODE.CallScene:
      return "call";
    case VEGA_SYSTEM_OPCODE.ReturnScene:
      return "return";
    case VEGA_SYSTEM_OPCODE.Branch:
      return "branch";
    case VEGA_SYSTEM_OPCODE.End:
      return "end";
    default:
      return "statement";
  }
}

interface SceneIndex {
  readonly path?: string;
  readonly statements: ReadonlyMap<string, { id: string; line: number; label: string }>;
}

/**
 * Traces an export route while Vega plays it in the editor preview. Vega owns route execution: the monitor
 * loads the story and decision list the video export uses, follows the runtime's state events, maps each
 * executed command to its authored statement, and turns Vega's missing-visit failure into a prompt the author
 * can answer. Closing the monitor restores the editor preview.
 */
export class RouteMonitor {
  private state: RouteMonitorSnapshot = { phase: "idle", steps: [], revision: 0, omitted: 0, variables: {} };
  private readonly listeners = new Set<() => void>();
  private steps: RouteStep[] = [];
  private visits = new Map<number, number>();
  private run: Run | undefined;
  private generation = 0;
  private mode: Mode = "record";
  private lastProgress = -1;
  private lastDispatch = -1;
  /** Last ordinal whose answer Vega's route counters have consumed in the loaded player. */
  private reach = -1;
  /** The player waits before the cursor step (seek or breakpoint) instead of after it (playback). */
  private cursorBefore = false;
  private failure: string | undefined;
  private failureTimer: ReturnType<typeof setTimeout> | undefined;
  private replay: ReplayTarget | undefined;
  private unsubscribe: (() => void) | undefined;
  private publishQueued = false;
  private temporaryPlayer = false;
  private originalBreakpoints: readonly VegaPreviewBreakpoint[] | undefined;
  private sceneIndexes = new Map<string, SceneIndex>();
  private manifestPaths: ReadonlyMap<string, string> | undefined;
  private latestVariables: Readonly<Record<string, JsonValue>> | undefined;
  private recordedVariables: Readonly<Record<string, JsonValue>> = {};
  private prompts: ReadonlyMap<number, RoutePrompt> = new Map();
  private disposed = false;

  constructor(
    private readonly session: EditorSession,
    private readonly bridge: StudioPreviewBridge,
    private readonly restorePreview: (breakpoints?: readonly VegaPreviewBreakpoint[]) => void,
  ) {}

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  setRoute(route: ExportRoute | undefined): void {
    this.publish({ route });
  }

  /** The choice or input compiled at `commandIndex` in the last loaded route. */
  promptAt(commandIndex: number): RoutePrompt | undefined {
    return this.prompts.get(commandIndex);
  }

  /** The step the cursor is on, while it is still kept in the trace. */
  stepAt(ordinal: number | undefined): RouteStep | undefined {
    return ordinal === undefined ? undefined : this.step(ordinal);
  }

  /** Loads the route into the preview and records the path Vega takes until it ends or needs an answer. */
  async start(route = this.state.route): Promise<void> {
    const run = await this.load(route ?? this.adHocRoute());
    if (!run) return;
    this.steps = [];
    this.visits = new Map();
    this.sceneIndexes = new Map();
    this.manifestPaths = undefined;
    this.reach = -1;
    this.cursorBefore = false;
    this.mode = "record";
    this.recordedVariables = { ...(run.route.variables ?? {}) };
    this.latestVariables = undefined;
    this.publish({
      phase: "running",
      route,
      omitted: 0,
      cursor: undefined,
      unresolved: undefined,
      error: undefined,
      variables: { ...(run.route.variables ?? {}) },
    });
    await this.guard(run, () => this.bridge.play());
  }

  /** Continue the suspended command. Older preview providers require replay. */
  async answer(value: RouteAnswer): Promise<void> {
    const unresolved = this.state.unresolved;
    const route = this.state.route ?? this.run?.route ?? this.adHocRoute();
    if (!unresolved) return;
    const values = [...(route.answers[unresolved.prompt.id] ?? [])];
    values[unresolved.visit - 1] = value;
    const updated = {
      ...route,
      id: route.id || crypto.randomUUID(),
      answers: { ...route.answers, [unresolved.prompt.id]: values },
    };
    const run = this.run;
    if (!unresolved.live || !run) return this.start(updated);
    const index = unresolved.prompt.commandIndex;
    run.answers.set(index, values);
    const step = this.steps.at(-1);
    if (step?.commandIndex === index && step.visit === unresolved.visit)
      this.steps[this.steps.length - 1] = { ...step, answer: value };
    this.publish({ route: updated, unresolved: undefined, phase: "running" });
    try {
      await this.bridge.answerRoute(index, unresolved.visit, value);
    } catch (error) {
      if (this.run === run) this.publish({ unresolved, phase: "unresolved", error: message(error) });
      throw error;
    }
  }

  /** Puts the stage at a traced step; `play` continues from there with the route's remaining answers. */
  async seek(ordinal: number, play = false): Promise<void> {
    const step = this.step(ordinal);
    if (!step) return;
    const run = this.run;
    if (run && this.temporaryPlayer) {
      const positioned = this.state.phase === "paused" && this.state.cursor === ordinal;
      if (play && positioned && !this.answersConsumedFrom(ordinal, this.cursorBefore)) {
        await this.resume(run);
        return;
      }
      if (
        step.visit === 1 &&
        !this.state.omitted &&
        !this.steps.slice(0, ordinal + 1).some((item) => item.transfer || transferKinds.has(item.kind))
      ) {
        this.mode = "follow";
        this.replay = undefined;
        this.publish({ phase: "seeking", cursor: ordinal, error: undefined, unresolved: undefined });
        try {
          await this.bridge.pause();
          await this.bridge.seek(step.commandIndex);
          if (this.run !== run) return;
          this.lastProgress = step.commandIndex;
          this.cursorBefore = true;
          if (!play) {
            this.publish({ phase: "paused", cursor: ordinal });
            return;
          }
          if (!this.answersConsumedFrom(ordinal, true)) {
            await this.resume(run);
            return;
          }
        } catch {
          // Vega cannot rebuild this point from recorded decisions (an input, or a plugin that is not
          // replay safe, lies before it). Replaying the route reaches it through normal execution.
          if (this.run !== run) return;
        }
      }
    }
    await this.replayTo(step, play);
  }

  async play(): Promise<void> {
    const cursor = this.state.cursor;
    const run = this.run;
    if (!run || !this.temporaryPlayer) {
      await (cursor === undefined ? this.start() : this.seek(cursor, true));
      return;
    }
    if (["unresolved", "failed", "finished"].includes(this.state.phase)) return;
    if (cursor !== undefined && this.answersConsumedFrom(cursor, this.cursorBefore)) {
      await this.seek(cursor, true);
      return;
    }
    await this.resume(run);
  }

  async pause(): Promise<void> {
    const run = this.run;
    if (!run || !this.temporaryPlayer) return;
    await this.guard(run, () => this.bridge.pause());
  }

  /** Reveals the authored statement of a step. The editor preview then shows that scene again. */
  async reveal(ordinal: number): Promise<void> {
    const source = this.step(ordinal)?.source;
    if (!source?.path || source.line === undefined) return;
    await this.session.activate(source.path, source.line);
    if (source.statementId)
      this.session.setAuthoringSelection(source.sceneId, [source.statementId], source.statementId);
  }

  /** Stops following the route and gives the editor preview back its scene, cursor and breakpoints. */
  stop(): void {
    this.release();
    if (this.temporaryPlayer) {
      this.temporaryPlayer = false;
      this.restorePreview(this.originalBreakpoints);
      this.originalBreakpoints = undefined;
    }
    if (this.state.phase !== "idle")
      this.publish({ phase: this.steps.length ? "interrupted" : "idle", unresolved: undefined });
  }

  /** The editor preview reconnected its runtime; the route player and its event stream are gone. */
  previewReplaced(): void {
    if (!this.run && !this.temporaryPlayer) return;
    this.release();
    this.temporaryPlayer = false;
    this.originalBreakpoints = undefined;
    this.publish({ phase: this.steps.length ? "interrupted" : "idle", unresolved: undefined });
  }

  dispose(): void {
    this.stop();
    this.disposed = true;
    this.listeners.clear();
    this.steps = [];
    this.visits = new Map();
    this.sceneIndexes = new Map();
    this.prompts = new Map();
  }

  private release(): void {
    this.generation += 1;
    this.run = undefined;
    this.replay = undefined;
    this.clearFailure();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private adHocRoute(): ExportRoute {
    const snapshot = this.session.getSnapshot();
    return {
      id: "",
      name: "",
      sceneId: snapshot.compilation?.sceneId ?? snapshot.project?.entrySceneId ?? "",
      answers: {},
    };
  }

  private step(ordinal: number): RouteStep | undefined {
    const step = this.steps[ordinal - this.state.omitted];
    return step?.ordinal === ordinal ? step : undefined;
  }

  /** Whether the loaded player has already used an answer at or after `ordinal`, so resuming would skip it. */
  private answersConsumedFrom(ordinal: number, inclusive: boolean): boolean {
    const first = Math.max(0, ordinal - this.state.omitted + (inclusive ? 0 : 1));
    for (let index = first; index < this.steps.length; index += 1) {
      const step = this.steps[index]!;
      if (step.ordinal > this.reach) break;
      if (promptKind(step.kind)) return true;
    }
    return false;
  }

  private async resume(run: Run): Promise<void> {
    this.mode = this.mode === "record" ? "record" : "follow";
    this.publish({ phase: "running", error: undefined });
    await this.guard(run, () => this.bridge.play());
  }

  /** Compiles the route the way the video export does and loads it as a fresh Vega player. */
  private async load(route: ExportRoute): Promise<Run | undefined> {
    this.release();
    const generation = this.generation;
    this.publish({ phase: "preparing", error: undefined, unresolved: undefined });
    try {
      const compiled = await this.session.compileExportRoute(route);
      if (generation !== this.generation) return undefined;
      const commands = record(compiled.compilation.story)?.commands;
      const run: Run = {
        route,
        project: compiled.project,
        opcodes: Array.isArray(commands)
          ? commands.map((command) => {
              const opcode = record(command)?.command;
              return typeof opcode === "number" ? opcode : undefined;
            })
          : [],
        mappings: new Map(compiled.compilation.commandMappings.map((mapping) => [mapping.commandIndex, mapping])),
        prompts: new Map(compiled.prompts.map((prompt) => [prompt.commandIndex, prompt])),
        answers: new Map(compiled.choices.map((decision) => [decision.commandIndex, decision.values])),
        loaded: false,
      };
      if (!this.temporaryPlayer) this.originalBreakpoints = this.bridge.configuredBreakpoints;
      this.run = run;
      this.prompts = run.prompts;
      this.unsubscribe = this.bridge.onEvent((event) => this.receive(run, event));
      this.temporaryPlayer = true;
      await this.bridge.loadExportRoute(compiled.story, compiled.choices, true);
      if (generation !== this.generation) return undefined;
      for (const [name, value] of Object.entries(route.variables ?? {})) await this.bridge.setVariable(name, value);
      await this.bridge.setBreakpoints([]);
      if (generation !== this.generation) return undefined;
      this.lastProgress = -1;
      this.lastDispatch = -1;
      this.reach = -1;
      run.loaded = true;
      return run;
    } catch (error) {
      if (generation === this.generation) {
        this.release();
        this.publish({ phase: "failed", error: message(error) });
      }
      return undefined;
    }
  }

  private async replayTo(step: RouteStep, play: boolean): Promise<void> {
    this.publish({ phase: "seeking", cursor: step.ordinal, error: undefined, unresolved: undefined });
    const run = await this.load(this.state.route ?? this.adHocRoute());
    if (!run) return;
    this.mode = "replay";
    this.cursorBefore = true;
    this.replay = { ordinal: step.ordinal, commandIndex: step.commandIndex, remaining: step.visit, play };
    this.publish({ phase: "seeking", cursor: step.ordinal });
    await this.guard(run, async () => {
      await this.bridge.setBreakpoints([{ commandIndex: step.commandIndex }]);
      await this.bridge.play();
    });
  }

  private async guard(run: Run, operation: () => Promise<void>): Promise<void> {
    try {
      await operation();
    } catch (error) {
      if (this.run === run) this.publish({ phase: "failed", error: message(error) });
    }
  }

  private receive(run: Run, event: VegaPreviewEvent): void {
    if (this.run !== run || !run.loaded || this.disposed) return;
    if (event.event === "runtime.state") {
      const snapshot = record(event.snapshot as JsonValue);
      if (!snapshot) return;
      if (snapshot.sceneId !== ROUTE_PLAYER_SCENE) return this.interrupted();
      const execution = record(snapshot.execution);
      const variables = record(snapshot.variables);
      const progress = typeof snapshot.commandIndex === "number" ? snapshot.commandIndex : undefined;
      const finished = execution?.finished === true;
      if (variables) this.latestVariables = variables;
      // Only playback moves along the route; a seek made from the manuscript is not part of it.
      const moving = execution?.playing === true || finished || this.failure !== undefined;
      const dispatch = record(execution?.dispatch);
      if (typeof dispatch?.ordinal === "number" && typeof dispatch.commandIndex === "number") {
        if (dispatch.ordinal !== this.lastDispatch) {
          this.lastDispatch = dispatch.ordinal;
          this.progress(run, dispatch.commandIndex + 1, true);
        }
      } else if (execution?.dispatch === undefined && progress !== undefined && progress !== this.lastProgress) {
        if (moving) this.progress(run, progress);
        else this.lastProgress = progress;
      }
      const pending = record(execution?.pendingAnswer);
      if (typeof pending?.commandIndex === "number" && typeof pending.visit === "number") {
        const prompt = run.prompts.get(pending.commandIndex);
        if (prompt) {
          const options = pending.options;
          const enabled =
            Array.isArray(options) && prompt.options
              ? { ...prompt, options: prompt.options.filter((item) => options.includes(item.value)) }
              : prompt;
          this.publish({
            phase: "unresolved",
            unresolved: {
              live: true,
              prompt: enabled,
              visit: pending.visit,
              reason: pending.unavailable ? "unavailable" : "missing",
            },
          });
        }
      }
      if (variables) this.publish({ variables });
      if (this.failure) this.settleFailure(run);
      else if (finished && this.mode !== "replay" && this.state.phase === "running")
        this.publish({ phase: "finished" });
      return;
    }
    if (event.event === "runtime.stopped") {
      // Vega's host sends the player's scene id with every stop.
      if (event.sceneId !== ROUTE_PLAYER_SCENE) return this.interrupted();
      if (event.reason === "breakpoint" && this.replay?.commandIndex === event.commandIndex) {
        void this.replayStop(run, this.replay);
      } else if (event.reason === "end") {
        if (this.replay) {
          this.replay = undefined;
          this.publish({ phase: "failed", error: "routeMonitor.didNotReach" });
        } else this.publish({ phase: "finished" });
      } else if (this.state.phase === "running" && !this.replay) this.publish({ phase: "paused" });
      return;
    }
    if (event.event === "runtime.diagnostic" && event.level === "error") {
      this.failure = event.message;
      clearTimeout(this.failureTimer);
      // Vega posts the state that carries the failing command right after the diagnostic.
      this.failureTimer = setTimeout(() => this.settleFailure(run), 300);
    }
  }

  private async replayStop(run: Run, target: ReplayTarget): Promise<void> {
    target.remaining -= 1;
    if (target.remaining > 0) {
      await this.guard(run, () => this.bridge.continue());
      return;
    }
    this.replay = undefined;
    this.mode = "follow";
    this.lastProgress = target.commandIndex;
    this.reach = target.ordinal - 1;
    this.cursorBefore = true;
    await this.guard(run, () => this.bridge.setBreakpoints([]));
    if (this.run !== run) return;
    if (!target.play) {
      this.publish({ phase: "paused", cursor: target.ordinal });
      return;
    }
    this.publish({ phase: "running", cursor: target.ordinal });
    await this.guard(run, () => this.bridge.continue());
  }

  /** The editor preview replaced the route player after an edit, a scene change or a refresh. */
  private interrupted(): void {
    this.release();
    if (this.temporaryPlayer) {
      this.temporaryPlayer = false;
      const breakpoints = this.originalBreakpoints ?? [];
      this.originalBreakpoints = undefined;
      void this.bridge.setBreakpoints(breakpoints).catch(() => undefined);
    }
    this.publish({ phase: "interrupted", unresolved: undefined });
  }

  private clearFailure(): void {
    clearTimeout(this.failureTimer);
    this.failureTimer = undefined;
    this.failure = undefined;
  }

  private settleFailure(run: Run): void {
    const failure = this.failure;
    this.clearFailure();
    if (!failure || this.run !== run) return;
    this.replay = undefined;
    const executed = this.lastProgress - 1;
    const prompt = run.prompts.get(executed);
    if (!prompt || (failure !== MISSING_VISIT && failure !== UNAVAILABLE_CHOICE)) {
      this.publish({ phase: "failed", error: failure });
      return;
    }
    const last = this.steps[this.steps.length - 1];
    const traced = this.mode === "record" && last?.commandIndex === executed ? last : undefined;
    const visit = traced?.visit ?? (failure === MISSING_VISIT ? (run.route.answers[prompt.id]?.length ?? 0) + 1 : 1);
    this.publish({
      phase: "unresolved",
      ...(traced ? { cursor: traced.ordinal } : {}),
      unresolved: { prompt, visit, reason: failure === MISSING_VISIT ? "missing" : "unavailable" },
    });
  }

  private progress(run: Run, progress: number, exact = false): void {
    const previous = this.lastProgress;
    this.lastProgress = progress;
    const executed = progress - 1;
    if (executed < 0) return;
    if (this.mode === "follow") return this.follow(executed);
    if (this.mode !== "record") return;
    const last = previous - 1;
    let first = executed;
    if (!exact && last >= 0 && executed > last + 1) {
      // State events coalesce. The commands between two observations ran in order when nothing between
      // them could have moved execution elsewhere.
      let sequential = !transferKinds.has(stepKind(run.opcodes[last]));
      for (let index = last + 1; sequential && index < executed; index += 1)
        sequential = !transferKinds.has(stepKind(run.opcodes[index]));
      if (sequential) first = last + 1;
    }
    for (let index = first; index < executed; index += 1)
      this.append(run, index, index === first ? last : index - 1, true);
    this.append(run, executed, first < executed ? executed - 1 : last, false);
    this.reach = this.steps[this.steps.length - 1]?.ordinal ?? -1;
    this.cursorBefore = false;
    this.publish({ cursor: this.reach, ...(this.state.phase === "paused" ? {} : { phase: "running" as const }) });
  }

  private follow(executed: number): void {
    const from = Math.max(0, (this.state.cursor ?? -1) + (this.cursorBefore ? 0 : 1) - this.state.omitted);
    const limit = Math.min(this.steps.length, from + FOLLOW_WINDOW);
    for (let index = from; index < limit; index += 1) {
      const step = this.steps[index]!;
      if (step.commandIndex !== executed) continue;
      this.reach = Math.max(this.reach, step.ordinal);
      this.cursorBefore = false;
      this.publish({ cursor: step.ordinal });
      return;
    }
  }

  private append(run: Run, commandIndex: number, previous: number, inferred: boolean): void {
    const visit = (this.visits.get(commandIndex) ?? 0) + 1;
    this.visits.set(commandIndex, visit);
    const kind = stepKind(run.opcodes[commandIndex]);
    const answer = promptKind(kind) ? run.answers.get(commandIndex)?.[visit - 1] : undefined;
    const changes = inferred ? undefined : this.pendingChanges();
    this.steps.push({
      ordinal: this.state.omitted + this.steps.length,
      commandIndex,
      visit,
      kind,
      transfer: previous >= 0 && commandIndex !== previous + 1,
      inferred,
      ...(answer === undefined ? {} : { answer }),
      ...(changes ? { changes } : {}),
      ...this.sourceFor(run, commandIndex),
    });
    if (this.steps.length > ROUTE_MONITOR_STEP_LIMIT + STEP_TRIM) {
      this.steps.splice(0, STEP_TRIM);
      this.state = { ...this.state, omitted: this.state.omitted + STEP_TRIM };
    }
  }

  /** Variables Vega reported for this step that differ from the ones recorded with the previous step. */
  private pendingChanges(): Record<string, JsonValue> | undefined {
    const current = this.latestVariables;
    if (!current) return undefined;
    let changes: Record<string, JsonValue> | undefined;
    for (const [name, value] of Object.entries(current)) {
      if (JSON.stringify(this.recordedVariables[name]) === JSON.stringify(value)) continue;
      changes ??= {};
      changes[name] = value;
      if (Object.keys(changes).length >= CHANGE_LIMIT) break;
    }
    this.recordedVariables = current;
    return changes;
  }

  private sourceFor(run: Run, commandIndex: number): { source?: RouteStepSource } {
    const mapping = run.mappings.get(commandIndex);
    const scene = mapping && run.project.scenes.find((scene) => scene.id === mapping.sceneId);
    const command = mapping && scene?.commands[mapping.sourceCommandIndex];
    if (!mapping || !scene || !command) return {};
    const index = this.sceneIndex(scene.id);
    const statement = index.statements.get(command.id);
    return {
      source: {
        sceneId: scene.id,
        sceneName: scene.name,
        commandId: command.id,
        statementNumber: mapping.sourceCommandIndex + 1,
        label: statement?.label ?? String(command.command ?? ""),
        ...(statement ? { statementId: statement.id, line: statement.line } : {}),
        ...(index.path ? { path: index.path } : {}),
      },
    };
  }

  private sceneIndex(sceneId: string): SceneIndex {
    const cached = this.sceneIndexes.get(sceneId);
    if (cached) return cached;
    if (!this.manifestPaths) {
      const manifest = this.session.document(NATIVE_PROJECT_PATH);
      let paths = new Map<string, string>();
      try {
        if (manifest)
          paths = new Map(parseAltairProjectDocument(manifest.text).scenes.map((scene) => [scene.id, scene.path]));
      } catch {
        // Steps keep their scene and statement number; the editor reports the manifest error itself.
      }
      this.manifestPaths = paths;
    }
    const path = this.manifestPaths.get(sceneId);
    const text = path ? this.session.document(path)?.text : undefined;
    const statements = new Map<string, { id: string; line: number; label: string }>();
    for (const statement of text ? nativeStatements(text) : []) {
      const content = ["ChoiceSet", "ChoiceShow"].includes(statement.node.type.name)
        ? ""
        : statement.content.replace(/\s+/gu, " ").trim();
      const full = content && content !== statement.name ? `${statement.name}: ${content}` : statement.name;
      const entry = {
        id: statement.id,
        line: statement.line,
        label: full.length > 140 ? full.slice(0, 139) + "…" : full,
      };
      const visit = (node: AltairAuthoredNode) => {
        statements.set(node.id, entry);
        for (const child of node.children ?? []) visit(child);
      };
      visit(statement.node);
    }
    const index = { ...(path ? { path } : {}), statements };
    this.sceneIndexes.set(sceneId, index);
    return index;
  }

  private publish(patch: Partial<RouteMonitorSnapshot>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch, steps: this.steps, revision: this.state.revision + 1 };
    if (this.publishQueued) return;
    this.publishQueued = true;
    requestAnimationFrame(() => {
      this.publishQueued = false;
      if (!this.disposed) for (const listener of this.listeners) listener();
    });
  }
}
