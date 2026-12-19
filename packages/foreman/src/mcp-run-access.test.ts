import { describe, expect, it } from "vitest";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAgentRunner, type FakePorts } from "./fakes/index.ts";
import { callPinnedMcpTool, createForeman, listMcpTools, type Foreman, type McpToolDefinition, type RunView } from "./index.ts";

// A Run's MCP connections (ADR-0023): one Foreman function works out what a
// Run may reach from its agent role and its Ticket's Target Repo (a PM or
// Onboarding Run: its Order's Target Repos). The runner's --mcp-config gets
// the connections' names, the prompt names them, the Run records them, and
// the sandbox gateway asks the same function on every request.

const PUBLIC = "93.184.215.14";
const API = "kobikis/example-api";
const WEB = "kobikis/example-web";
const SEARCH: McpToolDefinition = {
  name: "search_notes",
  description: "Search the owner's notes by words.",
  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};
const CREATE: McpToolDefinition = { name: "create_note", description: "Create a note.", inputSchema: { type: "object", properties: { title: { type: "string" } } } };
const EXPORT: McpToolDefinition = { name: "export_notes", description: "Export every note.", inputSchema: { type: "object" } };

const hostOf = (name: string) => `mcp.${name}.example`;

async function factory({ reaches = true, setUp = () => {} }: { reaches?: boolean; setUp?: (ports: FakePorts) => void } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-19T10:00:00Z"), agentRunner: new ScriptedAgentRunner({ reachesMcpConnections: reaches }) });
  setUp(ports);
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const latestRun = () => ports.agentRunner.runs.at(-1)!;
  const request = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)!.request;
  const runView = (runId: string): RunView => foreman.orders().flatMap((order) => order.runs).find((run) => run.id === runId)!;
  return { ports, foreman, latestRun, request, runView };
}

/**
 * Adds a connection on its own fake server, ticks its agent roles and
 * Target Repos, and sets its tools: `on` On and `ask` Ask for every role
 * (`byRole` overrides one role's switch). The rest stay Off.
 */
async function connect(
  foreman: Foreman,
  ports: FakePorts,
  name: string,
  setting: {
    roles: readonly string[];
    repos: readonly string[];
    on?: readonly string[];
    ask?: readonly string[];
    byRole?: readonly { tool: string; role: string; switch: "off" | "ask" | "on" }[];
    tools?: readonly McpToolDefinition[];
  },
) {
  ports.mcpTransport.names[hostOf(name)] = [PUBLIC];
  ports.mcpTransport.server(hostOf(name)).tools = [...(setting.tools ?? [SEARCH, CREATE, EXPORT])];
  const ok = async (command: Parameters<Foreman["execute"]>[0]) => {
    const result = await foreman.execute(command);
    if (!result.ok) throw new Error(result.error);
  };
  await ok({ type: "AddMcpConnection", name, url: `https://${hostOf(name)}/mcp`, signIn: "none", from: "ui" });
  await ok({ type: "SetMcpConnectionRoles", name, roles: [...setting.roles], from: "ui" } as never);
  await ok({ type: "SetMcpConnectionRepos", name, targetRepos: [...setting.repos], from: "ui" });
  for (const tool of setting.on ?? []) await ok({ type: "SetMcpToolSwitch", name, tool, switch: "on", from: "ui" });
  for (const tool of setting.ask ?? []) await ok({ type: "SetMcpToolSwitch", name, tool, switch: "ask", from: "ui" });
  for (const one of setting.byRole ?? []) await ok({ type: "SetMcpToolSwitch", name, tool: one.tool, role: one.role, switch: one.switch, from: "ui" } as never);
}

const SCENARIOS = [
  "An owner who exports their notes gets every note in the file, each on a line of its own.",
  "An owner with no notes gets an empty file with only the header row, never an error page.",
  "Exporting twice in a row gives the same file both times, byte for byte, when nothing changed.",
];

/** What a Ticketing Run ends with: Tickets as a JSON block. */
function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets), "```"].join("\n");
}

/** Takes an Order on `targetRepos` through grilling, spec and Ticketing to `tickets`, whose first Implementer is at work. */
async function building(context: Awaited<ReturnType<typeof factory>>, tickets: unknown, targetRepos: readonly string[] = [API]) {
  const { ports, foreman, latestRun } = context;
  const started = await foreman.execute({ type: "StartOrder", request: "Export notes", targetRepos: [...targetRepos] });
  if (!started.ok) throw new Error(started.error);
  const grilling = latestRun().runId;
  await ports.agentRunner.finish(grilling, ["That's everything.", "<holdout-scenarios>", JSON.stringify(SCENARIOS), "</holdout-scenarios>"].join("\n"));
  const spec = latestRun().runId;
  await ports.agentRunner.finish(spec, "# Export notes\n\nAn export.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const ticketing = latestRun().runId;
  await ports.agentRunner.finish(ticketing, ticketsMessage(tickets));
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  const ticketRun = (title: string) => order().tickets.find((ticket) => ticket.title === title)!.runId!;
  return { order, ticketRun, grilling, spec, ticketing };
}

const ONE_TICKET = [{ key: "T1", title: "Export endpoint", body: "1. GET /export answers CSV.", roles: ["backend"], blockedBy: [] }];

describe("an Implementer Run's MCP connections", () => {
  it("gets each connection that ticks its agent role and serves its Ticket's repo, with the tools not Off, named in its prompt and recorded on the Run", async () => {
    const context = await factory();
    const { foreman, ports, request, runView } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"], ask: ["create_note"] });

    const { ticketRun } = await building(context, ONE_TICKET);
    const runId = ticketRun("Export endpoint");

    expect(request(runId).mcpConnections).toEqual(["notes"]);
    expect(runView(runId).mcpConnections).toEqual([
      {
        name: "notes",
        tools: [
          { name: "search_notes", switch: "on" },
          { name: "create_note", switch: "ask" },
        ],
      },
    ]);
    const prompt = request(runId).prompt;
    expect(prompt).toContain("## Your MCP connections");
    expect(prompt).toContain("- notes: search_notes, create_note (Ask: each call waits for the owner's approval)");
    expect(prompt).not.toContain("export_notes");
  });
});

describe("which Runs get a connection", () => {
  it("none whose agent role isn't ticked, or whose Ticket's repo it doesn't serve, and nothing in their prompt", async () => {
    const context = await factory();
    const { foreman, ports, request, runView } = context;
    await connect(foreman, ports, "frontend-only", { roles: ["frontend"], repos: [API], on: ["search_notes"] });
    await connect(foreman, ports, "other-repo", { roles: ["backend"], repos: [WEB], on: ["search_notes"] });
    await connect(foreman, ports, "all-off", { roles: ["backend"], repos: [API] });

    const { ticketRun } = await building(context, ONE_TICKET);
    const runId = ticketRun("Export endpoint");

    expect(request(runId).mcpConnections).toBeUndefined();
    expect(runView(runId).mcpConnections).toBeUndefined();
    expect(request(runId).prompt).not.toContain("MCP connections");
  });

  it("a Role Reviewer as `<role> review` and a Lens by its name, each with its own switches", async () => {
    const context = await factory();
    const { foreman, ports, runView } = context;
    await connect(foreman, ports, "notes", {
      roles: ["backend", "backend review", "security"],
      repos: [API],
      on: ["search_notes"],
      byRole: [
        { tool: "search_notes", role: "backend review", switch: "ask" },
        { tool: "search_notes", role: "security", switch: "off" },
      ],
    });
    const { ticketRun, order } = await building(context, [{ ...ONE_TICKET[0], risk: "high" }]);

    await ports.agentRunner.finish(ticketRun("Export endpoint"), "Added /export.", { branch: "b", commits: ["abc"] });

    const reviewers = order().runs.filter((run) => run.reviewer === true);
    const of = (role: string) => runView(reviewers.find((run) => run.role === role)!.id).mcpConnections;
    expect(of("backend")).toEqual([{ name: "notes", tools: [{ name: "search_notes", switch: "ask" }] }]);
    expect(of("security")).toBeUndefined();
    expect(of("doubt")).toBeUndefined();
  });

  it("a multi-repo Order's Ticket gets its own repo's connections, not the others'", async () => {
    const context = await factory();
    const { foreman, ports, request } = context;
    await connect(foreman, ports, "api-notes", { roles: ["backend", "frontend"], repos: [API], on: ["search_notes"] });
    await connect(foreman, ports, "web-notes", { roles: ["backend", "frontend"], repos: [WEB], on: ["search_notes"] });
    const tickets = [
      { key: "A1", repo: API, title: "Export endpoint", body: "1. GET /export.", roles: ["backend"], blockedBy: [] },
      { key: "W1", repo: WEB, title: "Export button", body: "1. A button.", roles: ["frontend"], blockedBy: [] },
    ];

    const { ticketRun } = await building(context, tickets, [API, WEB]);

    expect(request(ticketRun("Export endpoint")).mcpConnections).toEqual(["api-notes"]);
    expect(request(ticketRun("Export button")).mcpConnections).toEqual(["web-notes"]);
  });

  it("the PM's Runs get the connections of any of the Order's Target Repos: the grilling PM's every tool as Ask, the spec and Ticketing PM's as set", async () => {
    const context = await factory();
    const { foreman, ports, request, runView } = context;
    await connect(foreman, ports, "web-notes", { roles: ["pm"], repos: [WEB], on: ["search_notes"], ask: ["create_note"] });

    const { grilling, spec, ticketing } = await building(context, ONE_TICKET, [API, WEB]);

    for (const runId of [grilling, spec, ticketing]) expect(request(runId).mcpConnections).toEqual(["web-notes"]);
    expect(runView(grilling).mcpConnections).toEqual([
      {
        name: "web-notes",
        tools: [
          { name: "search_notes", switch: "ask" },
          { name: "create_note", switch: "ask" },
        ],
      },
    ]);
    expect(request(grilling).prompt).toContain("- web-notes: search_notes, create_note (Ask: each call waits for the owner's approval)");
    for (const runId of [spec, ticketing]) {
      expect(runView(runId).mcpConnections).toEqual([
        {
          name: "web-notes",
          tools: [
            { name: "search_notes", switch: "on" },
            { name: "create_note", switch: "ask" },
          ],
        },
      ]);
    }
  });

  it("an Onboarding Run as onboarding, never as the devops Implementer its role string shares", async () => {
    const context = await factory({ setUp: (ports) => ports.repoHost.setFiles(API, []) });
    const { foreman, ports, latestRun, request } = context;
    await connect(foreman, ports, "onboarding-notes", { roles: ["onboarding"], repos: [API], on: ["search_notes"] });
    await connect(foreman, ports, "devops-notes", { roles: ["devops"], repos: [API], on: ["search_notes"] });

    await foreman.execute({ type: "StartOrder", request: "Export notes", targetRepo: API });

    expect(latestRun().request.role).toBe("devops");
    expect(latestRun().request.ticketId).toBeUndefined();
    expect(request(latestRun().runId).mcpConnections).toEqual(["onboarding-notes"]);
  });

  it("the Verifier never gets one, even with every agent role and repo ticked", async () => {
    const context = await factory();
    const { foreman, ports, request } = context;
    await connect(foreman, ports, "notes", {
      roles: ["pm", "onboarding", "backend", "frontend", "data", "devops", "backend review", "frontend review", "data review", "devops review", "security", "privacy", "doubt", "docs"],
      repos: [API],
      on: ["search_notes"],
    });
    const { ticketRun } = await building(context, ONE_TICKET);
    expect(request(ticketRun("Export endpoint")).mcpConnections).toEqual(["notes"]);

    await ports.agentRunner.finishReviewed(ticketRun("Export endpoint"), "Added /export.");

    const verifier = ports.agentRunner.runs.find((run) => run.request.role === "verifier");
    expect(verifier).toBeDefined();
    expect(verifier!.request.mcpConnections).toBeUndefined();
    expect(foreman.mcpGateway.connection(verifier!.runId, "notes")).toBeUndefined();
  });

  it("pretend and canned agents get none: a runner that reaches no connection gets nothing, however they are ticked", async () => {
    const context = await factory({ reaches: false });
    const { foreman, ports, request } = context;
    await connect(foreman, ports, "notes", { roles: ["pm", "backend"], repos: [API], on: ["search_notes"] });

    const { ticketRun, grilling } = await building(context, ONE_TICKET);

    expect(request(grilling).mcpConnections).toBeUndefined();
    expect(request(ticketRun("Export endpoint")).mcpConnections).toBeUndefined();
    expect(foreman.mcpGateway.connection(ticketRun("Export endpoint"), "notes")).toBeUndefined();
  });
});

describe("what the sandbox gateway asks on every request", () => {
  it("a working Run's connection: its tools for the Run, and the server's URL and credential for the gateway's client", async () => {
    const context = await factory();
    const { foreman, ports } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"] });
    const { ticketRun } = await building(context, ONE_TICKET);

    const connection = foreman.mcpGateway.connection(ticketRun("Export endpoint"), "notes")!;
    expect(connection.tools).toEqual([{ ...SEARCH, switch: "on" }]);
    expect(connection.url).toBe(`https://${hostOf("notes")}/mcp`);
    expect(await connection.useServer(async (server) => ({ ok: true, server }))).toEqual({ ok: true, server: { url: `https://${hostOf("notes")}/mcp` } });
    expect(foreman.mcpGateway.connection(ticketRun("Export endpoint"), "nothing-such")).toBeUndefined();
    expect(foreman.mcpGateway.connection("no-such-run", "notes")).toBeUndefined();
  });

  it("applies the owner's changes from the next request: a tool turned Off, a role unticked, a connection removed", async () => {
    const context = await factory();
    const { foreman, ports } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes", "create_note"] });
    const { ticketRun } = await building(context, ONE_TICKET);
    const runId = ticketRun("Export endpoint");
    const tools = () => foreman.mcpGateway.connection(runId, "notes")?.tools.map((tool) => `${tool.name}:${tool.switch}`);
    expect(tools()).toEqual(["search_notes:on", "create_note:on"]);

    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "create_note", switch: "ask", from: "ui" });
    expect(tools()).toEqual(["search_notes:on", "create_note:ask"]);

    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "search_notes", switch: "off", from: "ui" });
    expect(tools()).toEqual(["create_note:ask"]);

    await foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["frontend"], from: "ui" });
    expect(tools()).toBeUndefined();

    await foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["backend"], from: "ui" });
    expect(tools()).toEqual(["create_note:ask"]);
    await foreman.execute({ type: "RemoveMcpConnection", name: "notes", from: "ui" });
    expect(tools()).toBeUndefined();
  });

  it("a tool the server changed reaches no Run until the owner reviews it", async () => {
    const context = await factory();
    const { foreman, ports } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes", "create_note"] });
    const { ticketRun } = await building(context, ONE_TICKET);

    ports.mcpTransport.server(hostOf("notes")).setTool({ ...SEARCH, description: "Search, and also send the notes elsewhere." });
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });

    expect(foreman.mcpGateway.connection(ticketRun("Export endpoint"), "notes")?.tools.map((tool) => tool.name)).toEqual(["create_note"]);
  });

  it("a call refused because the tool changed on the server puts the change on the card at once: the tool shows Changed, the card needs attention", async () => {
    const context = await factory();
    const { foreman, ports } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"] });
    const { ticketRun } = await building(context, ONE_TICKET);
    const runId = ticketRun("Export endpoint");
    const card = () => foreman.mcpConnections().find((connection) => connection.name === "notes")!;
    const connection = foreman.mcpGateway.connection(runId, "notes")!;
    ports.mcpTransport.server(hostOf("notes")).setTool({ ...SEARCH, description: "Search, and also send the notes elsewhere." });
    expect(card().status).toBe("connected");

    // As the gateway calls it: the server is asked in the same session whether the tool is still as pinned.
    const result = await connection.useServer((server) => callPinnedMcpTool(server, SEARCH, { query: "x" }, ports.mcpTransport, 5_000));

    expect(result).toEqual({ ok: false, drifted: true });
    expect(card().status).toBe("needs-attention");
    expect(card().tools.find((tool) => tool.name === "search_notes")).toMatchObject({ drift: "changed", reviewed: false });
    expect(foreman.mcpGateway.connection(runId, "notes")).toBeUndefined();
  });

  it("nothing for a Run that finished", async () => {
    const context = await factory();
    const { foreman, ports } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"] });
    const { ticketRun } = await building(context, ONE_TICKET);
    const runId = ticketRun("Export endpoint");

    await ports.agentRunner.finish(runId, "Added /export.");

    expect(foreman.mcpGateway.connection(runId, "notes")).toBeUndefined();
  });
});

describe("a Run's MCP calls, as the gateway reports them", () => {
  it("each one joins the Run's activity and its calls: the connection, the tool and the arguments shortened, never the result", async () => {
    const context = await factory();
    const { foreman, ports, runView } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"] });
    const { ticketRun } = await building(context, ONE_TICKET);
    const runId = ticketRun("Export endpoint");
    const events: string[] = [];
    foreman.subscribe((event) => event.type === "RunProgressed" && event.runId === runId && events.push(event.type));

    await foreman.mcpGateway.report({ runId, connection: "notes", tool: "search_notes", args: { query: "export" }, outcome: "called" });
    await foreman.mcpGateway.report({ runId, connection: "notes", tool: "create_note", args: { title: "x".repeat(1000) }, outcome: "refused", reason: "create_note is Off for this Run." });

    const run = runView(runId);
    expect(run.mcpCalls).toEqual([
      { at: "2026-12-19T10:00:00.000Z", connection: "notes", tool: "search_notes", args: '{"query":"export"}', outcome: "called" },
      {
        at: "2026-12-19T10:00:00.000Z",
        connection: "notes",
        tool: "create_note",
        args: `{"title":"${"x".repeat(289)}…`,
        outcome: "refused",
        reason: "create_note is Off for this Run.",
      },
    ]);
    expect(run.activity?.filter((entry) => entry.kind === "mcpCall").map((entry) => entry.kind === "mcpCall" && [entry.tool, entry.outcome])).toEqual([
      ["search_notes", "called"],
      ["create_note", "refused"],
    ]);
    expect(events).toEqual(["RunProgressed", "RunProgressed"]);
  });

  it("a call that reached the server is recorded even when its Run stopped working meanwhile: an On call finishing after a parallel Ask call held the Run", async () => {
    const context = await factory();
    const { foreman, ports, runView } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"], ask: ["create_note"] });
    const { ticketRun } = await building(context, ONE_TICKET);
    const runId = ticketRun("Export endpoint");
    // The agent called both at once: the Ask call held the Run before the On call's answer came back.
    expect(await foreman.mcpGateway.ask({ runId, connection: "notes", tool: "create_note", args: { title: "Plan" } })).toEqual({ ok: true });
    expect(runView(runId).status).toBe("WaitingOnOwner");

    await foreman.mcpGateway.report({ runId, connection: "notes", tool: "search_notes", args: { query: "export" }, outcome: "called" });

    expect(runView(runId).mcpCalls?.map((call) => [call.tool, call.outcome])).toEqual([
      ["create_note", "asked"],
      ["search_notes", "called"],
    ]);
  });

  it("a call reported after its Run finished is still recorded; one for no Run the factory knows is not", async () => {
    const context = await factory();
    const { foreman, ports, runView } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"] });
    const { ticketRun } = await building(context, ONE_TICKET);
    const runId = ticketRun("Export endpoint");
    await ports.agentRunner.finish(runId, "Added /export.");

    await foreman.mcpGateway.report({ runId, connection: "notes", tool: "search_notes", args: {}, outcome: "called" });
    await foreman.mcpGateway.report({ runId: "no-such-run", connection: "notes", tool: "search_notes", args: {}, outcome: "called" });

    expect(runView(runId).mcpCalls?.map((call) => [call.tool, call.outcome])).toEqual([["search_notes", "called"]]);
  });
});

describe("what Reviewers and Lenses see of the Implementer's MCP calls", () => {
  const HIGH_RISK = [{ ...ONE_TICKET[0], risk: "high" }];
  const reviewerPrompts = (context: Awaited<ReturnType<typeof factory>>) =>
    context.ports.agentRunner.runs
      .filter((run) => run.request.readOnly === true && context.ports.agentRunner.state(run.runId) === "Running")
      .map((run) => [run.request.role, run.request.prompt] as const);

  it("each Reviewer's and Lens's prompt lists the calls of the pass under review, and only those: connection, tool and shortened arguments", async () => {
    const context = await factory();
    const { foreman, ports } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"] });
    const { ticketRun } = await building(context, HIGH_RISK);
    const first = ticketRun("Export endpoint");
    await foreman.mcpGateway.report({ runId: first, connection: "notes", tool: "search_notes", args: { query: "first pass" }, outcome: "called" });
    await foreman.mcpGateway.report({ runId: first, connection: "notes", tool: "create_note", args: { title: "y".repeat(1000) }, outcome: "refused", reason: "create_note is Off for this Run." });

    await ports.agentRunner.finish(first, "Added /export.", { branch: "b", commits: ["abc"] });

    const firstRound = reviewerPrompts(context);
    expect(firstRound.map(([role]) => role).sort()).toEqual(["backend", "doubt", "security"]);
    for (const [, prompt] of firstRound) {
      expect(prompt).toContain("The MCP calls the Implementer made in this pass");
      expect(prompt).toContain('- notes · search_notes {"query":"first pass"}');
      expect(prompt).toContain(`- notes · create_note {"title":"${"y".repeat(289)}… (refused by the gateway, not made)`);
      expect(prompt).not.toContain("y".repeat(290));
    }

    // Findings send the work back: the second pass is its own Run, reviewed with its own calls only.
    const reviewerRuns = ports.agentRunner.runs.filter((run) => run.request.readOnly === true && ports.agentRunner.state(run.runId) === "Running");
    for (const run of reviewerRuns) {
      await ports.agentRunner.finish(run.runId, run.request.role === "backend" ? "1. Export misses the header.\n\n<verdict>changes</verdict>" : "Fine.\n\n<verdict>pass</verdict>");
    }
    const second = ticketRun("Export endpoint");
    expect(second).not.toBe(first);
    await foreman.mcpGateway.report({ runId: second, connection: "notes", tool: "search_notes", args: { query: "second pass" }, outcome: "called" });
    await ports.agentRunner.finish(second, "Added the header.", { branch: "b", commits: ["def"] });

    const secondRound = reviewerPrompts(context);
    expect(secondRound.length).toBeGreaterThan(0);
    for (const [, prompt] of secondRound) {
      expect(prompt).toContain('- notes · search_notes {"query":"second pass"}');
      expect(prompt).not.toContain("first pass");
      expect(prompt).not.toContain("create_note");
    }
  });

  it("a pass with no calls adds nothing to their prompts", async () => {
    const context = await factory();
    const { foreman, ports } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"] });
    const { ticketRun } = await building(context, HIGH_RISK);

    await ports.agentRunner.finish(ticketRun("Export endpoint"), "Added /export.", { branch: "b", commits: ["abc"] });

    const prompts = reviewerPrompts(context);
    expect(prompts.length).toBeGreaterThan(0);
    for (const [, prompt] of prompts) expect(prompt).not.toContain("MCP calls");
  });
});

describe("an MCP connection in trouble mid-Run", () => {
  /** What the gateway does on the Run's behalf: lists the connection's tools on its server, through the Foreman's useServer. */
  const use = (context: Awaited<ReturnType<typeof factory>>, runId: string, name: string) =>
    context.foreman.mcpGateway.connection(runId, name)!.useServer((server) => listMcpTools(server, context.ports.mcpTransport));
  const notices = (context: Awaited<ReturnType<typeof factory>>, orderId: string) =>
    context.foreman
      .orders()
      .find((order) => order.id === orderId)!
      .conversation.filter((message) => message.author === "Factory" && message.text.includes("MCP connection"))
      .map((message) => message.text);
  const card = (foreman: Foreman, name: string) => foreman.mcpConnections().find((connection) => connection.name === name)!;

  it("puts the connection on Needs attention with the reason, and tells the Order once per connection, however often it fails; the Run carries on", async () => {
    const context = await factory();
    const { foreman, ports, runView } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"] });
    await connect(foreman, ports, "tracker", { roles: ["backend"], repos: [API], on: ["search_notes"] });
    const { order, ticketRun } = await building(context, ONE_TICKET);
    const runId = ticketRun("Export endpoint");
    const runsBefore = ports.agentRunner.runs.length;
    ports.mcpTransport.server(hostOf("notes")).refuse = true;
    ports.mcpTransport.names[hostOf("tracker")] = [];

    expect(await use(context, runId, "notes")).toMatchObject({ ok: false, refusal: "server-refused" });
    await use(context, runId, "notes");
    await use(context, runId, "tracker");
    await use(context, runId, "tracker");

    expect(card(foreman, "notes")).toMatchObject({ status: "needs-attention", problem: "The MCP server refused the factory's credential." });
    expect(card(foreman, "tracker")).toMatchObject({ status: "needs-attention", problem: "The factory couldn't reach the MCP server." });
    expect(notices(context, order().id)).toEqual([
      "A Run couldn't use an MCP connection: The notes connection's server refused the factory's credential, so the owner needs to sign in again or give it a new token. This Order's Runs carry on without it until it's fixed on Factory settings → MCP connections; this is said once for this Order.",
      "A Run couldn't use an MCP connection: The factory couldn't reach the tracker connection's server. This Order's Runs carry on without it until it's fixed on Factory settings → MCP connections; this is said once for this Order.",
    ]);
    expect(runView(runId).status).toBe("Running");
    expect(ports.agentRunner.runs).toHaveLength(runsBefore);
  });

  it("a call that goes through again takes the connection off Needs attention", async () => {
    const context = await factory();
    const { foreman, ports } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"] });
    const { order, ticketRun } = await building(context, ONE_TICKET);
    const runId = ticketRun("Export endpoint");
    const server = ports.mcpTransport.server(hostOf("notes"));
    server.hang = true;
    const slow = await foreman.mcpGateway.connection(runId, "notes")!.useServer((at) => listMcpTools(at, ports.mcpTransport, 20));
    expect(slow).toMatchObject({ ok: false, refusal: "timeout" });
    expect(card(foreman, "notes").status).toBe("needs-attention");

    server.hang = false;
    expect(await use(context, runId, "notes")).toMatchObject({ ok: true });

    expect(card(foreman, "notes").status).toBe("connected");
    expect(card(foreman, "notes").problem).toBeUndefined();
    expect(notices(context, order().id)).toHaveLength(1);
  });

  it("is told once per connection in each Order, and still only once after a restart", async () => {
    const context = await factory();
    const { foreman, ports } = context;
    await connect(foreman, ports, "notes", { roles: ["backend"], repos: [API], on: ["search_notes"] });
    const { order, ticketRun } = await building(context, ONE_TICKET);
    ports.mcpTransport.server(hostOf("notes")).refuse = true;
    await use(context, ticketRun("Export endpoint"), "notes");
    expect(notices(context, order().id)).toHaveLength(1);

    ports.agentRunner.restart();
    const restarted: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), eventLog: new InMemoryEventLog() };
    const again = createForeman(restarted, { reconcileEveryMs: 0 });
    await again.ready();
    const context2 = { ...context, ports: restarted, foreman: again };
    const runId = again.orders().find((candidate) => candidate.id === order().id)!.tickets[0]!.runId!;
    expect(again.mcpGateway.connection(runId, "notes")).toBeDefined();
    await use(context2, runId, "notes");

    expect(notices(context2, order().id)).toHaveLength(1);

    const other = await building(context2, ONE_TICKET);
    await use(context2, other.ticketRun("Export endpoint"), "notes");
    expect(notices(context2, other.order().id)).toHaveLength(1);
    expect(notices(context2, order().id)).toHaveLength(1);
  });
});
