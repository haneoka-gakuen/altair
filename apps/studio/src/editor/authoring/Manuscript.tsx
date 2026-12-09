import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Clock,
  FolderOpen,
  GanttChart,
  Image,
  Library,
  Lock,
  MoreVertical,
  Music,
  PersonStanding,
  Plus,
  Puzzle,
  ScrollText,
  Shirt,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Trash2,
  Video,
  X,
} from "@haneoka/altair-ui-react";
import { useStudioI18n } from "../i18n";
import { CastPicker, type CastPickerTab } from "./CastPicker";
import { StageDock } from "./StageDock";
import { TaskSheet } from "./TaskSheet";
import {
  DockPanel,
  Splitter,
  TimelineInspectorHost,
  TimelineWorkspaceContext,
  useDeskLayout,
  useElementSize,
  type TimelineInsertApi,
  type TimelineWorkspaceContextValue,
} from "./DockPanel";
import type { PreviewSurfaceActions } from "../Preview";
import type { PreviewTransport } from "../model/transport";
import "./desk.css";

export type LineId = string;
export type LockField = "text" | "cast" | "motion" | "face" | "camera" | "audio" | "stage" | "timing";
export type NoteKind = "costume" | "motion" | "face" | "camera" | "audio" | "stage" | "timing" | "other";
export type CastOptionGroup = "costume" | "motion" | "face";

export interface CastRef {
  castId: string;
  displayName: string;
  avatar?: string;
}

/** Direction attached to a line, already phrased for the author ("Wave", "Push in on Anon"). */
export interface StudioNote {
  id: string;
  kind: NoteKind;
  label: string;
  castId?: string;
}

export interface StudioIssue {
  id: string;
  severity: "error" | "missing" | "unsupported";
  message: string;
  sceneId?: string;
  lineId?: LineId;
}

export interface StudioLine {
  id: LineId;
  kind: "speech" | "direction";
  /** Empty for narration. */
  speakers: CastRef[];
  speakerLabel?: string;
  /** Dialogue for speech lines; the author-facing summary for direction lines. */
  text: string;
  emotion?: string;
  notes: StudioNote[];
  locked: Partial<Record<LockField, boolean>>;
  issues: StudioIssue[];
}

export interface StudioScene {
  id: string;
  title: string;
  chapter?: string;
  lines: StudioLine[];
}

export interface StudioModel {
  /** At least one scene; `activeSceneId` names one of them. */
  scenes: StudioScene[];
  activeSceneId: string;
  cast: CastRef[];
  issues: StudioIssue[];
  playback: { ready: boolean; playing: boolean; lineId: LineId | null; position: number; length: number };
}

export type StudioChange =
  | { kind: "text"; text: string }
  | { kind: "speakers"; speakers: string[] }
  | { kind: "cast-option"; castId: string; group: CastOptionGroup; optionId: string }
  | { kind: "lock"; field: LockField; locked: boolean }
  | { kind: "remove-note"; noteId: string }
  | { kind: "delete" };

/** One undo step. The bridge skips locked targets and reports how many it kept. */
export interface StudioTransaction {
  sceneId: string;
  lines: LineId[];
  change: StudioChange;
}

export interface CastOption {
  id: string;
  group: CastOptionGroup;
  label: string;
  thumb?: string;
  selected?: boolean;
}

export interface CastOptionsRequest {
  sceneId: string;
  castId: string;
  group: CastOptionGroup;
  query: string;
  lines: LineId[];
}

export interface StudioBridge {
  edit(transaction: StudioTransaction): { skippedLocked: number };
  insertAfter(
    sceneId: string,
    after: LineId | null,
    line: { kind: "speech"; speakers: string[]; text: string },
  ): LineId;
  openScene(sceneId: string): void;
  options(request: CastOptionsRequest, signal: AbortSignal): Promise<CastOption[]>;
  seek(sceneId: string, lineId: LineId): void;
  play(sceneId: string, from: LineId): void;
  stop(): void;
  resume(): void;
  restart(): void;
  seekIndex(index: number): void;
  undo(): void;
  redo(): void;
}

export interface StudioSelection {
  sceneId: string;
  lines: LineId[];
  cursor: LineId | null;
  nodeId?: string | null;
}

/** A work surface that shares the library column with media and the manuscript; the stage stays mounted. */
export interface StudioDestination {
  id: string;
  label: string;
  icon: ReactNode;
  content: ReactNode;
}

export interface AuthoringWorkspaceProps {
  model: StudioModel;
  bridge: StudioBridge;
  /** The session's single playhead, shared by the timeline and the stage bar. */
  transport: PreviewTransport;
  /** VegaThree preview in surface-only mode; fills the frame. */
  stage: ReactNode;
  /** Native width / height of the stage. */
  stageAspect: number;
  /** Controlled source of the same document, used when `sourceEditor` is absent. */
  source?: { text: string; onChange(text: string): void };
  sourceEditor?: ReactNode;
  scriptView?: "script" | "source";
  onScriptViewChange?(view: "script" | "source"): void;
  destination?: string;
  inspectRequest?: string;
  timeline?: ReactNode;
  sceneTimeline?: ReactNode;
  storyboard?: ReactNode;
  assistant?: ReactNode;
  toolRequest?: { id: string; key: "assistant" | "storyboard" | "timeline" };
  diagnostics?: ReactNode;
  previewTools?: ReactNode;
  previewActions?: PreviewSurfaceActions | null;
  destinations?: StudioDestination[];
  onDestinationChange?(id: string): void;
  /** Controlled selection. When present it is the only selection the workspace shows. */
  selection?: StudioSelection;
  onSelectionChange?(sceneId: string, lines: LineId[], cursor?: LineId | null, nodeId?: string | null): void;
  /** Asks for the add library, inserting after `after`. */
  onInsert?(sceneId: string, after: LineId | null): void;
  /** The searchable add library under the media library. It places clips through `inserter` while a timeline is open. */
  renderAddLibrary?(inserter: TimelineInsertApi | null, focusRequest: number): ReactNode;
  /** Increments when something outside the workspace asks for the add library. */
  addLibraryRequest?: number;
  /** Native property editor for one or more lines. */
  renderInspector?(sceneId: string, lines: LineId[]): ReactNode;
  onLibrary?(): void;
  onHistory?(): void;
  onImport?(): void;
  onAssets?(): void;
  onTools?(): void;
  onPasteText?(text: string): void;
  notify?(message: string): void;
  mediaDock?: ReactNode;
  assetInspector?: { title: string; content: ReactNode } | null;
  onClearAssetSelection?(): void;
  timelineOpenRequest?: number;
}

type Sheet =
  | { kind: "cast"; castId: string | null; lines: LineId[]; tab: CastPickerTab }
  | { kind: "inspect"; lines: LineId[]; nodeIds?: string[] }
  | { kind: "locks" | "storyboard" | "assistant" | "issues" | "paste" };
type Pane = "library" | "add" | "timeline" | "inspector";

const MEDIA = "media";
const SCRIPT = "script";
const NO_SELECTION = { lines: [] as LineId[], cursor: null as LineId | null };
const LOCK_FIELDS: LockField[] = ["text", "cast", "motion", "face", "camera", "audio", "stage", "timing"];
const FIELD_LABEL: Record<LockField, string> = {
  text: "authoring.field.text",
  cast: "Character",
  motion: "Motion",
  face: "Expression",
  camera: "Camera",
  audio: "Audio",
  stage: "Stage",
  timing: "Timeline",
};
const NOTE_LOCK: Record<NoteKind, LockField | null> = {
  costume: "cast",
  motion: "motion",
  face: "face",
  camera: "camera",
  audio: "audio",
  stage: "stage",
  timing: "timing",
  other: null,
};
const NOTE_ICON = {
  costume: Shirt,
  motion: PersonStanding,
  face: Smile,
  camera: Video,
  audio: Music,
  stage: Image,
  timing: Clock,
  other: Puzzle,
};
const LONG_PRESS_MS = 450;
const NARROW = "(max-width: 839px)";
/** Width of a folded side column and of the splitter gutters, in CSS pixels. */
const RAIL = 32;
const GUTTER = 4;
const MIN_LEFT = 196;
const MIN_RIGHT = 216;
const MIN_CENTER = 300;
const MIN_TIMELINE = 132;
const MIN_STAGE = 180;
const MIN_LIBRARY = 132;
const MIN_ADD = 132;

const isNarrow = () => window.matchMedia(NARROW).matches;
const isTextTarget = (target: EventTarget) =>
  target instanceof Element &&
  target.closest("input, textarea, select, [contenteditable='true'], .author-source") !== null;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), value));

export function AuthoringWorkspace(props: AuthoringWorkspaceProps) {
  const {
    model,
    bridge,
    stage,
    stageAspect,
    source,
    sourceEditor,
    timeline,
    storyboard,
    assistant,
    diagnostics,
    previewTools,
    previewActions,
    destinations = [],
    onInsert,
    renderInspector,
    onLibrary,
    onHistory,
    onImport,
    onAssets,
    onTools,
    onPasteText,
    onSelectionChange,
    notify,
  } = props;
  const { t, i18n } = useStudioI18n();
  const scene = model.scenes.find((candidate) => candidate.id === model.activeSceneId)!;
  const [localView, setLocalView] = useState<"script" | "source">("script");
  const view = props.scriptView ?? localView;
  const setView = (next: "script" | "source") => {
    setLocalView(next);
    props.onScriptViewChange?.(next);
  };
  const [localDestination, setLocalDestination] = useState(() => (props.mediaDock ? MEDIA : SCRIPT));
  const destination = props.destination ?? localDestination;
  const setDestination = (next: string) => {
    setLocalDestination(next);
    props.onDestinationChange?.(next);
  };
  const [visited, setVisited] = useState<string[]>([]);
  const [director, setDirector] = useState(true);
  const [stageCollapsed, setStageCollapsed] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [layout, updateLayout] = useDeskLayout();
  const [deskRef, deskSize, desk] = useElementSize<HTMLDivElement>();
  const [pane, setPane] = useState<Pane>("library");
  const timelineView = props.sceneTimeline ?? timeline;
  const [timelineScope, setTimelineScope] = useState<"scene" | "selection">("scene");
  const transport = props.transport;
  const monitor = useRef<Window | null>(null);
  const range = useSyncExternalStore(transport.subscribe, () => transport.getSnapshot().range);
  const hasTimeline = useSyncExternalStore(transport.subscribe, () => !!transport.getSnapshot().target);
  useEffect(() => () => monitor.current?.close(), []);
  const openMonitor = () => {
    if (!desk) return;
    if (monitor.current && !monitor.current.closed) return monitor.current.focus();
    const popup = window.open("", "_blank", "popup,width=960,height=540");
    if (!popup) {
      notify?.(t("Preview window was blocked"));
      return;
    }
    monitor.current = popup;
    popup.document.title = t("Timeline monitor");
    popup.document.body.style.cssText = "margin:0;background:black";
    const canvas = popup.document.createElement("canvas");
    canvas.style.cssText = "display:block;width:100vw;height:100vh;object-fit:contain";
    popup.document.body.append(canvas);
    const paint = () => {
      const frame = desk.querySelector<HTMLCanvasElement>("canvas.vega-timeline-frame");
      if (!frame) {
        canvas.width = 0;
        return;
      }
      if (canvas.width !== frame.width) canvas.width = frame.width;
      if (canvas.height !== frame.height) canvas.height = frame.height;
      canvas.getContext("2d")?.drawImage(frame, 0, 0);
    };
    const observer = new MutationObserver(paint);
    observer.observe(desk, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-seconds"] });
    popup.addEventListener(
      "pagehide",
      () => {
        observer.disconnect();
        monitor.current = null;
      },
      { once: true },
    );
    paint();
    if (!desk.querySelector(".vega-timeline-frame")) transport.seek(transport.getSnapshot().seconds);
  };
  const previewWidth = useSyncExternalStore(transport.subscribe, () => transport.getSnapshot().previewWidth);
  const [cue, setCue] = useState<{ title: string; close(): void } | null>(null);
  const [inspectorHost, setInspectorHost] = useState<HTMLDivElement | null>(null);
  const [inserter, setInserter] = useState<TimelineInsertApi | null>(null);
  const [addFocus, setAddFocus] = useState(0);

  /** Brings a region forward: a fold opens on the desk, a pane switches on a phone. */
  const reveal = (target: Pane) => {
    if (isNarrow()) setPane(target);
    else if (target === "inspector") updateLayout({ rightCollapsed: false });
    else if (target === "timeline") updateLayout({ timelineCollapsed: false });
    else if (target === "add") updateLayout({ leftCollapsed: false, addCollapsed: false });
    else updateLayout({ leftCollapsed: false });
  };
  const clearAsset = useRef(props.onClearAssetSelection);
  clearAsset.current = props.onClearAssetSelection;
  const timelineWorkspace = useMemo<TimelineWorkspaceContextValue>(
    () => ({
      setCueInspecting: (value, title, close) => setCue(value && title ? { title, close: close ?? (() => {}) } : null),
      openInspector: () => {
        clearAsset.current?.();
        setSheet(null);
      },
      closeInspector: () => {
        if (isNarrow()) setPane("timeline");
      },
      registerInserter: setInserter,
    }),
    [],
  );
  useEffect(() => {
    if (!props.toolRequest) return;
    if (props.toolRequest.key === "timeline") {
      setTimelineScope("scene");
      reveal("timeline");
    } else {
      setSheet({ kind: props.toolRequest.key });
      reveal("inspector");
    }
    setStageCollapsed(false);
  }, [props.toolRequest?.id]);
  useEffect(() => {
    if (!props.timelineOpenRequest) return;
    setTimelineScope("scene");
    setSheet(null);
    if (!isNarrow()) updateLayout({ timelineCollapsed: false });
  }, [props.timelineOpenRequest]);
  useEffect(() => {
    if (!props.assetInspector) return;
    setSheet(null);
    reveal("inspector");
  }, [Boolean(props.assetInspector)]);
  useEffect(() => {
    if (!props.addLibraryRequest) return;
    reveal("add");
    setAddFocus((value) => value + 1);
  }, [props.addLibraryRequest]);
  const [localSelection, setLocalSelection] = useState(NO_SELECTION);
  const [touchSelecting, setTouchSelecting] = useState(false);
  const [editing, setEditing] = useState<LineId | null>(null);
  const [pasteText, setPasteText] = useState("");
  const drafts = useRef(new Map<LineId, string>());
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  const pressed = useRef(false);
  const anchor = useRef<LineId | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<LineId | null>(null);
  useEffect(
    () => () => {
      if (press.current) window.clearTimeout(press.current.timer);
    },
    [],
  );

  const byId = useMemo(() => new Map(scene.lines.map((line) => [line.id, line])), [scene.lines]);
  const indexOf = useMemo(() => new Map(scene.lines.map((line, index) => [line.id, index])), [scene.lines]);
  const selectionSource = props.selection
    ? props.selection.sceneId === scene.id
      ? props.selection
      : NO_SELECTION
    : localSelection;
  const selected = selectionSource.lines.filter((id) => byId.has(id));
  const current = selectionSource.cursor && byId.has(selectionSource.cursor) ? selectionSource.cursor : null;
  const selectedNode = props.selection?.sceneId === scene.id ? props.selection.nodeId : undefined;
  const hasSource = Boolean(sourceEditor || source);
  const issueCount = model.issues.length;
  const activeDestination =
    (destination === MEDIA && props.mediaDock) ||
    destination === SCRIPT ||
    destinations.some((item) => item.id === destination)
      ? destination
      : props.mediaDock
        ? MEDIA
        : SCRIPT;
  const lastLine = scene.lines[scene.lines.length - 1];

  const select = (lines: LineId[], cursor: LineId | null, nodeId = cursor) => {
    props.onClearAssetSelection?.();
    setSheet((open) => (open?.kind === "inspect" && open.nodeIds ? { ...open, nodeIds: undefined } : open));
    if (!props.selection) setLocalSelection({ lines, cursor });
    onSelectionChange?.(scene.id, lines, cursor, nodeId);
  };

  useEffect(() => {
    if (!props.selection) setLocalSelection(NO_SELECTION);
    anchor.current = null;
    setEditing(null);
    setTouchSelecting(false);
    setSheet((open) => (open?.kind === "cast" || open?.kind === "inspect" ? null : open));
  }, [scene.id]);
  useEffect(() => {
    if (!props.inspectRequest) return;
    props.onClearAssetSelection?.();
    setSheet({ kind: "inspect", lines: [], nodeIds: [props.inspectRequest] });
    reveal("inspector");
    if (view === "source") setView("script");
  }, [props.inspectRequest]);

  useEffect(() => {
    if (pendingFocus.current && byId.has(pendingFocus.current)) {
      const id = pendingFocus.current;
      pendingFocus.current = null;
      anchor.current = id;
      select([id], id);
      requestAnimationFrame(() => focusLine(id));
    }
  }, [byId]);

  // Selection is independent of time: choosing a line never moves the stage. Preview follows the playhead only.
  useEffect(() => {
    if (current)
      listRef.current
        ?.querySelector<HTMLElement>(`[data-line="${CSS.escape(current)}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [scene.id, current]);

  const apply = (lines: LineId[], change: StudioChange) => {
    try {
      const { skippedLocked } = bridge.edit({ sceneId: scene.id, lines, change });
      if (skippedLocked > 0) notify?.(t("authoring.skippedLocked", { count: skippedLocked }));
      return skippedLocked === 0;
    } catch (error) {
      notify?.(t(error instanceof Error ? error.message : String(error)));
      return false;
    }
  };

  const commit = (id: LineId) => {
    const draft = drafts.current.get(id);
    if (draft === undefined) return;
    if (draft === byId.get(id)?.text || apply([id], { kind: "text", text: draft })) drafts.current.delete(id);
  };

  /** Commits the open line before anything else takes focus or changes scope. */
  const flush = () => {
    if (!editing) return;
    commit(editing);
    setEditing(null);
  };

  const openSheet = (next: Sheet) => {
    flush();
    props.onClearAssetSelection?.();
    if (next.kind === "storyboard" && destination !== SCRIPT && destination !== MEDIA) bridge.openScene(scene.id);
    setSheet(next);
    if (next.kind !== "paste") reveal("inspector");
  };
  const openTimeline = (allCues: boolean) => {
    flush();
    if (destination !== SCRIPT && destination !== MEDIA) bridge.openScene(scene.id);
    setTimelineScope(allCues ? "scene" : "selection");
    reveal("timeline");
  };
  const closePanel = () => setSheet(null);

  const goTo = (id: string) => {
    flush();
    setDestination(id);
    if (isNarrow()) setPane("library");
    else updateLayout({ leftCollapsed: false });
    if (id !== SCRIPT && id !== MEDIA && !visited.includes(id)) setVisited((list) => [...list, id]);
  };

  const focusLine = (id: LineId) =>
    listRef.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(id)}"] [data-cell="text"]`)?.focus();

  const targets = (id: LineId) => (selected.includes(id) && selected.length > 1 ? selected : [id]);

  const choose = (id: LineId, mode: "replace" | "toggle" | "range") => {
    const from = anchor.current && byId.has(anchor.current) ? anchor.current : current;
    if (mode === "range" && from) {
      const start = Math.min(indexOf.get(from)!, indexOf.get(id)!);
      const end = Math.max(indexOf.get(from)!, indexOf.get(id)!);
      select(
        scene.lines.slice(start, end + 1).map((line) => line.id),
        id,
      );
      return;
    }
    anchor.current = id;
    if (mode === "toggle")
      select(selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id], id);
    else select([id], id);
  };

  const startEditing = (line: StudioLine) => {
    if (line.kind !== "speech") return;
    if (line.locked.text) {
      notify?.(t("authoring.skippedLocked", { count: 1 }));
      return;
    }
    if (!drafts.current.has(line.id)) drafts.current.set(line.id, line.text);
    setEditing(line.id);
  };

  const inspect = (line: StudioLine, nodeId?: string) => {
    if (renderInspector) {
      if (nodeId) {
        select([line.id], line.id, nodeId);
        openSheet({ kind: "inspect", lines: [line.id], nodeIds: [nodeId] });
        return;
      }
      if (!selected.includes(line.id)) select([line.id], line.id);
      openSheet({ kind: "inspect", lines: targets(line.id) });
    }
  };

  const play = () => {
    flush();
    const from = current ?? scene.lines[0]?.id;
    if (from) bridge.play(scene.id, from);
  };

  const addLine = (after: LineId | null, speakers: string[]) => {
    try {
      const id = bridge.insertAfter(scene.id, after, { kind: "speech", speakers, text: "" });
      drafts.current.set(id, "");
      anchor.current = id;
      select([id], id);
      setEditing(id);
    } catch (error) {
      notify?.(t(error instanceof Error ? error.message : String(error)));
    }
  };

  const insertAfter = current ?? lastLine?.id ?? null;
  const addLineAtCursor = () => {
    flush();
    addLine(insertAfter, insertAfter ? byId.get(insertAfter)!.speakers.map((speaker) => speaker.castId) : []);
  };

  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };

  const openCast = (line: StudioLine, castId: string | null, tab: CastPickerTab, nodeId?: string) => {
    if (nodeId || !selected.includes(line.id)) select([line.id], line.id, nodeId ?? line.id);
    openSheet({ kind: "cast", castId, lines: nodeId ? [line.id] : targets(line.id), tab });
  };

  const onWorkbenchKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const target = event.target as Element;
    if (target.closest(".author-sheet, .author-panel")) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key === "Enter") {
      event.preventDefault();
      play();
      return;
    }
    if (isTextTarget(target)) return;
    const row = target.closest<HTMLElement>("[data-line]");
    if (desk?.querySelector(":scope > .route-monitor")) return;
    if (event.key === " " && !target.closest("button, a, summary, [role='separator']")) {
      event.preventDefault();
      if (transport.getSnapshot().target) transport.toggle();
      else if (model.playback.playing) bridge.stop();
      else bridge.resume();
    } else if (mod && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) bridge.redo();
      else bridge.undo();
    } else if (mod && event.key.toLowerCase() === "y") {
      event.preventDefault();
      bridge.redo();
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && row) {
      event.preventDefault();
      const next = scene.lines[indexOf.get(row.dataset.line!)! + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        choose(next.id, event.shiftKey ? "range" : "replace");
        focusLine(next.id);
      }
    } else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && row) {
      const cells = [...row.querySelectorAll<HTMLElement>("[data-nav]")];
      const next = cells[cells.indexOf(target as HTMLElement) + (event.key === "ArrowRight" ? 1 : -1)];
      if (next) {
        event.preventDefault();
        next.focus();
      }
    } else if ((event.key === "Enter" || event.key === "F2") && row && !target.closest("button")) {
      event.preventDefault();
      const line = byId.get(row.dataset.line!)!;
      if (line.kind === "speech") startEditing(line);
      else inspect(line);
    } else if (event.key === "Escape" && selected.length > 0) {
      select(current ? [current] : [], current);
      setTouchSelecting(false);
    }
  };

  const rowFocus = current ?? scene.lines[0]?.id;
  const canPlayStage = scene.lines.length > 0 && model.playback.ready;
  const hasWorkspaceMenu = Boolean(onLibrary || onHistory || onTools || onAssets || onImport);
  const menuItem = (label: string, run: () => void, hostAction?: string) => (
    <DropdownMenu.Item
      data-host-action={hostAction}
      onSelect={() => {
        flush();
        run();
      }}
    >
      {t(label)}
    </DropdownMenu.Item>
  );
  const workspaceMenu = hasWorkspaceMenu ? (
    <DropdownMenu.Root dir={i18n.dir()}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="author-icon-button"
          aria-label={t("Workspace actions")}
          title={t("Workspace actions")}
        >
          <MoreVertical aria-hidden />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="editor-file-menu" align="end" sideOffset={4}>
          {onLibrary && menuItem("Command library", onLibrary)}
          {onHistory && menuItem("Version history", onHistory)}
          {onTools && menuItem("Project files", onTools)}
          {onAssets && menuItem("Assets", onAssets, "assets")}
          {onImport && menuItem("Import", onImport, "import")}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  ) : null;

  const activeTools = (
    <>
      {previewTools}
      {(issueCount > 0 || diagnostics) && (
        <button
          type="button"
          className="author-icon-button author-issue-button"
          aria-label={t("authoring.issues")}
          title={t("authoring.issues")}
          aria-pressed={sheet?.kind === "issues"}
          onClick={() => (sheet?.kind === "issues" ? closePanel() : openSheet({ kind: "issues" }))}
        >
          <AlertCircle aria-hidden />
          {issueCount > 0 && <span className="author-badge">{issueCount}</span>}
        </button>
      )}
    </>
  );

  const indicator = (
    <DropdownMenu.ItemIndicator className="editor-menu-indicator">
      <Check size={14} aria-hidden />
    </DropdownMenu.ItemIndicator>
  );
  const stageMenu = (
    <DropdownMenu.Root dir={i18n.dir()}>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="author-icon-button" aria-label={t("Stage actions")} title={t("Stage actions")}>
          <MoreVertical aria-hidden />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="editor-file-menu" align="end" sideOffset={4}>
          {hasTimeline && (
            <>
              <DropdownMenu.Item disabled={previewActions?.detached} onSelect={openMonitor}>
                {t("Timeline monitor")}
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => transport.markRange("in")}>
                <span>
                  {t("Mark in")} {range.start.toFixed(2)} s
                </span>
                <kbd>I</kbd>
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => transport.markRange("out")}>
                <span>
                  {t("Mark out")}
                  {range.end !== undefined && ` ${range.end.toFixed(2)} s`}
                </span>
                <kbd>O</kbd>
              </DropdownMenu.Item>
              <DropdownMenu.CheckboxItem checked={range.repeat} onSelect={() => transport.markRange("repeat")}>
                <span>{t("Loop range")}</span>
                <kbd>R</kbd>
                {indicator}
              </DropdownMenu.CheckboxItem>
              <DropdownMenu.Item onSelect={() => transport.markRange("clear")}>{t("Clear range")}</DropdownMenu.Item>
              <DropdownMenu.Separator />
            </>
          )}
          <DropdownMenu.Label>{t("Preview resolution")}</DropdownMenu.Label>
          <DropdownMenu.RadioGroup
            value={String(previewWidth)}
            onValueChange={(value) => transport.setPreviewWidth(Number(value))}
          >
            {[320, 640, 1280, 1920].map((width) => (
              <DropdownMenu.RadioItem key={width} value={String(width)}>
                <span>{width} px</span>
                {indicator}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
          <DropdownMenu.Separator />
          <DropdownMenu.CheckboxItem checked={director} onSelect={() => setDirector((value) => !value)}>
            <span>{t("authoring.director")}</span>
            {indicator}
          </DropdownMenu.CheckboxItem>
          {previewActions && (
            <>
              <DropdownMenu.Separator />
              <DropdownMenu.Item disabled={!previewActions.canExportVideo} onSelect={() => previewActions.openVideoExport()}>
                {t(
                  previewActions.videoReplaying
                    ? "Stop route preview"
                    : previewActions.videoRecording
                      ? "Export progress"
                      : "Export stage video",
                )}
              </DropdownMenu.Item>
              <DropdownMenu.Item disabled={!previewActions.canRefresh} onSelect={() => previewActions.refresh()}>
                {t("Refresh preview")}
              </DropdownMenu.Item>
              <DropdownMenu.Item disabled={!previewActions.canDetach} onSelect={() => previewActions.detach()}>
                {t(previewActions.detached ? "Dock preview" : "Detach preview")}
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => previewActions.openDebugger()}>{t("Preview debugger")}</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => previewActions.openRouteMonitor()}>
                {t("routeMonitor.title")}
              </DropdownMenu.Item>
            </>
          )}
          {(assistant || storyboard) && <DropdownMenu.Separator data-host-action="tools" />}
          {assistant && (
            <DropdownMenu.Item data-host-action="assistant" onSelect={() => openSheet({ kind: "assistant" })}>
              {t("ai.assistant")}
            </DropdownMenu.Item>
          )}
          {storyboard && (
            <DropdownMenu.Item data-host-action="storyboard" onSelect={() => openSheet({ kind: "storyboard" })}>
              {t("Storyboard")}
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );

  const sheetLines =
    sheet?.kind === "cast" || sheet?.kind === "inspect"
      ? (selected.length ? selected : sheet.lines)
          .map((id) => byId.get(id))
          .filter((line): line is StudioLine => line !== undefined)
      : [];
  const playingId = model.playback.playing ? model.playback.lineId : null;
  const monitorLine = playingId && byId.has(playingId) ? playingId : (current ?? model.playback.lineId);
  const inspectorIds = sheet?.kind === "inspect" ? (sheet.nodeIds ?? sheetLines.map((line) => line.id)) : [];
  const selecting = view === "script" && (selected.length > 1 || touchSelecting);
  const inspectorNavigation = ([-1, 1] as const).map((step) => {
    const next = scene.lines[(current ? indexOf.get(current)! : 0) + step];
    const label = t(step < 0 ? "Previous line" : "Next line");
    return (
      <button
        type="button"
        key={step}
        className="author-icon-button"
        aria-label={label}
        title={label}
        disabled={!next}
        onClick={() => choose(next!.id, "replace")}
      >
        {step < 0 ? <ChevronLeft aria-hidden /> : <ChevronRight aria-hidden />}
      </button>
    );
  });

  // What the properties panel shows: an explicit task first, then the selected asset, clip, and line.
  const sheetShown =
    sheet !== null &&
    sheet.kind !== "paste" &&
    (sheet.kind === "cast"
      ? sheetLines.length > 0
      : sheet.kind === "inspect"
        ? Boolean(renderInspector) && inspectorIds.length > 0
        : true);
  const inspectorMode = sheetShown
    ? sheet!.kind
    : props.assetInspector
      ? "asset"
      : cue
        ? "cue"
        : renderInspector && (selected.length > 0 || rowFocus || selectedNode)
          ? "properties"
          : "empty";
  const inspectorTitle =
    inspectorMode === "cast"
      ? sheetLines.length > 1
        ? t("authoring.selectedCount", { count: sheetLines.length })
        : t("Character")
      : inspectorMode === "inspect"
        ? sheetLines.length > 1
          ? t("authoring.selectedCount", { count: sheetLines.length })
          : t("authoring.details")
        : inspectorMode === "locks"
          ? t("authoring.locks")
          : inspectorMode === "assistant"
            ? t("ai.assistant")
            : inspectorMode === "storyboard"
              ? t("Storyboard")
              : inspectorMode === "issues"
                ? t("authoring.issues")
                : inspectorMode === "asset"
                  ? props.assetInspector!.title
                  : inspectorMode === "cue"
                    ? cue!.title
                    : selected.length > 1
                      ? t("authoring.selectedCount", { count: selected.length })
                      : t("Properties");
  const inspectorClose = sheetShown
    ? closePanel
    : inspectorMode === "asset"
      ? () => props.onClearAssetSelection?.()
      : inspectorMode === "cue"
        ? () => cue!.close()
        : undefined;
  const inspectorGroup = sheetShown
    ? t("Tools")
    : inspectorMode === "asset"
      ? t("Project media")
      : inspectorMode === "cue"
        ? t("Timeline clip")
        : t("authoring.script");

  // Panel sizes follow the space the host gives the desk, so an 840px embed keeps a usable stage.
  const width = deskSize.width || 1280;
  const height = deskSize.height || 800;
  let left = layout.leftCollapsed ? RAIL : clamp(layout.left || Math.round(width >= 1200 ? 380 : width * .26), MIN_LEFT, width * 0.42);
  let right = layout.rightCollapsed ? RAIL : clamp(layout.right || Math.round(width >= 1200 ? 340 : width * .24), MIN_RIGHT, width * 0.40);
  const overflow = left + right + 2 * GUTTER + MIN_CENTER - width;
  if (overflow > 0 && !layout.rightCollapsed) right = Math.max(MIN_RIGHT, right - overflow);
  const remaining = left + right + 2 * GUTTER + MIN_CENTER - width;
  if (remaining > 0 && !layout.leftCollapsed) left = Math.max(MIN_LEFT, left - remaining);
  const timelineMax = height - MIN_STAGE - GUTTER;
  const timelineHeight = clamp(layout.timeline || 316, MIN_TIMELINE, timelineMax);
  const libraryMax = height - MIN_ADD - GUTTER;
  const libraryHeight = clamp(layout.library || Math.round(height / 2), MIN_LIBRARY, libraryMax);
  const sideMax = (side: number) => Math.max(side, width - (left + right - side) - 2 * GUTTER - MIN_CENTER);

  const navItems: StudioDestination[] = [
    ...(props.mediaDock ? [{ id: MEDIA, label: t("Media"), icon: <Library aria-hidden />, content: null }] : []),
    { id: SCRIPT, label: t("authoring.script"), icon: <ScrollText aria-hidden />, content: null },
    ...destinations,
  ];
  const workbenchClasses = [
    "author-workbench",
    timelineView ? "has-timeline" : "",
    layout.leftCollapsed ? "is-left-collapsed" : "",
    layout.rightCollapsed ? "is-right-collapsed" : "",
    layout.timelineCollapsed ? "is-timeline-collapsed" : "",
    layout.addCollapsed ? "is-add-collapsed" : "",
    stageCollapsed ? "is-stage-collapsed" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const panes: { id: Pane; label: string; icon: ReactNode; badge?: boolean }[] = [
    { id: "library", label: t("Library"), icon: <Library aria-hidden /> },
    { id: "add", label: t("Add"), icon: <Plus aria-hidden /> },
    ...(timelineView ? [{ id: "timeline" as const, label: t("Timeline"), icon: <GanttChart aria-hidden /> }] : []),
    {
      id: "inspector",
      label: t("Properties"),
      icon: <SlidersHorizontal aria-hidden />,
      badge: inspectorMode !== "empty" && inspectorMode !== "properties",
    },
  ];

  const manuscript = (
    <section className="author-manuscript" aria-label={t("authoring.script")} hidden={activeDestination !== SCRIPT}>
      <div className="author-manuscript-head">
        {model.scenes.length > 1 ? (
          <select
            className="author-scene-select"
            aria-label={t("Scene")}
            value={scene.id}
            onChange={(event) => {
              flush();
              bridge.openScene(event.target.value);
            }}
          >
            {model.scenes.map((option) => (
              <option key={option.id} value={option.id}>
                {option.chapter ? `${option.chapter} / ${option.title}` : option.title}
              </option>
            ))}
          </select>
        ) : (
          <h3 className="author-scene-title">{scene.title}</h3>
        )}
        {view === "source" && hasSource ? (
          <button type="button" className="author-button" onClick={() => setView("script")}>
            <ChevronLeft aria-hidden />
            {t("Back to manuscript")}
          </button>
        ) : (
          <button
            type="button"
            className="author-icon-button"
            aria-label={t("authoring.addLine")}
            title={t("authoring.addLine")}
            onClick={addLineAtCursor}
          >
            <Plus aria-hidden />
          </button>
        )}
        {(hasSource || onPasteText) && (
          <DropdownMenu.Root dir={i18n.dir()}>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className="author-icon-button"
                aria-label={t("Manuscript actions")}
                title={t("Manuscript actions")}
              >
                <MoreVertical aria-hidden />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="editor-file-menu" align="end" sideOffset={4}>
                {hasSource && (
                  <DropdownMenu.CheckboxItem
                    checked={view === "source"}
                    onSelect={() => {
                      if (view === "source") setView("script");
                      else {
                        flush();
                        setView("source");
                      }
                    }}
                  >
                    <span>{t("Advanced text")}</span>
                    {indicator}
                  </DropdownMenu.CheckboxItem>
                )}
                {onPasteText && (
                  <DropdownMenu.Item onSelect={() => openSheet({ kind: "paste" })}>
                    {t("authoring.pasteText")}
                  </DropdownMenu.Item>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      </div>

      {view === "source" ? (
        <div className="author-source">
          {sourceEditor ?? (
            <textarea
              className="author-source-text"
              spellCheck={false}
              aria-label={t("authoring.source")}
              value={source!.text}
              onChange={(event) => source!.onChange(event.target.value)}
            />
          )}
        </div>
      ) : scene.lines.length === 0 ? (
        <div className="author-empty">
          <button type="button" className="author-button author-button--filled" onClick={() => addLine(null, [])}>
            <Plus aria-hidden />
            {t("authoring.addLine")}
          </button>
          {onPasteText && (
            <button type="button" className="author-button" onClick={() => openSheet({ kind: "paste" })}>
              <ClipboardPaste aria-hidden />
              {t("authoring.pasteText")}
            </button>
          )}
          {onImport && (
            <button type="button" className="author-button" onClick={onImport}>
              <FolderOpen aria-hidden />
              {t("Import")}
            </button>
          )}
        </div>
      ) : (
        <div ref={listRef} className="author-lines-scroll" onScroll={cancelPress}>
          <div
            className={director ? "author-lines is-directing" : "author-lines"}
            role="grid"
            aria-multiselectable
            aria-label={scene.title}
            aria-rowcount={scene.lines.length}
          >
            {scene.lines.map((line, index) => {
              const isSelected = selected.includes(line.id);
              const lockedFields = LOCK_FIELDS.filter((field) => line.locked[field]);
              const classes = ["author-line", `author-line--${line.kind}`];
              if (isSelected) classes.push("is-selected");
              if (line.id === current) classes.push("is-current");
              if (line.issues.length > 0) classes.push("has-issue");
              if (line.id === playingId) classes.push("is-playing");
              const speakerNames =
                line.speakerLabel ??
                (line.speakers.map((speaker) => speaker.displayName).join(t("authoring.speakerJoin")) ||
                  t("Narration"));
              return (
                <div
                  key={line.id}
                  data-line={line.id}
                  className={classes.join(" ")}
                  role="row"
                  aria-rowindex={index + 1}
                  aria-selected={isSelected}
                  onPointerDown={(event) => {
                    if (event.pointerType !== "touch") return;
                    cancelPress();
                    press.current = {
                      x: event.clientX,
                      y: event.clientY,
                      timer: window.setTimeout(() => {
                        press.current = null;
                        pressed.current = true;
                        setTouchSelecting(true);
                        choose(line.id, "toggle");
                      }, LONG_PRESS_MS),
                    };
                  }}
                  onPointerMove={(event) => {
                    if (
                      press.current &&
                      Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 10
                    )
                      cancelPress();
                  }}
                  onPointerUp={cancelPress}
                  onPointerCancel={cancelPress}
                  onContextMenu={(event) => {
                    if (pressed.current) event.preventDefault();
                  }}
                  onClick={(event) => {
                    if (pressed.current) {
                      pressed.current = false;
                      return;
                    }
                    if ((event.target as Element).closest("button, textarea")) return;
                    if (event.shiftKey) choose(line.id, "range");
                    else if (event.ctrlKey || event.metaKey || touchSelecting) choose(line.id, "toggle");
                    else if (
                      current === line.id &&
                      selected.length === 1 &&
                      line.kind === "speech" &&
                      (event.target as Element).closest(".author-line-text")
                    )
                      startEditing(line);
                    else choose(line.id, "replace");
                  }}
                  onDoubleClick={(event) => {
                    if ((event.target as Element).closest("button, textarea")) return;
                    if (line.kind === "speech") startEditing(line);
                    else inspect(line);
                  }}
                >
                  <span className="author-line-gutter" role="gridcell">
                    {line.issues.length > 0 ? (
                      <AlertCircle aria-label={t("authoring.issues")} />
                    ) : lockedFields.length > 0 ? (
                      <Lock aria-label={t("authoring.locked")} />
                    ) : (
                      index + 1
                    )}
                  </span>
                  <span className="author-line-who" role="gridcell">
                    {line.kind === "speech" ? (
                      <button
                        type="button"
                        className="author-speaker"
                        data-nav
                        tabIndex={-1}
                        onClick={() => openCast(line, line.speakers[0]?.castId ?? null, "character")}
                      >
                        {speakerNames}
                        {line.emotion && <span className="author-emotion">{line.emotion}</span>}
                      </button>
                    ) : (
                      <span className="author-direction-mark">
                        <Image aria-hidden />
                      </span>
                    )}
                  </span>
                  <div className="author-line-body" role="gridcell">
                    {editing === line.id ? (
                      <LineEditor
                        initial={drafts.current.get(line.id) ?? line.text}
                        label={speakerNames}
                        onDraft={(text) => drafts.current.set(line.id, text)}
                        onDone={(how) => {
                          const text = drafts.current.get(line.id) ?? line.text;
                          commit(line.id);
                          setEditing(null);
                          if (how === "next" && text.trim())
                            addLine(
                              line.id,
                              line.speakers.map((speaker) => speaker.castId),
                            );
                          else if (how === "done") focusLine(line.id);
                        }}
                        onCancel={() => {
                          drafts.current.delete(line.id);
                          setEditing(null);
                          focusLine(line.id);
                        }}
                      />
                    ) : (
                      <p
                        className="author-line-text"
                        data-cell="text"
                        data-nav
                        tabIndex={line.id === rowFocus ? 0 : -1}
                      >
                        {line.text}
                      </p>
                    )}
                    {lockedFields.length > 0 && (
                      <p className="author-line-locks">
                        <Lock aria-hidden />
                        {t("authoring.lineLocked", {
                          fields: lockedFields.map((field) => t(FIELD_LABEL[field])).join(t("authoring.listJoin")),
                        })}
                      </p>
                    )}
                    {director && line.notes.length > 0 && (
                      <ul className="author-notes">
                        {line.notes.map((note) => {
                          const Icon = NOTE_ICON[note.kind];
                          const lockField = NOTE_LOCK[note.kind];
                          const locked = lockField !== null && line.locked[lockField] === true;
                          const pickable =
                            note.castId !== undefined &&
                            (note.kind === "costume" || note.kind === "motion" || note.kind === "face");
                          const opens = pickable || renderInspector !== undefined || timeline !== undefined;
                          return (
                            <li key={note.id} className={locked ? "author-note is-locked" : "author-note"}>
                              {opens ? (
                                <button
                                  type="button"
                                  className="author-note-main"
                                  aria-current={selectedNode === note.id || undefined}
                                  data-nav
                                  tabIndex={-1}
                                  onClick={() => {
                                    if (pickable) openCast(line, note.castId!, note.kind as CastOptionGroup, note.id);
                                    else if (renderInspector) inspect(line, note.id);
                                    else {
                                      choose(line.id, "replace");
                                      openTimeline(false);
                                    }
                                  }}
                                >
                                  <Icon aria-hidden />
                                  <span>{note.label}</span>
                                  {locked && <Lock aria-label={t("authoring.locked")} />}
                                </button>
                              ) : (
                                <span className="author-note-main">
                                  <Icon aria-hidden />
                                  <span>{note.label}</span>
                                  {locked && <Lock aria-label={t("authoring.locked")} />}
                                </span>
                              )}
                              {!locked && (
                                <button
                                  type="button"
                                  className="author-note-remove"
                                  data-nav
                                  tabIndex={-1}
                                  aria-label={t("authoring.removeNote", { label: note.label })}
                                  title={t("authoring.removeNote", { label: note.label })}
                                  onClick={() => apply([line.id], { kind: "remove-note", noteId: note.id })}
                                >
                                  <X aria-hidden />
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                  <span className="author-line-actions" role="gridcell">
                    {renderInspector && (
                      <button
                        type="button"
                        className="author-icon-button"
                        data-nav
                        tabIndex={-1}
                        aria-label={t("authoring.details")}
                        title={t("authoring.details")}
                        onClick={() => inspect(line)}
                      >
                        <SlidersHorizontal aria-hidden />
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {selecting && (
        <div className="author-selection" role="toolbar" aria-label={t("Selected")}>
          <span className="author-selection-count">{t("authoring.selectedCount", { count: selected.length })}</span>
          {selected.length > 0 && (
            <>
              <button
                type="button"
                className="author-icon-button"
                aria-label={t("Character")}
                title={t("Character")}
                onClick={() => {
                  const first = byId.get(selected[0]!)!;
                  openSheet({ kind: "cast", castId: first.speakers[0]?.castId ?? null, lines: selected, tab: "character" });
                }}
              >
                <Shirt aria-hidden />
              </button>
              {renderInspector && (
                <button
                  type="button"
                  className="author-icon-button"
                  aria-label={t("authoring.details")}
                  title={t("authoring.details")}
                  onClick={() => openSheet({ kind: "inspect", lines: selected })}
                >
                  <SlidersHorizontal aria-hidden />
                </button>
              )}
              <button
                type="button"
                className="author-icon-button"
                aria-label={t("authoring.locks")}
                title={t("authoring.locks")}
                onClick={() => openSheet({ kind: "locks" })}
              >
                <Lock aria-hidden />
              </button>
              {timeline && (
                <button
                  type="button"
                  className="author-icon-button"
                  aria-label={t("Timeline")}
                  title={t("Timeline")}
                  onClick={() => openTimeline(false)}
                >
                  <Clock aria-hidden />
                </button>
              )}
              <button
                type="button"
                className="author-icon-button"
                aria-label={t("Delete")}
                title={t("Delete")}
                onClick={() => {
                  if (apply(selected, { kind: "delete" })) select([], null);
                }}
              >
                <Trash2 aria-hidden />
              </button>
            </>
          )}
          <button
            type="button"
            className="author-icon-button"
            aria-label={t("authoring.clearSelection")}
            title={t("authoring.clearSelection")}
            onClick={() => {
              select(current ? [current] : [], current);
              setTouchSelecting(false);
            }}
          >
            <X aria-hidden />
          </button>
        </div>
      )}
    </section>
  );

  return (
    <TimelineWorkspaceContext.Provider value={timelineWorkspace}>
      <div
        ref={deskRef}
        className={workbenchClasses}
        data-pane={pane}
        style={
          {
            "--desk-left": `${left}px`,
            "--desk-right": `${right}px`,
            "--desk-timeline": `${timelineHeight}px`,
            "--desk-library": `${libraryHeight}px`,
          } as CSSProperties
        }
        onKeyDown={onWorkbenchKey}
      >
        <div className="desk-left" aria-label={t("Library")} role="group">
          <nav className="desk-rail" aria-label={t("Library")}>
            <button
              type="button"
              className="author-icon-button"
              aria-label={t("Expand panel")}
              title={t("Expand panel")}
              onClick={() => updateLayout({ leftCollapsed: false })}
            >
              <ChevronRight aria-hidden />
            </button>
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className="author-icon-button"
                aria-label={item.label}
                title={item.label}
                aria-current={activeDestination === item.id ? "page" : undefined}
                onClick={() => goTo(item.id)}
              >
                {item.icon}
              </button>
            ))}
            <button
              type="button"
              className="author-icon-button"
              aria-label={t("Add")}
              title={t("Add")}
              onClick={() => {
                reveal("add");
                setAddFocus((value) => value + 1);
              }}
            >
              <Sparkles aria-hidden />
            </button>
          </nav>
          <section className="desk-library" aria-label={t("Library")}>
            <header className="desk-tabs">
              <div className="desk-tablist" role="tablist" aria-label={t("authoring.destinations")}>
                {navItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    className="desk-tab"
                    aria-selected={activeDestination === item.id}
                    title={item.label}
                    onClick={() => goTo(item.id)}
                  >
                    <span className="desk-tab-icon" aria-hidden>
                      {item.icon}
                    </span>
                    <span className="desk-tab-label">{item.label}</span>
                  </button>
                ))}
              </div>
              {workspaceMenu}
              <button
                type="button"
                className="author-icon-button desk-fold"
                aria-label={t("Collapse panel")}
                title={t("Collapse panel")}
                onClick={() => updateLayout({ leftCollapsed: true })}
              >
                <ChevronLeft aria-hidden />
              </button>
            </header>
            <div className="desk-library-body">
              {props.mediaDock && (
                <section className="author-media-surface" aria-label={t("Project media")} hidden={activeDestination !== MEDIA}>
                  {props.mediaDock}
                </section>
              )}
              {manuscript}
              {destinations
                .filter((item) => visited.includes(item.id) || item.id === activeDestination)
                .map((item) => (
                  <section
                    key={item.id}
                    className="author-destination"
                    aria-label={item.label}
                    hidden={activeDestination !== item.id}
                  >
                    {item.content}
                  </section>
                ))}
            </div>
          </section>
          <Splitter
            axis="y"
            className="desk-split-library"
            label={t("Resize library")}
            value={libraryHeight}
            min={MIN_LIBRARY}
            max={libraryMax}
            onChange={(value) => updateLayout({ library: value, addCollapsed: false })}
            onToggle={() => updateLayout({ addCollapsed: !layout.addCollapsed })}
          />
          {props.renderAddLibrary && (
            <DockPanel
              title={t("Add")}
              className="desk-add"
              collapse={layout.addCollapsed ? "up" : "down"}
              closeLabel={t(layout.addCollapsed ? "Expand panel" : "Collapse panel")}
              onClose={() => updateLayout({ addCollapsed: !layout.addCollapsed })}
              actions={
                <span className="desk-add-target" title={t(inserter ? "Adds at the playhead" : "Adds after the current line")}>
                  {t(inserter ? "Playhead" : "After line")}
                </span>
              }
            >
              {props.renderAddLibrary(inserter, addFocus)}
            </DockPanel>
          )}
        </div>
        <Splitter
          axis="x"
          className="desk-split-left"
          label={t("Resize library")}
          value={left}
          min={MIN_LEFT}
          max={sideMax(left)}
          onChange={(value) => updateLayout({ left: value, leftCollapsed: false })}
          onToggle={() => updateLayout({ leftCollapsed: !layout.leftCollapsed })}
        />

        <StageDock
          stage={stage}
          aspect={stageAspect}
          collapsed={stageCollapsed}
          playing={model.playback.playing}
          position={Math.max(
            0,
            scene.lines.findIndex((line) => line.id === monitorLine),
          )}
          length={scene.lines.length}
          canPlay={canPlayStage}
          speakers={current ? byId.get(current)!.speakers : []}
          activeTools={activeTools}
          stageMenu={stageMenu}
          scenes={model.scenes}
          activeSceneId={scene.id}
          onSelectScene={(id) => {
            flush();
            bridge.openScene(id);
          }}
          transport={transport}
          onToggleCollapsed={() => setStageCollapsed((value) => !value)}
          onFullscreen={previewActions ? () => previewActions.fullscreen() : undefined}
          onPlay={play}
          onResume={() => bridge.resume()}
          onRestart={() => bridge.restart()}
          onSeek={(index) => {
            const line = scene.lines[index];
            if (line) bridge.seek(scene.id, line.id);
          }}
          onStop={() => bridge.stop()}
        />

        <Splitter
          axis="x"
          invert
          className="desk-split-right"
          label={t("Resize properties")}
          value={right}
          min={MIN_RIGHT}
          max={sideMax(right)}
          onChange={(value) => updateLayout({ right: value, rightCollapsed: false })}
          onToggle={() => updateLayout({ rightCollapsed: !layout.rightCollapsed })}
        />

        <aside className="desk-inspector" data-panel={inspectorMode} aria-label={t("Properties")}>
          <button
            type="button"
            className="desk-inspector-rail"
            aria-label={t("Expand panel")}
            title={`${t("Properties")}: ${inspectorTitle}`}
            onClick={() => updateLayout({ rightCollapsed: false })}
          >
            <SlidersHorizontal aria-hidden />
            <span>{t("Properties")}</span>
          </button>
          <section className="author-panel author-inspector" aria-label={inspectorTitle}>
            <header className="author-panel-header">
              <div className="desk-inspector-heading">
                <span className="desk-inspector-group">{inspectorGroup}</span>
                <h2>{inspectorTitle}</h2>
              </div>
              <div className="author-panel-context-actions">
                {(inspectorMode === "properties" || inspectorMode === "inspect") && inspectorNavigation}
                {inspectorClose && (
                  <button
                    type="button"
                    className="author-icon-button"
                    aria-label={t("Close")}
                    title={t("Close")}
                    onClick={inspectorClose}
                  >
                    <X aria-hidden />
                  </button>
                )}
                <button
                  type="button"
                  className="author-icon-button desk-fold"
                  aria-label={t("Collapse panel")}
                  title={t("Collapse panel")}
                  onClick={() => updateLayout({ rightCollapsed: true })}
                >
                  <ChevronRight aria-hidden />
                </button>
              </div>
            </header>
            <div className="author-panel-body">
              <div className="author-cue-dock" ref={setInspectorHost} hidden={inspectorMode !== "cue"} />
              {inspectorMode === "asset" && props.assetInspector!.content}
              {inspectorMode === "properties" &&
                renderInspector!(
                  scene.id,
                  selectedNode && selected.length < 2 ? [selectedNode] : selected.length ? selected : [rowFocus!],
                )}
              {inspectorMode === "inspect" && renderInspector!(scene.id, inspectorIds)}
              {inspectorMode === "cast" && sheet?.kind === "cast" && (
                <CastPicker
                  key={`${scene.id}:${sheetLines.map((line) => line.id).join(",")}`}
                  bridge={bridge}
                  sceneId={scene.id}
                  cast={model.cast}
                  castId={sheet.castId}
                  lines={sheetLines}
                  initialTab={sheet.tab}
                  onApply={(change) =>
                    apply(
                      sheetLines.map((line) => line.id),
                      change,
                    )
                  }
                  onAdd={
                    onAssets
                      ? () => {
                          setSheet(null);
                          onAssets();
                        }
                      : undefined
                  }
                />
              )}
              {inspectorMode === "locks" && (
                <div className="author-lock-grid">
                  {LOCK_FIELDS.map((field) => {
                    const count = selected.filter((id) => byId.get(id)!.locked[field]).length;
                    const all = selected.length > 0 && count === selected.length;
                    return (
                      <button
                        key={field}
                        type="button"
                        className="author-lock-toggle"
                        aria-pressed={all ? true : count > 0 ? "mixed" : false}
                        onClick={() => apply(selected, { kind: "lock", field, locked: !all })}
                      >
                        <Lock aria-hidden />
                        {t(FIELD_LABEL[field])}
                      </button>
                    );
                  })}
                </div>
              )}
              {inspectorMode === "assistant" && assistant}
              {inspectorMode === "storyboard" && storyboard}
              {inspectorMode === "issues" && (
                <>
                  <ul className="author-issues">
                    {model.issues.map((issue) => (
                      <li key={issue.id}>
                        {issue.lineId ? (
                          <button
                            type="button"
                            className={`author-issue author-issue--${issue.severity}`}
                            onClick={() => {
                              const lineId = issue.lineId!;
                              setSheet(null);
                              setView("script");
                              setDestination(SCRIPT);
                              if (issue.sceneId && issue.sceneId !== scene.id) {
                                pendingFocus.current = lineId;
                                bridge.openScene(issue.sceneId);
                              } else {
                                choose(lineId, "replace");
                                requestAnimationFrame(() => focusLine(lineId));
                              }
                            }}
                          >
                            <AlertCircle aria-hidden />
                            {issue.message}
                          </button>
                        ) : (
                          <p className={`author-issue author-issue--${issue.severity}`}>
                            <AlertCircle aria-hidden />
                            {issue.message}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                  {diagnostics}
                </>
              )}
              {inspectorMode === "empty" && (
                <p className="author-inspector-empty">{t("Select a clip, line, or asset to edit its properties.")}</p>
              )}
            </div>
          </section>
        </aside>

        {timelineView && (
          <>
            <Splitter
              axis="y"
              invert
              className="desk-split-timeline"
              label={t("Resize timeline")}
              value={timelineHeight}
              min={MIN_TIMELINE}
              max={timelineMax}
              onChange={(value) => updateLayout({ timeline: value, timelineCollapsed: false })}
              onToggle={() => updateLayout({ timelineCollapsed: !layout.timelineCollapsed })}
            />
            <DockPanel
              timeline
              title={t("Timeline")}
              className="desk-timeline"
              collapse={layout.timelineCollapsed ? "up" : "down"}
              closeLabel={t(layout.timelineCollapsed ? "Expand panel" : "Collapse panel")}
              onClose={() => updateLayout({ timelineCollapsed: !layout.timelineCollapsed })}
              actions={
                timelineScope === "selection" ? (
                  <button type="button" className="author-button" onClick={() => setTimelineScope("scene")}>
                    <GanttChart aria-hidden />
                    {t("Whole scene")}
                  </button>
                ) : undefined
              }
            >
              <TimelineInspectorHost.Provider value={inspectorHost}>
                {timelineScope === "scene" ? timelineView : timeline}
              </TimelineInspectorHost.Provider>
            </DockPanel>
          </>
        )}

        <nav className="desk-panes" aria-label={t("authoring.destinations")}>
          {panes.map((item) => (
            <button
              key={item.id}
              type="button"
              className="desk-pane-button"
              aria-current={pane === item.id ? "page" : undefined}
              onClick={() => setPane(item.id)}
            >
              <span className="desk-pane-icon" aria-hidden>
                {item.icon}
                {item.badge && <span className="desk-pane-dot" />}
              </span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        {sheet?.kind === "paste" && (
          <TaskSheet title={t("authoring.pasteText")} onClose={() => setSheet(null)}>
            <form
              className="author-paste"
              onSubmit={(event) => {
                event.preventDefault();
                onPasteText!(pasteText);
                setPasteText("");
                setSheet(null);
              }}
            >
              <textarea
                aria-label={t("authoring.pasteText")}
                value={pasteText}
                onChange={(event) => setPasteText(event.target.value)}
              />
              <button type="submit" className="author-button author-button--filled" disabled={!pasteText.trim()}>
                {t("authoring.pasteTextAction")}
              </button>
            </form>
          </TaskSheet>
        )}
      </div>
    </TimelineWorkspaceContext.Provider>
  );
}

interface LineEditorProps {
  initial: string;
  label: string;
  onDraft(text: string): void;
  /** "next": Enter, continue with a new line; "done": explicit finish; "blur": focus left. */
  onDone(how: "next" | "done" | "blur"): void;
  onCancel(): void;
}

function LineEditor({ initial, label, onDraft, onDone, onCancel }: LineEditorProps) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);

  useEffect(() => {
    const field = ref.current!;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);

  const finish = (how: "next" | "done" | "blur") => {
    if (done.current) return;
    done.current = true;
    onDone(how);
  };

  return (
    <textarea
      ref={ref}
      className="author-line-input"
      rows={1}
      aria-label={label}
      value={value}
      onChange={(event) => {
        setValue(event.target.value);
        onDraft(event.target.value);
      }}
      onBlur={() => finish("blur")}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
          event.preventDefault();
          finish("next");
        } else if (event.key === "Escape") {
          event.preventDefault();
          done.current = true;
          onCancel();
        }
      }}
    />
  );
}
