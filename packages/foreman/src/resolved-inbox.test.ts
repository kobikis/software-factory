import { describe, expect, it } from "vitest";
import { createForeman } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const TWO_DOLLARS = { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 2 };

/** A Foreman with `count` Orders, each held at its cap so its OrderCap item waits in the Inbox. */
async function foremanWithCapItems(count: number) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  for (let index = 0; index < count; index += 1) {
    const started = await foreman.execute({ type: "StartOrder", request: `Order ${index + 1}`, targetRepo: `kobikis/example-${index}` });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.reportCost(ports.agentRunner.runs.at(-1)!.runId, TWO_DOLLARS);
    await foreman.execute({ type: "SetOrderCap", orderId: started.orderId, capUsd: 1, from: "ui" });
  }
  return { foreman, ports };
}

describe("recently resolved Inbox items", () => {
  it("starts empty", () => {
    const foreman = createForeman(createFakePorts());

    expect(foreman.resolvedInbox()).toEqual([]);
  });

  it("keeps each resolved item with its resolution, newest first, after it leaves the Inbox", async () => {
    const { foreman } = await foremanWithCapItems(2);
    const [first, second] = foreman.inbox();

    await foreman.execute({ type: "ResolveInboxItem", itemId: first!.id, decision: "reject", from: "slack" });
    await foreman.execute({ type: "ResolveInboxItem", itemId: second!.id, decision: "approve", from: "ui" });

    expect(foreman.inbox()).toEqual([]);
    expect(foreman.resolvedInbox()).toEqual([
      { ...second, resolution: { outcome: "Approved", from: "ui", at: "2026-12-04T10:00:00.000Z" } },
      { ...first, resolution: { outcome: "Rejected", from: "slack", at: "2026-12-04T10:00:00.000Z" } },
    ]);
  });

  it("keeps only the latest 20", async () => {
    const { foreman } = await foremanWithCapItems(21);
    const items = foreman.inbox();

    for (const item of items) await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "ui" });

    expect(foreman.resolvedInbox().map((item) => item.id)).toEqual(items.slice(1).map((item) => item.id).reverse());
  });
});
