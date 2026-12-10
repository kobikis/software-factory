import type { AssistantMcpConnection } from "@software-factory/foreman";
import type { ChildProcess, ForkOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_MCP_TOOLS, FakeMcpServer, startFakeMcpServer } from "../fake-mcp.ts";
import { FakeAssistantContainers } from "./fake-containers.ts";
import { inMode, MODES, type Mode } from "./test-modes.ts";

// A header-token MCP connection's token on the factory's side (ADR-0017):
// it reaches the Assistant gateway only on its stdin start-up line and over
// its IPC channel, and never the Assistant (its env, argv, container spec,
// protocol messages or memory folder) or the gateway's env, argv or log.
// The gateway is a real process here, reaching a fake MCP server that takes
// only that token, on loopback (ASSISTANT_MCP_TEST_BASE).

const launched = vi.hoisted(() => [] as { module: string; args: readonly string[]; env: Record<string, string>; stdin: string[]; told: unknown[]; output: string[] }[]);
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    fork: (module: string, args: readonly string[], options: ForkOptions) => {
      const stdio = options.stdio as ("pipe" | "ignore" | "inherit")[];
      const child: ChildProcess = real.fork(module, args, { ...options, stdio: [stdio[0], "pipe", "pipe", "ipc"] });
      const record = { module, args, env: { ...(options.env as Record<string, string>) }, stdin: [] as string[], told: [] as unknown[], output: [] as string[] };
      launched.push(record);
      child.stdout!.on("data", (chunk: Buffer) => record.output.push(chunk.toString("utf8")));
      child.stderr!.on("data", (chunk: Buffer) => record.output.push(chunk.toString("utf8")));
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

/** A token made at run time, so it is found only where the factory put it. */
function planted(): string {
  return ["mcp-token-", "PLANTED", randomUUID().replaceAll("-", "")].join("");
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path, "utf8"));
}

async function setUp(mode: Mode, token: string) {
  const server = new FakeMcpServer();
  server.requireHeader = { name: "x-api-key", value: token };
  const fake = await startFakeMcpServer(server);
  closers.push(() => fake.close());
  const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-mcp-token-"))), "assistant");
  const options = inMode(mode, { dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "", ASSISTANT_MCP_TEST_BASE: fake.url } });
  const instance = new ProcessAssistant(options);
  closers.push(() => instance.stop());
  return { fake, instance, dataDir, containers: options.containers as FakeAssistantContainers | undefined };
}

function notes(token: string): AssistantMcpConnection {
  return {
    name: "notes",
    url: "https://mcp.notes.example/mcp",
    signIn: "header-token",
    enabled: true,
    tools: [{ name: "search_notes", switch: "on", pinned: FAKE_MCP_TOOLS[0]! }],
    credential: { kind: "header-token", header: "X-Api-Key", token },
  };
}

describe.each(MODES)("a header token reaches only the Assistant gateway, with the Assistant run as a %s", (mode) => {
  it("goes on the gateway's start-up line and over IPC, and the gateway signs in with it; nothing else holds it", async () => {
    const first = planted();
    const { fake, instance, dataDir, containers } = await setUp(mode, first);
    instance.setMcpConnections([notes(first)]);

    expect(await instance.listMcpTools("notes")).toMatchObject({ ok: true, tools: FAKE_MCP_TOOLS });
    expect(fake.server.seen.every((request) => request.authorized)).toBe(true);
    expect(JSON.parse(gatewayLaunch()[0]!.stdin.join("")).mcp).toEqual([notes(first)]);

    // The owner replaces the token: the gateway gets it over IPC.
    const second = planted();
    fake.server.requireHeader = { name: "x-api-key", value: second };
    instance.setMcpConnections([notes(second)]);
    expect(await instance.listMcpTools("notes")).toMatchObject({ ok: true, tools: FAKE_MCP_TOOLS });
    expect(gatewayLaunch()[0]!.told).toContainEqual({ type: "McpSetConnections", requestId: expect.any(String), connections: [notes(second)] });

    await instance.connectors();
    for (const token of [first, second]) {
      for (const record of launched) {
        expect(JSON.stringify(record.env)).not.toContain(token);
        expect(record.args.join(" ")).not.toContain(token);
        expect(record.output.join("")).not.toContain(token);
      }
      for (const record of assistantLaunch()) {
        expect(record.stdin.join("")).not.toContain(token);
        expect(JSON.stringify(record.told)).not.toContain(token);
      }
      // What `docker inspect` would show, and the container's first line on stdin.
      if (containers !== undefined) expect(JSON.stringify([containers.specs, containers.runArgs, containers.firstLines])).not.toContain(token);
      for (const text of filesUnder(dataDir)) expect(text).not.toContain(token);
    }
    expect(gatewayLaunch()).toHaveLength(1);
  }, 30_000);
});
