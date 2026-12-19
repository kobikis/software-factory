import { createForeman, type Cost, type InboxItem } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

// An Inbox item that stops an Order on the owner, still open a minute later,
// reaches them as one notice in their DM with the bot (spec #183; Slack
// only since the factory dropped Telegram, spec #275).

const UI_URL = "https://factory.tail1234.ts.net/";
const TARGET_REPO = "kobikis/example-app";
const OWNER_DM = "DOWNER";
const SECOND = 1_000;

function cost(estimatedUsd: number): Cost {
  return { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd };
}

/** A factory with Slack on its fake; its Order is building one Ticket, whose first Implementer Run (`run-4`) is working. */
async function building({ ownerSet = true, knowsUiUrl = true } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-12T09:00:00Z") });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: ownerSet ? "UOWNER" : undefined, ...(knowsUiUrl && { uiUrl: UI_URL }) });
  const started = await foreman.execute({ type: "StartOrder", request: "Adopt pipecat 1.18", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Pipecat 1.18\n\nMove to pipecat 1.18.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const tickets = [{ key: "T1", title: "Pin pipecat", body: "1. Pin pipecat 1.18.", roles: ["backend"], blockedBy: [] }];
  await ports.agentRunner.finish("run-3", ["```json", JSON.stringify(tickets), "```"].join("\n"));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const items = <K extends InboxItem["kind"]>(kind: K) =>
    foreman.inbox().filter((item): item is Extract<InboxItem, { kind: K }> => item.kind === kind);
  /** What the bot said in `channel` that isn't an Inbox item (those have buttons), once its messages settle. */
  async function notices(channel = OWNER_DM): Promise<string[]> {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return slack
      .messages()
      .filter((message) => message.channel === channel && message.threadTs === undefined && !message.text.startsWith("*Inbox:*") && !message.text.startsWith("Order started"))
      .map((message) => message.text);
  }
  return { ports, foreman, slack, order, orderId, items, notices };
}

describe("an Inbox item that stops an Order sends the owner one Slack notice", () => {
  it("sends a Question's title, why it blocks and its link to the owner's DM, a minute after it opens", async () => {
    const { ports, items, notices, order } = await building();

    await ports.agentRunner.ask(order().tickets[0]!.runId!, [{ question: "Pin 1.18.0 or 1.18.x?" }]);
    const question = items("Question")[0]!;
    await ports.clock.advance(59 * SECOND);
    expect(await notices()).toEqual([]);

    await ports.clock.advance(1 * SECOND);
    await vi.waitFor(async () =>
      expect(await notices()).toEqual([
        `*${question.title}*\nOrder paused until you answer.\n<https://factory.tail1234.ts.net/inbox?item=${encodeURIComponent(question.id)}|Open it in the Inbox>`,
      ]),
    );
    await ports.clock.advance(3_600 * SECOND);
    expect(await notices()).toHaveLength(1);
  });

  it("sends an OrderCap's once", async () => {
    const { ports, foreman, items, notices, orderId } = await building();
    await ports.agentRunner.reportCost("run-4", cost(3));
    await foreman.execute({ type: "SetOrderCap", orderId, capUsd: 1, from: "ui" });
    const cap = items("OrderCap")[0]!;

    await ports.clock.advance(60 * SECOND);
    await ports.clock.advance(3_600 * SECOND);

    await vi.waitFor(async () => expect(await notices()).toEqual([`*${cap.title}*\nOrder held at its $1.00 cap.\n<https://factory.tail1234.ts.net/inbox?item=${cap.id}|Open it in the Inbox>`]));
  });

  it("sends nothing for an item resolved within the minute", async () => {
    const { ports, foreman, items, notices, order } = await building();
    await ports.agentRunner.ask(order().tickets[0]!.runId!, [{ question: "Pin 1.18.0 or 1.18.x?" }]);
    await ports.clock.advance(45 * SECOND);

    await foreman.execute({ type: "AnswerQuestion", itemId: items("Question")[0]!.id, text: "1.18.x", from: "ui" });
    await ports.clock.advance(10 * 60 * SECOND);

    expect(await notices()).toEqual([]);
  });

  it("goes to the factory channel while no owner is set, and gives the item's path when the UI's address isn't known", async () => {
    const { ports, items, notices, order } = await building({ ownerSet: false, knowsUiUrl: false });
    await ports.agentRunner.ask(order().tickets[0]!.runId!, [{ question: "Pin 1.18.0 or 1.18.x?" }]);
    const question = items("Question")[0]!;

    await ports.clock.advance(60 * SECOND);

    await vi.waitFor(async () =>
      expect(await notices("CFACTORY")).toEqual([`*${question.title}*\nOrder paused until you answer.\n\`/inbox?item=${encodeURIComponent(question.id)}\``]),
    );
  });
});
