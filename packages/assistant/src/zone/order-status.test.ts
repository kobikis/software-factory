import { describe, expect, it } from "vitest";
import { parseToAssistant, type FromAssistant } from "../protocol.ts";
import { InMemoryAccessLog } from "./access-log.ts";
import { createAssistant } from "./assistant.ts";
import { InMemoryAssistantMemory } from "./memory.ts";
import type { AssistantRuntime } from "./runtime.ts";
import { assistantTools } from "./tools.ts";

const NOW = new Date("2026-12-12T09:00:00.000Z");
const STATUS = 'Order 0f3a6976 "Adopt pipecat 1.18" on kobikis/turncall: Building.';

/** A runtime whose model calls `order_status` with `args` and answers with what came back. */
function callingOrderStatus(args: Record<string, unknown>): AssistantRuntime {
  return {
    async research(_text, _reportCost, lookups) {
      const tool = assistantTools(lookups).find((candidate) => candidate.name === "order_status");
      if (tool === undefined) return "No order_status tool.";
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      const result = await tool.handler(args as never, undefined);
      return (result.content[0] as { text: string }).text;
    },
  };
}

/** The Assistant's zone with the factory on the other end of its channel: it answers each order_status ask with `answer`. */
function zoneWith(runtime: AssistantRuntime, answer: (orderId: string | undefined) => string | undefined) {
  const sent: FromAssistant[] = [];
  const accessLog = new InMemoryAccessLog();
  const zone = createAssistant({
    runtime,
    memory: new InMemoryAssistantMemory(),
    accessLog,
    now: () => NOW,
    send: (message) => {
      sent.push(message);
      if (message.type === "OrderStatusAsked") {
        const text = answer(message.orderId);
        if (text !== undefined) queueMicrotask(() => void zone.handle({ type: "OrderStatusAnswered", requestId: message.requestId, text }));
      }
    },
  });
  return { zone, sent, accessLog };
}

describe("the Assistant's order_status tool", () => {
  it("asks the factory for the latest open Order's status and answers with the text it gets back", async () => {
    const asked: (string | undefined)[] = [];
    const { zone, sent } = zoneWith(callingOrderStatus({}), (orderId) => {
      asked.push(orderId);
      return STATUS;
    });

    await zone.handle({ type: "StartTask", taskId: "t1", text: "How is my Order doing?" });

    expect(asked).toEqual([undefined]);
    expect(sent.find((message) => message.type === "OrderStatusAsked")).toEqual({ type: "OrderStatusAsked", taskId: "t1", requestId: expect.any(String) });
    expect(sent.at(-1)).toEqual({ type: "Answered", taskId: "t1", result: STATUS, read: { private: true } });
  });

  it("names the Order it asks about, and the access log records the lookup", async () => {
    const { zone, accessLog } = zoneWith(callingOrderStatus({ order_id: "0f3a6976" }), () => STATUS);

    await zone.handle({ type: "StartTask", taskId: "t1", text: "Status of 0f3a6976?" });

    expect(await accessLog.entries()).toEqual([
      { at: NOW.toISOString(), source: "task", sourceId: "t1", tool: "order_status", query: "0f3a6976", results: 1 },
    ]);
  });

  it("tells the model when the factory doesn't answer in time, rather than ending the Task", async () => {
    const runtime = callingOrderStatus({});
    const sent: FromAssistant[] = [];
    const zone = createAssistant({ runtime, memory: new InMemoryAssistantMemory(), now: () => NOW, send: (message) => void sent.push(message), orderStatusTimeoutMs: 10 });

    await zone.handle({ type: "StartTask", taskId: "t1", text: "Status?" });

    expect(sent.at(-1)).toEqual({ type: "Answered", taskId: "t1", result: "The factory didn't answer with the Order's status in time.", read: { private: true } });
  });

  it("can't change anything: the ask carries an Order id only, and an answer carries text only", () => {
    // What crosses back is checked: only the request's id and the text, whatever else a message holds.
    expect(parseToAssistant({ type: "OrderStatusAnswered", requestId: "r1", text: STATUS, decision: "approve", itemId: "i1" })).toEqual({
      type: "OrderStatusAnswered",
      requestId: "r1",
      text: STATUS,
    });
    expect(parseToAssistant({ type: "OrderStatusAnswered", requestId: "r1" })).toBeUndefined();
    expect(parseToAssistant({ type: "OrderStatusAnswered", requestId: "", text: "x" })).toBeUndefined();
    // The tool takes an Order id and nothing that could decide or change anything.
    const tool = assistantTools({ recall: async () => [], orderStatus: async () => STATUS }).find((candidate) => candidate.name === "order_status")!;
    const schema = tool.inputSchema as unknown as { shape?: object };
    expect(Object.keys(schema.shape ?? schema)).toEqual(["order_id"]);
  });
});
