import { createForeman, type AssistantMemoryEntry } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

function entry(n: number, fields: Partial<AssistantMemoryEntry> = {}): AssistantMemoryEntry {
  const day = String(n).padStart(2, "0");
  return { id: `task:t${n}`, kind: "task", taskId: `t${n}`, at: `2026-11-${day}T09:00:00.000Z`, request: `Question ${n}`, content: `Answer ${n}`, external: false, ...fields };
}

async function setup(memory: AssistantMemoryEntry[]) {
  const ports = createFakePorts();
  ports.assistant.memory.push(...memory);
  const foreman = createForeman(ports);
  await foreman.ready();
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  return { slack, ports };
}

let nextTs = 1_700_300_000;
function message(fields: Record<string, unknown>) {
  nextTs += 1;
  const at = `${nextTs}.000100`;
  return { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${at}`, event_time: 1_700_000_000, event: { ts: at, event_ts: at, ...fields } };
}

describe("`assistant memory` in Slack", () => {
  it("lists the last 10 things the Assistant remembers, newest first, marking those from external content", async () => {
    const { slack, ports } = await setup([
      ...Array.from({ length: 11 }, (_, index) => entry(index + 1)),
      entry(12, { request: "Summarise my unread mail", external: true }),
    ]);

    await slack.receive(message({ type: "message", channel_type: "im", user: "UOWNER", text: "assistant memory", channel: "DOWNER" }));

    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    const text = slack.messages()[0]!.text;
    expect(ports.assistant.memoryQueries).toEqual([{ limit: 10 }]);
    expect(text).toContain("Showing the newest 10 of 12 memories.");
    expect(text.indexOf("Summarise my unread mail")).toBeLessThan(text.indexOf("Question 11"));
    expect(text).toContain("Summarise my unread mail_ · from external content");
    expect(text).not.toContain("Question 2\n");
    expect(text).toContain("Forget on the Assistant page's Memory tab");
  });

  it("asked in a channel, answers the owner by DM and says only that in the thread", async () => {
    const { slack } = await setup([entry(1, { request: "Summarise my unread mail", content: "Private mail words" })]);
    const asked = message({ type: "app_mention", user: "UOWNER", text: `<@${slack.botUserId}> assistant memory`, channel: "CWORK" });

    await slack.receive(asked);

    await vi.waitFor(() => expect(slack.messages()).toHaveLength(2));
    const inThread = slack.messages().filter((posted) => posted.channel === "CWORK");
    expect(inThread).toEqual([expect.objectContaining({ threadTs: asked.event.ts, text: "I've sent you that in a DM: what the Assistant read and remembers is for your eyes only." })]);
    expect(slack.messages().filter((posted) => posted.channel === "UOWNER")).toEqual([expect.objectContaining({ text: expect.stringContaining("Private mail words") })]);
    expect(JSON.stringify(inThread)).not.toContain("Private mail words");
  });

  it("answers the owner in a DM too", async () => {
    const { slack } = await setup([entry(1)]);

    await slack.receive(message({ type: "message", channel_type: "im", user: "UOWNER", text: "assistant memory", channel: "DOWNER" }));

    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    expect(slack.messages()[0]).toMatchObject({ channel: "DOWNER", text: expect.stringContaining("Question 1") });
  });

  it("shows nothing of the memory to anyone but the owner", async () => {
    const { slack, ports } = await setup([entry(1)]);

    await slack.receive(message({ type: "app_mention", user: "USTRANGER", text: `<@${slack.botUserId}> assistant memory`, channel: "CFACTORY" }));

    await vi.waitFor(() => expect(slack.messages().length).toBeGreaterThan(0));
    expect(JSON.stringify(slack.messages())).not.toContain("Question 1");
    expect(ports.assistant.memoryQueries).toEqual([]);
  });

  it("says so when the Assistant can't be reached", async () => {
    const { slack, ports } = await setup([entry(1)]);
    ports.assistant.memoryFailure = "The Assistant's process stopped.";

    await slack.receive(message({ type: "message", channel_type: "im", user: "UOWNER", text: "assistant memory", channel: "DOWNER" }));

    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    expect(slack.messages()[0]!.text).toBe("Couldn't read the Assistant's memory: The Assistant's process stopped.");
  });
});
