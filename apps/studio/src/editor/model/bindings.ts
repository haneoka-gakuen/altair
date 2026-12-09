import type { AltairAuthoredNode, JsonObject, JsonValue } from "@haneoka/altair";
import type { TimelineCue } from "../timeline-model";

/**
 * Actor, voice and dialogue bindings expressed with the fields scene documents already use:
 * - actor commands name their actor in `target` (or `targetName` in imported ADV data);
 * - dialogue speakers live in `extensions.fields.targets`, lip sync in `lipSyncTargets`;
 * - a dialogue's own voice is `voiceRefs`; a separate voice or audio clip binds to a dialogue with a start anchor.
 * Story text is never touched here.
 */

const ACTOR_COMMANDS = new Set([
  "Character",
  "LoadCharacter",
  "In",
  "Out",
  "Move",
  "MoveToDirection",
  "Motion",
  "Expression",
]);

const record = (value: JsonValue | undefined): JsonObject | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value : undefined;

const strings = (value: JsonValue | undefined): string[] =>
  Array.isArray(value) ? value.flatMap((item) => (typeof item === "string" && item ? [item] : [])) : [];

export function isDialogue(node: AltairAuthoredNode): boolean {
  return node.type.plugin === "haneoka.altair-adv" && ["Talk", "ChatTalk"].includes(node.type.name);
}

/** Clips that can be bound to a dialogue: voices and plain audio. */
export function isVoiceLike(node: AltairAuthoredNode): boolean {
  return (
    (node.type.plugin === "haneoka.altair-adv" && node.type.name === "Voice") ||
    (node.type.plugin === "haneoka.altair" && node.type.name === "audioClip" && !node.arguments.linkedMediaId)
  );
}

/** The argument that names this command's actor, if it is an actor command. */
export function actorKey(node: AltairAuthoredNode): "target" | "targetName" | undefined {
  if (node.type.plugin !== "haneoka.altair-adv" || !ACTOR_COMMANDS.has(node.type.name)) return undefined;
  if (typeof node.arguments.target === "string") return "target";
  if (typeof node.arguments.targetName === "string") return "targetName";
  return "target";
}

export function actorOf(node: AltairAuthoredNode): string {
  const key = actorKey(node);
  const value = key && node.arguments[key];
  return typeof value === "string" ? value : "";
}

export function withActor(node: AltairAuthoredNode, actor: string): AltairAuthoredNode {
  const key = actorKey(node);
  if (!key) return node;
  return { ...node, arguments: { ...node.arguments, [key]: actor } };
}

function fieldsOf(node: AltairAuthoredNode) {
  return record(node.extensions?.fields);
}

/** Speakers of a dialogue, as cast ids. */
export function speakersOf(node: AltairAuthoredNode): string[] {
  const targets = fieldsOf(node)?.targets;
  return Array.isArray(targets)
    ? targets.flatMap((target) => {
        const id = record(target)?.target;
        return typeof id === "string" && id ? [id] : [];
      })
    : [];
}

/** Who moves their mouth with the voice. Falls back to the speakers when the dialogue does not say. */
export function lipSyncOf(node: AltairAuthoredNode): { readonly ids: string[]; readonly explicit: boolean } {
  const source = Object.hasOwn(node.arguments, "lipSyncTargets")
    ? node.arguments.lipSyncTargets
    : fieldsOf(node)?.lipSyncTargets;
  return source === undefined ? { ids: speakersOf(node), explicit: false } : { ids: strings(source), explicit: true };
}

export function withLipSync(node: AltairAuthoredNode, ids: readonly string[]): AltairAuthoredNode {
  if (Object.hasOwn(node.arguments, "lipSyncTargets"))
    return { ...node, arguments: { ...node.arguments, lipSyncTargets: [...ids] } };
  return {
    ...node,
    extensions: { ...node.extensions, fields: { ...fieldsOf(node), lipSyncTargets: [...ids] } },
  };
}

/** Cast ids used anywhere in the given nodes: dialogue speakers, lip sync targets and actor commands. */
export function castIds(nodes: readonly AltairAuthoredNode[]): string[] {
  const ids = new Set<string>();
  const visit = (node: AltairAuthoredNode) => {
    if (isDialogue(node)) {
      for (const id of speakersOf(node)) ids.add(id);
      for (const id of lipSyncOf(node).ids) ids.add(id);
    }
    const actor = actorOf(node);
    if (actor) ids.add(actor);
    node.children?.forEach(visit);
  };
  nodes.forEach(visit);
  return [...ids].sort((left, right) => left.localeCompare(right));
}

/** The dialogue a voice clip is bound to, if its anchor is a start anchor on a dialogue cue. */
export function boundDialogue(cue: TimelineCue, cues: readonly TimelineCue[]): TimelineCue | undefined {
  if (!cue.anchor || cue.anchor.point !== "start") return undefined;
  const target = cue.anchor.nodeId;
  return cues.find((item) => (item.node.id === target || item.track.cueId === target) && isDialogue(item.node));
}
