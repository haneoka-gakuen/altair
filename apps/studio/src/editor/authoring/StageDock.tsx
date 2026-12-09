import { useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Maximize2,
  Play,
  Pause,
  StepForward,
} from "@haneoka/altair-ui-react";
import { useStudioI18n } from "../i18n";
import { timelineRangeKey } from "../timeline-transport";
import type { PreviewTransport } from "../model/transport";
import type { CastRef } from "./Manuscript";
import { SkipEndIcon, SkipStartIcon, formatTimecode } from "./desk-icons";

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
  /** The session's single playhead. When it is bound to a timeline, the bar edits time instead of statements. */
  transport: PreviewTransport;
  onToggleCollapsed(): void;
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
  transport,
  onToggleCollapsed,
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
  const isPlaying = timeline ? clock.playing : playing;
  const canToggle = timeline ? clock.ready || clock.playing : canPlay;
  const keys = {
    scrub: (seconds: number) => transport.seek(seconds),
    stepFrame: (delta: -1 | 1, step?: number) => transport.step(delta, step),
    seekStart: () => transport.seekStart(),
    seekEnd: () => transport.seekEnd(),
  };
  const last = Math.max(0, length - 1);
  const button = (label: string, icon: ReactNode, onClick: (shift: boolean) => void, disabled: boolean, shortcut?: string) => (
    <button
      type="button"
      className="author-icon-button"
      disabled={disabled}
      aria-label={label}
      title={shortcut ? `${label} (${shortcut})` : label}
      onClick={(event) => onClick(event.shiftKey)}
    >
      {icon}
    </button>
  );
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
                    <img src={speaker.avatar} alt={speaker.displayName} width={20} height={20} loading="lazy" />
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
          {stageMenu}
        </div>
      </header>
      <div className="author-monitor">
        <div className="author-stage-frame">{stage}</div>
      </div>
      <div className="author-stage-bar" data-transport={timeline ? "timeline" : "scene"}>
        {timeline ? (
          <input
            className="author-stage-scrub"
            type="range"
            min={0}
            max={timeline.duration}
            step="any"
            value={clock.seconds}
            disabled={!clock.ready}
            aria-label={t("Timeline playhead")}
            style={{ "--scrub": `${timeline.duration ? (100 * clock.seconds) / timeline.duration : 0}%` } as CSSProperties}
            onChange={(event) => transport.seek(event.currentTarget.valueAsNumber)}
            onKeyDown={(event) => timelineRangeKey(event, keys)}
          />
        ) : (
          <input
            className="author-stage-scrub"
            type="range"
            min={0}
            max={last}
            step={1}
            value={Math.min(position, last)}
            disabled={!canPlay}
            aria-label={t("Playback position")}
            style={{ "--scrub": `${last ? (100 * Math.min(position, last)) / last : 0}%` } as CSSProperties}
            onChange={(event) => onSeek(event.currentTarget.valueAsNumber)}
          />
        )}
        <output className="author-stage-timecode" aria-live="off">
          {timeline ? (
            <span title={formatTimecode(timeline.duration, timeline.frameRate)}>
              {formatTimecode(timeline.duration, timeline.frameRate).replace(/^00:/, "")}
            </span>
          ) : (
            <span>{t("authoring.lineProgress", { current: length ? Math.min(position, last) + 1 : 0, total: length })}</span>
          )}
        </output>
        <div className="author-transport" role="group" aria-label={t("Playback")}>
          {timeline
            ? button(t("Jump to start"), <SkipStartIcon />, () => transport.seekStart(), !clock.ready, "Home")
            : button(t("Run from the beginning"), <SkipStartIcon />, onRestart, !canPlay)}
          {timeline
            ? button(t("Previous frame"), <ChevronLeft aria-hidden />, (shift) => transport.step(-1, shift ? 1 : undefined), !clock.ready, "←")
            : button(t("Previous line"), <ChevronLeft aria-hidden />, () => onSeek(position - 1), !canPlay || position <= 0)}
          <button
            type="button"
            className="author-icon-button author-transport-play"
            disabled={!canToggle}
            aria-label={t(isPlaying ? "Pause" : "Play")}
            title={`${t(isPlaying ? "Pause" : "Play")} (Space)`}
            aria-keyshortcuts="Space"
            onClick={() => {
              if (timeline) transport.toggle();
              else if (playing) onStop();
              else onResume();
            }}
          >
            {isPlaying ? <Pause aria-hidden /> : <Play aria-hidden />}
          </button>
          {timeline
            ? button(t("Next frame"), <ChevronRight aria-hidden />, (shift) => transport.step(1, shift ? 1 : undefined), !clock.ready, "→")
            : button(t("Next line"), <ChevronRight aria-hidden />, () => onSeek(position + 1), !canPlay || position >= last)}
          {timeline
            ? button(t("Jump to end"), <SkipEndIcon />, () => transport.seekEnd(), !clock.ready, "End")
            : button(t("Run from current statement"), <StepForward aria-hidden />, onPlay, !canPlay, "Ctrl+Enter")}
        </div>
        <div className="author-transport-end">
          {timeline && button(t("Run from current statement"), <StepForward aria-hidden />, onPlay, !canPlay, "Ctrl+Enter")}
          {onFullscreen && button(t("Fullscreen preview"), <Maximize2 aria-hidden />, onFullscreen, false)}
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
