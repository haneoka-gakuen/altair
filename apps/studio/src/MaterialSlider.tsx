import type { ComponentProps, CSSProperties } from "react";
import "./material-controls.css";

type Props = Omit<ComponentProps<"input">, "type" | "min" | "max" | "value"> & {
  min: number;
  max: number;
  value: number;
};

export function MaterialSlider({ min, max, value, className = "", ...props }: Props) {
  const fraction = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  return (
    <input {...props} type="range" className={`material-slider ${className}`} min={min} max={max} value={value}
      style={{ ...props.style, "--slider-position": `${fraction * 100}%` } as CSSProperties} />
  );
}
