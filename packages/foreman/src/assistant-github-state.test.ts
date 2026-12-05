import { describe, expect, it, vi } from "vitest";
import { createFakePorts } from "./fakes/index.ts";
import { createForeman, type ForemanEvent } from "./index.ts";

// Whether the Assistant reads the owner's GitHub and its notifications, as it
// says itself: the GitHub card follows it, so a token GitHub refuses while
// the Assistant runs shows as needing attention.

function factory() {
  const ports = createFakePorts();
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

const CONNECTED = { github: "connected", notifications: "connected" } as const;

describe("whether the Assistant reads the owner's GitHub", () => {
  it("is what the Assistant says, and every Surface hears it", async () => {
    const { ports, foreman, events } = factory();
    expect(foreman.assistantGitHub()).toBeUndefined();

    ports.assistant.reportGitHub(CONNECTED);

    await vi.waitFor(() => expect(foreman.assistantGitHub()).toEqual(CONNECTED));
    expect(events).toEqual([{ type: "AssistantGitHubReported", at: expect.any(String), github: CONNECTED }]);
  });

  it("hears the Assistant say, while it runs, that GitHub refused one of its tokens, and tells every Surface", async () => {
    const { ports, foreman, events } = factory();
    ports.assistant.reportGitHub(CONNECTED);
    await vi.waitFor(() => expect(foreman.assistantGitHub()).toEqual(CONNECTED));

    ports.assistant.changeGitHub({ github: "connected", notifications: "refused" });

    await vi.waitFor(() => expect(foreman.assistantGitHub()).toEqual({ github: "connected", notifications: "refused" }));
    expect(events.flatMap((event) => (event.type === "AssistantGitHubReported" ? [event.github] : []))).toEqual([
      CONNECTED,
      { github: "connected", notifications: "refused" },
    ]);
  });

  it("asks the Assistant again with its connectors after a restart, and says so only when the answer changed", async () => {
    const { ports, foreman, events } = factory();
    ports.assistant.reportConnectors("not-connected");
    ports.assistant.reportGitHub({ github: "refused", notifications: "not-connected" });
    await vi.waitFor(() => expect(foreman.assistantGitHub()).toBeDefined());

    ports.assistant.restartWithGitHub(CONNECTED);
    await foreman.refreshAssistantConnectors();
    await vi.waitFor(() => expect(foreman.assistantGitHub()).toEqual(CONNECTED));
    await foreman.refreshAssistantConnectors();

    await vi.waitFor(() => expect(events.filter((event) => event.type === "AssistantGitHubReported")).toHaveLength(2));
    expect(events.filter((event) => event.type === "AssistantGitHubReported")).toHaveLength(2);
  });
});
