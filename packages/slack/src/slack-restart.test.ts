import { createForeman } from "@software-factory/foreman";
import { createFakePorts, InMemoryStateStore } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { InMemorySlackApi } from "./fakes.ts";
import { createSlackSurface } from "./slack-surface.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

describe("the Slack Surface across a restart", () => {
  it("still resolves an Inbox item's Slack message in place after the factory restarts", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman(ports);
    const slack = new InMemorySlackApi();
    const messageStore = new InMemoryStateStore();
    const before = createSlackSurface({ foreman, slack, factoryChannel: "CFACTORY", messageStore, owner: () => "UOWNER" });
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", SPEC);
    const gate = () => slack.messages.find((message) => message.text.startsWith("*Inbox:*"));
    await vi.waitFor(() => expect(gate()).toBeDefined());
    await vi.waitFor(() => expect(messageStore.saves).toBeGreaterThan(0));

    // The factory restarts: a new Slack Surface, with nothing in memory but what it saved.
    before.stop();
    createSlackSurface({ foreman, slack, factoryChannel: "CFACTORY", messageStore, owner: () => "UOWNER" });
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    await vi.waitFor(() => expect(gate()?.text).toContain("*Approved* via UI"));
    expect(gate()?.blocks?.some((block) => block.type === "actions")).toBe(false);
    expect(slack.messages.filter((message) => message.text.startsWith("*Inbox:*"))).toHaveLength(1);
  });
});
