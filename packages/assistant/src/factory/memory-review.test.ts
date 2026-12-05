import { createForeman, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import type { ChildProcess, ForkOptions } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// What the Assistant's process prints, and every message it sends and is sent: piped here and nowhere else.
const launched = vi.hoisted(() => [] as { output: string[]; heard: unknown[]; told: unknown[] }[]);
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    fork: (module: string, args: readonly string[], options: ForkOptions) => {
      const stdio = options.stdio as ("pipe" | "ignore" | "inherit")[];
      const child: ChildProcess = real.fork(module, args, { ...options, stdio: [stdio[0], "pipe", "pipe", "ipc"] });
      const record = { output: [] as string[], heard: [] as unknown[], told: [] as unknown[] };
      launched.push(record);
      child.stdout!.on("data", (chunk: Buffer) => record.output.push(chunk.toString("utf8")));
      child.stderr!.on("data", (chunk: Buffer) => record.output.push(chunk.toString("utf8")));
      child.on("message", (message) => record.heard.push(message));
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

/** What the Assistant remembers from before: nothing the factory was ever told. */
const PLANTED = "planted-memory-7Kq2-the-owners-bank-pin";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  launched.splice(0);
  vi.restoreAllMocks();
});

/** The factory with the real Assistant process, whose memory already holds the planted content. */
async function factoryWithMemory() {
  const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-memory-review-"))), "assistant");
  mkdirSync(join(dataDir, "memory"), { recursive: true });
  const remembered = [
    { taskId: "old-1", text: "What's my bank's PIN reset process?", at: "2026-11-01T10:00:00.000Z", result: `Your note says ${PLANTED}.`, external: true },
    { taskId: "old-2", text: "TOML parsers for Node", at: "2026-11-02T10:00:00.000Z", result: "Use smol-toml." },
  ];
  writeFileSync(join(dataDir, "memory", "tasks.jsonl"), remembered.map((task) => `${JSON.stringify(task)}\n`).join(""));
  writeFileSync(
    join(dataDir, "memory", "heartbeats.jsonl"),
    `${JSON.stringify({ heartbeatId: "h-old", at: "2026-11-03T06:00:00.000Z", digest: `Good morning. ${PLANTED}`, alerted: [] })}\n`,
  );
  const assistant = new ProcessAssistant({ dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "" } });
  closers.push(() => assistant.stop());
  const ports = createFakePorts();
  const foreman = createForeman({ ...ports, assistant }, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const printed: string[] = [];
  for (const method of ["log", "error", "warn", "info", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void printed.push(args.map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack}` : JSON.stringify(arg))).join(" ")));
  }
  return { foreman, ports, events, printed };
}

describe("reviewing the Assistant's memory through the factory", () => {
  it("lists, searches, forgets and pauses the real Assistant's memory", async () => {
    const { foreman } = await factoryWithMemory();

    expect(await foreman.assistantMemory({ limit: 2 })).toEqual({
      total: 3,
      paused: false,
      entries: [
        { id: "digest:h-old", kind: "digest", at: "2026-11-03T06:00:00.000Z", content: `Good morning. ${PLANTED}`, external: true },
        { id: "task:old-2", kind: "task", taskId: "old-2", at: "2026-11-02T10:00:00.000Z", request: "TOML parsers for Node", content: "Use smol-toml.", external: false },
      ],
    });
    expect(await foreman.assistantMemory({ search: "reset process", limit: 20 })).toMatchObject({ total: 1, entries: [{ id: "task:old-1", external: true }] });

    expect(await foreman.execute({ type: "ForgetAssistantMemory", entryId: "task:old-1", from: "ui" })).toEqual({ ok: true, forgotten: 1, paused: false });
    expect(await foreman.execute({ type: "PauseAssistantMemory", paused: true, from: "ui" })).toEqual({ ok: true, forgotten: 0, paused: true });
    expect(await foreman.assistantMemory({ limit: 20 })).toMatchObject({ total: 2, paused: true });
    expect(await foreman.execute({ type: "ForgetAllAssistantMemory", from: "ui" })).toEqual({ ok: true, forgotten: 2, paused: true });
    expect(await foreman.assistantMemory({ limit: 20 })).toEqual({ entries: [], total: 0, paused: true });
  });

  it("stores nothing from memory in the factory's events, log or checkpoint, and prints none of it", async () => {
    const { foreman, ports, events, printed } = await factoryWithMemory();

    // Everything the owner can do with memory, a Task while it is paused, and a factory restart.
    await foreman.assistantMemory({ limit: 20 });
    await foreman.assistantMemory({ search: "bank", limit: 20 });
    await foreman.execute({ type: "ForgetAssistantMemory", entryId: "task:old-1", from: "ui" });
    await foreman.execute({ type: "PauseAssistantMemory", paused: true, from: "slack" });
    await foreman.execute({ type: "PauseAssistantMemory", paused: false, from: "ui" });
    await foreman.execute({ type: "StartAssistantTask", text: "TOML linters", from: "ui" });
    await vi.waitFor(() => expect(foreman.assistantTasks().at(-1)?.status).toBe("Done"), { timeout: 15_000 });
    await foreman.assistantMemory({ limit: 20 });
    await foreman.execute({ type: "ForgetAllAssistantMemory", from: "ui" });
    const restarted = createForeman(ports, { reconcileEveryMs: 0 });
    await restarted.ready();

    expect(events.map((event) => event.type)).toContain("AssistantMemoryChanged");
    const stored = [JSON.stringify(events), JSON.stringify(await ports.eventLog.read()), JSON.stringify(await ports.stateStore.load()), printed.join("\n")];
    for (const place of stored) expect(place).not.toContain(PLANTED);
    // The Assistant's own output and what the factory told it hold none of it either.
    expect(launched.flatMap((child) => child.output).join("")).not.toContain(PLANTED);
    expect(JSON.stringify(launched.map((child) => child.told))).not.toContain(PLANTED);
    // It crossed only in answer to the owner's asks: the pages they viewed.
    const pages = launched.flatMap((child) => child.heard).filter((message) => JSON.stringify(message).includes(PLANTED));
    expect(new Set(pages.map((message) => (message as { type: string }).type))).toEqual(new Set(["MemoryListed"]));
  });
});
