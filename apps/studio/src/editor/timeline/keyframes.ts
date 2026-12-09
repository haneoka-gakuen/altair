import type { AltairAuthoredNode, JsonObject, JsonValue } from "@haneoka/altair";
import type { TimelineCue } from "../timeline-model";

const object = (value: JsonValue | undefined): JsonObject | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value : undefined;

function mapAnimations(node: AltairAuthoredNode, visit: (point: number, rate: number, offset: number) => number) {
  const cut = Number(object(node.extensions?.timelineCut)?.offsetSeconds ?? 0);
  const map = (input: JsonObject): JsonObject => {
    let output = input;
    for (const key of ["clip", "visualAnimation", "gainAnimation"]) {
      const animation = object(input[key]);
      if (!Array.isArray(animation?.tracks)) continue;
      const window = object(animation.sourceWindow);
      const rate = Number(window?.playbackRate ?? 1);
      const offset = Number(window?.offsetSeconds ?? 0) + cut * rate;
      const tracks = animation.tracks.map((value) => {
        const track = object(value);
        if (!Array.isArray(track?.points)) return value;
        const points = track.points.map((item) => {
          const point = object(item);
          if (typeof point?.timeSeconds !== "number") return item;
          const timeSeconds = visit(point.timeSeconds, rate, offset);
          return timeSeconds === point.timeSeconds ? item : { ...point, timeSeconds };
        });
        return { ...track, points };
      });
      output = { ...output, [key]: { ...animation, tracks } };
    }
    const composition = object(input.composition);
    return composition ? { ...output, composition: map(composition) } : output;
  };
  return map(node.arguments);
}

export function keyTimes(cue: TimelineCue): number[] {
  const times = new Set<number>();
  mapAnimations(cue.node, (point, rate, offset) => {
    const time = (point - offset) / rate;
    if (time >= 0 && time <= cue.durationSeconds) times.add(time);
    return point;
  });
  return [...times].sort((a, b) => a - b);
}

export function moveKey(cue: TimelineCue, from: number, to: number): AltairAuthoredNode {
  if (cue.trackLocked) return cue.node;
  const times = keyTimes(cue);
  const index = times.indexOf(from);
  if (index < 0) return cue.node;
  const start = index ? times[index - 1]! + 0.000001 : 0;
  const end = index + 1 < times.length ? times[index + 1]! - 0.000001 : cue.durationSeconds;
  const next = Math.max(start, Math.min(end, to));
  return {
    ...cue.node,
    arguments: mapAnimations(cue.node, (point, rate, offset) =>
      Math.abs((point - offset) / rate - from) < 1e-8 ? offset + next * rate : point,
    ),
  };
}
