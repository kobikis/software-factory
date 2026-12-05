import { describe, expect, it } from "vitest";
import { createForeman, INBOX_DECISION_LABELS, INBOX_RESOLUTION, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const COLLEAGUE = { channel: "slack", senderId: "UCOLLEAGUE", senderLabel: "Slack user UCOLLEAGUE" } as const;

async function factory(ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") })) {
  const foreman = createForeman(ports);
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

describe("someone other than the owner tried to use a Surface", () => {
  it("opens an UnknownSender Inbox item naming the channel and the sender, and nothing they said", async () => {
    const { foreman, events } = await factory();

    const reported = await foreman.reportUnknownSender(COLLEAGUE);

    expect(reported).toEqual({ ok: true, opened: true });
    const item = foreman.inbox()[0]!;
    expect(foreman.inbox()).toEqual([
      {
        id: expect.any(String),
        openedAt: "2026-12-04T10:00:00.000Z",
        kind: "UnknownSender",
        channel: "slack",
        senderId: "UCOLLEAGUE",
        senderLabel: "Slack user UCOLLEAGUE",
        title: "Slack user UCOLLEAGUE tried to use the factory from Slack",
      },
    ]);
    expect(events).toEqual([{ type: "InboxItemOpened", at: "2026-12-04T10:00:00.000Z", item }]);
  });

  it("opens at most one item per sender per day, even once the first is resolved", async () => {
    const { ports, foreman } = await factory();
    await foreman.reportUnknownSender(COLLEAGUE);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    ports.clock.set(new Date("2026-12-04T23:59:00Z"));
    const again = await foreman.reportUnknownSender(COLLEAGUE);
    const someoneElse = await foreman.reportUnknownSender({ ...COLLEAGUE, senderId: "UOTHER", senderLabel: "Slack user UOTHER" });

    expect(again).toEqual({ ok: true, opened: false });
    expect(someoneElse).toEqual({ ok: true, opened: true });
    expect(foreman.inbox().map((item) => item.kind === "UnknownSender" && item.senderId)).toEqual(["UOTHER"]);

    ports.clock.set(new Date("2026-12-05T00:01:00Z"));
    expect(await foreman.reportUnknownSender(COLLEAGUE)).toEqual({ ok: true, opened: true });
  });

  it("still opens only one a day after a restart, while the first is open", async () => {
    const first = await factory();
    await first.foreman.reportUnknownSender(COLLEAGUE);

    first.ports.clock.set(new Date("2026-12-04T11:00:00Z"));
    const restarted = await factory(first.ports);

    expect(await restarted.foreman.reportUnknownSender(COLLEAGUE)).toEqual({ ok: true, opened: false });
    expect(restarted.foreman.inbox()).toHaveLength(1);
  });

  it("closes on Got it or Dismiss, and neither lets the sender in", async () => {
    expect(INBOX_DECISION_LABELS.UnknownSender).toEqual({ approve: "Got it", reject: "Dismiss" });
    expect(INBOX_RESOLUTION.UnknownSender).toBe("choose");
    const { foreman } = await factory();
    await foreman.reportUnknownSender(COLLEAGUE);
    await foreman.reportUnknownSender({ ...COLLEAGUE, senderId: "UOTHER", senderLabel: "Slack user UOTHER" });
    const [colleague, other] = foreman.inbox();

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: colleague!.id, decision: "approve", from: "slack" })).toEqual({ ok: true });
    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: other!.id, decision: "reject", from: "ui" })).toEqual({ ok: true });

    expect(foreman.inbox()).toEqual([]);
    expect(foreman.resolvedInbox().map((item) => item.resolution?.outcome)).toEqual(["Rejected", "Approved"]);
  });

  it("refuses a report that isn't a known channel, or a sender id or label that isn't plain and short", async () => {
    const { foreman } = await factory();

    for (const bad of [
      { ...COLLEAGUE, channel: "email" },
      { ...COLLEAGUE, senderId: "" },
      { ...COLLEAGUE, senderId: "U1\nU2" },
      { ...COLLEAGUE, senderLabel: "" },
      { ...COLLEAGUE, senderLabel: "x".repeat(81) },
      { ...COLLEAGUE, senderLabel: "two\nlines" },
    ]) {
      expect(await foreman.reportUnknownSender(bad as never)).toEqual({ ok: false, error: expect.any(String) });
    }
    expect(foreman.inbox()).toEqual([]);
  });
});
