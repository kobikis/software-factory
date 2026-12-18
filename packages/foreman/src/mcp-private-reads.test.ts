import { describe, expect, it } from "vitest";
import { createForeman, mcpSameOperatorNote, type ForemanEvent, type McpToolDefinition } from "./index.ts";
import { createFakePorts, type FakePorts } from "./fakes/index.ts";

// An MCP connection's "may receive what the Assistant has read" setting
// (ADR-0017): off by default, so its On tools close for the rest of a Task
// once the Task has read anything private. The owner changes it on the
// connection's card; it travels with each Task, where the Assistant's
// runtime does the closing.

const PUBLIC = "93.184.215.14";
const SEARCH: McpToolDefinition = {
  name: "search_notes",
  description: "Search the owner's notes by words.",
  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};
const ADD = { type: "AddMcpConnection", name: "notes", url: "https://mcp.notes.example/mcp", signIn: "none", from: "ui" } as const;
const MAY_RECEIVE = { type: "SetMcpConnectionMayReceiveReads", name: "notes", mayReceiveReads: true, from: "ui" } as const;

async function factory(setUp: (ports: FakePorts) => void = () => {}) {
  const ports = createFakePorts({ now: new Date("2026-12-10T10:00:00Z") });
  ports.hostResolver.names["mcp.notes.example"] = [PUBLIC];
  ports.assistant.mcpTools.notes = { ok: true, tools: [SEARCH] };
  setUp(ports);
  const foreman = createForeman(ports);
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const card = (name = "notes") => foreman.mcpConnections().find((connection) => connection.name === name);
  await foreman.execute(ADD);
  await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "on", definition: SEARCH, from: "ui" });
  const taskConnections = async () => {
    await foreman.execute({ type: "StartAssistantTask", text: "What did I note about plans?", from: "ui" });
    return ports.assistant.tasks.at(-1)?.mcp;
  };
  return { ports, foreman, events, card, taskConnections };
}

describe("an MCP connection's \"may receive what the Assistant has read\" setting (ADR-0017)", () => {
  it("is off by default: the card says nothing of it, and a Task gets the connection to close after a private read", async () => {
    const { card, taskConnections } = await factory();

    expect(card()!.mayReceiveReads).toBeUndefined();
    expect(await taskConnections()).toEqual([{ name: "notes", operator: "notes.example", tools: [{ ...SEARCH, switch: "on" }] }]);
  });

  it("is a command with an event; the card shows it, and each Task carries it so the connection never closes", async () => {
    const { ports, foreman, events, card, taskConnections } = await factory();

    expect(await foreman.execute(MAY_RECEIVE)).toEqual({ ok: true, name: "notes" });

    expect(card()!.mayReceiveReads).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "McpConnectionChanged", change: "reads-switched", from: "ui", connection: { name: "notes", mayReceiveReads: true } });
    expect(await taskConnections()).toEqual([{ name: "notes", operator: "notes.example", mayReceiveReads: true, tools: [{ ...SEARCH, switch: "on" }] }]);
    // The gateway checks calls, not what a Task read: it isn't told.
    expect(JSON.stringify(ports.assistant.mcpConnections)).not.toContain("mayReceiveReads");

    expect(await foreman.execute({ ...MAY_RECEIVE, mayReceiveReads: false })).toEqual({ ok: true, name: "notes" });

    expect(card()!.mayReceiveReads).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ type: "McpConnectionChanged", change: "reads-switched", connection: { name: "notes" } });
    expect(await taskConnections()).toEqual([{ name: "notes", operator: "notes.example", tools: [{ ...SEARCH, switch: "on" }] }]);
  });

  it("is changed only from the UI, only for a connection that is there, and only to on or off", async () => {
    const { foreman, card } = await factory();

    for (const from of ["slack", "telegram"] as const) {
      expect(await foreman.execute({ ...MAY_RECEIVE, from })).toEqual({ ok: false, error: "MCP connections are added and changed only on Assistant settings in the factory's UI." });
    }
    expect(await foreman.execute({ ...MAY_RECEIVE, name: "tasks" })).toEqual({ ok: false, error: "There is no MCP connection named tasks." });
    expect(await foreman.execute({ ...MAY_RECEIVE, mayReceiveReads: "yes" as never })).toEqual({
      ok: false,
      error: "An MCP connection either may receive what the Assistant has read or may not.",
    });
    expect(card()!.mayReceiveReads).toBeUndefined();
  });

  it("is kept across a restart and a rename", async () => {
    const { ports, foreman } = await factory();
    await foreman.execute(MAY_RECEIVE);
    await foreman.execute({ type: "EditMcpConnection", name: "notes", newName: "my-notes", from: "ui" });

    const restarted = createFakePorts({ now: new Date("2026-12-10T11:00:00Z") });
    restarted.stateStore.save(await ports.stateStore.load());
    const again = createForeman(restarted);
    await again.ready();

    expect(again.mcpConnections()).toMatchObject([{ name: "my-notes", mayReceiveReads: true }]);
  });

  it("goes back off with a new URL: a new server's operator wasn't trusted with it", async () => {
    const { foreman, card } = await factory((ports) => {
      ports.hostResolver.names["mcp.other.example"] = [PUBLIC];
      ports.assistant.mcpTools.notes = { ok: true, tools: [SEARCH] };
    });
    await foreman.execute(MAY_RECEIVE);

    await foreman.execute({ type: "EditMcpConnection", name: "notes", url: "https://mcp.other.example/mcp", from: "ui" });

    expect(card()!.mayReceiveReads).toBeUndefined();
  });
});

describe("connections with the same operator (#256)", () => {
  const GMAIL = { type: "AddMcpConnection", name: "gmail", url: "https://gmailmcp.googleapis.com/mcp/v1", signIn: "none", from: "ui" } as const;
  const CALENDAR = { type: "AddMcpConnection", name: "calendar", url: "https://calendarmcp.googleapis.com/mcp/v1", signIn: "none", from: "ui" } as const;
  const DRIVE = { type: "AddMcpConnection", name: "drive", url: "https://drivemcp.googleapis.com/mcp/v1", signIn: "none", from: "ui" } as const;

  async function google(adds: readonly (typeof GMAIL | typeof CALENDAR | typeof DRIVE)[]) {
    const made = await factory((ports) => {
      for (const add of adds) {
        ports.hostResolver.names[new URL(add.url).hostname] = [PUBLIC];
        ports.assistant.mcpTools[add.name] = { ok: true, tools: [SEARCH] };
      }
    });
    for (const add of adds) {
      await made.foreman.execute(add);
      await made.foreman.execute({ type: "SetMcpToolSwitch", name: add.name, tool: "search_notes", switch: "on", definition: SEARCH, from: "ui" });
    }
    return made;
  }

  it("each Task gets every connection's operator, worked out by the factory from its URL", async () => {
    const { taskConnections } = await google([GMAIL, CALENDAR]);

    expect(await taskConnections()).toEqual([
      { name: "notes", operator: "notes.example", tools: [{ ...SEARCH, switch: "on" }] },
      { name: "gmail", operator: "googleapis.com", tools: [{ ...SEARCH, switch: "on" }] },
      { name: "calendar", operator: "googleapis.com", tools: [{ ...SEARCH, switch: "on" }] },
    ]);
  });

  it("each card names its operator, and says which other connections share it", async () => {
    const { foreman, card } = await google([GMAIL, CALENDAR, DRIVE]);
    const all = foreman.mcpConnections();

    expect(card("gmail")!.operator).toBe("googleapis.com");
    expect(card("notes")!.operator).toBe("notes.example");
    expect(mcpSameOperatorNote(card("gmail")!, all)).toBe("Same operator as calendar and drive (googleapis.com): reads from any of them don't close the others.");
    expect(mcpSameOperatorNote(card("notes")!, all)).toBeUndefined();
  });

  it("says one other connection plainly, and stops naming it once its URL moves to another operator", async () => {
    const { foreman, card } = await google([GMAIL, CALENDAR]);

    expect(mcpSameOperatorNote(card("gmail")!, foreman.mcpConnections())).toBe("Same operator as calendar (googleapis.com): reads from either don't close the other.");

    await foreman.execute({ type: "EditMcpConnection", name: "calendar", url: "https://mcp.notes.example/calendar", from: "ui" });

    expect(mcpSameOperatorNote(card("gmail")!, foreman.mcpConnections())).toBeUndefined();
    expect(mcpSameOperatorNote(card("calendar")!, foreman.mcpConnections())).toBe("Same operator as notes (notes.example): reads from either don't close the other.");
  });
});
