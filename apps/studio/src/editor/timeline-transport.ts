export function timelineScrubSeconds(seconds: number, duration: number, frameRate: number): number {
  if (seconds <= 0) return 0;
  if (seconds >= duration) return duration;
  return Math.min(duration, Math.round(seconds * frameRate) / frameRate);
}

export function timelineStepSeconds(seconds: number, direction: -1 | 1, frameRate: number): number {
  const frame = seconds * frameRate;
  const current = Math.round(frame);
  const aligned = Math.abs(frame - current) < 1e-7;
  return (aligned ? current + direction : direction < 0 ? Math.floor(frame) : Math.ceil(frame)) / frameRate;
}

type TimelineTransportKeys = {
  seekStart(): void;
  seekEnd(): void;
  stepFrame(delta: -1 | 1, secondsStep?: number): void;
};

export function timelineRangeKey(
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "preventDefault">,
  transport: TimelineTransportKeys,
) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  switch (event.key) {
    case "Home":
      transport.seekStart();
      break;
    case "End":
      transport.seekEnd();
      break;
    case "ArrowLeft":
    case "ArrowDown":
      transport.stepFrame(-1, event.shiftKey ? 1 : undefined);
      break;
    case "ArrowRight":
    case "ArrowUp":
      transport.stepFrame(1, event.shiftKey ? 1 : undefined);
      break;
    default:
      return;
  }
  event.preventDefault();
}
