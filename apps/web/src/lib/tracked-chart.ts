import type { TrackedPoint } from "@software-factory/foreman";

/** The chart's box, in SVG units: `pad` keeps the line and its dots off the edges. */
export interface ChartBox {
  readonly width: number;
  readonly height: number;
  readonly pad: number;
}

const DAY_MS = 86_400_000;
const round = (value: number) => Math.round(value * 10) / 10;

/**
 * Where a tracked value's points go on a small line chart (spec #261),
 * hand-drawn as SVG: across the width by date, so a missed day shows as a
 * gap, and the highest value at the top. One point, or values that never
 * changed, sit in the middle.
 */
export function trackedChart(
  points: readonly TrackedPoint[],
  box: ChartBox,
): { readonly points: readonly { x: number; y: number }[]; readonly line: string; readonly min: number | undefined; readonly max: number | undefined } {
  if (points.length === 0) return { points: [], line: "", min: undefined, max: undefined };
  const days = points.map((point) => Date.parse(`${point.date}T00:00:00Z`) / DAY_MS);
  const values = points.map((point) => point.value);
  const [first, last] = [Math.min(...days), Math.max(...days)];
  const [min, max] = [Math.min(...values), Math.max(...values)];
  const [width, height] = [box.width - 2 * box.pad, box.height - 2 * box.pad];
  const placed = points.map((point, index) => ({
    x: round(last === first ? box.width / 2 : box.pad + ((days[index]! - first) / (last - first)) * width),
    y: round(max === min ? box.height / 2 : box.pad + ((max - point.value) / (max - min)) * height),
  }));
  return { points: placed, line: placed.map(({ x, y }) => `${x},${y}`).join(" "), min, max };
}
