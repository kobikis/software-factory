import { codingHoursEnd, WEEKDAYS, type CodingHours } from "./coding-hours.ts";
import type { CostReport } from "./costs.ts";
import type { OrderView } from "./orders.ts";
import type { Settings } from "./settings.ts";

/**
 * Factory-wide summaries a Surface shows at a glance (the web UI's sidebar):
 * the month's Cost, the Runs working, whether new Runs may start, and the
 * Target Repos. Plain values only, so browser code can import them from
 * `@software-factory/foreman/client`.
 */

/** True until the Order is Closed or Abandoned. */
export function isOpenOrder(order: OrderView): boolean {
  return order.phase !== "Closed" && order.phase !== "Abandoned";
}

export interface MonthCost {
  /** The month, in UTC as Cost months are, e.g. "December". */
  readonly month: string;
  /** The factory's and the Assistant's estimated spend this month, as the monthly ceiling counts it. */
  readonly spentUsd: number;
  readonly ceilingUsd: number;
  /** How much of the ceiling is spent, from 0 to 1. */
  readonly share: number;
}

export function monthCost(costs: CostReport, settings: Settings, now: Date): MonthCost {
  const spentUsd = costs.month.factory.estimatedUsd + costs.month.assistant.estimatedUsd;
  const ceilingUsd = settings.monthlyCeilingUsd;
  return {
    month: new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(now),
    spentUsd,
    ceilingUsd,
    share: ceilingUsd > 0 ? Math.min(1, spentUsd / ceilingUsd) : 1,
  };
}

/** The Runs working now across every Order. A Run waiting on the owner isn't working. */
export function workingRunCount(orders: readonly OrderView[]): number {
  return orders.reduce((count, order) => count + order.runs.filter((run) => run.status === "Running").length, 0);
}

/**
 * Whether new Runs may start factory-wide, and if not, what holds them, most
 * pressing first: the monthly ceiling (only the owner lifts it), a plan limit,
 * then Coding Hours. An Order's own cap holds only that Order, so it isn't here.
 */
export interface NewRunsStatus {
  readonly state: "Open" | "Ceiling" | "PlanLimit" | "CodingHours";
  /** "Coding Hours until 19:00" */
  readonly text: string;
}

export function newRunsStatus({
  settings,
  orders,
  costs,
  now,
}: {
  readonly settings: Settings;
  readonly orders: readonly OrderView[];
  readonly costs: CostReport;
  readonly now: Date;
}): NewRunsStatus {
  const timeZone = settings.codingHours.timeZone;
  if (costs.newRunsPaused) return { state: "Ceiling", text: "Paused at the monthly ceiling" };
  const planLimit = orders.find((order) => isOpenOrder(order) && order.hold?.reason === "PlanLimit" && order.hold.until)?.hold?.until;
  if (planLimit) return { state: "PlanLimit", text: `Plan limit until ${clockTime(new Date(planLimit), timeZone)}` };
  const codingHoursEndAt = codingHoursEnd(settings.codingHours, now);
  if (codingHoursEndAt) return { state: "CodingHours", text: `Coding Hours until ${settings.codingHours.end}` };
  return { state: "Open", text: "Runs may start" };
}

/**
 * The command menu's one switch for new Runs, which works through Coding
 * Hours (the factory's only owner-set hold on new Runs): outside them it
 * offers a pause, which sets Coding Hours to every day, all day; inside them
 * it offers a resume, which turns them off. Either replaces the owner's Coding
 * Hours, so the confirmation says what they were.
 */
export interface NewRunsToggle {
  readonly action: "pause" | "resume";
  readonly label: "Pause new Runs" | "Resume new Runs";
  /** Beside the label: what pausing lasts for, or what holds Runs now. */
  readonly hint: string;
  /** What the owner confirms, before anything changes. */
  readonly confirmation: string;
  /** The Coding Hours to send with UpdateSettings. */
  readonly codingHours: CodingHours;
}

const ALL_DAY = { start: "00:00", end: "23:59" } as const;

export function newRunsToggle(settings: Settings, now: Date): NewRunsToggle {
  const current = settings.codingHours;
  if (codingHoursEnd(current, now)) {
    return {
      action: "resume",
      label: "Resume new Runs",
      hint: `Coding Hours until ${current.end}`,
      confirmation: `New Runs may start again now. This turns Coding Hours off (they were ${describeCodingHours(current)}); set them again in Settings.`,
      codingHours: { ...current, days: [] },
    };
  }
  const replacing = current.days.length === 0 ? "; there are none now" : `, replacing ${describeCodingHours(current)}`;
  return {
    action: "pause",
    label: "Pause new Runs",
    hint: "until you resume them",
    confirmation: `No new Run starts until you resume them; Runs already working finish. This sets Coding Hours to every day, ${ALL_DAY.start}–${ALL_DAY.end}${replacing}.`,
    codingHours: { days: [...WEEKDAYS], ...ALL_DAY, timeZone: current.timeZone },
  };
}

/** "Mon, Tue 09:00–19:00" */
function describeCodingHours(hours: CodingHours): string {
  const days = hours.days.map((day) => day[0]!.toUpperCase() + day.slice(1)).join(", ");
  return `${days} ${hours.start}–${hours.end}`;
}

/** "15:45", 24-hour, in the time zone. */
function clockTime(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}

export interface TargetRepoSummary {
  /** `owner/name`, or `local/<path>` for a Local repo. */
  readonly name: string;
  readonly openOrders: number;
}

/** Each Target Repo the Orders work on, once: those with open Orders first, then by their newest Order. */
export function targetRepoSummaries(orders: readonly OrderView[]): TargetRepoSummary[] {
  const repos = new Map<string, { openOrders: number; newest: string }>();
  for (const order of orders) {
    const repo = repos.get(order.targetRepo) ?? { openOrders: 0, newest: order.createdAt };
    repos.set(order.targetRepo, {
      openOrders: repo.openOrders + (isOpenOrder(order) ? 1 : 0),
      newest: order.createdAt > repo.newest ? order.createdAt : repo.newest,
    });
  }
  return [...repos]
    .sort(([, a], [, b]) => Number(b.openOrders > 0) - Number(a.openOrders > 0) || b.newest.localeCompare(a.newest))
    .map(([name, { openOrders }]) => ({ name, openOrders }));
}
