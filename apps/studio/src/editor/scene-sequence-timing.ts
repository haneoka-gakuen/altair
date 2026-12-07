import type { AltairAuthoredNode, AltairAuthoredWorkspace, JsonObject } from "@haneoka/altair";
import { isTimedDialogue, timelineDialogueAdvance } from "@haneoka/altair/documents";

export type SceneSequenceTiming =
  | { kind: "fixed"; start: number; end: number }
  | { kind: "input" | "unfixedDialogue" | "immediate" };

const isLabel = (value: unknown) => typeof value === "string" && Boolean(value.trim());

function legacyFields(node: AltairAuthoredNode): JsonObject | undefined {
  const fields = node.extensions?.fields;
  return fields && typeof fields === "object" && !Array.isArray(fields) ? fields : undefined;
}

export function sceneSequenceEntryNodes(
  workspace: AltairAuthoredWorkspace,
  sceneId: string,
): ReadonlySet<string> {
  const entries = new Set<string>();
  const add = (target: unknown) => {
    if (!target || typeof target !== "object" || !("sceneId" in target) || !("nodeId" in target)) return;
    if (target.sceneId === sceneId && typeof target.nodeId === "string") entries.add(target.nodeId);
  };
  add(workspace.project.entry);
  const nodes = workspace.scenes.flatMap((scene) => [...scene.nodes]);
  while (nodes.length) {
    const node = nodes.pop()!;
    if (node.disabled || node.arguments.libraryOnly === true) continue;
    for (const child of node.children ?? []) nodes.push(child);
    if (node.type.plugin !== "haneoka.altair") continue;
    if (["jump", "call"].includes(node.type.name)) add(node.arguments.target);
    if (node.type.name === "branch") {
      add(node.arguments.then);
      add(node.arguments.else);
    }
  }
  return entries;
}

// Local authored offsets, not a route clock. Any operation whose blocking
// time is unknown ends the current section, including jumps and choices.
export function sceneSequenceTiming(
  nodes: readonly AltairAuthoredNode[],
  entriesIntoScene?: ReadonlySet<string>,
): ReadonlyMap<string, SceneSequenceTiming> {
  const entries = new Map<string, SceneSequenceTiming>();
  let seconds = 0;
  for (const node of nodes) {
    const { plugin, name } = node.type;
    const args = node.arguments;
    const fields = legacyFields(node);
    if (node.disabled || args.libraryOnly === true) continue;
    if (!entriesIntoScene || entriesIntoScene.has(node.id) ||
      isLabel(args.sceneLabel) || isLabel(args.key) || isLabel(fields?.key)) seconds = 0;

    let duration: unknown;
    if (plugin === "haneoka.altair-adv" && name === "Delay") {
      duration = args.duration ?? fields?.duration;
    } else if (isTimedDialogue(node)) {
      const advance = timelineDialogueAdvance(node);
      if (advance.kind === "immediate") {
        entries.set(node.id, { kind: "immediate" });
        continue;
      }
      if (advance.kind === "fixed") duration = advance.seconds;
      else entries.set(node.id, { kind: "unfixedDialogue" });
    } else if (plugin === "haneoka.altair-adv" && name === "Wait") {
      entries.set(node.id, { kind: "input" });
    }

    if (typeof duration === "number" && duration >= 0 && Number.isFinite(seconds + duration)) {
      const end = seconds + duration;
      entries.set(node.id, { kind: "fixed", start: seconds, end });
      seconds = end;
    } else {
      seconds = 0;
    }
  }
  return entries;
}
