import type { AssistantMcpConnection } from "@software-factory/foreman";
import type { ChildProcess, ForkOptions } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_MCP_TOOLS, startFakeMcpServer } from "../fake-mcp.ts";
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

async function setUp(mode: Mode = "process") {
  const fake = await startFakeMcpServer();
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

    expect(listed).toEqual({ ok: true, tools: FAKE_MCP_TOOLS });
    // The gateway reached the server, at the connection's own host and path, offering no capabilities.
    expect(fake.server.seen.map((seen) => seen.rpc)).toEqual(["initialize", "notifications/initialized", "tools/list", undefined]);
    expect(fake.server.initializeParams).toEqual([expect.objectContaining({ capabilities: {} })]);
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
    await instance.connectors();
    expect(gatewayLaunch()).toEqual([]);

    instance.setMcpConnections([NOTES]);

    expect(await instance.listMcpTools("notes")).toMatchObject({ ok: true });
    expect(gatewayLaunch()).toHaveLength(1);
  }, 30_000);
});
