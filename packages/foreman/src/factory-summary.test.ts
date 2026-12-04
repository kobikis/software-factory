import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, defaultCodingHours, NO_CODING_HOURS, type CostReport, type OrderView, type RunView, type Settings } from "./index.ts";
import { monthCost, newRunsStatus, newRunsToggle, targetRepoSummaries, workingRunCount } from "./factory-summary.ts";

const NO_COST = { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0 };
const usdCost = (estimatedUsd: number) => ({ ...NO_COST, estimatedUsd });

function costs(monthFactoryUsd: number, monthAssistantUsd = 0, newRunsPaused = false): CostReport {
  const split = { factory: usdCost(monthFactoryUsd), assistant: usdCost(monthAssistantUsd) };
  return { today: split, month: split, allTime: split, newRunsPaused };
}

let nextId = 0;
function order(fields: Partial<OrderView> = {}): OrderView {
  nextId += 1;
  return {
    id: `order-${nextId}`,
    request: "Add a dark mode toggle",
    targetRepo: "kobikis/example-app",
    phase: "Building",
    createdAt: "2026-12-01T10:00:00.000Z",
    conversation: [],
    awaitingAnswer: false,
    runs: [],
    tickets: [],
    cost: { total: NO_COST, byRole: [] },
    costCapUsd: 20,
    ...fields,
  };
}

function run(status: RunView["status"]): RunView {
  return { id: `run-${status}`, role: "backend", status } as RunView;
}

const settings = (change: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...change });

// 2026-12-04 is a Friday.
const FRIDAY_NOON_UTC = new Date("2026-12-04T12:00:00Z");
const FRIDAY_NIGHT_UTC = new Date("2026-12-04T21:00:00Z");

describe("the month's Cost against the monthly ceiling", () => {
  it("adds the factory's and the Assistant's spend this month, as the ceiling does, and names the month in UTC", () => {
    expect(monthCost(costs(10, 4.2), settings({ monthlyCeilingUsd: 100 }), FRIDAY_NOON_UTC)).toEqual({
      month: "December",
      spentUsd: 14.2,
      ceilingUsd: 100,
      share: 0.142,
    });
  });

  it("never shows more than the whole bar, even past the ceiling", () => {
    expect(monthCost(costs(150), settings({ monthlyCeilingUsd: 100 }), FRIDAY_NOON_UTC).share).toBe(1);
  });
});

describe("Runs working", () => {
  it("counts the Runs working now across every Order, not those waiting on the owner or ended", () => {
    const orders = [
      order({ runs: [run("Running"), run("Finished"), run("WaitingOnOwner")] }),
      order({ runs: [run("Running"), run("Failed")] }),
      order(),
    ];
    expect(workingRunCount(orders)).toBe(2);
  });
});

describe("whether new Runs may start", () => {
  it("says Runs may start when nothing holds them", () => {
    expect(newRunsStatus({ settings: settings({ codingHours: NO_CODING_HOURS }), orders: [order()], costs: costs(1), now: FRIDAY_NOON_UTC })).toEqual({
      state: "Open",
      text: "Runs may start",
    });
  });

  it("says when the Coding Hours we are in end, in their time zone", () => {
    const status = newRunsStatus({ settings: settings({ codingHours: defaultCodingHours("UTC") }), orders: [], costs: costs(1), now: FRIDAY_NOON_UTC });
    expect(status).toEqual({ state: "CodingHours", text: "Coding Hours until 19:00" });
  });

  it("says Runs may start outside Coding Hours", () => {
    const status = newRunsStatus({ settings: settings({ codingHours: defaultCodingHours("UTC") }), orders: [], costs: costs(1), now: FRIDAY_NIGHT_UTC });
    expect(status.state).toBe("Open");
  });

  it("says when a plan limit lifts, before Coding Hours", () => {
    const held = order({ hold: { reason: "PlanLimit", since: "2026-12-04T11:00:00.000Z", until: "2026-12-04T15:45:00.000Z" } });
    const status = newRunsStatus({ settings: settings({ codingHours: defaultCodingHours("UTC") }), orders: [held], costs: costs(1), now: FRIDAY_NOON_UTC });
    expect(status).toEqual({ state: "PlanLimit", text: "Plan limit until 15:45" });
  });

  it("ignores an Order's own cap, which holds only that Order", () => {
    const capped = order({ hold: { reason: "OrderCap", since: "2026-12-04T11:00:00.000Z" } });
    expect(newRunsStatus({ settings: settings(), orders: [capped], costs: costs(1), now: FRIDAY_NIGHT_UTC }).state).toBe("Open");
  });

  it("says new Runs are paused at the monthly ceiling, before anything else", () => {
    const held = order({ hold: { reason: "PlanLimit", since: "2026-12-04T11:00:00.000Z", until: "2026-12-04T15:45:00.000Z" } });
    const status = newRunsStatus({ settings: settings(), orders: [held], costs: costs(400, 0, true), now: FRIDAY_NOON_UTC });
    expect(status).toEqual({ state: "Ceiling", text: "Paused at the monthly ceiling" });
  });
});

describe("the Target Repos", () => {
  it("lists each repo the Orders work on once, those with open Orders first, newest first", () => {
    const orders = [
      order({ targetRepo: "kobikis/old", phase: "Closed", createdAt: "2026-11-01T10:00:00.000Z" }),
      order({ targetRepo: "kobikis/turncall", phase: "Grilling", createdAt: "2026-12-01T10:00:00.000Z" }),
      order({ targetRepo: "local/notes", phase: "Abandoned", createdAt: "2026-12-03T10:00:00.000Z" }),
      order({ targetRepo: "kobikis/demo", phase: "Building", createdAt: "2026-12-02T10:00:00.000Z" }),
      order({ targetRepo: "kobikis/turncall", phase: "MergeGate", createdAt: "2026-11-20T10:00:00.000Z" }),
    ];
    expect(targetRepoSummaries(orders)).toEqual([
      { name: "kobikis/demo", openOrders: 1 },
      { name: "kobikis/turncall", openOrders: 2 },
      { name: "local/notes", openOrders: 0 },
      { name: "kobikis/old", openOrders: 0 },
    ]);
  });
});

describe("pausing and resuming new Runs, through Coding Hours", () => {
  it("offers a pause outside Coding Hours: Coding Hours every day, all day, replacing the owner's", () => {
    const toggle = newRunsToggle(settings({ codingHours: defaultCodingHours("Asia/Jerusalem") }), FRIDAY_NIGHT_UTC);
    expect(toggle).toEqual({
      action: "pause",
      label: "Pause new Runs",
      hint: "until you resume them",
      confirmation:
        "No new Run starts until you resume them; Runs already working finish. This sets Coding Hours to every day, 00:00–23:59, replacing Mon, Tue, Wed, Thu, Fri 09:00–19:00.",
      codingHours: { days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], start: "00:00", end: "23:59", timeZone: "Asia/Jerusalem" },
    });
  });

  it("says when there were no Coding Hours to replace", () => {
    const toggle = newRunsToggle(settings({ codingHours: NO_CODING_HOURS }), FRIDAY_NOON_UTC);
    expect(toggle.action).toBe("pause");
    expect(toggle.confirmation).toBe(
      "No new Run starts until you resume them; Runs already working finish. This sets Coding Hours to every day, 00:00–23:59; there are none now.",
    );
    expect(toggle.codingHours.timeZone).toBe("UTC");
  });

  it("offers a resume inside Coding Hours: Coding Hours off, keeping their times", () => {
    const toggle = newRunsToggle(settings({ codingHours: defaultCodingHours("UTC") }), FRIDAY_NOON_UTC);
    expect(toggle).toEqual({
      action: "resume",
      label: "Resume new Runs",
      hint: "Coding Hours until 19:00",
      confirmation: "New Runs may start again now. This turns Coding Hours off (they were Mon, Tue, Wed, Thu, Fri 09:00–19:00); set them again in Settings.",
      codingHours: { days: [], start: "09:00", end: "19:00", timeZone: "UTC" },
    });
  });
});
