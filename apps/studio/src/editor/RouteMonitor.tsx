import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { JsonValue } from "@haneoka/altair";
import type { VegaPreviewBreakpoint } from "@haneoka/altair-preview-client";
import { FileText, Pause, Play, RotateCcw, Square, X } from "@haneoka/altair-ui-react";
import type { StudioPreviewBridge } from "../preview-bridge";
import { ExportRouteEditor } from "./ExportRouteEditor";
import type { RouteAnswer } from "./export-route";
import { tr, useStudioI18n } from "./i18n";
import { RouteMonitor, type RouteMonitorPhase, type RouteStep } from "./route-monitor";
import type { EditorSession } from "./session";
import "./route-monitor.css";

const ROW_HEIGHT = 52;
const OVERSCAN = 8;
const SCENE_PATH_LIMIT = 60;

const phaseMessage: Record<RouteMonitorPhase, string> = {
  idle: "routeMonitor.phase.idle",
  preparing: "routeMonitor.phase.preparing",
  running: "routeMonitor.phase.running",
  paused: "routeMonitor.phase.paused",
  seeking: "routeMonitor.phase.seeking",
  finished: "routeMonitor.phase.finished",
  unresolved: "routeMonitor.phase.unresolved",
  failed: "routeMonitor.phase.failed",
  interrupted: "routeMonitor.phase.interrupted",
};
const busyPhases: ReadonlySet<RouteMonitorPhase> = new Set(["preparing", "seeking"]);

function displayValue(value: JsonValue | undefined): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  return text.length > 80 ? text.slice(0, 79) + "…" : text;
}

interface RouteMonitorPanelProps {
  session: EditorSession;
  bridge: StudioPreviewBridge;
  /** The editor preview is connected, synchronized and not owned by an export or audition. */
  ready: boolean;
  /** Changes whenever the editor preview reconnects its runtime. */
  connection: number;
  /** Reconnects the editor preview; must keep its identity across renders. */
  restorePreview(breakpoints?: readonly VegaPreviewBreakpoint[]): void;
  onClose(): void;
}

export function RouteMonitorPanel(props: RouteMonitorPanelProps) {
  const { session, bridge, restorePreview, connection } = props;
  const [monitor, setMonitor] = useState<RouteMonitor>();
  useEffect(() => {
    const created = new RouteMonitor(session, bridge, restorePreview);
    setMonitor(created);
    return () => created.dispose();
  }, [session, bridge, restorePreview]);
  const seenConnection = useRef(connection);
  useEffect(() => {
    if (seenConnection.current === connection) return;
    seenConnection.current = connection;
    monitor?.previewReplaced();
  }, [monitor, connection]);
  return monitor ? <RouteMonitorView {...props} monitor={monitor} /> : null;
}

function RouteMonitorView({ session, ready, onClose, monitor }: RouteMonitorPanelProps & { monitor: RouteMonitor }) {
  useStudioI18n();
  const titleId = useId();
  const state = useSyncExternalStore(monitor.subscribe, monitor.getSnapshot);
  const [issue, setIssue] = useState("");
  const run = (operation: () => Promise<void>) => {
    setIssue("");
    void operation().catch((error) => setIssue(error instanceof Error ? error.message : String(error)));
  };
  const close = () => {
    monitor.stop();
    onClose();
  };

  const reveal = (ordinal: number) =>
    run(async () => {
      monitor.stop();
      await monitor.reveal(ordinal);
      onClose();
    });
  const busy = busyPhases.has(state.phase);
  const live = state.phase === "running" || state.phase === "paused";
  const cursorStep = monitor.stepAt(state.cursor);
  const failedAt = state.phase === "failed" ? state.steps[state.steps.length - 1] : undefined;

  const scenePath = useMemo(() => {
    const segments: { sceneId: string; name: string; ordinal: number; count: number }[] = [];
    for (const step of state.steps) {
      const source = step.source;
      if (!source) continue;
      const last = segments[segments.length - 1];
      if (last?.sceneId === source.sceneId) last.count += 1;
      else segments.push({ sceneId: source.sceneId, name: source.sceneName, ordinal: step.ordinal, count: 1 });
    }
    return { hidden: Math.max(0, segments.length - SCENE_PATH_LIMIT), segments: segments.slice(-SCENE_PATH_LIMIT) };
  }, [state.revision]);

  return (
    <dialog
      open
      className="author-sheet route-monitor"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="author-sheet-surface">
        <header className="author-sheet-header">
          <h2 id={titleId} className="author-sheet-title">
            {tr("routeMonitor.title")}
            {cursorStep?.source && " / " + cursorStep.source.sceneName}
          </h2>
          <button
            type="button"
            className="author-icon-button"
            aria-label={tr("Close")}
            title={tr("Close")}
            onClick={close}
          >
            <X aria-hidden />
          </button>
        </header>
        <div className="author-sheet-body route-monitor-body">
          <div className="route-monitor-setup">
            <ExportRouteEditor
              session={session}
              route={state.route}
              change={(route) => monitor.setRoute(route)}
              onError={(error) => setIssue(error instanceof Error ? error.message : String(error))}
              disabled={!ready || busy || state.phase === "running"}
            />
            <div className="route-monitor-controls">
              <button
                type="button"
                className="secondary-button"
                disabled={!ready || busy}
                onClick={() => run(() => monitor.start())}
              >
                <RotateCcw aria-hidden />
                {tr(state.steps.length ? "routeMonitor.resolveAgain" : "routeMonitor.resolve")}
              </button>
              {state.phase === "running" ? (
                <button type="button" className="secondary-button" onClick={() => run(() => monitor.pause())}>
                  <Pause aria-hidden />
                  {tr("Pause")}
                </button>
              ) : (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={
                    !ready || busy || state.cursor === undefined || !["paused", "interrupted"].includes(state.phase)
                  }
                  onClick={() => run(() => monitor.play())}
                >
                  <Play aria-hidden />
                  {tr("Play")}
                </button>
              )}
              <button
                type="button"
                className="secondary-button"
                disabled={state.phase === "idle" || state.phase === "interrupted"}
                onClick={() => monitor.stop()}
              >
                <Square aria-hidden />
                {tr("routeMonitor.stop")}
              </button>
            </div>
            <p className={`route-monitor-status route-monitor-status--${state.phase}`} role="status">
              {tr(phaseMessage[state.phase])}
              {cursorStep && live ? " " + tr("routeMonitor.step", { number: cursorStep.ordinal + 1 }) : ""}
            </p>
            {issue && (
              <p className="route-monitor-error" role="alert">
                {tr(issue)}
              </p>
            )}
            {state.phase === "failed" && state.error && (
              <div className="route-monitor-error" role="alert">
                <p>{tr(state.error)}</p>
                {failedAt?.source?.path && (
                  <button type="button" className="secondary-button" onClick={() => reveal(failedAt.ordinal)}>
                    <FileText aria-hidden />
                    {tr("routeMonitor.showSource")}
                  </button>
                )}
              </div>
            )}
            {state.phase === "unresolved" && state.unresolved && (
              <UnresolvedPrompt
                key={state.unresolved.prompt.id + "/" + state.unresolved.visit}
                monitor={monitor}
                disabled={!ready || busy}
                onAnswer={(value) => run(() => monitor.answer(value))}
                onReveal={reveal}
              />
            )}
          </div>
          <div className="route-monitor-trace">
            {scenePath.segments.length > 0 && (
              <section className="route-monitor-section" aria-label={tr("routeMonitor.scenePath")}>
                <h3>{tr("routeMonitor.scenePath")}</h3>
                <ol className="route-monitor-scenes">
                  {scenePath.hidden > 0 && <li className="route-monitor-scene-more">+{scenePath.hidden}</li>}
                  {scenePath.segments.map((segment) => (
                    <li key={segment.ordinal}>
                      <button
                        type="button"
                        disabled={!ready || busy}
                        aria-current={
                          cursorStep &&
                          cursorStep.ordinal >= segment.ordinal &&
                          cursorStep.ordinal < segment.ordinal + segment.count
                            ? "step"
                            : undefined
                        }
                        title={tr("routeMonitor.seekTo", { number: segment.ordinal + 1 })}
                        onClick={() => run(() => monitor.seek(segment.ordinal))}
                      >
                        {segment.name}
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            <StepList
              monitor={monitor}
              steps={state.steps}
              revision={state.revision}
              omitted={state.omitted}
              cursor={state.cursor}
              disabled={!ready || busy}
              onSeek={(ordinal, play) => run(() => monitor.seek(ordinal, play))}
              onReveal={reveal}
            />
            <section className="route-monitor-section" aria-label={tr("Variables")}>
              <h3>{tr("Variables")}</h3>
              {Object.keys(state.variables).length ? (
                <table className="route-monitor-variables">
                  <thead>
                    <tr>
                      <th>{tr("Variable")}</th>
                      <th>{tr("Value")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(state.variables).map(([name, value]) => (
                      <tr key={name} data-changed={cursorStep?.changes && name in cursorStep.changes ? "" : undefined}>
                        <td>{name}</td>
                        <td>{displayValue(value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="route-monitor-help">{tr("routeMonitor.noVariables")}</p>
              )}
            </section>
          </div>
        </div>
      </div>
    </dialog>
  );
}

function UnresolvedPrompt({
  monitor,
  disabled,
  onAnswer,
  onReveal,
}: {
  monitor: RouteMonitor;
  disabled: boolean;
  onAnswer(value: RouteAnswer): void;
  onReveal(ordinal: number): void;
}) {
  const state = monitor.getSnapshot();
  const unresolved = state.unresolved!;
  const { prompt, visit, reason } = unresolved;
  const [text, setText] = useState("");
  const promptRef = useRef<HTMLElement>(null);
  useEffect(() => {
    promptRef.current?.scrollIntoView({ block: "nearest" });
  }, [prompt.id, visit]);
  const step = monitor.stepAt(state.cursor);
  const located = step?.commandIndex === prompt.commandIndex ? step : undefined;
  const explanation =
    reason === "unavailable"
      ? "routeMonitor.unavailable"
      : prompt.options
        ? "routeMonitor.missingChoice"
        : "routeMonitor.missingInput";
  return (
    <section
      ref={promptRef}
      className="route-monitor-prompt"
      role="alert"
      aria-labelledby={`route-prompt-${prompt.commandIndex}`}
    >
      <h3 id={`route-prompt-${prompt.commandIndex}`}>{prompt.label}</h3>
      <p>
        {located?.source
          ? tr("routeMonitor.promptLocation", {
              scene: located.source.sceneName,
              number: located.source.statementNumber,
            }) + " "
          : ""}
        {tr(explanation, { visit })}
      </p>
      {prompt.options ? (
        <div className="route-monitor-options">
          {prompt.options.map((option) => (
            <button
              key={option.value}
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => onAnswer(option.value)}
            >
              {option.label || String(option.value)}
            </button>
          ))}
        </div>
      ) : (
        <form
          className="route-monitor-options"
          onSubmit={(event) => {
            event.preventDefault();
            if (prompt.numeric && (text.trim() === "" || !Number.isFinite(Number(text)))) return;
            onAnswer(prompt.numeric ? Number(text) : text);
          }}
        >
          <label className="field">
            <span>{tr("Value")}</span>
            <input
              type={prompt.numeric ? "number" : "text"}
              value={text}
              required={prompt.numeric}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <button type="submit" className="secondary-button" disabled={disabled}>
            {tr("routeMonitor.answerContinue")}
          </button>
        </form>
      )}
      {located?.source?.path && (
        <button type="button" className="secondary-button" onClick={() => onReveal(located.ordinal)}>
          <FileText aria-hidden />
          {tr("routeMonitor.showSource")}
        </button>
      )}
    </section>
  );
}

const kindLabel: Record<RouteStep["kind"], string> = {
  statement: "routeMonitor.kind.statement",
  choice: "routeMonitor.kind.choice",
  input: "routeMonitor.kind.input",
  jump: "routeMonitor.kind.jump",
  call: "routeMonitor.kind.call",
  return: "routeMonitor.kind.return",
  branch: "routeMonitor.kind.branch",
  end: "routeMonitor.kind.end",
};

function StepList({
  monitor,
  steps,
  revision,
  omitted,
  cursor,
  disabled,
  onSeek,
  onReveal,
}: {
  monitor: RouteMonitor;
  steps: readonly RouteStep[];
  revision: number;
  omitted: number;
  cursor?: number;
  disabled: boolean;
  onSeek(ordinal: number, play: boolean): void;
  onReveal(ordinal: number): void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 320 });
  const total = steps.length;
  const first = Math.max(0, Math.floor(scroll.top / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(total, Math.ceil((scroll.top + scroll.height) / ROW_HEIGHT) + OVERSCAN);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setScroll({ top: element.scrollTop, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, [total > 0]);
  // Keep the step Vega is on in view while the route plays.
  useEffect(() => {
    const element = viewport.current;
    if (!element || cursor === undefined) return;
    const offset = (cursor - omitted) * ROW_HEIGHT;
    if (offset < element.scrollTop || offset + ROW_HEIGHT > element.scrollTop + element.clientHeight)
      element.scrollTop = Math.max(0, offset - element.clientHeight / 2);
  }, [cursor, omitted, revision]);

  const answerText = (step: RouteStep) => {
    if (step.answer === undefined) return "";
    const option = monitor.promptAt(step.commandIndex)?.options?.find((item) => item.value === step.answer);
    return tr("routeMonitor.answered", { value: option?.label || String(step.answer) });
  };

  return (
    <section className="route-monitor-section" aria-label={tr("routeMonitor.steps")}>
      <h3>{tr("routeMonitor.stepCount", { count: omitted + total })}</h3>
      {omitted > 0 && <p className="route-monitor-help">{tr("routeMonitor.omitted", { count: omitted })}</p>}
      {total === 0 ? (
        <p className="route-monitor-help">{tr("routeMonitor.empty")}</p>
      ) : (
        <div
          ref={viewport}
          className="route-monitor-steps"
          onScroll={(event) =>
            setScroll({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight })
          }
        >
          <ol style={{ blockSize: total * ROW_HEIGHT }} aria-rowcount={total}>
            {steps.slice(first, last).map((step) => {
              const source = step.source;
              const current = step.ordinal === cursor;
              return (
                <li
                  key={step.ordinal}
                  className="route-monitor-step"
                  data-kind={step.kind}
                  data-current={current ? "" : undefined}
                  data-inferred={step.inferred ? "" : undefined}
                  style={{ insetBlockStart: (step.ordinal - omitted) * ROW_HEIGHT, blockSize: ROW_HEIGHT }}
                >
                  <button
                    type="button"
                    className="route-monitor-step-main"
                    disabled={disabled}
                    aria-current={current ? "step" : undefined}
                    title={tr("routeMonitor.seekTo", { number: step.ordinal + 1 })}
                    onClick={() => onSeek(step.ordinal, false)}
                  >
                    <span className="route-monitor-step-number">{step.ordinal + 1}</span>
                    <span className="route-monitor-step-text">
                      <span className="route-monitor-step-meta">
                        <span className="route-monitor-kind">{tr(kindLabel[step.kind])}</span>
                        {source
                          ? tr("routeMonitor.location", { scene: source.sceneName, number: source.statementNumber })
                          : tr("routeMonitor.unknownSource")}
                        {step.visit > 1 && (
                          <span className="route-monitor-badge">{tr("Visit {{number}}", { number: step.visit })}</span>
                        )}
                        {step.transfer && (
                          <span className="route-monitor-badge" title={tr("routeMonitor.arrived")}>
                            {tr("routeMonitor.arrivedShort")}
                          </span>
                        )}
                        {step.inferred && (
                          <span
                            className="route-monitor-badge route-monitor-badge--quiet"
                            title={tr("routeMonitor.inferred")}
                          >
                            {tr("routeMonitor.inferredShort")}
                          </span>
                        )}
                      </span>
                      <span className="route-monitor-step-label">
                        {step.kind === "choice" ? monitor.promptAt(step.commandIndex)?.label : (source?.label ?? "")}
                        {step.answer !== undefined && <strong> {answerText(step)}</strong>}
                        {step.changes && (
                          <span className="route-monitor-changes">
                            {" "}
                            {Object.entries(step.changes)
                              .map(([name, value]) => `${name} = ${displayValue(value)}`)
                              .join(", ")}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="author-icon-button"
                    disabled={disabled}
                    aria-label={tr("routeMonitor.playFrom")}
                    title={tr("routeMonitor.playFrom")}
                    onClick={() => onSeek(step.ordinal, true)}
                  >
                    <Play aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="author-icon-button"
                    disabled={!source?.path}
                    aria-label={tr("routeMonitor.showSource")}
                    title={tr("routeMonitor.showSource")}
                    onClick={() => onReveal(step.ordinal)}
                  >
                    <FileText aria-hidden />
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}
