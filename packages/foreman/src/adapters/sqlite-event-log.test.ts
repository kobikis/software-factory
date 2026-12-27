import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createForeman } from "../foreman.ts";
import { createFakePorts } from "../fakes/index.ts";
import { SqliteEventLog } from "./sqlite-event-log.ts";

function freshPath(): string {
  return join(mkdtempSync(join(tmpdir(), "sf-events-")), "state", "events.sqlite");
}

describe("SqliteEventLog, the factory's durable append-only event log", () => {
  it("records every Foreman event as a slim row, without the Order view it carries", async () => {
    const path = freshPath();
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman({ ...ports, eventLog: new SqliteEventLog({ path }) });
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.progress("run-1", { kind: "text", text: "Reading the README" });

    const rows = await new SqliteEventLog({ path }).read();

    // The two messages are the Readiness check's, which the fakes pass at once.
    expect(rows.map((row) => row.type)).toEqual(["OrderCreated", "MessagePosted", "OrderPhaseChanged", "RunStarted", "MessagePosted", "RunProgressed"]);
    expect(rows[3]).toEqual({ at: "2026-12-04T10:00:00.000Z", type: "RunStarted", orderId: started.orderId, runId: "run-1", payload: { runId: "run-1" } });
    // The Run's activity, from the stream-json the runner parses, is kept with its row.
    expect(rows[5]).toMatchObject({
      type: "RunProgressed",
      orderId: started.orderId,
      runId: "run-1",
      payload: { activity: { kind: "text", text: "Reading the README" } },
    });
    expect(JSON.stringify(rows)).not.toContain("conversation");
  });

  it("survives a restart and only ever appends", async () => {
    const path = freshPath();
    const first = new SqliteEventLog({ path });
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman({ ...ports, eventLog: first });
    await foreman.execute({ type: "StartOrder", request: "First", targetRepo: "kobikis/a" });
    first.close();

    const again = new SqliteEventLog({ path });
    const restarted = createForeman({ ...createFakePorts({ now: new Date("2026-12-04T11:00:00Z") }), eventLog: again });
    await restarted.execute({ type: "StartOrder", request: "Second", targetRepo: "kobikis/b" });

    const rows = await again.read();
    expect(rows.filter((row) => row.type === "OrderCreated").map((row) => row.at)).toEqual([
      "2026-12-04T10:00:00.000Z",
      "2026-12-04T11:00:00.000Z",
    ]);
  });

  it("is the owner's alone", async () => {
    const path = freshPath();
    const log = new SqliteEventLog({ path });
    await log.append({ type: "SettingsChanged", at: "2026-12-04T10:00:00.000Z" } as never);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
  });
});
