import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileStateStore } from "./adapters/file-state-store.ts";
import { SqliteEventLog } from "./adapters/sqlite-event-log.ts";
import { createFakePorts, withFakeWorld } from "./fakes/index.ts";
import { createForeman, orderOrigin, type ForemanPorts } from "./index.ts";
import { orderTimeReport } from "./time-report.ts";
import { settled } from "./testing/readiness.ts";

// Upgrading a factory from before the Assistant moved to kobikis/qbot (spec
// #275). Its checkpoint was saved with fakes in the world, so it is wrapped
// as `{checkpoint, fakeWorld}`, and still holds the Assistant's keys
// (`assistant`, `assistantNotices`, `schedules`, `todos`, `watches`,
// `mcpConnections`), Inbox items of the 5 Assistant kinds and a stranger on
// its Telegram bot, the Assistant's spend, the morning digest Setting, and an
// Order started from an Assistant suggestion. The fixture was made by the factory
// of that time on fakes, with the Assistant's Inbox items added by hand from
// their field names: never from the owner's own checkpoint.

const FIXTURE = new URL("../fixtures/checkpoint-before-assistant-removal.json", import.meta.url);
const REMOVED_KEYS = ["assistant", "assistantNotices", "schedules", "todos", "watches", "mcpConnections"];
const REMOVED_KINDS = ["AssistantAction", "OrderSuggestion", "AssistantSkill", "Schedule", "Watch"];

interface Saved {
  readonly checkpoint: Record<string, unknown> & {
    readonly orders: readonly { readonly id: string; readonly phase: string; readonly spec?: unknown; readonly conversation: readonly unknown[] }[];
    readonly inbox: readonly { readonly id: string; readonly kind: string }[];
    readonly budget: { readonly ownerSettings: Record<string, unknown>; readonly ownerSettingsAt?: Record<string, unknown>; readonly spend: readonly { readonly source: string }[] };
  };
  readonly fakeWorld: Record<string, unknown>;
}

const dirs: string[] = [];
const logs: SqliteEventLog[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const log of logs.splice(0)) log.close();
  // The Foreman may still be saving its checkpoint there.
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function factoryDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sf-upgrade-275-"));
  dirs.push(dir);
  return dir;
}

async function fixture(): Promise<Saved> {
  return JSON.parse(await readFile(FIXTURE, "utf8")) as Saved;
}

/** The factory as the web server makes it on fakes: its checkpoint in a file, saved with the fake world. */
async function upgradedFactory() {
  const dir = await factoryDir();
  const path = join(dir, "foreman.json");
  await copyFile(FIXTURE, path);
  const fakes = createFakePorts({ now: new Date("2026-12-19T09:00:00Z") });
  const world = { tracker: fakes.tracker, repo: fakes.repo, repoHost: fakes.repoHost, brain: fakes.brainStore };
  const ports: ForemanPorts = { ...fakes, stateStore: withFakeWorld(new FileStateStore({ path }), world) };
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const saved = async () => JSON.parse(await readFile(path, "utf8")) as Saved;
  return { foreman, fakes, saved };
}

describe("a factory upgraded from one with the Assistant", () => {
  it("starts on the old checkpoint without an error, with every Order, Run and factory Inbox item", async () => {
    const errors = vi.spyOn(console, "error");
    const old = await fixture();

    const { foreman } = await upgradedFactory();

    expect(errors).not.toHaveBeenCalled();
    expect(foreman.orders().map((order) => [order.id, order.phase])).toEqual(old.checkpoint.orders.map((order) => [order.id, order.phase]));
    expect(foreman.orders()[0]!.spec).toEqual(old.checkpoint.orders[0]!.spec);
    expect(foreman.orders()[0]!.runs.map((run) => run.id)).toEqual(["run-1", "run-2"]);
    // The Inbox keeps the spec Gate, as it was, and drops the Assistant's items.
    expect(foreman.inbox()).toEqual(old.checkpoint.inbox.filter((item) => item.kind === "SpecGate"));
    // The owner's other Settings stay.
    expect(foreman.settings().runBudgetUsd).toBe(7);
    expect(foreman.settings()).not.toHaveProperty("morningDigest");
    // An Order started from an Assistant suggestion before the move still says so.
    expect(orderOrigin(foreman.orders()[1]!)).toBe("Assistant");
  });

  it("drops the Assistant's parts from the checkpoint on its next save, and keeps the rest", async () => {
    const old = await fixture();
    const { saved } = await upgradedFactory();

    const { checkpoint, fakeWorld } = await saved();

    for (const key of REMOVED_KEYS) expect(checkpoint).not.toHaveProperty(key);
    expect(checkpoint.inbox.map((item) => item.kind)).toEqual(["SpecGate"]);
    expect(checkpoint.inbox.map((item) => item.kind)).not.toEqual(expect.arrayContaining(REMOVED_KINDS));
    expect(checkpoint.budget.ownerSettings).toEqual({ runBudgetUsd: 7 });
    expect(checkpoint.budget.ownerSettingsAt).toEqual({ runBudgetUsd: old.checkpoint.budget.ownerSettingsAt!.runBudgetUsd });
    // The factory's own spend stays; the Assistant's is qbot's now.
    expect(checkpoint.budget.spend.map((entry) => entry.source)).toEqual(["factory"]);
    expect(checkpoint.orders.map((order) => order.id)).toEqual(old.checkpoint.orders.map((order) => order.id));
    expect(checkpoint.orders[0]!.conversation).toEqual(old.checkpoint.orders[0]!.conversation);
    expect(Object.keys(fakeWorld)).toEqual(Object.keys(old.fakeWorld));
  });

  it("has no MCP connection: the Assistant's old ones are never read as the factory's (spec #277)", async () => {
    const old = await fixture();
    expect(old.checkpoint).toHaveProperty("mcpConnections");

    const { foreman, saved } = await upgradedFactory();

    expect(foreman.mcpConnections()).toEqual([]);
    expect((await saved()).checkpoint).toMatchObject({ factoryMcpConnections: { connections: [] } });
  });

  it("still passes the spec Gate that waited across the upgrade", async () => {
    const { foreman } = await upgradedFactory();
    const gate = foreman.inbox().find((item) => item.kind === "SpecGate")!;

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });

    expect(result).toEqual({ ok: true, orderId: gate.orderId });
    expect(foreman.orders().find((order) => order.id === gate.orderId)!.phase).toBe("Ticketing");
  });
});

describe("an event log written by a factory with the Assistant", () => {
  /** Rows of event types the factory no longer has, as the old one wrote them: slim, with no Order. */
  function writeOldRows(path: string): void {
    const db = new DatabaseSync(path);
    const insert = db.prepare("INSERT INTO events (at, type, order_id, run_id, ticket_id, payload) VALUES (?, ?, NULL, NULL, NULL, ?)");
    insert.run("2026-12-18T09:00:00.000Z", "AssistantTaskFinished", JSON.stringify({ task: { id: "t1", text: "What's on my calendar?" } }));
    insert.run("2026-12-18T09:01:00.000Z", "ScheduleRan", JSON.stringify({ schedule: { id: "s1" } }));
    insert.run("2026-12-18T09:02:00.000Z", "TodoChanged", JSON.stringify({ todo: { id: "d1" }, change: "added" }));
    insert.run("2026-12-18T09:03:00.000Z", "McpConnectionChanged", JSON.stringify({ connection: { name: "notes" }, change: "added" }));
    db.close();
  }

  it("reads past the rows of event types it no longer has, and keeps every other row", async () => {
    const path = join(await factoryDir(), "events.sqlite");
    const log = new SqliteEventLog({ path });
    logs.push(log);
    const fakes = createFakePorts({ now: new Date("2026-12-19T09:00:00Z") });
    const foreman = createForeman({ ...fakes, eventLog: log }, { reconcileEveryMs: 0 });
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    await settled(foreman);
    writeOldRows(path);

    const rows = await log.read();

    expect(rows.map((row) => row.type)).toEqual(["OrderCreated", "MessagePosted", "OrderPhaseChanged", "RunStarted", "MessagePosted"]);
    const order = foreman.orders()[0]!;
    expect(orderTimeReport(order, rows, fakes.clock.now().toISOString()).runTime).toEqual([{ label: "pm", ms: 0 }]);
  });
});
