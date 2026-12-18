import type { AssistantMcpConnection, AssistantReport } from "@software-factory/foreman";
import type { ChildProcess, ForkOptions } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_GMAIL_MCP_TOOLS, FAKE_MCP_TOOLS, fakeMcpServerFor, startFakeMcpServer } from "../fake-mcp.ts";
import { inMode, MODES, type Mode } from "./test-modes.ts";

// The factory's side of MCP connections (ADR-0017): the Assistant gateway
// gets the owner's connection set on its start-up line and again over its
// IPC channel on every change, never in its env or on its command line, and
// lists a connection's tools when the factory asks over that channel. Here
// the gateway is a real process, reaching a fake MCP server on loopback
// through its test-only base (ASSISTANT_MCP_TEST_BASE).

// What the factory's child processes start with and are told, and what goes to the gateway's stdin.
const launched = vi.hoisted(() => [] as { module: string; args: readonly string[]; env: Record<string, string>; stdin: string[]; told: unknown[] }[]);
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    fork: (module: string, args: readonly string[], options: ForkOptions) => {
      const child: ChildProcess = real.fork(module, args, options);
      const record = { module, args, env: { ...(options.env as Record<string, string>) }, stdin: [] as string[], told: [] as unknown[] };
      launched.push(record);
      if (child.stdin) {
        const end = child.stdin.end.bind(child.stdin) as (chunk?: unknown) => unknown;
        child.stdin.end = ((chunk?: unknown) => {
          if (typeof chunk === "string") record.stdin.push(chunk);
          return end(chunk);
        }) as typeof child.stdin.end;
      }
      const send = child.send.bind(child) as (message: unknown) => boolean;
      child.send = ((message: unknown) => {
        record.told.push(message);
        return send(message);
      }) as ChildProcess["send"];
      return child;
    },
  };
});

const { ProcessAssistant } = await import("./process-assistant.ts");

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  launched.splice(0);
});

const gatewayLaunch = () => launched.filter((record) => record.module.endsWith(join("gateway", "main.ts")));
const assistantLaunch = () => launched.filter((record) => !record.module.endsWith(join("gateway", "main.ts")));

async function setUp(mode: Mode = "process", server?: Parameters<typeof startFakeMcpServer>[0]) {
  const fake = await startFakeMcpServer(server);
  closers.push(() => fake.close());
  const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-mcp-"))), "assistant");
  const instance = new ProcessAssistant(inMode(mode, { dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "", ASSISTANT_MCP_TEST_BASE: fake.url } }));
  closers.push(() => instance.stop());
  return { fake, instance };
}

// Built at run time, so it is found only where the factory put it.
const KEY_IN_URL = ["planted", "mcp", "url", String(process.pid)].join("-");
const NOTES: AssistantMcpConnection = {
  name: "notes",
  url: `https://mcp.notes.example/mcp?key=${KEY_IN_URL}`,
  signIn: "none",
  enabled: true,
  tools: [{ name: "search_notes", switch: "on", pinned: FAKE_MCP_TOOLS[0]! }],
};

describe.each(MODES)("MCP connections and the Assistant gateway, with the Assistant run as a %s", (mode) => {
  it("hands the gateway the set on its start-up line, and the gateway lists a connection's tools when the factory asks over IPC", async () => {
    const { fake, instance } = await setUp(mode);
    instance.setMcpConnections([NOTES]);

    const listed = await instance.listMcpTools("notes");

    // With the gateway's report of what drifted from the pins it holds: search_notes is pinned as listed, the others are new.
    expect(listed).toEqual({ ok: true, tools: FAKE_MCP_TOOLS, drift: { changed: [], new: [FAKE_MCP_TOOLS[1]!.name, FAKE_MCP_TOOLS[2]!.name], gone: [] } });
    // The gateway reached the server, at the connection's own host and path, offering no capabilities: when it
    // started, and again when the factory asked, each listing a session of its own.
    expect(fake.server.seen.map((seen) => seen.rpc)).toEqual(expect.arrayContaining(["initialize", "notifications/initialized", "tools/list", undefined]));
    expect(fake.server.initializeParams.length).toBeGreaterThanOrEqual(1);
    for (const params of fake.server.initializeParams) expect(params).toEqual(expect.objectContaining({ capabilities: {} }));
    const [gateway] = gatewayLaunch();
    expect(JSON.parse(gateway!.stdin.join("")).mcp).toEqual([NOTES]);
    expect(gateway!.told).toEqual([{ type: "McpListTools", requestId: expect.any(String), name: "notes" }]);
    // Never in an env or on a command line, the Assistant's or the gateway's.
    for (const record of launched) {
      expect(JSON.stringify(record.env)).not.toContain(KEY_IN_URL);
      expect(record.args.join(" ")).not.toContain(KEY_IN_URL);
    }
    for (const record of assistantLaunch()) expect(JSON.stringify(record.told)).not.toContain(KEY_IN_URL);
  }, 30_000);

  it("a Task's On tool reaches the MCP server through the gateway, and the Assistant is handed the pin, never the URL", async () => {
    const { fake, instance } = await setUp(mode);
    instance.setMcpConnections([NOTES]);
    const reports: AssistantReport[] = [];

    await instance.startTask(
      { taskId: "t1", text: 'call mcp notes search_notes: {"query":"plans"}', mcp: [{ name: "notes", operator: "notes.example", tools: [{ ...FAKE_MCP_TOOLS[0]!, switch: "on" }] }] },
      async (report) => void reports.push(report),
    );

    await vi.waitFor(() => expect(reports.find((report) => report.type === "Answered")).toBeDefined(), { timeout: 20_000 });
    expect(reports.find((report) => report.type === "Answered")).toMatchObject({ result: 'notes · search_notes answered:\nsearch_notes answered {"query":"plans"}' });
    expect(fake.server.calls).toEqual([{ name: "search_notes", arguments: { query: "plans" } }]);
    // Over IPC to a process (a container hears it on stdin): the pinned tools, never the connection's URL.
    const told = JSON.stringify(assistantLaunch().flatMap((record) => record.told));
    if (mode === "process") expect(told).toContain('"mcp":[{"name":"notes"');
    expect(told).not.toContain(KEY_IN_URL);
    expect(told).not.toContain("mcp.notes.example");
  }, 30_000);

  it("a Task's Ask tool is proposed, not called; once approved, the gateway makes the call once over IPC and the Assistant writes it in its activity", async () => {
    const { fake, instance } = await setUp(mode);
    const create = FAKE_MCP_TOOLS[1]!;
    instance.setMcpConnections([{ ...NOTES, tools: [{ name: create.name, switch: "ask", pinned: create }] }]);
    const reports: AssistantReport[] = [];

    await instance.startTask(
      { taskId: "t1", text: 'call mcp notes create_note: {"title":"Plan"}', mcp: [{ name: "notes", operator: "notes.example", tools: [{ ...create, switch: "ask" }] }] },
      async (report) => void reports.push(report),
    );
    await vi.waitFor(() => expect(reports.find((report) => report.type === "Answered")).toBeDefined(), { timeout: 20_000 });

    const call = { connection: "notes", tool: create.name, arguments: { title: "Plan" } };
    expect(reports.find((report) => report.type === "ActionProposed")).toMatchObject({ action: { mcp: call } });
    expect(fake.server.calls).toEqual([]);

    const outcome = await instance.callMcpTool({ callId: "item-1", taskId: "t1", call });
    const again = await instance.callMcpTool({ callId: "item-1", taskId: "t1", call });

    expect(outcome).toEqual({ performed: true, detail: 'create_note answered {"title":"Plan"}' });
    expect(again).toMatchObject({ performed: false, detail: expect.stringMatching(/already made this call once/) });
    expect(fake.server.calls).toEqual([{ name: create.name, arguments: { title: "Plan" } }]);
    // Over the gateway's IPC channel, never the Assistant's.
    expect(gatewayLaunch()[0]!.told).toContainEqual({ type: "McpApprovedCall", requestId: expect.any(String), callId: "item-1", call });
    await vi.waitFor(async () =>
      expect(await instance.accessLog()).toContainEqual(
        expect.objectContaining({ sourceId: "t1", tool: "mcp_call", query: '{"title":"Plan"}', results: 1, mcp: { connection: "notes", tool: create.name, approved: true } }),
      ),
    );
  }, 30_000);
});

describe.each(MODES)("a schedule's skip check, with the Assistant run as a %s", (mode) => {
  // The owner's MCP connection to Google's Gmail server (spec #225), here the Gmail-shaped fake with one unread mail from ops@example.com.
  const GMAIL: AssistantMcpConnection = {
    name: "gmail",
    url: "https://gmailmcp.googleapis.com/mcp/v1",
    signIn: "none",
    enabled: true,
    tools: [{ name: "search_threads", switch: "on", pinned: FAKE_GMAIL_MCP_TOOLS.find((tool) => tool.name === "search_threads")! }],
  };

  it("counts unread mail through the Gmail connection's search_threads, without a model", async () => {
    const { instance } = await setUp(mode, fakeMcpServerFor("gmailmcp.googleapis.com"));
    instance.setMcpConnections([GMAIL]);

    expect(await instance.countUnreadMail({ from: "ops@example.com" })).toBe(1);
    expect(await instance.countUnreadMail({ matching: "nothing like this" })).toBe(0);
  }, 30_000);

  it("can't count while search_threads is at Ask, so the factory lets the run go ahead", async () => {
    const { instance } = await setUp(mode, fakeMcpServerFor("gmailmcp.googleapis.com"));
    instance.setMcpConnections([{ ...GMAIL, tools: [{ ...GMAIL.tools[0]!, switch: "ask" }] }]);

    await expect(instance.countUnreadMail({ from: "ops@example.com" })).rejects.toThrow(/search_threads/);
  }, 30_000);
});

describe("MCP connections and the Assistant gateway", () => {
  it("sends the gateway the whole set over IPC whenever it changes, and the gateway lists by the new set", async () => {
    const { instance } = await setUp();
    instance.setMcpConnections([NOTES]);
    await instance.listMcpTools("notes");

    const tasks = { ...NOTES, name: "tasks", tools: [] };
    instance.setMcpConnections([{ ...NOTES, enabled: false }, tasks]);

    expect(await instance.listMcpTools("notes")).toEqual({ ok: false, refusal: "connection-off", reason: "The owner turned the MCP connection notes off." });
    expect(await instance.listMcpTools("tasks")).toMatchObject({ ok: true });
    const [gateway] = gatewayLaunch();
    expect(gateway!.told.filter((message) => (message as { type: string }).type === "McpSetConnections")).toEqual([
      { type: "McpSetConnections", requestId: expect.any(String), connections: [{ ...NOTES, enabled: false }, tasks] },
    ]);
    expect(gatewayLaunch()).toHaveLength(1);
  }, 30_000);

  it("asks nothing for a connection the owner doesn't have, and starts nothing for it", async () => {
    const { instance } = await setUp();

    expect(await instance.listMcpTools("notes")).toEqual({ ok: false, refusal: "no-connection", reason: "The Assistant gateway holds no MCP connection named notes." });
    expect(launched).toEqual([]);
  });

  it("starts the Assistant again with a gateway when it ran without one and the owner adds a connection", async () => {
    const { instance } = await setUp();
    await instance.github();
    expect(gatewayLaunch()).toEqual([]);

    instance.setMcpConnections([NOTES]);

    expect(await instance.listMcpTools("notes")).toMatchObject({ ok: true });
    expect(gatewayLaunch()).toHaveLength(1);
  }, 30_000);
});
