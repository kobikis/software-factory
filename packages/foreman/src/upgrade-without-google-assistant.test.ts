import { mkdtemp, readFile, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileStateStore } from "./adapters/file-state-store.ts";
import { SqliteEventLog } from "./adapters/sqlite-event-log.ts";
import { createFakePorts, FakeClock, ScriptedAssistant } from "./fakes/index.ts";
import { createForeman, type ForemanPorts } from "./index.ts";
import { orderTimeReport } from "./time-report.ts";

// Upgrading a factory that had Google for the Assistant (spec #225): its event
// log still holds AssistantConnectorsReported rows and the google-assistant
// card's ConnectionChanged rows, and its checkpoint was saved by the old
// factory. The new one starts on both without error and ignores those rows.

const dirs: string[] = [];
const logs: SqliteEventLog[] = [];
afterEach(async () => {
  for (const log of logs.splice(0)) log.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** The rows the old factory wrote, as the old code would have: slim rows with no Order. */
function writeOldRows(path: string): void {
  const db = new DatabaseSync(path);
  const insert = db.prepare("INSERT INTO events (at, type, order_id, run_id, ticket_id, payload) VALUES (?, ?, NULL, NULL, NULL, ?)");
  insert.run("2026-12-04T09:00:00.000Z", "AssistantConnectorsReported", JSON.stringify({ connectors: "connected" }));
  insert.run(
    "2026-12-04T09:00:01.000Z",
    "ConnectionChanged",
    JSON.stringify({ connection: { name: "google-assistant", state: "connected", details: { account: "owner@example.com", scopes: [] } }, reason: "start" }),
  );
  insert.run("2026-12-04T09:30:00.000Z", "AssistantConnectorsReported", JSON.stringify({ connectors: "refused" }));
  db.close();
}

async function factoryFiles() {
  const dir = await mkdtemp(join(tmpdir(), "sf-upgrade-"));
  dirs.push(dir);
  return { checkpoint: join(dir, "foreman.json"), events: join(dir, "events.sqlite") };
}

function eventLogAt(path: string): SqliteEventLog {
  const log = new SqliteEventLog({ path });
  logs.push(log);
  return log;
}

describe("a factory upgraded from one with Google for the Assistant", () => {
  it("starts on the old event log and checkpoint, keeps its Orders, and shows no Google for the Assistant card", async () => {
    const files = await factoryFiles();
    // The old factory: an Order started, checkpointed, its events logged.
    const fakes = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const ports: ForemanPorts = {
      ...fakes,
      stateStore: new FileStateStore({ path: files.checkpoint }),
      eventLog: eventLogAt(files.events),
    };
    const old = createForeman(ports, { reconcileEveryMs: 0 });
    await old.ready();
    const started = await old.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    await fakes.agentRunner.finish("run-1");
    await waitForCheckpoint(files.checkpoint, started.orderId);
    writeOldRows(files.events);

    // The new factory, on the same files.
    const eventLog = eventLogAt(files.events);
    const upgraded = createForeman(
      { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), stateStore: new FileStateStore({ path: files.checkpoint }), eventLog },
      { reconcileEveryMs: 0 },
    );
    await upgraded.ready();

    expect(upgraded.orders().map((order) => order.id)).toEqual([started.orderId]);
    expect(upgraded.connections().map((connection) => connection.name)).not.toContain("google-assistant");
    // The old rows are there, and what reads the log (an Order's time report) passes them by.
    const rows = await eventLog.read();
    expect(rows.filter((row) => row.type === ("AssistantConnectorsReported" as string))).toHaveLength(2);
    const order = upgraded.orders()[0]!;
    expect(() => orderTimeReport(order, rows, ports.clock.now().toISOString())).not.toThrow();
  });
});

/** Waits until the old factory's checkpoint holds the Order: it saves after each step. */
async function waitForCheckpoint(path: string, orderId: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const text = await readFile(path, "utf8").catch(() => "");
    if (text.includes(orderId)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("The old factory never saved its checkpoint.");
}
