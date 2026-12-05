import { describe, expect, it, vi } from "vitest";
import { assistantConnectorsSummary } from "./client.ts";
import { createFakePorts } from "./fakes/index.ts";
import { createForeman, type ForemanEvent } from "./index.ts";

function factory() {
  const ports = createFakePorts();
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

describe("whether the Assistant reads the owner's Gmail, Calendar and Drive", () => {
  it.each(["connected", "demo", "not-connected", "refused"] as const)("is %s as the Assistant says, and every Surface hears it", async (state) => {
    const { ports, foreman, events } = factory();
    expect(foreman.assistantConnectors()).toBeUndefined();

    ports.assistant.reportConnectors(state);

    await vi.waitFor(() => expect(foreman.assistantConnectors()).toBe(state));
    expect(events).toEqual([{ type: "AssistantConnectorsReported", at: expect.any(String), connectors: state }]);
  });

  it("hears the Assistant say, while it runs, that Google refused its token, and tells every Surface", async () => {
    const { ports, foreman, events } = factory();
    ports.assistant.reportConnectors("connected");
    await vi.waitFor(() => expect(foreman.assistantConnectors()).toBe("connected"));

    ports.assistant.changeConnectors("refused");

    await vi.waitFor(() => expect(foreman.assistantConnectors()).toBe("refused"));
    expect(events.map((event) => event.type === "AssistantConnectorsReported" && event.connectors)).toEqual(["connected", "refused"]);
  });

  it("asks the Assistant again when told to (after a restart), and says so only when the answer changed", async () => {
    const { ports, foreman, events } = factory();
    ports.assistant.reportConnectors("not-connected");
    await vi.waitFor(() => expect(foreman.assistantConnectors()).toBe("not-connected"));

    ports.assistant.restartWithConnectors("connected");
    expect(await foreman.refreshAssistantConnectors()).toBe("connected");
    expect(await foreman.refreshAssistantConnectors()).toBe("connected");

    expect(foreman.assistantConnectors()).toBe("connected");
    expect(events.map((event) => event.type === "AssistantConnectorsReported" && event.connectors)).toEqual(["not-connected", "connected"]);
  });

  it("keeps what it knew when asking again fails", async () => {
    const { ports, foreman } = factory();
    vi.spyOn(console, "error").mockImplementation(() => {});
    ports.assistant.reportConnectors("connected");
    await vi.waitFor(() => expect(foreman.assistantConnectors()).toBe("connected"));

    ports.assistant.failConnectors(new Error("The Assistant has been stopped."));

    expect(await foreman.refreshAssistantConnectors()).toBe("connected");
  });

  it("stays unknown when the Assistant can't say", async () => {
    const { ports, foreman, events } = factory();
    vi.spyOn(console, "error").mockImplementation(() => {});

    ports.assistant.failConnectors(new Error("The Assistant's process stopped before it was ready."));

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(foreman.assistantConnectors()).toBeUndefined();
    expect(events).toEqual([]);
  });
});

describe("the Assistant's connectors, as the Assistant page says them", () => {
  it("shows Google connected as read-only", () => {
    expect(assistantConnectorsSummary("connected")).toEqual({ status: "Gmail, Calendar, Drive: read-only" });
  });

  it("labels demo connectors as demo data", () => {
    expect(assistantConnectorsSummary("demo")).toEqual({
      status: "Gmail, Calendar, Drive: demo data",
      hint: "Made-up mail, events and files (ASSISTANT_CONNECTORS=demo), read-only.",
    });
  });

  it("says when Google isn't connected, and how to connect it", () => {
    expect(assistantConnectorsSummary("not-connected")).toEqual({
      status: "Gmail, Calendar, Drive: not connected",
      hint: "Connect Google for the Assistant on the Connections page (Settings → Connections) to use them.",
    });
  });

  it("says when Google refused the Assistant's token, and where to reconnect", () => {
    expect(assistantConnectorsSummary("refused")).toEqual({
      status: "Gmail, Calendar, Drive: Google refused access",
      hint: "Google refused the Assistant's token: the grant was revoked or has expired. Reconnect it on the Connections page (Settings → Connections).",
    });
  });

  it("says so while the Assistant hasn't told yet", () => {
    expect(assistantConnectorsSummary(undefined)).toEqual({
      status: "Gmail, Calendar, Drive: not known yet",
      hint: "The Assistant says once its process is up.",
    });
  });
});
