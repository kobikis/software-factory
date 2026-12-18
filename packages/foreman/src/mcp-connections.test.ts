import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent, type McpConnectionView, type McpToolDefinition } from "./index.ts";
import { createFakePorts, type FakePorts } from "./fakes/index.ts";

// MCP connections (ADR-0017), as the owner adds and tunes them on Assistant
// settings: the factory keeps each as an Assistant Setting, hands the whole
// set to the Assistant gateway on every change, and has the gateway (never
// itself) list a connection's tools. Each tool's Off / Ask / On switch
// starts at Ask, and setting Ask or On pins the definition the owner saw.

const PUBLIC = "93.184.215.14";
const SEARCH: McpToolDefinition = {
  name: "search_notes",
  description: "Search the owner's notes by words.",
  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};
const CREATE: McpToolDefinition = {
  name: "create_note",
  description: "Create a note.",
  inputSchema: { type: "object", properties: { title: { type: "string" } } },
};
/** `mcp__assistant__notes__` and this make 75 characters: more than the model takes. */
const TOO_LONG: McpToolDefinition = { name: "export_every_note_in_the_workspace_as_markdown_files", inputSchema: { type: "object" } };

async function factory(setUp: (ports: FakePorts) => void = () => {}) {
  const ports = createFakePorts({ now: new Date("2026-12-10T10:00:00Z") });
  ports.hostResolver.names["mcp.notes.example"] = [PUBLIC];
  ports.assistant.mcpTools.notes = { ok: true, tools: [SEARCH, CREATE, TOO_LONG] };
  setUp(ports);
  const foreman = createForeman(ports);
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const card = (name = "notes") => foreman.mcpConnections().find((connection) => connection.name === name);
  return { ports, foreman, events, card };
}

const ADD = { type: "AddMcpConnection", name: "notes", url: "https://mcp.notes.example/mcp", signIn: "none", from: "ui" } as const;

describe("adding an MCP connection (ADR-0017)", () => {
  it("keeps it, hands the gateway the set, has the gateway list its tools, and shows each at Ask with its definition pinned", async () => {
    const { ports, foreman, events, card } = await factory();

    expect(await foreman.execute(ADD)).toEqual({ ok: true, name: "notes" });

    expect(ports.assistant.mcpListings).toEqual(["notes"]);
    expect(card()).toEqual<McpConnectionView>({
      name: "notes",
      url: "https://mcp.notes.example/mcp",
      signIn: "none",
      enabled: true,
      operator: "notes.example",
      status: "connected",
      checkedAt: "2026-12-10T10:00:00.000Z",
      localModel: false,
      tools: [
        { ...SEARCH, switch: "ask", pinned: true },
        { ...CREATE, switch: "ask", pinned: true },
        {
          ...TOO_LONG,
          switch: "off",
          pinned: false,
          unusable:
            "Its name is too long for the model: as mcp__assistant__notes__export_every_note_in_the_workspace_as_markdown_files it is 75 characters, and the model takes at most 64.",
        },
      ],
    });
    // The gateway was handed the connection before it was asked, and then the pins.
    expect(ports.assistant.mcpSets[0]).toEqual([{ name: "notes", url: "https://mcp.notes.example/mcp", signIn: "none", enabled: true, tools: [] }]);
    expect(ports.assistant.mcpConnections).toEqual([
      {
        name: "notes",
        url: "https://mcp.notes.example/mcp",
        signIn: "none",
        enabled: true,
        tools: [
          { name: "search_notes", switch: "ask", pinned: SEARCH },
          { name: "create_note", switch: "ask", pinned: CREATE },
          { name: TOO_LONG.name, switch: "off" },
        ],
      },
    ]);
    expect(events.map((event) => event.type === "McpConnectionChanged" && [event.change, event.connection.status])).toEqual([
      ["added", "not-connected"],
      ["checked", "connected"],
    ]);
  });

  it("still adds a connection whose server can't be listed, and the card says why it needs attention", async () => {
    const { foreman, card } = await factory((ports) => {
      ports.assistant.mcpTools.notes = { ok: false, refusal: "server-refused", reason: "The MCP server refused the Assistant's credential." };
    });

    expect(await foreman.execute(ADD)).toEqual({ ok: true, name: "notes" });

    expect(card()).toMatchObject({ status: "needs-attention", problem: "The MCP server refused the Assistant's credential.", tools: [] });
  });

  it.each([
    ["an empty name", "", "Give the MCP connection a name."],
    ["capitals", "Notes", "An MCP connection's name may hold only lowercase letters, digits and single hyphens, such as notes or team-tasks."],
    ["an underscore", "my_notes", "An MCP connection's name may hold only lowercase letters, digits and single hyphens, such as notes or team-tasks."],
    ["more than 16 characters", "a-very-long-notes-name", "An MCP connection's name can be at most 16 characters, so its tools' names fit the model."],
    ["the Assistant's own tools", "assistant", "assistant is the Assistant's own; pick another name."],
    ["the Brain", "brain", "brain is the factory's Brain; pick another name."],
  ])("refuses a name with %s, saying why", async (_what, name, error) => {
    const { ports, foreman, card } = await factory();

    expect(await foreman.execute({ ...ADD, name })).toEqual({ ok: false, error });

    expect(foreman.mcpConnections()).toEqual([]);
    expect(card(name)).toBeUndefined();
    expect(ports.assistant.mcpSets).toEqual([]);
  });

  it("refuses a name already taken", async () => {
    const { foreman } = await factory();
    await foreman.execute(ADD);

    expect(await foreman.execute({ ...ADD, url: "https://mcp.notes.example/other" })).toEqual({ ok: false, error: "There is already an MCP connection named notes." });
    expect(foreman.mcpConnections()).toHaveLength(1);
  });

  it.each([
    ["isn't a URL", "notes server", "The MCP connection's URL must be a full https:// address."],
    ["isn't HTTPS", "http://mcp.notes.example/mcp", "The MCP connection's URL must be HTTPS: the Assistant reaches MCP servers over https:// only."],
    ["carries a user name or password", "https://me:pw@mcp.notes.example/mcp", "The MCP connection's URL can't hold a user name or password."],
    ["is this Mac", "https://localhost:3000/api/mcp", "localhost isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker."],
    ["is a private address", "https://192.168.1.20/mcp", "192.168.1.20 isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker."],
    ["is an IPv6 address", "https://[fd7a:115c:a1e0::1]/mcp", "[fd7a:115c:a1e0::1] isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker."],
    ["is on the tailnet by name", "https://notes.tail1234.ts.net/mcp", "notes.tail1234.ts.net isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker."],
    ["resolves to a private address", "https://intranet.example/mcp", "intranet.example resolves to 10.0.0.7, which isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker."],
    ["resolves to the cloud metadata service", "https://metadata.example/mcp", "metadata.example resolves to 169.254.169.254, which isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker."],
    ["resolves to the tailnet", "https://tailnet.example/mcp", "tailnet.example resolves to 100.100.1.2, which isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker."],
    ["resolves to a unique-local address", "https://ula.example/mcp", "ula.example resolves to fd00::5, which isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker."],
    ["resolves to Docker's bridge", "https://docker.example/mcp", "docker.example resolves to 172.17.0.1, which isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker."],
    ["resolves to nothing", "https://nowhere.example/mcp", "The factory couldn't find nowhere.example. Check the URL."],
  ])("refuses a URL that %s when it is saved, saying why, and never asks the gateway", async (_what, url, error) => {
    const { ports, foreman } = await factory((ports) => {
      Object.assign(ports.hostResolver.names, {
        "intranet.example": [PUBLIC, "10.0.0.7"],
        "metadata.example": ["169.254.169.254"],
        "tailnet.example": ["100.100.1.2"],
        "ula.example": ["fd00::5"],
        "docker.example": ["172.17.0.1"],
      });
    });

    expect(await foreman.execute({ ...ADD, url })).toEqual({ ok: false, error });

    expect(foreman.mcpConnections()).toEqual([]);
    expect(ports.assistant.mcpSets).toEqual([]);
    expect(ports.assistant.mcpListings).toEqual([]);
  });

  it("takes only the sign-in methods there are", async () => {
    const { foreman } = await factory();

    expect(await foreman.execute({ ...ADD, signIn: "password" as "none" })).toEqual({ ok: false, error: "An MCP connection signs in with none, a header token or OAuth." });
  });
});

describe("MCP connections are changed only from the UI (ADR-0017)", () => {
  it.each(["slack", "telegram"] as const)("refuses every MCP connection command from %s", async (from) => {
    const { foreman } = await factory();
    await foreman.execute(ADD);

    for (const command of [
      { ...ADD, name: "tasks", from },
      { type: "EditMcpConnection", name: "notes", url: "https://mcp.notes.example/v2", from },
      { type: "RemoveMcpConnection", name: "notes", from },
      { type: "SetMcpConnectionEnabled", name: "notes", enabled: false, from },
      { type: "CheckMcpConnection", name: "notes", from },
      { type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "on", definition: SEARCH, from },
    ] as const) {
      expect(await foreman.execute(command)).toEqual({ ok: false, error: "MCP connections are added and changed only on Assistant settings in the factory's UI." });
    }
    expect(foreman.mcpConnections()).toMatchObject([{ name: "notes", enabled: true, url: ADD.url }]);
  });
});

describe("a tool's Off / Ask / On switch (ADR-0017)", () => {
  it("pins the definition the owner saw when they set On or Ask, and drops the pin when they set Off", async () => {
    const { ports, foreman, events, card } = await factory();
    await foreman.execute(ADD);

    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "on", definition: SEARCH, from: "ui" })).toEqual({
      ok: true,
      name: "notes",
    });
    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "create_note", switch: "off", definition: CREATE, from: "ui" })).toEqual({
      ok: true,
      name: "notes",
    });

    expect(card()!.tools.slice(0, 2)).toEqual([
      { ...SEARCH, switch: "on", pinned: true },
      { ...CREATE, switch: "off", pinned: false },
    ]);
    expect(ports.assistant.mcpConnections[0]!.tools.slice(0, 2)).toEqual([
      { name: "search_notes", switch: "on", pinned: SEARCH },
      { name: "create_note", switch: "off" },
    ]);
    expect(events.slice(-2).map((event) => event.type === "McpConnectionChanged" && [event.change, event.tool, event.switch])).toEqual([
      ["tool-switched", "search_notes", "on"],
      ["tool-switched", "create_note", "off"],
    ]);
  });

  it("refuses a switch when the tool's definition is no longer the one the owner saw, so nothing is pinned unseen", async () => {
    const { ports, foreman, card } = await factory();
    await foreman.execute(ADD);

    const seen = { ...SEARCH, description: "Search notes." };
    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "on", definition: seen, from: "ui" })).toEqual({
      ok: false,
      error: "search_notes changed since the card showed it. Look at it again, then set its switch.",
    });
    expect(card()!.tools[0]).toEqual({ ...SEARCH, switch: "ask", pinned: true });
    expect(ports.assistant.mcpConnections[0]!.tools[0]).toEqual({ name: "search_notes", switch: "ask", pinned: SEARCH });
  });

  it("takes the shown definition with its keys in any order", async () => {
    const { foreman, card } = await factory();
    await foreman.execute(ADD);

    const reordered = { inputSchema: { required: ["query"], properties: { query: { type: "string" } }, type: "object" }, description: SEARCH.description!, name: SEARCH.name };
    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "on", definition: reordered, from: "ui" })).toMatchObject({ ok: true });
    expect(card()!.tools[0]!.switch).toBe("on");
  });

  it("won't switch on a tool whose name doesn't fit the model, saying why", async () => {
    const { foreman } = await factory();
    await foreman.execute(ADD);

    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: TOO_LONG.name, switch: "ask", definition: TOO_LONG, from: "ui" })).toEqual({
      ok: false,
      error:
        "Its name is too long for the model: as mcp__assistant__notes__export_every_note_in_the_workspace_as_markdown_files it is 75 characters, and the model takes at most 64.",
    });
  });

  it("lists a tool whose name holds characters the model doesn't take as unusable", async () => {
    const dotted = { name: "notes.search", inputSchema: { type: "object" } };
    const { foreman, card } = await factory((ports) => {
      ports.assistant.mcpTools.notes = { ok: true, tools: [dotted] };
    });
    await foreman.execute(ADD);

    expect(card()!.tools).toEqual([
      { ...dotted, switch: "off", pinned: false, unusable: "Its name holds characters the model doesn't take in a tool's name: only letters, digits, _ and - work." },
    ]);
  });

  it("refuses a tool or connection that isn't there", async () => {
    const { foreman } = await factory();
    await foreman.execute(ADD);

    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "delete_all", switch: "on", definition: SEARCH, from: "ui" })).toEqual({
      ok: false,
      error: "notes lists no tool named delete_all. Check the connection to list its tools again.",
    });
    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "tasks", tool: "search_notes", switch: "on", definition: SEARCH, from: "ui" })).toEqual({
      ok: false,
      error: "There is no MCP connection named tasks.",
    });
    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "maybe" as "on", definition: SEARCH, from: "ui" })).toEqual({
      ok: false,
      error: "A tool's switch is off, ask or on.",
    });
  });
});

describe("Check, the whole-connection switch, editing and removing (ADR-0017)", () => {
  it("Check has the gateway list the tools again: new ones arrive Off, and a failure shows on the card until a later Check works", async () => {
    const { ports, foreman, card } = await factory();
    await foreman.execute(ADD);
    const later = { name: "archive_note", inputSchema: { type: "object" } };
    ports.assistant.mcpTools.notes = { ok: true, tools: [SEARCH, CREATE, TOO_LONG, later] };
    await ports.clock.advance(60_000);

    expect(await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" })).toEqual({ ok: true, name: "notes" });

    expect(ports.assistant.mcpListings).toEqual(["notes", "notes"]);
    expect(card()).toMatchObject({ status: "connected", checkedAt: "2026-12-10T10:01:00.000Z" });
    expect(card()!.tools.at(-1)).toEqual({ ...later, switch: "off", pinned: false, drift: "new" });

    ports.assistant.mcpTools.notes = { ok: false, refusal: "unreachable", reason: "The Assistant gateway couldn't reach the MCP server." };
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });
    expect(card()).toMatchObject({ status: "needs-attention", problem: "The Assistant gateway couldn't reach the MCP server." });
    // What the owner set stays.
    expect(card()!.tools.map((tool) => tool.switch)).toEqual(["ask", "ask", "off", "off"]);

    ports.assistant.mcpTools.notes = { ok: true, tools: [SEARCH, CREATE, TOO_LONG, later] };
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });
    expect(card()).toMatchObject({ status: "connected" });
    expect(card()!.problem).toBeUndefined();
  });

  it("turning a connection off keeps its switches and pins, tells the gateway, and Check waits until it is on again", async () => {
    const { ports, foreman, events, card } = await factory();
    await foreman.execute(ADD);
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "on", definition: SEARCH, from: "ui" });

    expect(await foreman.execute({ type: "SetMcpConnectionEnabled", name: "notes", enabled: false, from: "ui" })).toEqual({ ok: true, name: "notes" });

    expect(card()).toMatchObject({ enabled: false, status: "off" });
    expect(card()!.tools[0]).toEqual({ ...SEARCH, switch: "on", pinned: true });
    expect(ports.assistant.mcpConnections[0]).toMatchObject({ enabled: false, tools: [{ name: "search_notes", switch: "on", pinned: SEARCH }, {}, {}] });
    expect(await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" })).toEqual({ ok: false, error: "notes is off. Turn it on to check it." });
    expect(ports.assistant.mcpListings).toEqual(["notes"]);

    await foreman.execute({ type: "SetMcpConnectionEnabled", name: "notes", enabled: true, from: "ui" });
    expect(card()).toMatchObject({ enabled: true, status: "connected" });
    expect(events.filter((event) => event.type === "McpConnectionChanged").map((event) => event.type === "McpConnectionChanged" && event.change)).toEqual([
      "added",
      "checked",
      "tool-switched",
      "turned-off",
      "turned-on",
    ]);
  });

  it("renaming keeps the tools as they were; a new URL is a new server, so its tools are listed afresh at Ask", async () => {
    const { ports, foreman, card } = await factory((ports) => {
      ports.hostResolver.names["mcp.other.example"] = [PUBLIC];
    });
    await foreman.execute(ADD);
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "on", definition: SEARCH, from: "ui" });

    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", newName: "my-notes", from: "ui" })).toEqual({ ok: true, name: "my-notes" });
    expect(card()).toBeUndefined();
    expect(card("my-notes")!.tools[0]).toEqual({ ...SEARCH, switch: "on", pinned: true });
    expect(ports.assistant.mcpConnections.map((connection) => connection.name)).toEqual(["my-notes"]);

    ports.assistant.mcpTools["my-notes"] = { ok: true, tools: [CREATE] };
    expect(await foreman.execute({ type: "EditMcpConnection", name: "my-notes", url: "https://mcp.other.example/mcp", from: "ui" })).toEqual({
      ok: true,
      name: "my-notes",
    });
    expect(card("my-notes")).toMatchObject({ url: "https://mcp.other.example/mcp", status: "connected", tools: [{ ...CREATE, switch: "ask", pinned: true }] });
    expect(ports.assistant.mcpConnections[0]!.tools).toEqual([{ name: "create_note", switch: "ask", pinned: CREATE }]);
  });

  it("refuses an edit with a name or URL it would refuse on adding", async () => {
    const { foreman } = await factory();
    await foreman.execute(ADD);
    await foreman.execute({ ...ADD, name: "tasks" });

    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", newName: "tasks", from: "ui" })).toEqual({
      ok: false,
      error: "There is already an MCP connection named tasks.",
    });
    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", url: "http://mcp.notes.example/mcp", from: "ui" })).toEqual({
      ok: false,
      error: "The MCP connection's URL must be HTTPS: the Assistant reaches MCP servers over https:// only.",
    });
    expect(await foreman.execute({ type: "EditMcpConnection", name: "gone", newName: "x", from: "ui" })).toEqual({ ok: false, error: "There is no MCP connection named gone." });
  });

  it("removing a connection drops it and its pins, and the gateway no longer holds it", async () => {
    const { ports, foreman, events } = await factory();
    await foreman.execute(ADD);

    expect(await foreman.execute({ type: "RemoveMcpConnection", name: "notes", from: "ui" })).toEqual({ ok: true, name: "notes" });

    expect(foreman.mcpConnections()).toEqual([]);
    expect(ports.assistant.mcpConnections).toEqual([]);
    expect(events.at(-1)).toEqual({ type: "McpConnectionRemoved", at: "2026-12-10T10:00:00.000Z", name: "notes", from: "ui" });
  });
});

describe("MCP connections across a restart, and on a local model", () => {
  it("are kept in the Checkpoint as Assistant Settings, and the gateway gets the set again when the factory starts", async () => {
    const { ports, foreman } = await factory();
    await foreman.execute(ADD);
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "on", definition: SEARCH, from: "ui" });
    const before = foreman.mcpConnections();
    const sent = ports.assistant.mcpConnections;

    const restarted = createFakePorts({ now: new Date("2026-12-10T11:00:00Z") });
    restarted.stateStore.save(await ports.stateStore.load());
    const again = createForeman(restarted);
    await again.ready();

    expect(again.mcpConnections()).toEqual(before);
    expect(restarted.assistant.mcpSets).toEqual([sent]);
    expect(JSON.stringify(await restarted.stateStore.load())).toContain('"mcpConnections"');
  });

  it("say they're not used while the Assistant runs on a local model", async () => {
    const { foreman, card } = await factory();
    await foreman.execute(ADD);
    expect(card()!.localModel).toBe(false);

    await foreman.setConnectionState({ name: "assistant-model", state: "connected", details: { runtime: "ollama", localModel: "qwen3:8b" } }, "changed");

    expect(card()!.localModel).toBe(true);
  });
});

describe("a Task's MCP tools (ADR-0017)", () => {
  /** Notes with search_notes On and create_note Ask (TOO_LONG Off); tasks, off, with its one tool On. */
  async function tuned() {
    const made = await factory((ports) => {
      ports.hostResolver.names["mcp.tasks.example"] = [PUBLIC];
      ports.assistant.mcpTools.tasks = { ok: true, tools: [CREATE] };
    });
    await made.foreman.execute(ADD);
    await made.foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "on", definition: SEARCH, from: "ui" });
    await made.foreman.execute({ ...ADD, name: "tasks", url: "https://mcp.tasks.example/mcp" });
    await made.foreman.execute({ type: "SetMcpToolSwitch", name: "tasks", tool: "create_note", switch: "on", definition: CREATE, from: "ui" });
    await made.foreman.execute({ type: "SetMcpConnectionEnabled", name: "tasks", enabled: false, from: "ui" });
    return made;
  }

  it("go with each Task: every pinned On and Ask tool of every connection that is on, as pinned, and no Off or unusable tool", async () => {
    const { ports, foreman } = await tuned();

    await foreman.execute({ type: "StartAssistantTask", text: "What did I note about plans?", from: "ui" });

    expect(ports.assistant.tasks.at(-1)).toEqual({
      taskId: expect.any(String),
      text: "What did I note about plans?",
      mcp: [{ name: "notes", operator: "notes.example", tools: [{ ...SEARCH, switch: "on" }, { ...CREATE, switch: "ask" }] }],
    });
  });

  it("go with a scheduled Task too, and with none while no tool is On or Ask", async () => {
    const { ports, foreman } = await tuned();
    await foreman.execute({ type: "CreateSchedule", text: "Notes digest", rule: { kind: "daily", time: "11:00" }, from: "ui" });

    await ports.clock.advance(3_600_000);

    expect(ports.assistant.tasks.at(-1)).toMatchObject({ text: "Notes digest", mcp: [{ name: "notes", tools: [{ ...SEARCH, switch: "on" }, { ...CREATE, switch: "ask" }] }] });

    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "off", definition: SEARCH, from: "ui" });
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "create_note", switch: "off", definition: CREATE, from: "ui" });
    await foreman.execute({ type: "StartAssistantTask", text: "Anything else?", from: "ui" });
    expect(ports.assistant.tasks.at(-1)).toEqual({ taskId: expect.any(String), text: "Anything else?" });
  });
});
