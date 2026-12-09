import type { SVGProps } from "react";

/** Line icons for editing tools the shared symbol set does not carry. They follow the 24px grid of the symbol set. */
type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & { size?: number };

function stroke(paths: string[], circles: [number, number, number][] = []) {
  return function DeskIcon({ size = 24, className, ...props }: IconProps) {
    return (
      <svg
        {...props}
        className={`desk-icon${className ? ` ${className}` : ""}`}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable={false}
        aria-hidden={props["aria-label"] ? undefined : true}
      >
        {paths.map((d) => (
          <path key={d} d={d} />
        ))}
        {circles.map(([cx, cy, r]) => (
          <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} />
        ))}
      </svg>
    );
  };
}

export const SplitIcon = stroke(["M8.6 8.4 20 17", "M8.6 15.6 20 7"], [
  [6, 6.5, 2.6],
  [6, 17.5, 2.6],
]);
export const MagnetIcon = stroke(["M5 4v7a7 7 0 0 0 14 0V4", "M5 4h4v7a3 3 0 0 0 6 0V4h4", "M5 8h4", "M15 8h4"]);
export const LinkIcon = stroke([
  "M10 14a4.2 4.2 0 0 0 6 0l3-3a4.2 4.2 0 0 0-6-6l-1 1",
  "M14 10a4.2 4.2 0 0 0-6 0l-3 3a4.2 4.2 0 0 0 6 6l1-1",
]);
export const InsertModeIcon = stroke(["M4 6h5v12H4", "M20 6h-5v12h5", "M12 3v8", "M9.5 8.5 12 11l2.5-2.5"]);
export const OverwriteModeIcon = stroke(["M4 13h16v5H4z", "M12 3v7", "M9.5 7.5 12 10l2.5-2.5"]);
export const MarkerIcon = stroke(["M7 3h10v11l-5 6-5-6z"]);
export const SkipStartIcon = stroke(["M6 5v14", "M18 6 9 12l9 6z"]);
export const SkipEndIcon = stroke(["M18 5v14", "M6 6l9 6-9 6z"]);
export const PanelLeftIcon = stroke(["M4 5h16v14H4z", "M9.5 5v14"]);
export const PanelRightIcon = stroke(["M4 5h16v14H4z", "M14.5 5v14"]);
export const PanelBottomIcon = stroke(["M4 5h16v14H4z", "M4 14.5h16"]);

/** Hours, minutes, seconds and frames at the timeline's frame rate. */
export function formatTimecode(seconds: number, frameRate: number) {
  const fps = Math.max(1, Math.round(frameRate || 30));
  const total = Math.max(0, Math.floor(seconds * fps + 1e-6));
  const whole = Math.floor(total / fps);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(whole / 3600))}:${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}:${pad(total % fps)}`;
}
