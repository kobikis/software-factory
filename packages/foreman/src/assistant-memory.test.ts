import { describe, expect, it } from "vitest";
import { createFakePorts } from "./fakes/index.ts";
import { createForeman, type AssistantMemoryEntry, type ForemanEvent } from "./index.ts";

const PLANTED = "planted-memory-content-7Qz";

function entry(id: string, at: string, content: string): AssistantMemoryEntry {
  return { id: `task:${id}`, kind: "task", taskId: id, at, request: `Request ${id}`, content, external: false };
}

async function factory() {
  const ports = createFakePorts();
  ports.assistant.memory.push(
    entry("t1", "2026-12-01T09:00:00.000Z", `TOML parsers ${PLANTED}`),
    entry("t2", "2026-12-02T09:00:00.000Z", "Pizza places"),
    { id: "digest:h1", kind: "digest", at: "2026-12-03T06:00:00.000Z", content: `Your day ${PLANTED}`, external: true },
  );
  const foreman = createForeman(ports);
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

describe("reviewing the Assistant's memory", () => {
  it("reads the page the owner is viewing from the Assistant, newest first, with search", async () => {
    const { foreman, ports } = await factory();

    expect(await foreman.assistantMemory({ limit: 2 })).toEqual({
      entries: [ports.assistant.memory[2], ports.assistant.memory[1]],
      total: 3,
      paused: false,
    });
    expect(await foreman.assistantMemory({ search: "toml", limit: 20 })).toMatchObject({ total: 1, entries: [{ id: "task:t1" }] });
    expect(ports.assistant.memoryQueries).toEqual([{ limit: 2 }, { search: "toml", limit: 20 }]);
  });

  it("never asks for more than a page", async () => {
    const { foreman, ports } = await factory();

    await foreman.assistantMemory({ limit: 10_000 });
    await foreman.assistantMemory({});

    expect(ports.assistant.memoryQueries).toEqual([{ limit: 100 }, { limit: 20 }]);
  });

  it("forgets one entry, and records that it did without what it held", async () => {
    const { foreman, events } = await factory();

    expect(await foreman.execute({ type: "ForgetAssistantMemory", entryId: "task:t1", from: "ui" })).toEqual({ ok: true, forgotten: 1, paused: false });

    expect(await foreman.assistantMemory({ limit: 20 })).toMatchObject({ total: 2 });
    expect(events).toEqual([{ type: "AssistantMemoryChanged", at: expect.any(String), change: "Forgot", entryId: "task:t1", forgotten: 1, from: "ui" }]);
  });

  it("refuses to forget what the Assistant doesn't remember", async () => {
    const { foreman, events } = await factory();

    expect(await foreman.execute({ type: "ForgetAssistantMemory", entryId: "task:nope", from: "ui" })).toEqual({
      ok: false,
      error: "The Assistant doesn't remember that (it may be forgotten already).",
    });
    expect(await foreman.execute({ type: "ForgetAssistantMemory", entryId: "", from: "ui" })).toMatchObject({ ok: false });
    expect(events).toEqual([]);
  });

  it("forgets everything", async () => {
    const { foreman, events } = await factory();

    expect(await foreman.execute({ type: "ForgetAllAssistantMemory", from: "slack" })).toEqual({ ok: true, forgotten: 3, paused: false });

    expect(await foreman.assistantMemory({ limit: 20 })).toEqual({ entries: [], total: 0, paused: false });
    expect(events).toEqual([{ type: "AssistantMemoryChanged", at: expect.any(String), change: "ForgotEverything", forgotten: 3, from: "slack" }]);
  });

  it("pauses and resumes new memories", async () => {
    const { foreman, events } = await factory();

    expect(await foreman.execute({ type: "PauseAssistantMemory", paused: true, from: "ui" })).toEqual({ ok: true, forgotten: 0, paused: true });
    expect(await foreman.assistantMemory({ limit: 1 })).toMatchObject({ paused: true });
    await foreman.execute({ type: "PauseAssistantMemory", paused: false, from: "ui" });

    expect(events.map((event) => event.type === "AssistantMemoryChanged" && event.change)).toEqual(["Paused", "Resumed"]);
    expect(await foreman.execute({ type: "PauseAssistantMemory", paused: "yes", from: "ui" } as never)).toMatchObject({ ok: false });
  });

  it("says why when the Assistant can't be reached", async () => {
    const { foreman, ports } = await factory();
    ports.assistant.memoryFailure = "The Assistant's process stopped.";

    expect(await foreman.execute({ type: "ForgetAllAssistantMemory", from: "ui" })).toEqual({ ok: false, error: "The Assistant's process stopped." });
    await expect(foreman.assistantMemory({ limit: 5 })).rejects.toThrow("The Assistant's process stopped.");
  });

  it("keeps nothing of the memory: no event or checkpoint holds what it remembers", async () => {
    const { foreman, ports, events } = await factory();

    await foreman.assistantMemory({ search: "toml", limit: 20 });
    await foreman.execute({ type: "ForgetAssistantMemory", entryId: "task:t1", from: "ui" });
    await foreman.execute({ type: "PauseAssistantMemory", paused: true, from: "ui" });
    await foreman.execute({ type: "ForgetAllAssistantMemory", from: "ui" });
    await foreman.execute({ type: "StartAssistantTask", text: "anything", from: "ui" });

    expect(JSON.stringify(events)).not.toContain(PLANTED);
    expect(JSON.stringify(await ports.eventLog.read())).not.toContain(PLANTED);
    expect(JSON.stringify(await ports.stateStore.load())).not.toContain(PLANTED);
  });
});
