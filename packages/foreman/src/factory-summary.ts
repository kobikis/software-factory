import { codingHoursEnd } from "./coding-hours.ts";
import type { CostReport } from "./costs.ts";
import type { DrainView } from "./drain.ts";
import { isOpenOrder } from "./order-summary.ts";
import type { OrderView } from "./orders.ts";
import type { Settings } from "./settings.ts";
import { clockTime } from "./text.ts";

/**
 * Factory-wide summaries a Surface shows at a glance (the web UI's sidebar):
 * the month's Cost, the Runs working, whether new Runs may start, and the
 * Target Repos. Plain values only, so browser code can import them from
 * `@software-factory/foreman/client`.
 */

export interface MonthCost {
  /** The month, in UTC as Cost months are, e.g. "December". */
  readonly month: string;
  /** The factory's and the Assistant's estimated Cost this month, as the monthly ceiling counts it. */
  readonly costUsd: number;
  readonly ceilingUsd: number;
  /** How much of the ceiling the Cost uses, from 0 to 1. */
  readonly share: number;
}

export function monthCost(costs: CostReport, settings: Settings, now: Date): MonthCost {
  const costUsd = costs.month.factory.estimatedUsd + costs.month.assistant.estimatedUsd;
  const ceilingUsd = settings.monthlyCeilingUsd;
  return {
    month: new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(now),
    costUsd,
    ceilingUsd,
    share: ceilingUsd > 0 ? Math.min(1, costUsd / ceilingUsd) : 1,
  };
}

/** The Runs working now across every Order. A Run waiting on the owner isn't working. */
export function workingRunCount(orders: readonly OrderView[]): number {
  return orders.reduce((count, order) => count + order.runs.filter((run) => run.status === "Running").length, 0);
}

/**
 * Whether new Runs may start factory-wide, and if not, what holds them, most
 * pressing first: a drain (the factory restarts when idle), the owner's own pause, the monthly ceiling (only the owner
 * lifts either), Claude's account refusing the work (until the owner
 * resumes), a plan limit, then Coding Hours. An Order's own cap holds only that Order, so it isn't here.
 */
export interface NewRunsStatus {
  readonly state: "Open" | "Draining" | "Paused" | "Ceiling" | "ClaudeAccount" | "PlanLimit" | "CodingHours";
  /** "Coding Hours until 19:00" */
  readonly text: string;
}

export function newRunsStatus({
  settings,
  orders,
  costs,
  now,
  drain,
}: {
  readonly settings: Settings;
  readonly orders: readonly OrderView[];
  readonly costs: CostReport;
  readonly now: Date;
  /** The restart the owner asked for when idle, if one is under way. */
  readonly drain?: DrainView | undefined;
}): NewRunsStatus {
  const timeZone = settings.codingHours.timeZone;
  if (drain) return { state: "Draining", text: drain.restarting ? "Restarting" : "Draining: restarts when idle" };
  if (settings.newRunsPaused) return { state: "Paused", text: "Paused until you resume" };
  if (costs.newRunsPaused) return { state: "Ceiling", text: "Paused at the monthly ceiling" };
  if (orders.some((order) => order.hold?.reason === "ClaudeAccount")) return { state: "ClaudeAccount", text: "Held: Claude's account refused the work" };
  // Any Order a plan limit holds, a Retro's too: only an Order that still runs things is ever held.
  const planLimit = orders.find((order) => order.hold?.reason === "PlanLimit" && order.hold.until)?.hold?.until;
  if (planLimit) return { state: "PlanLimit", text: `Plan limit until ${clockTime(planLimit, { timeZone })}` };
  const codingHoursEndAt = codingHoursEnd(settings.codingHours, now);
  if (codingHoursEndAt) return { state: "CodingHours", text: `Coding Hours until ${settings.codingHours.end}` };
  return { state: "Open", text: "Runs may start" };
}

/**
 * The one switch for new Runs (the command menu's Pause and Resume): it sets
 * the owner's pause, Settings' newRunsPaused, through UpdateSettings, and
 * never touches Coding Hours. Pausing holds every new Run until the owner
 * resumes; resuming lets them start as the other holds allow.
 */
export interface NewRunsToggle {
  readonly action: "pause" | "resume";
  readonly label: "Pause new Runs" | "Resume new Runs";
  /** Beside the label: what pausing lasts for, or what holds Runs now. */
  readonly hint: string;
  /** What the owner confirms, before anything changes. */
  readonly confirmation: string;
  /** The Settings change to send with UpdateSettings. */
  readonly change: { readonly newRunsPaused: boolean };
}

export function newRunsToggle(settings: Settings): NewRunsToggle {
  if (settings.newRunsPaused) {
    return {
      action: "resume",
      label: "Resume new Runs",
      hint: "paused by you",
      confirmation: "New Runs may start again, as the monthly ceiling, plan limit and Coding Hours allow.",
      change: { newRunsPaused: false },
    };
  }
  return {
    action: "pause",
    label: "Pause new Runs",
    hint: "until you resume them",
    confirmation: "No new Run starts until you resume them, whatever the Coding Hours; Runs already working finish.",
    change: { newRunsPaused: true },
  };
}

export interface TargetRepoSummary {
  /** `owner/name`, or `local/<path>` for a Local repo. */
  readonly name: string;
  readonly openOrders: number;
}

/**
 * Each Target Repo the Orders work on, once: those with open Orders first, then by their newest Order.
 * A multi-repo Order counts under each of its repos.
 */
export function targetRepoSummaries(orders: readonly OrderView[]): TargetRepoSummary[] {
  const repos = new Map<string, { openOrders: number; newest: string }>();
  for (const order of orders) {
    for (const targetRepo of order.targetRepos) {
      const repo = repos.get(targetRepo) ?? { openOrders: 0, newest: order.createdAt };
      repos.set(targetRepo, {
        openOrders: repo.openOrders + (isOpenOrder(order) ? 1 : 0),
        newest: order.createdAt > repo.newest ? order.createdAt : repo.newest,
      });
    }
  }
  return [...repos]
    .sort(([, a], [, b]) => Number(b.openOrders > 0) - Number(a.openOrders > 0) || b.newest.localeCompare(a.newest))
    .map(([name, { openOrders }]) => ({ name, openOrders }));
}
