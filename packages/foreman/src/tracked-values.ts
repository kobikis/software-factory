/**
 * Tracked values (spec #261): numbers a schedule follows over time, such as a
 * fare. A scheduled run's answer may end with
 * `<tracked name="…" unit="…">612</tracked>` lines. What the model writes is
 * untrusted (ADR-0004), so the factory parses each strictly, caps it, keeps
 * it per schedule and name with the run's date, and writes the change line
 * under the answer in its own words. A line that doesn't parse is dropped,
 * saying nothing.
 */

/** One value on one day: the run's date in the schedule's time zone. */
export interface TrackedPoint {
  /** `YYYY-MM-DD`. */
  readonly date: string;
  readonly value: number;
}

/** One number a schedule follows, oldest point first. */
export interface TrackedSeries {
  readonly name: string;
  /** As the latest run wrote it ("$", "USD", "%"). Missing when it gave none. */
  readonly unit?: string;
  readonly points: readonly TrackedPoint[];
}

/** One value as a run's answer gave it. */
export interface TrackedValue {
  readonly name: string;
  readonly unit?: string;
  readonly value: number;
}

export const TRACKED_LIMITS = {
  /** A series' name, in characters. */
  name: 60,
  /** A unit, in characters. */
  unit: 10,
  /** Values one run may add. */
  perRun: 10,
  /** Points kept per series: a year of daily runs. */
  points: 365,
  /** Points of each series the next run is given. */
  inPrompt: 14,
  /** Series one schedule keeps. */
  series: 20,
} as const;

// In any case, as the zone leaves it out of memory (answer-blocks.ts).
const BLOCK = /<tracked\b([^>]*)>([\s\S]*?)<\/tracked>/gi;
const ATTRIBUTE = /\s+([a-z]+)="([^"]*)"/giy;
const NUMBER = /^-?\d+(?:\.\d+)?$/;
// Control and line-breaking characters, bidi overrides, and anything that could pass for markup. Twin: TRACKED_NOT_TEXT in the assistant package's protocol.ts.
const NOT_TEXT = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069<>]/;
/** Where a block stood in the answer while the rest is tidied. */
const TAKEN = "\u0000";

function attributes(raw: string): { name: string; unit?: string } | undefined {
  const found = new Map<string, string>();
  ATTRIBUTE.lastIndex = 0;
  let at = 0;
  for (let match = ATTRIBUTE.exec(raw); match !== null; match = ATTRIBUTE.exec(raw)) {
    const [, written = "", value = ""] = match;
    const key = written.toLowerCase();
    if ((key !== "name" && key !== "unit") || found.has(key)) return undefined;
    found.set(key, value);
    at = ATTRIBUTE.lastIndex;
  }
  if (raw.slice(at).trim() !== "") return undefined;
  const name = found.get("name")?.trim().replace(/\s+/g, " ") ?? "";
  const unit = found.get("unit")?.trim() ?? "";
  if (name === "" || name.length > TRACKED_LIMITS.name || NOT_TEXT.test(found.get("name")!)) return undefined;
  if (unit.length > TRACKED_LIMITS.unit || NOT_TEXT.test(found.get("unit") ?? "") || /\s{2,}|[!?;]/.test(unit)) return undefined;
  return unit === "" ? { name } : { name, unit };
}

function valueOf(raw: string): number | undefined {
  const text = raw.trim();
  if (!NUMBER.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Takes every `<tracked>` block out of the answer: the answer as the owner
 * sees it, and the values that parsed, at most TRACKED_LIMITS.perRun, each
 * name once (the first). A block that doesn't parse is dropped all the same.
 */
export function takeTrackedValues(answer: string): { readonly answer: string; readonly values: readonly TrackedValue[] } {
  const values: TrackedValue[] = [];
  let found = false;
  const marked = answer.replace(BLOCK, (_block, raw: string, inner: string) => {
    found = true;
    const named = attributes(raw);
    const value = valueOf(inner);
    if (named && value !== undefined && values.length < TRACKED_LIMITS.perRun && !values.some((taken) => taken.name === named.name)) {
      values.push({ ...named, value });
    }
    return TAKEN;
  });
  if (!found) return { answer, values };
  const lines = marked
    .split("\n")
    .flatMap((line) => {
      if (!line.includes(TAKEN)) return [line];
      const rest = line.replace(/[ \t]*\u0000[ \t]*/g, " ").trim();
      return rest === "" ? [] : [rest];
    });
  return { answer: lines.join("\n").trimEnd(), values };
}

/**
 * A run's values added to the schedule's series, on `date`: a series gets a
 * point (replacing one already on that day) and the latest unit; a new name
 * starts a series, unless the schedule already keeps TRACKED_LIMITS.series.
 * Each keeps its last TRACKED_LIMITS.points. `recorded` names the series
 * that got a point, in the run's order.
 */
export function recordTracked(
  series: readonly TrackedSeries[] | undefined,
  values: readonly TrackedValue[],
  date: string,
): { readonly series: readonly TrackedSeries[]; readonly recorded: readonly string[] } {
  const next = [...(series ?? [])];
  const recorded: string[] = [];
  for (const { name, unit, value } of values) {
    const at = next.findIndex((one) => one.name === name);
    if (at === -1 && next.length >= TRACKED_LIMITS.series) continue;
    const points = [...(at === -1 ? [] : next[at]!.points).filter((point) => point.date !== date), { date, value }]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-TRACKED_LIMITS.points);
    const updated: TrackedSeries = { name, ...(unit !== undefined && { unit }), points };
    if (at === -1) next.push(updated);
    else next[at] = updated;
    recorded.push(name);
  }
  return { series: next, recorded };
}

/** The calendar day `at` falls on in the time zone, as `YYYY-MM-DD`. */
export function trackedDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** Units written before the number, as "$612". */
const PREFIX_UNITS = new Set(["$", "€", "£", "¥", "₪", "₹", "฿", "₩", "₽", "₺", "₫"]);

function decimals(value: number): number {
  const text = String(value);
  return text.includes("e") ? 6 : Math.min(6, text.split(".")[1]?.length ?? 0);
}

function numberText(value: number, places: number): string {
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: 0, maximumFractionDigits: places }).format(value);
}

function withUnit(text: string, unit: string | undefined): string {
  if (unit === undefined) return text;
  if (PREFIX_UNITS.has(unit)) return `${unit}${text}`;
  return unit === "%" ? `${text}%` : `${text} ${unit}`;
}

/** A value as the owner reads it, with its unit: "$612", "1,049.5 USD", "4.5%". */
export function trackedValueText(value: number, unit: string | undefined): string {
  return withUnit(numberText(value, decimals(value)), unit);
}

/** "17 Dec", or "31 Dec 2025" for a day in another year than `today`. */
function dayText(date: string, today: string): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const shown = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(Date.UTC(year, month - 1, day)));
  return date.slice(0, 4) === today.slice(0, 4) ? shown : `${shown} ${year}`;
}

/**
 * The factory's line under a run's answer for one series that got a point on
 * `date`: "Tracked: TLV–BKK June $612 (−$38 since 17 Dec)", against the
 * series' latest point before that day.
 */
export function trackedLine(series: TrackedSeries, date: string): string {
  const current = series.points.find((point) => point.date === date) ?? series.points.at(-1)!;
  const before = series.points.filter((point) => point.date < current.date).at(-1);
  const shown = trackedValueText(current.value, series.unit);
  if (before === undefined) return `Tracked: ${series.name} ${shown} (first value)`;
  const places = Math.max(decimals(current.value), decimals(before.value));
  const change = Math.round((current.value - before.value) * 10 ** places) / 10 ** places;
  const since = dayText(before.date, current.date);
  if (change === 0) return `Tracked: ${series.name} ${shown} (no change since ${since})`;
  const sign = change < 0 ? "−" : "+";
  return `Tracked: ${series.name} ${shown} (${sign}${withUnit(numberText(Math.abs(change), places), series.unit)} since ${since})`;
}

/** What the next run is given of each series: its name, unit and last TRACKED_LIMITS.inPrompt points. */
export function trackedForTask(series: readonly TrackedSeries[] | undefined): readonly TrackedSeries[] {
  return (series ?? []).map((one) => ({ ...one, points: one.points.slice(-TRACKED_LIMITS.inPrompt) }));
}
