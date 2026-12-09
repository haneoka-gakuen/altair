import { useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Maximize2,
  Play,
  Pause,
  RotateCcw,
  SlidersHorizontal,
  StepForward,
} from "@haneoka/altair-ui-react";
import { useStudioI18n } from "../i18n";
import { timelineRangeKey } from "../timeline-transport";
import type { PreviewTransport } from "../model/transport";
import type { CastRef } from "./Manuscript";

export interface StageDockProps {
  stage: ReactNode;
  aspect: number;
  collapsed: boolean;
  playing: boolean;
  position: number;
  length: number;
  canPlay: boolean;
  speakers: CastRef[];
  activeTools?: ReactNode;
  stageMenu: ReactNode;
  scenes?: readonly { id: string; title: string; chapter?: string }[];
  activeSceneId?: string;
  onSelectScene?(sceneId: string): void;
  panelOpen?: boolean;
  /** The session's single playhead. When it is bound to a timeline, the bar edits time instead of statements. */
  transport: PreviewTransport;
  onToggleCollapsed(): void;
  onTogglePanel?(): void;
  onFullscreen?(): void;
  onPlay(): void;
  onResume(): void;
  onRestart(): void;
  onSeek(index: number): void;
  onStop(): void;
}

export function StageDock({
  stage,
  aspect,
  collapsed,
  playing,
  position,
  length,
  canPlay,
  speakers,
  activeTools,
  stageMenu,
  scenes,
  activeSceneId,
  onSelectScene,
  panelOpen,
  transport,
  onToggleCollapsed,
  onTogglePanel,
  onFullscreen,
  onPlay,
  onResume,
  onRestart,
  onSeek,
  onStop,
}: StageDockProps) {
  const { t } = useStudioI18n();
  const clock = useSyncExternalStore(transport.subscribe, transport.getSnapshot);
  const timeline = clock.target;
  const hasTimelineTransport = Boolean(timeline);
  const isPlaying = timeline ? clock.playing : playing;
  const canToggle = timeline ? clock.ready || clock.playing : canPlay;
  const keys = {
    scrub: (seconds: number) => transport.seek(seconds),
    stepFrame: (delta: -1 | 1, step?: number) => transport.step(delta, step),
    seekStart: () => transport.seekStart(),
    seekEnd: () => transport.seekEnd(),
  };
  return (
    <section
      className={collapsed ? "author-stage is-collapsed" : "author-stage"}
      aria-label={t("Stage")}
      style={{ "--author-stage-aspect": aspect } as CSSProperties}
    >
      <header className="author-monitor-header">
        <div className="author-monitor-heading">
          {scenes && scenes.length > 1 && onSelectScene ? (
            <select
              className="author-stage-scene-select"
              aria-label={t("Scene")}
              value={activeSceneId ?? ""}
              onChange={(event) => onSelectScene(event.target.value)}
            >
              {scenes.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.chapter ? `${option.chapter} / ${option.title}` : option.title}
                </option>
              ))}
            </select>
          ) : scenes && scenes.length === 1 ? (
            <h2 className="author-monitor-title">{scenes[0]!.title}</h2>
          ) : null}
          {speakers.length > 0 && (
            <ul className="author-stage-cast" aria-label={t("authoring.speakers")}>
              {speakers.map((speaker) => (
                <li key={speaker.castId} title={speaker.displayName}>
                  {speaker.avatar ? (
                    <img src={speaker.avatar} alt={speaker.displayName} width={28} height={28} loading="lazy" />
                  ) : (
                    <span aria-label={speaker.displayName}>{Array.from(speaker.displayName)[0]}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="author-monitor-actions">
          {activeTools}
          {onFullscreen && (
            <button
              type="button"
              className="author-icon-button"
              aria-label={t("Fullscreen preview")}
              title={t("Fullscreen preview")}
              onClick={onFullscreen}
            >
              <Maximize2 aria-hidden />
            </button>
          )}
          {onTogglePanel && (
            <button
              type="button"
              className="author-icon-button"
              aria-pressed={Boolean(panelOpen)}
              aria-label={t("Toggle properties")}
              title={t("Toggle properties")}
              onClick={onTogglePanel}
            >
              <SlidersHorizontal aria-hidden />
            </button>
          )}
          {stageMenu}
        </div>
      </header>
      <div className="author-monitor">
        <div className="author-stage-frame">{stage}</div>
      </div>
      <div className="author-stage-bar" data-transport={hasTimelineTransport ? "timeline" : "scene"}>
        <button
          type="button"
          className="author-icon-button author-button--filled"
          disabled={!canToggle}
          aria-label={t(isPlaying ? "Pause" : "Play")}
          title={t(isPlaying ? "Pause" : "Play")}
          aria-keyshortcuts="Space"
          onClick={() => {
            if (timeline) transport.toggle();
            else if (playing) onStop();
            else onResume();
          }}
        >
          {isPlaying ? <Pause aria-hidden /> : <Play aria-hidden />}
        </button>
        {timeline ? (
          <>
            <button
              type="button"
              className="author-icon-button"
              disabled={!clock.ready}
              aria-label={t("Previous frame")}
              title={t("Previous frame")}
              onClick={(event) => transport.step(-1, event.shiftKey ? 1 : undefined)}
            >
              <ChevronLeft aria-hidden />
            </button>
            <button
              type="button"
              className="author-icon-button"
              disabled={!clock.ready}
              aria-label={t("Next frame")}
              title={t("Next frame")}
              onClick={(event) => transport.step(1, event.shiftKey ? 1 : undefined)}
            >
              <ChevronRight aria-hidden />
            </button>
            <button
              type="button"
              className="author-icon-button author-stage-desktop-only"
              disabled={!clock.ready}
              onClick={() => transport.seekStart()}
              aria-label={t("Jump to start")}
              title={t("Jump to start")}
            >
              <RotateCcw aria-hidden />
            </button>
            <button
              type="button"
              className="author-icon-button author-stage-desktop-only"
              disabled={!canPlay}
              onClick={onPlay}
              aria-label={t("Run from current statement")}
              title={t("Run from current statement")}
              aria-keyshortcuts="Control+Enter Meta+Enter"
            >
              <StepForward aria-hidden />
            </button>
            <label className="author-stage-position">
              <input
                type="range"
                min={0}
                max={timeline.duration}
                step="any"
                value={clock.seconds}
                disabled={!clock.ready}
                aria-label={t("Timeline playhead")}
                onChange={(event) => transport.seek(event.currentTarget.valueAsNumber)}
                onKeyDown={(event) => timelineRangeKey(event, keys)}
              />
              <output aria-live="off">
                {clock.seconds.toFixed(2)} s / {timeline.duration.toFixed(2)} s
              </output>
            </label>
          </>
        ) : (
          <>
            <button
              type="button"
              className="author-icon-button author-stage-desktop-only"
              disabled={!canPlay}
              onClick={onRestart}
              aria-label={t("Run from the beginning")}
              title={t("Run from the beginning")}
            >
              <RotateCcw aria-hidden />
            </button>
            <button
              type="button"
              className="author-icon-button"
              disabled={!canPlay}
              onClick={onPlay}
              aria-label={t("Run from current statement")}
              title={t("Run from current statement")}
              aria-keyshortcuts="Control+Enter Meta+Enter"
            >
              <StepForward aria-hidden />
            </button>
            <label className="author-stage-position">
              <input
                type="range"
                min={0}
                max={Math.max(0, length - 1)}
                step={1}
                value={Math.min(position, Math.max(0, length - 1))}
                disabled={!canPlay}
                aria-label={t("Playback position")}
                onChange={(event) => onSeek(event.currentTarget.valueAsNumber)}
              />
              <output>{t("authoring.lineProgress", { current: length ? position + 1 : 0, total: length })}</output>
            </label>
          </>
        )}
        <div className="author-stage-phone-only">
          {stageMenu}
          <button
            type="button"
            className="author-icon-button author-stage-collapse"
            aria-expanded={!collapsed}
            aria-label={t(collapsed ? "authoring.expandStage" : "authoring.collapseStage")}
            title={t(collapsed ? "authoring.expandStage" : "authoring.collapseStage")}
            onClick={onToggleCollapsed}
          >
            {collapsed ? <ChevronDown aria-hidden /> : <ChevronUp aria-hidden />}
          </button>
        </div>
      </div>
    </section>
  );
}
