import { describe, expect, it } from "vitest";
import type { EventRecord } from "./ports/event-log.ts";
import type { RunView } from "./orders.ts";
import { orderTimeReport, timeReportLines } from "./time-report.ts";

const ORDER = "order-1";
const MINUTE = 60_000;
const at = (time: string) => `2026-12-04T${time}:00.000Z`;

function row(time: string, type: EventRecord["type"], fields: Partial<EventRecord> = {}, payload: Record<string, unknown> = {}): EventRecord {
  return { at: at(time), type, orderId: ORDER, ...fields, payload };
}

const RUNS: RunView[] = [
  { id: "run-1", role: "pm", status: "Finished" },
  { id: "run-2", ticketId: "7", role: "backend", status: "Finished" },
  { id: "run-3", ticketId: "7", role: "backend", status: "Finished", reviewer: true },
  { id: "run-4", ticketId: "7", role: "security", status: "Finished", reviewer: true, lens: "security" },
];

/**
 * A scripted Order from 10:00 to its close at 14:00: the PM grills (a round
 * waits 3 minutes on the owner), an Implementer runs two finish checks (8 and
 * 6 minutes), a Question waits 20 minutes, a cap hold lasts an hour while a
 * second item overlaps it, and a second hold is still on at the close.
 */
const RECORDS: EventRecord[] = [
  row("10:00", "OrderCreated"),
  row("10:00", "RunStarted", { runId: "run-1" }),
  row("10:05", "MessagePosted", {}, { message: { id: "1", at: at("10:05"), author: "PM", text: "", round: { number: 1, questions: [] } } }),
  row("10:08", "MessagePosted", {}, { message: { id: "2", at: at("10:08"), author: "Owner", text: "1 yes" } }),
  row("10:10", "RunFinished", { runId: "run-1" }),
  row("10:30", "RunStarted", { runId: "run-2", ticketId: "7" }),
  row("10:40", "InboxItemOpened", { ticketId: "7" }, { item: { id: "q-1", kind: "Question", orderId: ORDER } }),
  row("10:50", "RunProgressed", { runId: "run-2" }, { activity: { kind: "text", text: "Done.", at: at("10:50") } }),
  row("10:58", "RunProgressed", { runId: "run-2" }, { activity: { kind: "finishCheck", check: { outcome: "failed" }, at: at("10:58") } }),
  row("11:00", "InboxItemResolved", { ticketId: "7" }, { item: { id: "q-1", kind: "Question", orderId: ORDER } }),
  row("11:00", "RunProgressed", { runId: "run-2" }, { activity: { kind: "toolCall", name: "Edit", args: "x", at: at("11:00") } }),
  row("11:06", "RunProgressed", { runId: "run-2" }, { activity: { kind: "finishCheck", check: { outcome: "passed" }, at: at("11:06") } }),
  row("11:10", "RunFinished", { runId: "run-2" }),
  row("11:10", "RunStarted", { runId: "run-3" }),
  row("11:10", "RunStarted", { runId: "run-4" }),
  row("11:15", "RunFinished", { runId: "run-3" }),
  row("11:12", "RunFailed", { runId: "run-4" }, { reason: "Interrupted" }),
  row("11:13", "RunStarted", { runId: "run-4" }),
  row("11:16", "RunFinished", { runId: "run-4" }),
  row("11:20", "OrderHeld"),
  row("11:20", "InboxItemOpened", {}, { item: { id: "cap-1", kind: "OrderCap", orderId: ORDER } }),
  row("12:00", "InboxItemOpened", {}, { item: { id: "b-1", kind: "BrainChange", orderId: ORDER } }),
  row("12:20", "OrderReleased"),
  row("12:20", "InboxItemResolved", {}, { item: { id: "cap-1", kind: "OrderCap", orderId: ORDER } }),
  row("12:30", "InboxItemResolved", {}, { item: { id: "b-1", kind: "BrainChange", orderId: ORDER } }),
  row("13:00", "OrderHeld"),
  row("13:00", "InboxItemOpened", {}, { item: { id: "cap-2", kind: "OrderCap", orderId: ORDER } }),
  // A hold that changes reason while on is the same hold.
  row("13:30", "OrderHeld"),
  // Another Order's rows don't count.
  { at: at("10:00"), type: "OrderHeld", orderId: "order-2", payload: {} },
  { at: at("10:00"), type: "RunStarted", orderId: "order-2", runId: "run-9", payload: {} },
];

describe("where an Order's time went", () => {
  const report = orderTimeReport({ id: ORDER, createdAt: at("10:00"), runs: RUNS }, RECORDS, at("14:00"));

  it("adds up each category from the event log", () => {
    expect(report).toEqual({
      wallMs: 240 * MINUTE,
      runTime: [
        { label: "pm", ms: 10 * MINUTE },
        { label: "backend", ms: 40 * MINUTE },
        { label: "backend review", ms: 5 * MINUTE },
        { label: "security Lens", ms: 5 * MINUTE },
      ],
      finishCheckMs: 14 * MINUTE,
      heldMs: 120 * MINUTE,
      waitingOnOwnerMs: (3 + 20 + 70 + 60) * MINUTE,
    });
  });

  it("is a table for the Dossier", () => {
    expect(timeReportLines(report)).toEqual([
      "The categories overlap: a Run that waits on you counts as Run time and as time waiting on you. Finish checks are timed by the finish-check hook (from the Run's last activity before each check to its result, for a check the hook didn't time).",
      "",
      "| Where | Time |",
      "| --- | --- |",
      "| The Order, start to close | 4h 0m |",
      "| Runs: pm | 10m |",
      "| Runs: backend | 40m |",
      "| Runs: backend review | 5m |",
      "| Runs: security Lens | 5m |",
      "| Finish checks | 14m |",
      "| Held (cap, plan limit, Claude account) | 2h 0m |",
      "| Waiting on you | 2h 33m |",
    ]);
  });
});

describe("finish-check time", () => {
  it("is the hook's own measure when its report carries one, and estimated from the Run's last activity only when it doesn't", () => {
    const records: EventRecord[] = [
      row("10:00", "RunStarted", { runId: "run-2", ticketId: "7" }),
      row("10:10", "RunProgressed", { runId: "run-2" }, { activity: { kind: "text", text: "Done.", at: at("10:10") } }),
      // The agent finished its turn at 10:10, but the hook's checks took 3 minutes of the 10.
      row("10:20", "RunProgressed", { runId: "run-2" }, { activity: { kind: "finishCheck", check: { outcome: "failed", durationMs: 3 * MINUTE }, at: at("10:20") } }),
      row("10:25", "RunProgressed", { runId: "run-2" }, { activity: { kind: "toolCall", name: "Edit", args: "x", at: at("10:25") } }),
      // An older hook's report, without a measure: estimated, 5 minutes.
      row("10:30", "RunProgressed", { runId: "run-2" }, { activity: { kind: "finishCheck", check: { outcome: "passed" }, at: at("10:30") } }),
      row("10:31", "RunFinished", { runId: "run-2" }),
    ];

    expect(orderTimeReport({ id: ORDER, createdAt: at("10:00"), runs: RUNS }, records, at("11:00")).finishCheckMs).toBe(8 * MINUTE);
  });
});
