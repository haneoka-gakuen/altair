import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { AltairAuthoredNode } from "@haneoka/altair";
import { isTimelineReference } from "@haneoka/altair/documents";
import { decodeStoryVideoAudio } from "@haneoka/vega/audio";
import { Lock } from "@haneoka/altair-ui-react";
import { cueLane, durationField, isTimeline, type TimelineCue } from "../timeline-model";
import { anchoredFollowers, snapSeconds } from "../model/edit-commands";
import { isAudioClip, isMediaClip } from "../AudioMixExport";
import { audioWaveformPath } from "../audio-waveform";
import type { ProjectFile } from "../library";
import { tr } from "../i18n";
import "./tracks.css";

/** Media cards carry this type when dragged from the project bin. */
export const MEDIA_DRAG_TYPE = "application/x-altair-media";

export interface TrackRow {
  readonly id: string;
  readonly name: string;
  readonly actor?: string;
  readonly custom: boolean;
  readonly locked: boolean;
  readonly muted: boolean;
}

export interface TrackMarker {
  readonly id: string;
  readonly timeSeconds: number;
  readonly note: string;
}

export interface TimelineTracksApi {
  zoomIn(): void;
  zoomOut(): void;
  fit(): void;
}

interface Drag {
  readonly kind: "move" | "start" | "end";
  readonly ids: readonly string[];
  /** Clips anchored to the dragged ones; they move with them without being part of the edit. */
  readonly followers: ReadonlySet<string>;
  readonly primary: string;
  readonly pointerX: number;
  readonly pointerY: number;
  readonly started: boolean;
  delta: number;
  row?: string;
  snap?: number;
}

const HEADER = 152;
/** Trim grab zone at each clip edge: fine for a mouse, finger-sized for touch and pen. */
const EDGE = 6;
const TOUCH_EDGE = 20;
const SNAP_PIXELS = 8;
const STEPS = [1 / 30, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];

const endOf = (cue: TimelineCue) => cue.atSeconds + cue.durationSeconds;

/** Rows in display order: custom lanes first, then automatic tracks grouped by actor. */
export function trackRows(
  cues: readonly TimelineCue[],
  lanes: ReadonlyMap<string, string>,
  state: (id: string) => { locked: boolean; muted: boolean },
): TrackRow[] {
  const rows = new Map<string, TrackRow>();
  for (const [id, name] of lanes) rows.set(`lane:${id}`, { id: `lane:${id}`, name, custom: true, ...state(`lane:${id}`) });
  const automatic: TrackRow[] = [];
  for (const cue of cues) {
    const { id, name } = cueLane(cue, lanes);
    if (rows.has(id) || automatic.some((row) => row.id === id)) continue;
    automatic.push({ id, name, actor: cue.trackActor, custom: false, ...state(id) });
  }
  const actors = [...new Set(automatic.map((row) => row.actor ?? ""))];
  automatic.sort((left, right) => actors.indexOf(left.actor ?? "") - actors.indexOf(right.actor ?? ""));
  return [...rows.values(), ...automatic];
}

function rulerStep(pixelsPerSecond: number) {
  return STEPS.find((step) => step * pixelsPerSecond >= 64) ?? Math.ceil(64 / pixelsPerSecond / 60) * 60;
}

function useWaveforms(cues: readonly TimelineCue[], files: readonly ProjectFile[]) {
  const [waveforms, setWaveforms] = useState<ReadonlyMap<string, string>>(new Map());
  const decoded = useRef(new Map<Blob, Promise<AudioBuffer | undefined>>());
  useEffect(() => {
    let active = true;
    const clips = cues.filter(
      (cue) =>
        isAudioClip(cue.node) ||
        (isMediaClip(cue.node) && cue.node.arguments.mediaKind === "video" && cue.node.arguments.audioEnabled !== false),
    );
    if (!clips.length) {
      setWaveforms(new Map());
      return;
    }
    void Promise.all(
      clips.map(async (cue) => {
        const file = files.find((entry) => entry.path === cue.node.arguments.source);
        if (!file) return [cue.node.id, ""] as const;
        let buffer = decoded.current.get(file.blob);
        if (!buffer) {
          buffer = (async () => {
            const context = new OfflineAudioContext(2, 1, 48000);
            const bytes = await file.blob.arrayBuffer();
            return isMediaClip(cue.node) || cue.node.arguments.sourceKind === "video"
              ? decodeStoryVideoAudio(new Uint8Array(bytes), context)
              : context.decodeAudioData(bytes);
          })();
          decoded.current.set(file.blob, buffer);
          if (decoded.current.size > 8) decoded.current.delete(decoded.current.keys().next().value!);
        }
        const sound = await buffer;
        return [cue.node.id, sound ? audioWaveformPath(sound, cue.node.arguments) : ""] as const;
      }),
    )
      .then((paths) => {
        if (active) setWaveforms(new Map(paths));
      })
      .catch(() => {
        if (active) setWaveforms(new Map());
      });
    return () => {
      active = false;
    };
  }, [cues, files]);
  return waveforms;
}

/**
 * Multi-track editing surface. Selection and playhead are independent: clicking a clip selects it, clicking the
 * ruler moves the playhead. Drags are previewed locally and committed once on release.
 */
export function TimelineTracks({
  cues,
  rows,
  nameOf,
  selected,
  playhead,
  duration,
  frameRate,
  markers,
  snapping,
  locale,
  files,
  onApi,
  group,
  onSelect,
  onSeek,
  onMove,
  onTrim,
  onEnter,
  onDrop,
  onContextMenu,
  onMarkerMove,
}: {
  cues: readonly TimelineCue[];
  rows: readonly TrackRow[];
  nameOf(node: AltairAuthoredNode): string;
  selected: ReadonlySet<string>;
  playhead: number | undefined;
  duration: number;
  frameRate: number;
  markers: readonly TrackMarker[];
  snapping: boolean;
  locale: string;
  files: readonly ProjectFile[];
  onApi?(api: TimelineTracksApi | null): void;
  /** Expands dragged clips to the clips linked to them. Anchored followers are previewed automatically. */
  group?(ids: readonly string[]): readonly string[];
  onSelect(ids: readonly string[], primary: string | null): void;
  onSeek(seconds: number): void;
  onMove(moves: readonly { id: string; seconds: number; row?: string }[]): void;
  onTrim(id: string, edge: "start" | "end", seconds: number): void;
  onEnter(id: string): void;
  onDrop(event: ReactDragEvent<HTMLElement>, seconds: number, row: string | undefined): void;
  onContextMenu(id: string, point: { x: number; y: number }): void;
  onMarkerMove(id: string, seconds: number): void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [pixelsPerSecond, setPixelsPerSecond] = useState(48);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [dropAt, setDropAt] = useState<{ seconds: number; row?: string } | null>(null);
  const [markerDrag, setMarkerDrag] = useState<{ id: string; seconds: number } | null>(null);
  const waveforms = useWaveforms(cues, files);
  const byId = useMemo(() => new Map(cues.map((cue) => [cue.node.id, cue])), [cues]);
  const rowOf = useMemo(() => {
    const lanes = new Map(
      rows.filter((row) => row.custom).map((row) => [row.id.slice(5), row.name] as const),
    );
    return new Map(cues.map((cue) => [cue.node.id, cueLane(cue, lanes).id]));
  }, [cues, rows]);
  const layout = useMemo(() => {
    const tracks = new Map(rows.map((row) => [row.id, {
      top: 0,
      ends: [] as number[],
      clips: [] as { cue: TimelineCue; level: number }[],
    }]));
    for (const cue of [...cues].sort((a, b) => a.atSeconds - b.atSeconds)) {
      const track = tracks.get(rowOf.get(cue.node.id)!);
      if (!track) continue;
      const left = cue.atSeconds * pixelsPerSecond;
      let level = track.ends.findIndex((end) => end <= left);
      if (level < 0) level = track.ends.length;
      track.ends[level] = left + Math.max(12, cue.durationSeconds * pixelsPerSecond);
      track.clips.push({ cue, level });
    }
    let top = 0;
    for (const track of tracks.values()) {
      track.top = top;
      top += Math.max(1, track.ends.length);
    }
    return tracks;
  }, [rows, cues, rowOf, pixelsPerSecond]);
  const linked = useMemo(() => {
    const related = new Set<string>();
    for (const cue of cues) {
      if (!cue.anchor) continue;
      if (selected.has(cue.node.id)) related.add(cue.anchor.nodeId);
      if (selected.has(cue.anchor.nodeId)) related.add(cue.node.id);
    }
    for (const id of selected) related.delete(id);
    return related;
  }, [cues, selected]);
  const end = Math.max(5, duration, ...markers.map((marker) => marker.timeSeconds)) * 1.1;
  const width = Math.ceil(end * pixelsPerSecond);
  const timeAt = (clientX: number) => {
    const element = scroller.current!;
    const rect = element.getBoundingClientRect();
    return Math.max(0, (clientX - rect.left - HEADER + element.scrollLeft) / pixelsPerSecond);
  };
  const rowAt = (clientY: number) => {
    const element = scroller.current!;
    const target = element.ownerDocument
      .elementsFromPoint(element.getBoundingClientRect().left + HEADER + 4, clientY)
      .find((node) => node instanceof HTMLElement && node.dataset.row);
    return (target as HTMLElement | undefined)?.dataset.row;
  };
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setViewportWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const fitScale = Math.max(120, viewportWidth - HEADER - 16) / end;
  const minimumScale = Math.min(4, fitScale);
  useEffect(() => {
    onApi?.({
      zoomIn: () => setPixelsPerSecond((value) => Math.min(2000, value * 1.5)),
      zoomOut: () => setPixelsPerSecond((value) => Math.max(minimumScale, value / 1.5)),
      fit: () => {
        if (scroller.current) scroller.current.scrollLeft = 0;
        setPixelsPerSecond(fitScale);
      },
    });
    return () => onApi?.(null);
  }, [onApi, fitScale, minimumScale]);
  useEffect(() => {
    const element = scroller.current;
    if (!element || !viewportWidth || playhead === undefined) return;
    const x = playhead * pixelsPerSecond;
    const visible = viewportWidth - HEADER;
    if (x < element.scrollLeft || x > element.scrollLeft + visible - 24)
      element.scrollLeft = Math.max(0, x - visible / 3);
  }, [playhead, pixelsPerSecond, viewportWidth]);

  const snapCandidates = (exclude: ReadonlySet<string>) => [
    0,
    ...(playhead === undefined ? [] : [playhead]),
    ...markers.map((marker) => marker.timeSeconds),
    ...cues.filter((cue) => !exclude.has(cue.node.id)).flatMap((cue) => [cue.atSeconds, endOf(cue)]),
  ];
  const snap = (seconds: number, exclude: ReadonlySet<string>, alt: boolean) =>
    snapping && !alt ? snapSeconds(seconds, snapCandidates(exclude), SNAP_PIXELS / pixelsPerSecond) : { seconds };
  const frame = (seconds: number) => Math.max(0, Math.round(seconds * frameRate) / frameRate);

  const beginClip = (event: ReactPointerEvent<HTMLDivElement>, cue: TimelineCue) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    scroller.current?.focus({ preventScroll: true });
    const id = cue.node.id;
    const toggle = event.shiftKey || event.ctrlKey || event.metaKey;
    let ids = [...selected];
    if (toggle) {
      ids = selected.has(id) ? ids.filter((item) => item !== id) : [...ids, id];
      onSelect(ids, selected.has(id) ? (ids.at(-1) ?? null) : id);
      return;
    }
    if (!selected.has(id)) {
      ids = [id];
      onSelect(ids, id);
    }
    if (cue.trackLocked) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const offset = event.clientX - rect.left;
    const resizable = cue.durationSeconds > 0 && Boolean(durationField(cue.node));
    // Edges never take more than a third of the clip each, so short clips stay movable.
    const edge = Math.min(event.pointerType === "mouse" ? EDGE : TOUCH_EDGE, rect.width / 3);
    const kind = resizable && offset <= edge ? "start" : resizable && rect.width - offset <= edge ? "end" : "move";
    event.currentTarget.setPointerCapture(event.pointerId);
    const moving =
      kind === "move" ? (group ? group(ids) : ids).filter((item) => byId.has(item) && !byId.get(item)!.trackLocked) : [id];
    setDrag({
      kind,
      ids: moving,
      followers: kind === "move" ? anchoredFollowers(cues, moving) : new Set(),
      primary: id,
      pointerX: event.clientX,
      pointerY: event.clientY,
      started: false,
      delta: 0,
    });
  };
  const moveClip = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const dx = event.clientX - drag.pointerX;
    if (!drag.started && Math.hypot(dx, event.clientY - drag.pointerY) < 3) return;
    const primary = byId.get(drag.primary)!;
    const moving = new Set([...drag.ids, ...drag.followers]);
    let delta = dx / pixelsPerSecond;
    let snapTarget: number | undefined;
    if (drag.kind === "move") {
      const earliest = Math.min(...[...moving].map((id) => byId.get(id)?.atSeconds ?? 0));
      delta = Math.max(-earliest, delta);
      const startSnap = snap(primary.atSeconds + delta, moving, event.altKey);
      const endSnap = snap(endOf(primary) + delta, moving, event.altKey);
      const useEnd =
        endSnap.target !== undefined &&
        (startSnap.target === undefined ||
          Math.abs(endSnap.seconds - endOf(primary) - delta) < Math.abs(startSnap.seconds - primary.atSeconds - delta));
      delta = useEnd ? endSnap.seconds - endOf(primary) : startSnap.seconds - primary.atSeconds;
      snapTarget = useEnd ? endSnap.target : startSnap.target;
      if (startSnap.target === undefined && endSnap.target === undefined)
        delta = frame(primary.atSeconds + delta) - primary.atSeconds;
    } else {
      const edge = drag.kind === "start" ? primary.atSeconds : endOf(primary);
      const snapped = snap(edge + delta, moving, event.altKey);
      snapTarget = snapped.target;
      const next = snapped.target === undefined ? frame(snapped.seconds) : snapped.seconds;
      delta =
        drag.kind === "start"
          ? Math.min(next, endOf(primary) - 1 / frameRate) - primary.atSeconds
          : Math.max(next, primary.atSeconds + 1 / frameRate) - endOf(primary);
    }
    const row = drag.kind === "move" ? rowAt(event.clientY) : undefined;
    setDrag({ ...drag, started: true, delta, row, snap: snapTarget });
  };
  const endClip = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDrag(null);
    if (!drag.started) return;
    const primary = byId.get(drag.primary)!;
    if (drag.kind === "move") {
      const changedRow = drag.row && drag.row !== rowOf.get(drag.primary) ? drag.row : undefined;
      if (Math.abs(drag.delta) < 1e-6 && !changedRow) return;
      // Only the grabbed clip changes row; clips moving with it keep their own rows.
      onMove(
        drag.ids.flatMap((id) => {
          const cue = byId.get(id);
          return cue
            ? [{ id, seconds: cue.atSeconds + drag.delta, ...(changedRow && id === drag.primary ? { row: changedRow } : {}) }]
            : [];
        }),
      );
    } else if (Math.abs(drag.delta) > 1e-6) {
      onTrim(drag.primary, drag.kind, (drag.kind === "start" ? primary.atSeconds : endOf(primary)) + drag.delta);
    }
  };

  const beginScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setScrubbing(true);
    onSeek(timeAt(event.clientX));
  };

  const preview = (cue: TimelineCue) => {
    if (drag?.started && drag.kind === "move" && drag.followers.has(cue.node.id))
      return { start: cue.atSeconds + drag.delta, length: cue.durationSeconds };
    if (!drag?.started || !drag.ids.includes(cue.node.id)) return { start: cue.atSeconds, length: cue.durationSeconds };
    if (drag.kind === "move") return { start: cue.atSeconds + drag.delta, length: cue.durationSeconds };
    if (drag.kind === "start") return { start: cue.atSeconds + drag.delta, length: cue.durationSeconds - drag.delta };
    return { start: cue.atSeconds, length: cue.durationSeconds + drag.delta };
  };
  const step = rulerStep(pixelsPerSecond);
  const ticks = Array.from({ length: Math.ceil(end / step) + 1 }, (_, index) => index * step);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: step < 1 ? 2 : 0 });

  return (
    <div
      ref={scroller}
      className="timeline-tracks"
      role="region"
      aria-label={tr("Cue timeline")}
      tabIndex={0}
      style={{ "--timeline-header": `${HEADER}px`, "--timeline-width": `${width}px` } as CSSProperties}
      onWheel={(event) => {
        if (!(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        const element = scroller.current!;
        const anchor = timeAt(event.clientX);
        const next = Math.min(2000, Math.max(minimumScale, pixelsPerSecond * (event.deltaY < 0 ? 1.2 : 1 / 1.2)));
        setPixelsPerSecond(next);
        requestAnimationFrame(() => {
          element.scrollLeft = Math.max(0, anchor * next - (event.clientX - element.getBoundingClientRect().left - HEADER));
        });
      }}
      onPointerDown={(event) => {
        if (event.button === 0 && !(event.target as Element).closest(".timeline-clip, .timeline-ruler, .timeline-row-head"))
          onSelect([], null);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDropAt({ seconds: snap(timeAt(event.clientX), new Set(), event.altKey).seconds, row: rowAt(event.clientY) });
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(null);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) return;
        event.preventDefault();
        const seconds = snap(timeAt(event.clientX), new Set(), event.altKey).seconds;
        setDropAt(null);
        onDrop(event, seconds, rowAt(event.clientY));
      }}
    >
      <div className="timeline-sheet">
        <div className="timeline-ruler-row">
          <div className="timeline-corner" />
          <div
            className="timeline-ruler"
            onPointerDown={beginScrub}
            onPointerMove={(event) => {
              if (scrubbing) onSeek(timeAt(event.clientX));
            }}
            onPointerUp={() => setScrubbing(false)}
            onPointerCancel={() => setScrubbing(false)}
          >
            {ticks.map((tick) => (
              <span key={tick} className="timeline-tick" style={{ insetInlineStart: tick * pixelsPerSecond }}>
                {number.format(tick)}
              </span>
            ))}
            {markers.map((marker) => {
              const seconds = markerDrag?.id === marker.id ? markerDrag.seconds : marker.timeSeconds;
              return (
                <span
                  key={marker.id}
                  className="timeline-marker"
                  title={marker.note || tr("Timeline marker")}
                  style={{ insetInlineStart: seconds * pixelsPerSecond }}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setMarkerDrag({ id: marker.id, seconds: marker.timeSeconds });
                  }}
                  onPointerMove={(event) => {
                    if (markerDrag?.id === marker.id)
                      setMarkerDrag({ id: marker.id, seconds: snap(timeAt(event.clientX), new Set(), event.altKey).seconds });
                  }}
                  onPointerUp={() => {
                    if (markerDrag?.id === marker.id && Math.abs(markerDrag.seconds - marker.timeSeconds) > 1e-6)
                      onMarkerMove(marker.id, markerDrag.seconds);
                    else onSeek(marker.timeSeconds);
                    setMarkerDrag(null);
                  }}
                />
              );
            })}
          </div>
        </div>
        {rows.map((row, index) => {
          const previousActor = rows[index - 1]?.actor;
          const track = layout.get(row.id)!;
          return (
            <div
              key={row.id}
              className="timeline-row"
              style={{ blockSize: `calc(${Math.max(1, track.ends.length)} * var(--timeline-row-height))` }}
              data-row={row.id}
              data-locked={row.locked || undefined}
              data-muted={row.muted || undefined}
              data-group-start={(index > 0 && row.actor !== previousActor) || undefined}
              data-drop={dropAt?.row === row.id || undefined}
            >
              <div className="timeline-row-head" data-row={row.id} title={row.name}>
                <span>{row.name}</span>
                {row.locked && <Lock aria-label={tr("authoring.locked")} />}
              </div>
              <div className="timeline-row-body" data-row={row.id}>
                {track.clips.map(({ cue, level }) => {
                    const { start, length } = preview(cue);
                    const instant = cue.durationSeconds <= 0;
                    const nested = isTimeline(cue.node) || isTimelineReference(cue.node);
                    const waveform = waveforms.get(cue.node.id);
                    const target =
                      drag?.started && drag.row && drag.primary === cue.node.id ? layout.get(drag.row) : undefined;
                    const lift = target && target !== track ? target.top - track.top - level : 0;
                    return (
                      <div
                        key={cue.node.id}
                        className={`timeline-clip timeline-clip--${cue.role}`}
                        role="button"
                        tabIndex={-1}
                        aria-pressed={selected.has(cue.node.id)}
                        aria-label={`${nameOf(cue.node)} ${number.format(start)}`}
                        data-instant={instant || undefined}
                        data-linked={cue.anchor ? true : undefined}
                        data-related={linked.has(cue.node.id) || undefined}
                        data-nested={nested || undefined}
                        data-estimated={cue.estimated || undefined}
                        data-muted={cue.playbackMuted || undefined}
                        data-locked={cue.trackLocked || undefined}
                        data-dragging={
                          (drag?.started && (drag.ids.includes(cue.node.id) || drag.followers.has(cue.node.id))) ||
                          undefined
                        }
                        style={{
                          insetInlineStart: start * pixelsPerSecond,
                          insetBlockStart: `calc(${level} * var(--timeline-row-height) + 4px)`,
                          inlineSize: Math.max(12, length * pixelsPerSecond),
                          translate: lift ? `0 calc(${lift} * var(--timeline-row-height))` : undefined,
                        }}
                        title={nameOf(cue.node)}
                        onPointerDown={(event) => beginClip(event, cue)}
                        onPointerMove={moveClip}
                        onPointerUp={endClip}
                        onPointerCancel={() => setDrag(null)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape" && drag) {
                            event.stopPropagation();
                            setDrag(null);
                          }
                        }}
                        onDoubleClick={() => nested && onEnter(cue.node.id)}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          if (!selected.has(cue.node.id)) onSelect([cue.node.id], cue.node.id);
                          onContextMenu(cue.node.id, { x: event.clientX, y: event.clientY });
                        }}
                      >
                        <span className="timeline-clip-label">{nameOf(cue.node)}</span>
                        {waveform && (
                          <svg viewBox="0 0 600 80" preserveAspectRatio="none" aria-hidden>
                            <path d={waveform} />
                          </svg>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          );
        })}
        {!rows.length && <div className="timeline-row timeline-row--empty" data-row="" />}
        {drag?.snap !== undefined && (
          <div className="timeline-snap" style={{ insetInlineStart: drag.snap * pixelsPerSecond }} aria-hidden />
        )}
        {dropAt && (
          <div className="timeline-drop" style={{ insetInlineStart: dropAt.seconds * pixelsPerSecond }} aria-hidden />
        )}
        {playhead !== undefined && (
          <div className="timeline-playhead" style={{ insetInlineStart: playhead * pixelsPerSecond }} aria-hidden />
        )}
      </div>
    </div>
  );
}
