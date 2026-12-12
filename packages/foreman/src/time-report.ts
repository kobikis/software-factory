import { durationText } from "./order-page.ts";
import type { OrderView, RunView } from "./orders.ts";
import type { EventRecord } from "./ports/event-log.ts";

/**
 * Where a closed Order's time went (spec #175, change 10), for its Dossier's
 * "Where the time went" table: computed from the event log's slim rows, so it
 * needs nothing the Order view doesn't keep. The categories overlap.
 */
export interface OrderTimeReport {
  /** From the Order's creation to its close. */
  readonly wallMs: number;
  /** Run time by Role, in the order each first started: "backend", "backend review", "security Lens", "pm". */
  readonly runTime: readonly { readonly label: string; readonly ms: number }[];
  /**
   * Time in finish checks: each check's own `durationMs`, as the hook
   * measured it; for a report without one (an older hook), from the Run's last
   * activity before the check's result to that result.
   */
  readonly finishCheckMs: number;
  /** Time on hold: at its cap, at Claude's plan limit, or on Claude's account. */
  readonly heldMs: number;
  /** Time at least one thing waited on the owner: one of its Inbox items open, or a grilling round unanswered. */
  readonly waitingOnOwnerMs: number;
}

type Interval = readonly [number, number];

/** The Order's time report from the log's rows (any Order's: only `order`'s count), up to `closedAt`. */
export function orderTimeReport(order: Pick<OrderView, "id" | "createdAt" | "runs">, records: readonly EventRecord[], closedAt: string): OrderTimeReport {
  const end = Date.parse(closedAt);
  const rows = records.filter((record) => record.orderId === order.id).toSorted((a, b) => a.at.localeCompare(b.at));
  const time = (record: EventRecord) => Date.parse(record.at);

  const runs = new Map(order.runs.map((run) => [run.id, run]));
  const runTime = new Map<string, number>();
  const started = new Map<string, number>();
  const lastActivity = new Map<string, number>();
  let finishCheckMs = 0;
  let heldSince: number | undefined;
  let heldMs = 0;
  const openItems = new Map<string, number>();
  let roundSince: number | undefined;
  const waiting: Interval[] = [];

  const addRunTime = (runId: string, ms: number) => {
    const run = runs.get(runId);
    if (run === undefined) return;
    const label = runLabel(run);
    runTime.set(label, (runTime.get(label) ?? 0) + ms);
  };

  for (const record of rows) {
    const at = time(record);
    const runId = record.runId;
    switch (record.type) {
      case "RunStarted":
        if (runId === undefined) break;
        if (!started.has(runId)) {
          started.set(runId, at);
          lastActivity.set(runId, at);
          // Each Role's row is placed where its first Run started.
          const run = runs.get(runId);
          if (run !== undefined && !runTime.has(runLabel(run))) runTime.set(runLabel(run), 0);
        }
        break;
      case "RunProgressed": {
        if (runId === undefined) break;
        const activity = record.payload.activity as { readonly kind?: unknown; readonly check?: { readonly durationMs?: unknown } } | undefined;
        const before = lastActivity.get(runId);
        if (activity?.kind === "finishCheck") {
          // The hook's own measure; a report from a hook that didn't measure is estimated from the Run's last activity.
          const measured = activity.check?.durationMs;
          if (typeof measured === "number" && Number.isFinite(measured)) finishCheckMs += Math.max(0, measured);
          else if (before !== undefined) finishCheckMs += Math.max(0, at - before);
        }
        lastActivity.set(runId, at);
        break;
      }
      case "RunFinished":
      case "RunFailed": {
        if (runId === undefined) break;
        const since = started.get(runId);
        if (since === undefined) break;
        addRunTime(runId, Math.max(0, at - since));
        started.delete(runId);
        break;
      }
      case "OrderHeld":
        heldSince ??= at;
        break;
      case "OrderReleased":
        if (heldSince !== undefined) heldMs += Math.max(0, at - heldSince);
        heldSince = undefined;
        break;
      case "InboxItemOpened": {
        const id = itemId(record);
        if (id !== undefined && !openItems.has(id)) openItems.set(id, at);
        break;
      }
      case "InboxItemResolved": {
        const id = itemId(record);
        const since = id === undefined ? undefined : openItems.get(id);
        if (since !== undefined) {
          waiting.push([since, at]);
          openItems.delete(id!);
        }
        break;
      }
      case "MessagePosted": {
        const message = record.payload.message as { readonly author?: unknown; readonly round?: unknown } | undefined;
        if (message?.author === "PM" && message.round !== undefined) roundSince ??= at;
        if (message?.author === "Owner" && roundSince !== undefined) {
          waiting.push([roundSince, at]);
          roundSince = undefined;
        }
        break;
      }
    }
  }
  // What was still going at the close counts up to it.
  for (const [runId, since] of started) addRunTime(runId, Math.max(0, end - since));
  if (heldSince !== undefined) heldMs += Math.max(0, end - heldSince);
  for (const since of openItems.values()) waiting.push([since, end]);
  if (roundSince !== undefined) waiting.push([roundSince, end]);

  return {
    wallMs: Math.max(0, end - Date.parse(order.createdAt)),
    runTime: [...runTime].map(([label, ms]) => ({ label, ms })),
    finishCheckMs,
    heldMs,
    waitingOnOwnerMs: unionMs(waiting),
  };
}

/** A Run's row in the table: its Role, and whether it reviewed or was a Lens. */
function runLabel(run: Pick<RunView, "role" | "reviewer" | "lens">): string {
  if (run.lens !== undefined) return `${run.lens} Lens`;
  return run.reviewer ? `${run.role} review` : run.role;
}

function itemId(record: EventRecord): string | undefined {
  const id = (record.payload.item as { readonly id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : undefined;
}

/** How long the intervals cover together, each moment once. */
function unionMs(intervals: readonly Interval[]): number {
  let total = 0;
  let current: [number, number] | undefined;
  for (const [from, to] of intervals.toSorted((a, b) => a[0] - b[0])) {
    if (current === undefined || from > current[1]) {
      if (current !== undefined) total += current[1] - current[0];
      current = [from, to];
    } else {
      current[1] = Math.max(current[1], to);
    }
  }
  return total + (current === undefined ? 0 : current[1] - current[0]);
}

/** The Dossier's "Where the time went" section body: a line on overlaps, then the table. */
export function timeReportLines(report: OrderTimeReport): string[] {
  const rows: [string, number][] = [
    ["The Order, start to close", report.wallMs],
    ...report.runTime.map(({ label, ms }): [string, number] => [`Runs: ${label}`, ms]),
    ["Finish checks", report.finishCheckMs],
    ["Held (cap, plan limit, Claude account)", report.heldMs],
    ["Waiting on you", report.waitingOnOwnerMs],
  ];
  return [
    "The categories overlap: a Run that waits on you counts as Run time and as time waiting on you. Finish checks are timed by the finish-check hook (from the Run's last activity before each check to its result, for a check the hook didn't time).",
    "",
    "| Where | Time |",
    "| --- | --- |",
    ...rows.map(([where, ms]) => `| ${where} | ${durationText(ms)} |`),
  ];
}
