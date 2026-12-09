import { createContext, useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, X } from "@haneoka/altair-ui-react";
import { useStudioI18n } from "../i18n";

/** Commands the timeline places at its playhead. The add library uses it while a timeline is open. */
export interface TimelineInsertApi {
  insert(kind: string): void;
  /** Timelines elsewhere in the project that a reference cue can point at. */
  references: number;
}

/** Layout hooks the timeline asks of its workspace. Playback state lives in the session transport, not here. */
export interface TimelineWorkspaceContextValue {
  /** A timeline clip is shown in the properties panel under `title`; `close` deselects it. */
  setCueInspecting(value: boolean, title?: string, close?: () => void): void;
  openInspector(): void;
  closeInspector(): void;
  registerInserter?(api: TimelineInsertApi | null): void;
}

export const TimelineToolbarHost = createContext<HTMLDivElement | null>(null);
export const TimelineInspectorHost = createContext<HTMLDivElement | null>(null);
export const TimelineWorkspaceContext = createContext<TimelineWorkspaceContextValue | null>(null);

export type PanelCollapse = "up" | "down" | "left" | "right";

const COLLAPSE_ICON = { up: ChevronUp, down: ChevronDown, left: ChevronLeft, right: ChevronRight };

/** A square desk panel: a dense header with a title, context actions, and a close or collapse control. */
export function DockPanel({
  title,
  children,
  onClose,
  timeline = false,
  actions,
  className,
  closeLabel,
  collapse,
  hideTitle = false,
}: {
  title: string;
  children: ReactNode;
  onClose?(): void;
  timeline?: boolean;
  actions?: ReactNode;
  className?: string;
  closeLabel?: string;
  /** Replaces the close cross with a chevron pointing where the panel folds. */
  collapse?: PanelCollapse;
  hideTitle?: boolean;
}) {
  const { t } = useStudioI18n();
  const id = useId();
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const closeText = closeLabel ?? t(collapse ? "Collapse panel" : "Close");
  const Icon = collapse ? COLLAPSE_ICON[collapse] : X;
  return (
    <section
      className={["author-panel", timeline ? "author-timeline" : "", className].filter(Boolean).join(" ")}
      aria-labelledby={id}
    >
      <header className="author-panel-header">
        <h2 id={id} className={timeline || hideTitle ? "author-sr-only" : undefined}>
          {title}
        </h2>
        {timeline && <div className="author-timeline-toolbar" ref={setToolbar} />}
        {actions && <div className="author-panel-context-actions">{actions}</div>}
        {onClose && (
          <button type="button" className="author-icon-button" aria-label={closeText} title={closeText} onClick={onClose}>
            <Icon aria-hidden />
          </button>
        )}
      </header>
      <div className="author-panel-body">
        <TimelineToolbarHost.Provider value={toolbar}>{children}</TimelineToolbarHost.Provider>
      </div>
    </section>
  );
}

/**
 * Drag handle between two desk regions. `axis="x"` resizes a column, `axis="y"` a row.
 * `invert` grows the panel when dragging toward the start, for panels on the right or at the bottom.
 */
export function Splitter({
  axis,
  value,
  min,
  max,
  invert = false,
  label,
  className,
  onChange,
  onToggle,
}: {
  axis: "x" | "y";
  value: number;
  min: number;
  max: number;
  invert?: boolean;
  label: string;
  className?: string;
  onChange(value: number): void;
  onToggle?(): void;
}) {
  const drag = useRef<{ start: number; initial: number } | null>(null);
  const clamp = (next: number) => onChange(Math.round(Math.max(min, Math.min(max, next))));
  const grow = invert ? -1 : 1;
  return (
    <div
      className={["author-splitter", `author-splitter--${axis}`, className].filter(Boolean).join(" ")}
      role="separator"
      tabIndex={0}
      aria-label={label}
      title={label}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(value)}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      onKeyDown={(event) => {
        const forward = axis === "x" ? "ArrowRight" : "ArrowDown";
        const backward = axis === "x" ? "ArrowLeft" : "ArrowUp";
        const step = event.shiftKey ? 64 : 16;
        if (event.key === forward) clamp(value + step * grow);
        else if (event.key === backward) clamp(value - step * grow);
        else if (event.key === "Home") clamp(min);
        else if (event.key === "End") clamp(max);
        else if (event.key === "Enter" && onToggle) onToggle();
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onDoubleClick={onToggle}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        drag.current = { start: axis === "x" ? event.clientX : event.clientY, initial: value };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const position = axis === "x" ? event.clientX : event.clientY;
        const direction = document.documentElement.dir === "rtl" && axis === "x" ? -1 : 1;
        clamp(drag.current.initial + (position - drag.current.start) * grow * direction);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
    />
  );
}

export interface DeskLayout {
  left: number;
  right: number;
  timeline: number;
  /** Height of the media library above the add library, in pixels. */
  library: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  timelineCollapsed: boolean;
  addCollapsed: boolean;
}

const DESK_LAYOUT_KEY = "haneoka.authoring.desk.v2";
const DEFAULT_LAYOUT: DeskLayout = {
  left: 0,
  right: 0,
  timeline: 0,
  library: 0,
  leftCollapsed: false,
  rightCollapsed: false,
  timelineCollapsed: false,
  addCollapsed: false,
};

function readDeskLayout(): DeskLayout {
  try {
    const stored = JSON.parse(localStorage.getItem(DESK_LAYOUT_KEY) ?? "null") as Partial<DeskLayout> | null;
    if (!stored || typeof stored !== "object") return DEFAULT_LAYOUT;
    const layout = { ...DEFAULT_LAYOUT };
    for (const key of Object.keys(DEFAULT_LAYOUT) as (keyof DeskLayout)[]) {
      const value = stored[key];
      if (typeof value === typeof DEFAULT_LAYOUT[key] && (typeof value !== "number" || Number.isFinite(value)))
        (layout as Record<string, unknown>)[key] = value;
    }
    return layout;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** Panel sizes and folds for the desktop desk, kept per browser. */
export function useDeskLayout() {
  const [layout, setLayout] = useState(readDeskLayout);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(DESK_LAYOUT_KEY, JSON.stringify(layout));
      } catch {
        /* Storage can be unavailable; the layout still works for this session. */
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [layout]);
  const update = useCallback((patch: Partial<DeskLayout>) => setLayout((current) => ({ ...current, ...patch })), []);
  return [layout, update] as const;
}

/** Live size of an element, for clamping panel sizes to the space the host gives the desk. */
export function useElementSize<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry!.contentRect;
      setSize((current) =>
        Math.round(current.width) === Math.round(box.width) && Math.round(current.height) === Math.round(box.height)
          ? current
          : { width: box.width, height: box.height },
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, size, element] as const;
}
