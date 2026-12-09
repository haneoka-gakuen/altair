import {
  cloneAltairNodeGroup,
  createTimelineTimingContext,
  cutTimelineNode,
  parseAltairProjectDocument,
  parseAltairSceneDocument,
  serializeAltairDocument,
  type AltairAuthoredNode,
  type AltairSceneDocument,
  type JsonObject,
  type TimelineTimingContext,
} from "@haneoka/altair/documents";
import { altairCommandTypeKey, type AltairCommandGroup } from "@haneoka/altair";
import type { EditorSession } from "../session";
import type { DocumentChange } from "../proposal";
import { NATIVE_PROJECT_PATH, nativeScenePath, readNativeWorkspace, updateNativeNode } from "../native-project";
import { sessionCommandLibrary } from "../command-library";
import {
  appendTimelineCue,
  assignCueLane,
  createTimeline,
  cueLane,
  durationField,
  inferredSceneTimeline,
  isTimeline,
  linkTimelineCue,
  positionCue,
  removeCue,
  rippleDeleteCue,
  timelineCues,
  timelineLanes,
  type TimelineCue,
} from "../timeline-model";
import { tr } from "../i18n";

/**
 * The single editing model for scene documents.
 *
 * Every surface (manuscript, timeline, media bin, command palette, inspector) expresses its intent as one of these
 * commands. A command edits a `SceneDraft` and commits once through `EditorSession.updateDocuments`, so an edit that
 * touches several timelines, the scene root and the project manifest is still one undo step.
 */

const EPSILON = 0.0005;
const EXPLICIT = "haneoka.authoring.explicit";

export type EditMode = "overwrite" | "insert";

/** Where new nodes go: after a statement (or line inside a timeline), or at a time on a timeline track. */
export type InsertPlacement =
  | { readonly kind: "after"; readonly sceneId: string; readonly after: string | null; readonly wrapEmpty?: boolean }
  | {
      readonly kind: "time";
      readonly sceneId: string;
      readonly timelineId: string;
      readonly seconds: number;
      /** A track row id (`lane:<id>` for custom lanes). Automatic rows follow the node's own track. */
      readonly row?: string;
      readonly mode: EditMode;
    };

export interface ClipMove {
  readonly id: string;
  /** New start inside the owning timeline. */
  readonly seconds: number;
  /** Target track row; `undefined` keeps the current track. */
  readonly row?: string;
}

/** A clip edit addressed to the timeline that owns the clip. */
export interface TimelineClipMove extends ClipMove {
  readonly timelineId: string;
}

export function editTiming(session: EditorSession): TimelineTimingContext {
  try {
    return createTimelineTimingContext(readNativeWorkspace(session.getSnapshot().documents));
  } catch {
    const project = session.getSnapshot().project;
    return project
      ? {
          assets: project.assets,
          runtime: project.runtime,
          locale: typeof project.meta.locale === "string" ? project.meta.locale : undefined,
        }
      : {};
  }
}

function contains(node: AltairAuthoredNode, id: string): boolean {
  return node.id === id || Boolean(node.children?.some((child) => contains(child, id)));
}

/** The timeline that directly owns `id`, if any. */
export function owningTimeline(nodes: readonly AltairAuthoredNode[], id: string): AltairAuthoredNode | undefined {
  for (const node of nodes) {
    if (!node.children?.length) continue;
    if (isTimeline(node) && node.children.some((child) => child.id === id)) return node;
    const nested = owningTimeline(node.children, id);
    if (nested) return nested;
  }
  return undefined;
}

export function findNode(nodes: readonly AltairAuthoredNode[], id: string): AltairAuthoredNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    const nested = node.children && findNode(node.children, id);
    if (nested) return nested;
  }
  return undefined;
}

/**
 * Pending edits to one scene document (and, when needed, the project manifest). The scene's automatic timeline is
 * materialised on its first edit, exactly as grouping the statements by hand would, and later edits in the same draft
 * that address the automatic timeline land in the materialised one.
 */
export class SceneDraft {
  readonly path: string;
  readonly before: string;
  readonly timing: TimelineTimingContext;
  readonly sceneId: string;
  text: string;
  private readonly inferredId: string | undefined;
  private materialised: string | undefined;
  private manifest: DocumentChange | undefined;

  constructor(
    private readonly session: EditorSession,
    sceneId: string,
  ) {
    const manifest = session.document(NATIVE_PROJECT_PATH);
    if (!manifest) throw Error(tr("File is missing"));
    const ref = parseAltairProjectDocument(manifest.text).scenes.find((scene) => scene.id === sceneId);
    // A scene not (yet) listed in the manifest is still editable through its own document.
    const document =
      (ref && session.document(ref.path)) ||
      session.getSnapshot().documents.find((entry) => {
        if (!nativeScenePath(entry.path)) return false;
        try {
          return parseAltairSceneDocument(entry.text).id === sceneId;
        } catch {
          return false;
        }
      });
    if (!document) throw Error(tr("Open a target scene first"));
    this.path = document.path;
    this.before = this.text = document.text;
    this.sceneId = sceneId;
    this.timing = editTiming(session);
    this.inferredId = inferredSceneTimeline(parseAltairSceneDocument(document.text))?.id;
  }

  get scene(): AltairSceneDocument {
    return parseAltairSceneDocument(this.text);
  }

  /** The id a timeline has in this draft; the automatic timeline is renamed when it is materialised. */
  resolve(timelineId: string): string {
    return timelineId === this.inferredId ? (this.materialised ?? timelineId) : timelineId;
  }

  /** The current state of a timeline, including the automatic one. */
  read(timelineId: string): AltairAuthoredNode {
    const id = this.resolve(timelineId);
    const scene = this.scene;
    const node = id === this.inferredId ? inferredSceneTimeline(scene) : findNode(scene.nodes, id);
    if (!node || !isTimeline(node)) throw Error(tr("Timeline command is missing"));
    return node;
  }

  timeline(
    timelineId: string,
    update: (timeline: AltairAuthoredNode, timing: TimelineTimingContext) => AltairAuthoredNode,
  ): void {
    const id = this.resolve(timelineId);
    if (id === this.inferredId) {
      const inferred = inferredSceneTimeline(this.scene);
      if (!inferred || inferred.id !== id) throw Error(tr("Timeline command is missing"));
      const plan = this.session.planTimelineGroup(
        this.text,
        inferred.children!.map((node) => node.id),
        (timeline) => update(timeline, this.timing),
      );
      this.text = plan.text;
      this.materialised = plan.group.id;
      return;
    }
    if (!findNode(this.scene.nodes, id)) throw Error(tr("Timeline command is missing"));
    this.text = updateNativeNode(this.text, id, (node) => update(node, this.timing), this.timing);
  }

  /** Replaces the root statements of the scene. */
  roots(update: (nodes: readonly AltairAuthoredNode[]) => AltairAuthoredNode[]): void {
    const scene = this.scene;
    this.text = serializeAltairDocument({ ...scene, nodes: update(scene.nodes) }, this.text);
  }

  /** Any node, wherever it is nested. */
  node(id: string, update: (node: AltairAuthoredNode) => AltairAuthoredNode): void {
    this.text = updateNativeNode(this.text, id, update, this.timing);
  }

  requirePlugins(required: readonly AltairCommandGroup["plugins"][number][]): void {
    if (!required.length) return;
    const manifest = this.session.document(NATIVE_PROJECT_PATH)!;
    const base = this.manifest?.after ?? manifest.text;
    const project = parseAltairProjectDocument(base);
    const plugins = [...project.plugins];
    for (const plugin of required) {
      const existing = plugins.find((entry) => entry.id === plugin.id);
      if (existing && existing.version !== plugin.version)
        throw Error(
          tr("Plugin versions differ: {{p0}} ({{p1}} / {{p2}})", {
            p0: plugin.id,
            p1: existing.version,
            p2: plugin.version,
          }),
        );
      if (!existing) plugins.push(plugin);
    }
    if (plugins.length === project.plugins.length) return;
    this.manifest = {
      path: manifest.path,
      before: manifest.text,
      after: serializeAltairDocument({ ...project, plugins }, base),
    };
  }

  changes(): DocumentChange[] {
    return [
      ...(this.manifest ? [this.manifest] : []),
      { path: this.path, before: this.before, after: this.text },
    ].filter((change) => change.before !== change.after);
  }
}

/** Runs `body` against one scene draft and commits everything it did as a single undo step. */
export function transact<T>(session: EditorSession, sceneId: string, body: (draft: SceneDraft) => T): T {
  const draft = new SceneDraft(session, sceneId);
  const result = body(draft);
  const changes = draft.changes();
  if (changes.length) session.updateDocuments(changes);
  return result;
}

/** Applies `update` to a timeline anywhere in a scene, as one undo step. */
export function editTimeline(
  session: EditorSession,
  sceneId: string,
  timelineId: string,
  update: (timeline: AltairAuthoredNode, timing: TimelineTimingContext) => AltairAuthoredNode,
): void {
  transact(session, sceneId, (draft) => draft.timeline(timelineId, update));
}

const endOf = (cue: TimelineCue) => cue.atSeconds + cue.durationSeconds;

function laneNames(group: AltairAuthoredNode) {
  return new Map(timelineLanes(group).map((lane) => [lane.id, lane.name]));
}

export function cueRow(group: AltairAuthoredNode, cue: TimelineCue): string {
  return cueLane(cue, laneNames(group)).id;
}

// Links ---------------------------------------------------------------------------------------------------------------

/** For each anchored cue, the node id it follows. Anchors may name a node id or a track `cueId`. */
export function anchorParents(cues: readonly TimelineCue[]): Map<string, string> {
  const byKey = new Map<string, string>();
  for (const cue of cues) {
    byKey.set(cue.node.id, cue.node.id);
    if (typeof cue.track.cueId === "string") byKey.set(cue.track.cueId, cue.node.id);
  }
  const parents = new Map<string, string>();
  for (const cue of cues) {
    const parent = cue.anchor && byKey.get(cue.anchor.nodeId);
    if (parent && parent !== cue.node.id) parents.set(cue.node.id, parent);
  }
  return parents;
}

/**
 * Clips bound to `ids` that edit as one unit: a video and its separated audio (`linkedMediaId`), and clips synced to
 * another clip's start (split audio, a voice bound to its dialogue). Sequence anchors (`point: "end"`) are not links;
 * those cues simply follow their anchor.
 */
export function linkedClips(cues: readonly TimelineCue[], ids: Iterable<string>): string[] {
  const parents = anchorParents(cues);
  const edges = new Map<string, Set<string>>();
  const connect = (left: string, right: string) => {
    if (left === right) return;
    (edges.get(left) ?? edges.set(left, new Set()).get(left)!).add(right);
    (edges.get(right) ?? edges.set(right, new Set()).get(right)!).add(left);
  };
  const present = new Set(cues.map((cue) => cue.node.id));
  for (const cue of cues) {
    const media = cue.node.arguments.linkedMediaId;
    if (typeof media === "string" && present.has(media)) connect(cue.node.id, media);
    const parent = parents.get(cue.node.id);
    if (parent && cue.anchor?.point === "start") connect(cue.node.id, parent);
  }
  const result = new Set(ids);
  const queue = [...result];
  while (queue.length) {
    for (const next of edges.get(queue.pop()!) ?? []) {
      if (result.has(next)) continue;
      result.add(next);
      queue.push(next);
    }
  }
  return [...result];
}

/** Every cue whose anchor chain reaches one of `ids`; these move whenever those clips move. */
export function anchoredFollowers(cues: readonly TimelineCue[], ids: Iterable<string>): Set<string> {
  const parents = anchorParents(cues);
  const moving = new Set(ids);
  const result = new Set<string>();
  for (const cue of cues) {
    const seen = new Set<string>();
    let parent = parents.get(cue.node.id);
    while (parent && !seen.has(parent)) {
      if (moving.has(parent)) {
        result.add(cue.node.id);
        break;
      }
      seen.add(parent);
      parent = parents.get(parent);
    }
  }
  for (const id of moving) result.delete(id);
  return result;
}

/** Drops clips that already follow another moving clip, so the move is not applied twice. */
function independentOf<T extends { readonly id: string }>(cues: readonly TimelineCue[], moves: readonly T[]): T[] {
  const followers = anchoredFollowers(
    cues,
    moves.map((move) => move.id),
  );
  return moves.filter((move) => !followers.has(move.id));
}

// Placement -----------------------------------------------------------------------------------------------------------

/** Adds a child at an absolute position, without anchoring it to a neighbour or rippling anything. */
function placeCue(group: AltairAuthoredNode, child: AltairAuthoredNode, atSeconds: number, laneId?: string) {
  const tracks = Array.isArray(group.arguments.tracks) ? group.arguments.tracks : [];
  const next: AltairAuthoredNode = {
    ...group,
    children: [...(group.children ?? []), child],
    arguments: {
      ...group.arguments,
      tracks: [...tracks, { nodeId: child.id, atSeconds, role: "lifetime", ...(laneId ? { laneId } : {}) }],
    },
  };
  return next;
}

function assertUnlocked(group: AltairAuthoredNode, ids: Iterable<string>, timing: TimelineTimingContext) {
  const set = new Set(ids);
  if (timelineCues(group, timing).some((cue) => set.has(cue.node.id) && cue.trackLocked))
    throw Error(tr("This track is locked"));
}

function laneIdOf(row: string | undefined) {
  return row?.startsWith("lane:") ? row.slice(5) : undefined;
}

/** Moves a cue onto `row` when that row can hold it: custom lanes always, automatic rows only for their own cues. */
function assignRow(group: AltairAuthoredNode, id: string, row: string | undefined, timing: TimelineTimingContext) {
  if (row === undefined) return group;
  const laneId = laneIdOf(row);
  if (laneId) return assignCueLane(group, id, laneId, timing);
  const cue = timelineCues(group, timing).find((item) => item.node.id === id);
  if (!cue || typeof cue.track.laneId !== "string") return group;
  const automatic = assignCueLane(group, id, undefined, timing);
  const moved = timelineCues(automatic, timing).find((item) => item.node.id === id);
  return moved && cueRow(automatic, moved) === row ? automatic : group;
}

/** Moves independent cues on the same row (or every row with timeline ripple) by `amount` from `from` onward. */
function rippleRow(
  group: AltairAuthoredNode,
  row: string,
  from: number,
  amount: number,
  except: ReadonlySet<string>,
  timing: TimelineTimingContext,
) {
  if (Math.abs(amount) < EPSILON) return group;
  const wide = group.arguments.rippleScope === "timeline";
  const shift = new Map(
    timelineCues(group, timing)
      .filter(
        (cue) =>
          !except.has(cue.node.id) &&
          !cue.anchor &&
          !cue.trackLocked &&
          cue.atSeconds + EPSILON >= from &&
          (wide || cueRow(group, cue) === row),
      )
      .map((cue) => [cue.node.id, Math.max(0, cue.atSeconds + amount)]),
  );
  if (!shift.size) return group;
  const tracks = (group.arguments.tracks as JsonObject[]).map((track) =>
    shift.has(String(track.nodeId)) ? { ...track, atSeconds: shift.get(String(track.nodeId))! } : track,
  );
  return { ...group, arguments: { ...group.arguments, tracks } };
}

function materializeHold(
  group: AltairAuthoredNode,
  id: string,
  duration: number | undefined,
  timing: TimelineTimingContext,
) {
  if (!duration || timelineCues(group, timing).find((cue) => cue.node.id === id)?.durationSeconds !== 0) return group;
  return {
    ...group,
    children: group.children?.map((node) =>
      node.id === id ? cutTimelineNode(node, duration, 0, duration, id, true) : node,
    ),
  };
}

/** Splits a resizable cue at `seconds`; returns the timeline and the id of the new right-hand cue. */
function splitCueIn(
  group: AltairAuthoredNode,
  id: string,
  seconds: number,
  sceneId: string,
  timing: TimelineTimingContext,
): { group: AltairAuthoredNode; tail?: string } {
  const cue = timelineCues(group, timing).find((item) => item.node.id === id);
  if (!cue || cue.trackLocked || !durationField(cue.node)) return { group };
  const end = endOf(cue);
  if (seconds <= cue.atSeconds + EPSILON || seconds >= end - EPSILON) return { group };
  const clone = cloneAltairNodeGroup([cue.node], sceneId, sceneId)[0]!;
  const laneId = typeof cue.track.laneId === "string" ? cue.track.laneId : undefined;
  let next = placeCue(group, clone, cue.atSeconds, laneId);
  next = positionCue(next, clone.id, seconds, end - seconds, cue.role, timing, id);
  next = positionCue(next, id, cue.atSeconds, seconds - cue.atSeconds, undefined, timing, id);
  const children = [...next.children!];
  const tail = children.pop()!;
  children.splice(children.findIndex((child) => child.id === id) + 1, 0, tail);
  const tracks = [...(next.arguments.tracks as JsonObject[])];
  const right = tracks.pop()!;
  for (const [index, track] of tracks.entries()) {
    const anchor = track.anchor;
    if (
      anchor &&
      typeof anchor === "object" &&
      !Array.isArray(anchor) &&
      anchor.nodeId === id &&
      anchor.point === "end"
    )
      tracks[index] = { ...track, anchor: { ...anchor, nodeId: clone.id } };
  }
  tracks.splice(tracks.findIndex((track) => track.nodeId === id) + 1, 0, {
    ...right,
    ...(cue.track.cueId ? {} : { anchor: { nodeId: id, point: "end", offsetSeconds: 0 } }),
    ...(cue.track.cueId ? { cueId: cue.track.cueId } : {}),
  });
  return { group: { ...next, children, arguments: { ...next.arguments, tracks } }, tail: clone.id };
}

/** Overwrite: clears `[start, end)` on `row` around the kept cues by removing, trimming or splitting others. */
function clearRange(
  group: AltairAuthoredNode,
  row: string,
  start: number,
  end: number,
  keep: ReadonlySet<string>,
  sceneId: string,
  timing: TimelineTimingContext,
) {
  let next = group;
  for (const cue of timelineCues(group, timing)) {
    if (keep.has(cue.node.id) || cue.trackLocked || cue.durationSeconds <= 0) continue;
    if (cueRow(group, cue) !== row) continue;
    const cueEnd = endOf(cue);
    if (cueEnd <= start + EPSILON || cue.atSeconds >= end - EPSILON) continue;
    const current = timelineCues(next, timing).find((item) => item.node.id === cue.node.id);
    if (!current) continue;
    if (current.atSeconds >= start - EPSILON && endOf(current) <= end + EPSILON) {
      next = removeCue(next, cue.node.id, timing);
      continue;
    }
    if (!durationField(current.node)) continue;
    if (current.atSeconds < start && endOf(current) > end) {
      const split = splitCueIn(next, cue.node.id, end, sceneId, timing);
      next = positionCue(
        split.group,
        cue.node.id,
        current.atSeconds,
        start - current.atSeconds,
        undefined,
        timing,
        cue.node.id,
      );
    } else if (current.atSeconds < start) {
      next = positionCue(
        next,
        cue.node.id,
        current.atSeconds,
        start - current.atSeconds,
        undefined,
        timing,
        cue.node.id,
      );
    } else {
      next = positionCue(next, cue.node.id, end, endOf(current) - end, undefined, timing, cue.node.id);
    }
  }
  return next;
}

/** Makes room for `[start, end)` on `row`: everything that starts inside or after it moves later. */
function openRange(
  group: AltairAuthoredNode,
  row: string,
  start: number,
  end: number,
  keep: ReadonlySet<string>,
  sceneId: string,
  timing: TimelineTimingContext,
) {
  const split = timelineCues(group, timing).find(
    (cue) =>
      !keep.has(cue.node.id) &&
      cueRow(group, cue) === row &&
      cue.atSeconds < start - EPSILON &&
      endOf(cue) > start + EPSILON,
  );
  let next = split ? splitCueIn(group, split.node.id, start, sceneId, timing).group : group;
  const following = timelineCues(next, timing).filter(
    (cue) => !keep.has(cue.node.id) && cueRow(next, cue) === row && cue.atSeconds + EPSILON >= start,
  );
  if (!following.length) return next;
  const first = Math.min(...following.map((cue) => cue.atSeconds));
  next = rippleRow(next, row, first, Math.max(0, end - first), keep, timing);
  return next;
}

/** Resolves collisions around the edited cues. Their linked clips and anchored followers are never cut by them. */
function resolveEdit(
  group: AltairAuthoredNode,
  ids: readonly string[],
  mode: EditMode,
  sceneId: string,
  timing: TimelineTimingContext,
) {
  const cues = timelineCues(group, timing);
  const unit = linkedClips(cues, ids);
  const keep = new Set([...unit, ...anchoredFollowers(cues, unit)]);
  let next = group;
  for (const id of keep) {
    const cue = timelineCues(next, timing).find((item) => item.node.id === id);
    if (!cue || cue.durationSeconds <= 0 || cue.trackLocked) continue;
    const row = cueRow(next, cue);
    next =
      mode === "overwrite"
        ? clearRange(next, row, cue.atSeconds, endOf(cue), keep, sceneId, timing)
        : openRange(next, row, cue.atSeconds, endOf(cue), keep, sceneId, timing);
  }
  return next;
}

// Commands ------------------------------------------------------------------------------------------------------------

/** Library defaults replace a single command with the author's saved group, plus its plugin requirements. */
function expandInsertion(session: EditorSession, nodes: readonly AltairAuthoredNode[], sceneId: string) {
  let library;
  try {
    library = sessionCommandLibrary(session);
  } catch {
    return { nodes: [...nodes], plugins: [] as AltairCommandGroup["plugins"][number][] };
  }
  const plugins: AltairCommandGroup["plugins"][number][] = [];
  const expanded = nodes.flatMap((node) => {
    const key = altairCommandTypeKey(node.type);
    const saved = library.defaults?.find((item) => altairCommandTypeKey(item.type) === key);
    const group = saved && library.groups.find((entry) => entry.id === saved.groupId);
    if (!group || nodes.length !== 1) return [node];
    plugins.push(...group.plugins);
    return cloneAltairNodeGroup(group.nodes, group.sourceSceneId, sceneId);
  });
  return { nodes: expanded, plugins };
}

function explicit(node: AltairAuthoredNode): AltairAuthoredNode {
  return { ...node, extensions: { ...node.extensions, [EXPLICIT]: true } };
}

/** Inserts nodes and returns their ids. One undo step, including any plugin requirements. */
export function insertNodes(
  session: EditorSession,
  placement: InsertPlacement,
  input: readonly AltairAuthoredNode[],
  options: { readonly libraryDefaults?: boolean } = {},
): string[] {
  if (!input.length) return [];
  const { nodes, plugins } = options.libraryDefaults
    ? expandInsertion(session, input, placement.sceneId)
    : { nodes: [...input], plugins: [] };
  const ids = nodes.map((node) => node.id);
  transact(session, placement.sceneId, (draft) => {
    draft.requirePlugins(plugins);
    if (placement.kind === "time") {
      draft.timeline(placement.timelineId, (timeline, timing) => {
        let next = timeline;
        let at = Math.max(0, placement.seconds);
        const laneId = laneIdOf(placement.row);
        for (const node of nodes) {
          next = placeCue(next, node, at, laneId);
          next = assignRow(next, node.id, placement.row, timing);
          const placed = timelineCues(next, timing).find((cue) => cue.node.id === node.id);
          at = placed ? endOf(placed) : at;
        }
        assertUnlocked(next, ids, timing);
        return resolveEdit(next, ids, placement.mode, placement.sceneId, timing);
      });
      return;
    }
    const scene = draft.scene;
    const root = placement.after ? scene.nodes.find((node) => contains(node, placement.after!)) : undefined;
    if (!scene.nodes.length && placement.wrapEmpty) {
      draft.roots(() => [createTimeline(nodes, true)]);
    } else if (root && isTimeline(root) && root.id !== placement.after) {
      const owner = owningTimeline([root], placement.after!) ?? root;
      draft.timeline(owner.id, (timeline, timing) => {
        let afterCue = timeline.children?.find((child) => contains(child, placement.after!))?.id;
        let next = timeline;
        for (const node of nodes) {
          next = appendTimelineCue(next, node, timing, afterCue);
          afterCue = node.id;
        }
        return next;
      });
    } else {
      draft.roots((roots) => {
        const index = root ? roots.indexOf(root) : placement.after === null ? -1 : roots.length - 1;
        const next = [...roots];
        next.splice(index + 1, 0, ...nodes.map(explicit));
        return next;
      });
    }
  });
  return ids;
}

/** Inserts a saved command group after a statement. */
export function insertGroup(session: EditorSession, sceneId: string, after: string | null, group: AltairCommandGroup) {
  const nodes = cloneAltairNodeGroup(group.nodes, group.sourceSceneId, sceneId);
  transact(session, sceneId, (draft) => {
    draft.requirePlugins(group.plugins);
    draft.roots((roots) => {
      const root = after ? roots.find((node) => contains(node, after)) : undefined;
      const next = [...roots];
      next.splice(root ? next.indexOf(root) + 1 : 0, 0, ...nodes.map(explicit));
      return next;
    });
  });
  return nodes.map((node) => node.id);
}

function byTimeline<T extends { readonly timelineId: string }>(items: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items)
    (groups.get(item.timelineId) ?? groups.set(item.timelineId, []).get(item.timelineId)!).push(item);
  return groups;
}

function moveIn(draft: SceneDraft, timelineId: string, moves: readonly ClipMove[], mode: EditMode) {
  draft.timeline(timelineId, (timeline, timing) => {
    const cues = timelineCues(timeline, timing);
    const independent = independentOf(cues, moves);
    const ids = independent.map((move) => move.id);
    assertUnlocked(timeline, ids, timing);
    let next = timeline;
    for (const move of independent) {
      next = positionCue(next, move.id, Math.max(0, move.seconds), undefined, undefined, timing);
      next = assignRow(next, move.id, move.row, timing);
    }
    assertUnlocked(next, ids, timing);
    return resolveEdit(next, ids, mode, draft.sceneId, timing);
  });
}

/**
 * Moves clips that may belong to several timelines of one scene, as one undo step. Clips that follow another moving
 * clip through an anchor are skipped: they already move with it.
 */
export function moveClips(
  session: EditorSession,
  sceneId: string,
  moves: readonly TimelineClipMove[],
  mode: EditMode,
): void {
  if (!moves.length) return;
  transact(session, sceneId, (draft) => {
    for (const [timelineId, group] of byTimeline(moves)) moveIn(draft, timelineId, group, mode);
  });
}

/** Drags one edge of a clip to `seconds`. Insert mode ripples the rest of the row with the end edge. */
export function trimClip(
  session: EditorSession,
  sceneId: string,
  timelineId: string,
  id: string,
  edge: "start" | "end",
  seconds: number,
  mode: EditMode,
  heldDuration?: number,
): void {
  editTimeline(session, sceneId, timelineId, (timeline, timing) => {
    timeline = materializeHold(timeline, id, heldDuration, timing);
    const cue = timelineCues(timeline, timing).find((item) => item.node.id === id);
    if (!cue) throw Error(tr("Timeline command is missing"));
    if (!durationField(cue.node)) throw Error(tr("Invalid cue timing"));
    const end = endOf(cue);
    const row = cueRow(timeline, cue);
    const start = Math.min(Math.max(0, seconds), end - 0.001);
    let next =
      edge === "start"
        ? positionCue(timeline, id, start, end - start, undefined, timing, id)
        : positionCue(timeline, id, cue.atSeconds, Math.max(0.001, seconds - cue.atSeconds), undefined, timing, id);
    if (mode === "insert" && edge === "end") {
      const trimmed = timelineCues(next, timing).find((item) => item.node.id === id)!;
      return rippleRow(next, row, end, endOf(trimmed) - end, new Set([id]), timing);
    }
    if (mode === "overwrite") next = resolveEdit(next, [id], mode, sceneId, timing);
    return next;
  });
}

/** Splits clips in any timelines of one scene at a time local to each timeline. Returns the new right-hand clips. */
export function splitClips(
  session: EditorSession,
  sceneId: string,
  targets: readonly {
    readonly timelineId: string;
    readonly ids: readonly string[];
    readonly seconds: number;
    readonly holds?: ReadonlyMap<string, number>;
  }[],
): string[] {
  const tails: string[] = [];
  transact(session, sceneId, (draft) => {
    for (const target of targets)
      draft.timeline(target.timelineId, (timeline, timing) => {
        let next = timeline;
        const right = new Map<string, string>();
        const links = new Map(timelineCues(timeline, timing).map((cue) => [cue.node.id, cue]));
        for (const id of target.ids) {
          const source = materializeHold(next, id, target.holds?.get(id), timing);
          const split = splitCueIn(source, id, target.seconds, sceneId, timing);
          if (split.tail) {
            next = split.group;
            tails.push(split.tail);
            right.set(id, split.tail);
          }
        }
        const originals = new Map([...right].map(([id, tail]) => [tail, links.get(id)!]));
        const children = next.children?.map((child) => {
          const media = originals.get(child.id)?.node.arguments.linkedMediaId;
          const linkedMediaId = typeof media === "string" ? right.get(media) : undefined;
          return linkedMediaId ? { ...child, arguments: { ...child.arguments, linkedMediaId } } : child;
        });
        const tracks = (next.arguments.tracks as JsonObject[]).map((track) => {
          const original = originals.get(String(track.nodeId));
          const anchor = original?.anchor;
          const parent = anchor?.point === "start" ? right.get(anchor.nodeId) : undefined;
          return parent ? { ...track, anchor: { nodeId: parent, point: "start", offsetSeconds: 0 } } : track;
        });
        return { ...next, children, arguments: { ...next.arguments, tracks } };
      });
  });
  return tails;
}

/** Removes statements and timeline clips together. Ripple closes the gap each clip leaves on its row. */
export function removeNodes(session: EditorSession, sceneId: string, ids: readonly string[], ripple = false): void {
  if (!ids.length) return;
  transact(session, sceneId, (draft) => {
    const roots = new Set(draft.scene.nodes.map((node) => node.id));
    for (const id of ids) {
      if (roots.has(id)) continue;
      const owner = owningTimeline(draft.scene.nodes, id);
      if (!owner) continue;
      draft.timeline(owner.id, (timeline, timing) =>
        ripple ? rippleDeleteCue(timeline, id, timing) : removeCue(timeline, id, timing),
      );
    }
    const removeRoots = new Set(ids.filter((id) => roots.has(id)));
    if (removeRoots.size) draft.roots((nodes) => nodes.filter((node) => !removeRoots.has(node.id)));
  });
}

/** Duplicates statements after themselves and clips after themselves on the same row. Returns the copies. */
export function duplicateNodes(session: EditorSession, sceneId: string, ids: readonly string[]): string[] {
  const copies: string[] = [];
  transact(session, sceneId, (draft) => {
    for (const id of ids) {
      const scene = draft.scene;
      const rootIndex = scene.nodes.findIndex((node) => node.id === id);
      if (rootIndex >= 0) {
        const clone = cloneAltairNodeGroup([scene.nodes[rootIndex]!], sceneId, sceneId)[0]!;
        draft.roots((nodes) => {
          const next = [...nodes];
          next.splice(rootIndex + 1, 0, explicit(clone));
          return next;
        });
        copies.push(clone.id);
        continue;
      }
      const owner = owningTimeline(scene.nodes, id);
      const source = owner?.children?.find((child) => child.id === id);
      if (!owner || !source) continue;
      draft.timeline(owner.id, (timeline, timing) => {
        const cue = timelineCues(timeline, timing).find((item) => item.node.id === id);
        if (!cue || cue.trackLocked) throw Error(tr("This track is locked"));
        const clone = cloneAltairNodeGroup([source], sceneId, sceneId)[0]!;
        copies.push(clone.id);
        const appended = appendTimelineCue(timeline, clone, timing, id);
        const laneId = typeof cue.track.laneId === "string" ? cue.track.laneId : undefined;
        return laneId ? assignCueLane(appended, clone.id, laneId, timing) : appended;
      });
    }
  });
  return copies;
}

/** Swaps a statement with its neighbour in reading order. */
export function moveStatement(session: EditorSession, sceneId: string, id: string, direction: -1 | 1): void {
  transact(session, sceneId, (draft) =>
    draft.roots((roots) => {
      const nodes = [...roots];
      const index = nodes.findIndex((node) => node.id === id);
      if (index < 0 || !nodes[index + direction]) return nodes;
      [nodes[index], nodes[index + direction]] = [nodes[index + direction]!, nodes[index]!];
      return nodes;
    }),
  );
}

/**
 * Binds a clip to the start of another clip in the same timeline (a voice to its dialogue, audio to its picture), or
 * clears that binding. Uses the timeline's own anchor semantics, so playback and export see the same link.
 */
export function bindClip(
  session: EditorSession,
  sceneId: string,
  timelineId: string,
  id: string,
  target: string | null,
): void {
  editTimeline(session, sceneId, timelineId, (timeline, timing) =>
    linkTimelineCue(timeline, id, target ? { nodeId: target, point: "start", offsetSeconds: 0 } : undefined, timing),
  );
}

/** Edits one node anywhere in a scene, as one undo step. */
export function editNode(
  session: EditorSession,
  sceneId: string,
  id: string,
  update: (node: AltairAuthoredNode) => AltairAuthoredNode,
): void {
  transact(session, sceneId, (draft) => draft.node(id, update));
}

/** Magnetic snap: the closest candidate within `threshold`, or the input. */
export function snapSeconds(
  seconds: number,
  candidates: readonly number[],
  threshold: number,
): { seconds: number; target?: number } {
  let best: number | undefined;
  for (const candidate of candidates)
    if (
      Math.abs(candidate - seconds) <= threshold &&
      (best === undefined || Math.abs(candidate - seconds) < Math.abs(best - seconds))
    )
      best = candidate;
  return best === undefined ? { seconds } : { seconds: best, target: best };
}
