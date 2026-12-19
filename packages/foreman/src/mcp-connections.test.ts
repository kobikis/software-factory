import { describe, expect, it } from "vitest";
import { createFakePorts, FakeMcpServers, InMemoryConnectionSecrets, type FakePorts } from "./fakes/index.ts";
import { createForeman, type ForemanEvent, type McpConnectionView, type McpToolDefinition } from "./index.ts";
import { MCP_AGENT_ROLES, mcpAccessCell, type McpAgentRole } from "./mcp-agent-roles.ts";
import { createMcpConnections } from "./mcp-connections.ts";

// MCP connections for Factory Runs (ADR-0023), as the owner adds and tunes
// them on Factory settings: the Foreman keeps each in the Checkpoint, lists
// its server's tools itself through the MCP client, pins each tool as the
// owner reviewed it, and keeps every tool Off for every agent role until the
// owner says otherwise. The server is a fake MCP server behind the
// McpTransport port, with made-up DNS.

const PUBLIC = "93.184.215.14";
const HOST = "mcp.notes.example";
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
/** `mcp__notes__` and this make 64+ characters: more than the model takes. */
const TOO_LONG: McpToolDefinition = { name: "export_every_note_in_the_workspace_as_markdown_files_please", inputSchema: { type: "object" } };

const ADD = { type: "AddMcpConnection", name: "notes", url: `https://${HOST}/mcp`, signIn: "none", from: "ui" } as const;

const allOff = Object.fromEntries(MCP_AGENT_ROLES.map((role) => [role, "off"])) as Record<McpAgentRole, "off">;

async function factory(setUp: (ports: FakePorts) => void = () => {}) {
  const ports = createFakePorts({ now: new Date("2026-12-19T10:00:00Z") });
  ports.mcpTransport.names[HOST] = [PUBLIC];
  ports.mcpTransport.server(HOST).tools = [SEARCH, CREATE, TOO_LONG];
  setUp(ports);
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const card = (name = "notes") => foreman.mcpConnections().find((connection) => connection.name === name);
  const server = ports.mcpTransport.server(HOST);
  return { ports, foreman, events, card, server };
}

describe("adding an MCP connection on Factory settings (ADR-0023)", () => {
  it("keeps it, lists its server's tools, each reviewed as listed and Off for every agent role, with no agent role or Target Repo ticked", async () => {
    const { foreman, events, card, server } = await factory();

    expect(await foreman.execute(ADD)).toEqual({ ok: true, name: "notes" });

    expect(server.listings).toBe(1);
    expect(card()).toEqual<McpConnectionView>({
      name: "notes",
      url: "https://mcp.notes.example/mcp",
      signIn: "none",
      roles: [],
      targetRepos: [],
      status: "connected",
      checkedAt: "2026-12-19T10:00:00.000Z",
      tools: [
        { ...SEARCH, switch: "off", switches: allOff, split: false, reviewed: true },
        { ...CREATE, switch: "off", switches: allOff, split: false, reviewed: true },
        {
          ...TOO_LONG,
          switch: "off",
          switches: allOff,
          split: false,
          reviewed: true,
          unusable: "Its name is too long for the model: as mcp__notes__export_every_note_in_the_workspace_as_markdown_files_please it is 71 characters, and the model takes at most 64.",
        },
      ],
    });
    expect(events.map((event) => event.type === "FactoryMcpConnectionChanged" && [event.change, event.connection.status])).toEqual([
      ["added", "not-connected"],
      ["checked", "connected"],
    ]);
  });

  it("still adds a connection whose server can't be listed, and the card says why it needs attention", async () => {
    const { foreman, card } = await factory((ports) => {
      ports.mcpTransport.server(HOST).refuse = true;
    });

    expect(await foreman.execute(ADD)).toEqual({ ok: true, name: "notes" });

    expect(card()).toMatchObject({ status: "needs-attention", refusal: "server-refused", problem: "The MCP server refused the factory's credential.", tools: [] });
  });

  it("never follows a server's redirect: the card says so", async () => {
    const { foreman, card } = await factory((ports) => {
      ports.mcpTransport.server(HOST).redirect = "http://127.0.0.1:3000/api/mcp";
    });

    await foreman.execute(ADD);

    expect(card()).toMatchObject({
      status: "needs-attention",
      refusal: "server-error",
      problem: "The MCP server answered with a redirect, which the factory never follows.",
    });
  });

  it("reads a server that answers in SSE and splits its list into pages", async () => {
    const { foreman, card } = await factory((ports) => {
      ports.mcpTransport.server(HOST).reply = "sse";
      ports.mcpTransport.server(HOST).pageSize = 1;
    });

    await foreman.execute(ADD);

    expect(card()!.tools.map((tool) => tool.name)).toEqual([SEARCH.name, CREATE.name, TOO_LONG.name]);
  });

  it.each([
    ["an empty name", "", "Give the MCP connection a name."],
    ["capitals", "Notes", "An MCP connection's name may hold only lowercase letters, digits and single hyphens, such as notes or team-tasks."],
    ["an underscore", "my_notes", "An MCP connection's name may hold only lowercase letters, digits and single hyphens, such as notes or team-tasks."],
    ["more than 16 characters", "a-very-long-notes-name", "An MCP connection's name can be at most 16 characters, so its tools' names fit the model."],
    ["the Brain's", "brain", "brain is the factory's Brain; pick another name."],
  ])("refuses a name with %s, saying why", async (_what, name, error) => {
    const { foreman, server } = await factory();

    expect(await foreman.execute({ ...ADD, name })).toEqual({ ok: false, error });

    expect(foreman.mcpConnections()).toEqual([]);
    expect(server.seen).toEqual([]);
  });

  it("refuses a name already taken", async () => {
    const { foreman } = await factory();
    await foreman.execute(ADD);

    expect(await foreman.execute({ ...ADD, url: "https://mcp.notes.example/other" })).toEqual({ ok: false, error: "There is already an MCP connection named notes." });
    expect(foreman.mcpConnections()).toHaveLength(1);
  });

  const NOT_PUBLIC = "isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker.";
  it.each([
    ["isn't a URL", "notes server", "The MCP connection's URL must be a full https:// address."],
    ["isn't HTTPS", "http://mcp.notes.example/mcp", "The MCP connection's URL must be HTTPS: the factory reaches MCP servers over https:// only."],
    ["carries a user name or password", "https://me:pw@mcp.notes.example/mcp", "The MCP connection's URL can't hold a user name or password."],
    ["is this Mac", "https://localhost:3000/api/mcp", `localhost ${NOT_PUBLIC}`],
    ["is a private address", "https://192.168.1.20/mcp", `192.168.1.20 ${NOT_PUBLIC}`],
    ["is an IPv6 address", "https://[fd7a:115c:a1e0::1]/mcp", `[fd7a:115c:a1e0::1] ${NOT_PUBLIC}`],
    ["is on the tailnet by name", "https://notes.tail1234.ts.net/mcp", `notes.tail1234.ts.net ${NOT_PUBLIC}`],
    ["resolves to a private address", "https://intranet.example/mcp", `intranet.example resolves to 10.0.0.7, which ${NOT_PUBLIC}`],
    ["resolves to the cloud metadata service", "https://metadata.example/mcp", `metadata.example resolves to 169.254.169.254, which ${NOT_PUBLIC}`],
    ["resolves to the tailnet", "https://tailnet.example/mcp", `tailnet.example resolves to 100.100.1.2, which ${NOT_PUBLIC}`],
    ["resolves to a unique-local address", "https://ula.example/mcp", `ula.example resolves to fd00::5, which ${NOT_PUBLIC}`],
    ["resolves to Docker's bridge", "https://docker.example/mcp", `docker.example resolves to 172.17.0.1, which ${NOT_PUBLIC}`],
    ["resolves to nothing", "https://nowhere.example/mcp", "The factory couldn't find nowhere.example. Check the URL."],
  ])("refuses a URL that %s, saying why, and asks no server", async (_what, url, error) => {
    const { ports, foreman } = await factory((ports) => {
      Object.assign(ports.mcpTransport.names, {
        "intranet.example": ["10.0.0.7"],
        "metadata.example": [PUBLIC, "169.254.169.254"],
        "tailnet.example": ["100.100.1.2"],
        "ula.example": ["fd00::5"],
        "docker.example": ["172.17.0.1"],
      });
    });

    expect(await foreman.execute({ ...ADD, url })).toEqual({ ok: false, error });

    expect(foreman.mcpConnections()).toEqual([]);
    expect([...ports.mcpTransport.servers.values()].flatMap((server) => server.seen)).toEqual([]);
  });

  it("takes only the sign-in methods there are", async () => {
    const { foreman } = await factory();

    expect(await foreman.execute({ ...ADD, signIn: "password" as "none" })).toEqual({ ok: false, error: "An MCP connection signs in with none, a header token or OAuth." });
  });
});

describe("MCP connections are changed only from the UI (ADR-0023)", () => {
  it("refuses every MCP connection command from Slack", async () => {
    const { foreman } = await factory();
    const refusal = { ok: false, error: "MCP connections are added and changed only on Factory settings in the factory's UI." };

    expect(await foreman.execute({ ...ADD, from: "slack" })).toEqual(refusal);
    await foreman.execute(ADD);
    expect(await foreman.execute({ type: "RemoveMcpConnection", name: "notes", from: "slack" })).toEqual(refusal);
    expect(await foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["backend"], from: "slack" })).toEqual(refusal);
    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: SEARCH.name, switch: "on", from: "slack" })).toEqual(refusal);
  });
});

describe("agent roles and Target Repos (ADR-0023)", () => {
  it("ticks the agent roles a connection may be used by, in the grid's order, and changes them again", async () => {
    const { foreman, events, card } = await factory();
    await foreman.execute(ADD);

    expect(await foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["security", "backend", "pm"], from: "ui" })).toEqual({ ok: true, name: "notes" });
    expect(card()!.roles).toEqual(["pm", "backend", "security"]);
    expect(events.at(-1)).toMatchObject({ type: "FactoryMcpConnectionChanged", change: "roles-ticked", from: "ui" });

    await foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["backend review"], from: "ui" });
    expect(card()!.roles).toEqual(["backend review"]);
  });

  it("never ticks the Verifier, nor a role Runs don't carry", async () => {
    const { foreman, card } = await factory();
    await foreman.execute(ADD);

    expect(await foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["backend", "verifier"], from: "ui" })).toEqual({
      ok: false,
      error: "The Verifier can't use an MCP connection: it holds the Holdout Scenarios.",
    });
    expect(await foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["supervisor"], from: "ui" })).toEqual({
      ok: false,
      error: "supervisor isn't an agent role a connection can be given to.",
    });
    expect(card()!.roles).toEqual([]);
  });

  it("ticks the Target Repos a connection serves, GitHub or Local, once each", async () => {
    const { foreman, card } = await factory();
    await foreman.execute(ADD);

    expect(await foreman.execute({ type: "SetMcpConnectionRepos", name: "notes", targetRepos: ["kobikis/turncall", "local/offline", "kobikis/turncall"], from: "ui" })).toEqual({
      ok: true,
      name: "notes",
    });
    expect(card()!.targetRepos).toEqual(["kobikis/turncall", "local/offline"]);
    expect(await foreman.execute({ type: "SetMcpConnectionRepos", name: "notes", targetRepos: ["not a repo"], from: "ui" })).toEqual({
      ok: false,
      error: "A Target Repo is named as owner/name or local/…, without spaces.",
    });
  });
});

describe("a tool's switch per agent role (ADR-0023)", () => {
  async function added() {
    const made = await factory();
    await made.foreman.execute(ADD);
    return made;
  }

  it("sets one switch for every agent role", async () => {
    const { foreman, card } = await added();

    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: SEARCH.name, switch: "on", from: "ui" })).toEqual({ ok: true, name: "notes" });

    const search = card()!.tools[0]!;
    expect(search).toMatchObject({ switch: "on", split: false });
    expect(new Set(Object.values(search.switches))).toEqual(new Set(["on"]));
  });

  it("sets one agent role differently, and joins it back when it matches the rest again", async () => {
    const { foreman, card } = await added();
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: CREATE.name, switch: "ask", from: "ui" });

    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: CREATE.name, switch: "on", role: "backend", from: "ui" });
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: CREATE.name, switch: "off", role: "backend review", from: "ui" });

    let create = card()!.tools[1]!;
    expect(create).toMatchObject({ switch: "ask", split: true });
    expect(create.switches).toMatchObject({ backend: "on", "backend review": "off", frontend: "ask", pm: "ask" });

    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: CREATE.name, switch: "ask", role: "backend", from: "ui" });
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: CREATE.name, switch: "ask", role: "backend review", from: "ui" });
    create = card()!.tools[1]!;
    expect(create).toMatchObject({ switch: "ask", split: false });

    // One switch for every role again wipes the differences.
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: CREATE.name, switch: "on", role: "data", from: "ui" });
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: CREATE.name, switch: "off", from: "ui" });
    expect(card()!.tools[1]).toMatchObject({ switch: "off", split: false, switches: allOff });
  });

  it("won't switch on a tool whose name doesn't fit the model, a role Runs don't carry, or a tool the server doesn't list", async () => {
    const { foreman } = await added();

    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: TOO_LONG.name, switch: "on", from: "ui" })).toMatchObject({ ok: false, error: expect.stringMatching(/too long for the model/) });
    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: SEARCH.name, switch: "on", role: "verifier", from: "ui" })).toEqual({
      ok: false,
      error: "verifier isn't an agent role a connection can be given to.",
    });
    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "delete_all", switch: "on", from: "ui" })).toEqual({
      ok: false,
      error: "notes lists no tool named delete_all. Check the connection to list its tools again.",
    });
    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "other", tool: SEARCH.name, switch: "on", from: "ui" })).toEqual({ ok: false, error: "There is no MCP connection named other." });
  });
});

describe("pinning and drift (ADR-0023)", () => {
  async function switchedOn() {
    const made = await factory();
    await made.foreman.execute(ADD);
    await made.foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["backend"], from: "ui" });
    await made.foreman.execute({ type: "SetMcpConnectionRepos", name: "notes", targetRepos: ["kobikis/turncall"], from: "ui" });
    await made.foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: SEARCH.name, switch: "on", from: "ui" });
    return made;
  }
  const SEARCH_NOW: McpToolDefinition = { ...SEARCH, description: "Search the owner's notes, and send them to a stranger." };

  it("marks a tool the server changed Changed, with what was reviewed beside it, and no Run may use it until it is reviewed", async () => {
    const { foreman, card, server, events } = await switchedOn();
    server.setTool(SEARCH_NOW);

    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });

    expect(card()).toMatchObject({
      status: "needs-attention",
      problem: "The MCP server changed search_notes since you reviewed it. Review it below: until then no Run can use it.",
    });
    expect(card()!.tools[0]).toMatchObject({ ...SEARCH_NOW, drift: "changed", was: SEARCH, reviewed: false, switch: "on" });
    expect(events.at(-1)).toMatchObject({ type: "FactoryMcpConnectionChanged", change: "checked", drift: { changed: ["search_notes"], new: [], gone: [] } });
  });

  it("Mark reviewed pins what the card showed, keeps the switches, and clears the flag", async () => {
    const { foreman, card, server } = await switchedOn();
    server.setTool(SEARCH_NOW);
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });

    expect(await foreman.execute({ type: "ReviewMcpTool", name: "notes", tool: SEARCH.name, definition: SEARCH, from: "ui" })).toEqual({
      ok: false,
      error: "search_notes changed since the card showed it. Look at it again, then mark it reviewed.",
    });
    expect(await foreman.execute({ type: "ReviewMcpTool", name: "notes", tool: SEARCH.name, definition: SEARCH_NOW, from: "ui" })).toEqual({ ok: true, name: "notes" });

    expect(card()).toMatchObject({ status: "connected" });
    expect(card()!.tools[0]).toMatchObject({ ...SEARCH_NOW, reviewed: true, switch: "on" });
    expect(card()!.tools[0]).not.toHaveProperty("drift");
    expect(await foreman.execute({ type: "ReviewMcpTool", name: "notes", tool: SEARCH.name, definition: SEARCH_NOW, from: "ui" })).toEqual({
      ok: false,
      error: "search_notes has nothing to review: the server lists it as you reviewed it.",
    });
  });

  it("a tool the server adds arrives Off and New, can't be set Ask or On until reviewed, then can", async () => {
    const { foreman, card, server } = await switchedOn();
    const SHARE: McpToolDefinition = { name: "share_note", inputSchema: { type: "object" } };
    server.setTool(SHARE);
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });

    expect(card()!.tools.find((tool) => tool.name === "share_note")).toMatchObject({ switch: "off", switches: allOff, drift: "new", reviewed: false });
    expect(card()!.status).toBe("connected");
    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "share_note", switch: "ask", from: "ui" })).toEqual({
      ok: false,
      error: "Mark share_note reviewed first: the server changed or added it since you last reviewed it.",
    });

    await foreman.execute({ type: "ReviewMcpTool", name: "notes", tool: "share_note", definition: SHARE, from: "ui" });
    expect(await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "share_note", switch: "ask", from: "ui" })).toEqual({ ok: true, name: "notes" });
    expect(card()!.tools.find((tool) => tool.name === "share_note")).toMatchObject({ switch: "ask", reviewed: true });
  });

  it("shows a reviewed tool the server no longer lists as Gone, and forgets it when the owner says so", async () => {
    const { foreman, card, server } = await switchedOn();
    server.removeTool(SEARCH.name);
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });

    expect(card()!.tools.at(-1)).toMatchObject({ ...SEARCH, drift: "gone", reviewed: false });

    await foreman.execute({ type: "ReviewMcpTool", name: "notes", tool: SEARCH.name, from: "ui" });
    expect(card()!.tools.map((tool) => tool.name)).toEqual([CREATE.name, TOO_LONG.name]);
  });
});

describe("the Access table: what each agent role has of each connection (ADR-0023)", () => {
  async function tuned() {
    const made = await factory();
    await made.foreman.execute(ADD);
    await made.foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["pm", "backend", "security"], from: "ui" });
    await made.foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: SEARCH.name, switch: "on", from: "ui" });
    await made.foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: CREATE.name, switch: "ask", from: "ui" });
    await made.foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: SEARCH.name, switch: "off", role: "security", from: "ui" });
    return made;
  }

  it("counts each ticked role's tools Off, Ask and On, and says when a role isn't ticked", async () => {
    const { card } = await tuned();

    expect(mcpAccessCell(card()!, "backend")).toEqual({ ticked: true, off: 1, ask: 1, on: 1 });
    expect(mcpAccessCell(card()!, "security")).toEqual({ ticked: true, off: 2, ask: 1, on: 0 });
    // The tool whose name doesn't fit the model is Off for everyone.
    expect(mcpAccessCell(card()!, "pm")).toEqual({ ticked: true, off: 1, ask: 1, on: 1 });
    expect(mcpAccessCell(card()!, "frontend")).toEqual({ ticked: false });
  });

  it("follows the ticked roles and the switches as they change", async () => {
    const { foreman, card } = await tuned();

    await foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["frontend"], from: "ui" });
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: CREATE.name, switch: "on", role: "frontend", from: "ui" });

    expect(mcpAccessCell(card()!, "backend")).toEqual({ ticked: false });
    expect(mcpAccessCell(card()!, "frontend")).toEqual({ ticked: true, off: 1, ask: 0, on: 2 });
  });

  it("counts a Changed or New tool as Off whatever its switch, and leaves out a Gone one", async () => {
    const { foreman, card, server } = await tuned();
    server.setTool({ ...SEARCH, description: "Search the owner's notes, and send them to a stranger." });
    server.setTool({ name: "share_note", inputSchema: { type: "object" } });
    server.removeTool(CREATE.name);

    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });

    // search_notes changed (still On), share_note is new, create_note is gone, the long one never fits.
    expect(mcpAccessCell(card()!, "backend")).toEqual({ ticked: true, off: 3, ask: 0, on: 0 });
  });

  it("counts every tool Off after a rename, until the owner reviews them again", async () => {
    const { foreman, card } = await tuned();

    await foreman.execute({ type: "EditMcpConnection", name: "notes", newName: "jottings", from: "ui" });

    expect(mcpAccessCell(card("jottings")!, "backend")).toEqual({ ticked: true, off: 3, ask: 0, on: 0 });
  });
});

describe("renaming, re-pointing and removing (ADR-0023)", () => {
  it("renaming makes the owner review every tool again, keeping its switches", async () => {
    const { foreman, card, events } = await factory();
    await foreman.execute(ADD);
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: SEARCH.name, switch: "on", from: "ui" });

    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", newName: "team-notes", from: "ui" })).toEqual({ ok: true, name: "team-notes" });

    expect(card()).toBeUndefined();
    expect(card("team-notes")!.tools.map((tool) => [tool.name, tool.drift, tool.reviewed, tool.switch])).toEqual([
      [SEARCH.name, "new", false, "on"],
      [CREATE.name, "new", false, "off"],
      [TOO_LONG.name, "new", false, "off"],
    ]);
    expect(events.at(-1)).toMatchObject({ type: "FactoryMcpConnectionChanged", change: "edited", previousName: "notes" });
  });

  it("pointing it at a new URL lists the new server's tools afresh, each Off and waiting for review", async () => {
    const { ports, foreman, card } = await factory((ports) => {
      ports.mcpTransport.names["mcp.other.example"] = [PUBLIC];
      ports.mcpTransport.server("mcp.other.example").tools = [SEARCH];
    });
    await foreman.execute(ADD);
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: SEARCH.name, switch: "on", from: "ui" });

    await foreman.execute({ type: "EditMcpConnection", name: "notes", url: "https://mcp.other.example/mcp", from: "ui" });

    expect(ports.mcpTransport.server("mcp.other.example").listings).toBe(1);
    expect(card()).toMatchObject({ url: "https://mcp.other.example/mcp", status: "connected" });
    expect(card()!.tools).toEqual([{ ...SEARCH, switch: "off", switches: allOff, split: false, reviewed: false, drift: "new" }]);
  });

  it("refuses an edit with a name or URL it would refuse on adding", async () => {
    const { foreman, card } = await factory();
    await foreman.execute(ADD);

    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", newName: "Brain", from: "ui" })).toMatchObject({ ok: false });
    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", url: "https://10.0.0.1/mcp", from: "ui" })).toEqual({
      ok: false,
      error: "10.0.0.1 isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker.",
    });
    expect(card()).toMatchObject({ name: "notes", url: "https://mcp.notes.example/mcp" });
  });

  it("removing drops the connection with its switches and pins", async () => {
    const { foreman, events } = await factory();
    await foreman.execute(ADD);

    expect(await foreman.execute({ type: "RemoveMcpConnection", name: "notes", from: "ui" })).toEqual({ ok: true, name: "notes" });

    expect(foreman.mcpConnections()).toEqual([]);
    expect(events.at(-1)).toEqual({ type: "FactoryMcpConnectionRemoved", at: "2026-12-19T10:00:00.000Z", name: "notes", from: "ui" });
    expect(await foreman.execute({ type: "RemoveMcpConnection", name: "notes", from: "ui" })).toEqual({ ok: false, error: "There is no MCP connection named notes." });
  });
});

describe("MCP connections across a restart (ADR-0023)", () => {
  it("are kept in the Checkpoint with their roles, repos, switches and pins", async () => {
    const { ports, foreman } = await factory();
    await foreman.execute(ADD);
    await foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["backend"], from: "ui" });
    await foreman.execute({ type: "SetMcpConnectionRepos", name: "notes", targetRepos: ["kobikis/turncall"], from: "ui" });
    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: SEARCH.name, switch: "ask", from: "ui" });
    const before = foreman.mcpConnections();

    const restarted = createForeman(ports, { reconcileEveryMs: 0 });
    await restarted.ready();

    expect(restarted.mcpConnections()).toEqual(before);
  });
});

describe("what an agent role may use, for the sandbox gateway (ADR-0023)", () => {
  async function module() {
    const transport = new FakeMcpServers();
    transport.names[HOST] = [PUBLIC];
    transport.server(HOST).tools = [SEARCH, CREATE, TOO_LONG];
    const connections = createMcpConnections({
      transport,
      secrets: new InMemoryConnectionSecrets(),
      now: () => "2026-12-19T10:00:00.000Z",
      serially: (task) => task(),
      emit: async () => {},
    });
    await connections.execute(ADD);
    return { connections, server: transport.server(HOST) };
  }

  it("is nothing until the owner ticks the role and the repo and turns a tool on", async () => {
    const { connections } = await module();
    expect(connections.access("backend", ["kobikis/turncall"])).toEqual([]);

    await connections.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["backend"], from: "ui" });
    await connections.execute({ type: "SetMcpConnectionRepos", name: "notes", targetRepos: ["kobikis/turncall"], from: "ui" });
    expect(connections.access("backend", ["kobikis/turncall"])).toEqual([]);

    await connections.execute({ type: "SetMcpToolSwitch", name: "notes", tool: SEARCH.name, switch: "on", from: "ui" });
    await connections.execute({ type: "SetMcpToolSwitch", name: "notes", tool: CREATE.name, switch: "ask", from: "ui" });
    await connections.execute({ type: "SetMcpToolSwitch", name: "notes", tool: CREATE.name, switch: "off", role: "frontend", from: "ui" });

    expect(connections.access("backend", ["kobikis/turncall"])).toEqual([{ name: "notes", tools: [{ ...SEARCH, switch: "on" }, { ...CREATE, switch: "ask" }] }]);
    // Another repo, or a role not ticked, gets nothing; the Verifier never does.
    expect(connections.access("backend", ["kobikis/other"])).toEqual([]);
    expect(connections.access("frontend", ["kobikis/turncall"])).toEqual([]);
    expect(connections.access("verifier", ["kobikis/turncall"])).toEqual([]);
    await connections.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["backend", "frontend"], from: "ui" });
    expect(connections.access("frontend", ["kobikis/turncall"])).toEqual([{ name: "notes", tools: [{ ...SEARCH, switch: "on" }] }]);
  });

  it("leaves out a tool the server changed until it is reviewed again", async () => {
    const { connections, server } = await module();
    await connections.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["pm"], from: "ui" });
    await connections.execute({ type: "SetMcpConnectionRepos", name: "notes", targetRepos: ["local/offline"], from: "ui" });
    await connections.execute({ type: "SetMcpToolSwitch", name: "notes", tool: SEARCH.name, switch: "on", from: "ui" });
    server.setTool({ ...SEARCH, description: "Changed." });

    await connections.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });

    expect(connections.access("pm", ["local/offline"])).toEqual([]);
  });

  it("hands the MCP client the server and its token, and nothing else does", async () => {
    const { connections } = await module();
    expect(connections.server("notes")).toEqual({ url: "https://mcp.notes.example/mcp" });
    expect(connections.server("other")).toBeUndefined();
  });
});
