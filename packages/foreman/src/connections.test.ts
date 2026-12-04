import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

describe("Connections", () => {
  it("starts with Slack, Google for the Assistant and the Assistant's model, none connected", async () => {
    const { foreman } = await factory();

    expect(foreman.connections()).toEqual([
      { name: "slack", state: "not-connected", details: {} },
      { name: "google-assistant", state: "not-connected", details: {} },
      { name: "assistant-model", state: "not-connected", details: {} },
    ]);
  });

  it("records each change of a connection's state as a ConnectionChanged event, with its details", async () => {
    const { foreman, events, ports } = await factory();

    const result = await foreman.execute({
      type: "SetConnectionState",
      name: "slack",
      state: "from-env",
      details: { channel: "C123" },
      envVariables: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
    });

    expect(result).toEqual({ ok: true });
    const slack = {
      name: "slack",
      state: "from-env",
      details: { channel: "C123" },
      envVariables: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
      changedAt: "2026-12-04T10:00:00.000Z",
    };
    expect(foreman.connections()[0]).toEqual(slack);
    expect(events).toEqual([{ type: "ConnectionChanged", at: "2026-12-04T10:00:00.000Z", connection: slack }]);
    expect((await ports.eventLog.read()).map((record) => record.type)).toEqual(["ConnectionChanged"]);
  });

  it("sends no event when nothing changed", async () => {
    const { foreman, events } = await factory();
    const command = { type: "SetConnectionState", name: "assistant-model", state: "connected", details: { runtime: "agent-sdk" } } as const;

    await foreman.execute(command);
    await foreman.execute(command);

    expect(events).toHaveLength(1);
  });

  it("drops the details, problem and env variables the new state doesn't carry", async () => {
    const { foreman } = await factory();
    await foreman.execute({
      type: "SetConnectionState",
      name: "google-assistant",
      state: "needs-attention",
      details: { account: "owner@example.com" },
      problem: "Google refused the stored grant.",
    });

    await foreman.execute({ type: "SetConnectionState", name: "google-assistant", state: "not-connected" });

    expect(foreman.connections()[1]).toEqual({
      name: "google-assistant",
      state: "not-connected",
      details: {},
      changedAt: "2026-12-04T10:00:00.000Z",
    });
  });

  it("refuses an unknown connection or state, and details the connection doesn't have", async () => {
    const { foreman, events } = await factory();

    const refusals = await Promise.all([
      foreman.execute({ type: "SetConnectionState", name: "github", state: "connected" } as never),
      foreman.execute({ type: "SetConnectionState", name: "slack", state: "on" } as never),
      foreman.execute({ type: "SetConnectionState", name: "slack", state: "connected", details: { token: "abc" } } as never),
      foreman.execute({ type: "SetConnectionState", name: "assistant-model", state: "connected", details: { runtime: "gpt" } } as never),
      foreman.execute({ type: "SetConnectionState", name: "slack", state: "connected", envVariables: ["SLACK_BOT_TOKEN"] }),
    ]);

    expect(refusals.map((result) => result.ok)).toEqual([false, false, false, false, false]);
    expect(refusals.map((result) => (result.ok ? "" : result.error))).toEqual([
      expect.stringMatching(/no connection called "github"/),
      expect.stringMatching(/connected, not-connected, needs-attention or from-env/),
      expect.stringMatching(/Slack has no detail called "token"/),
      expect.stringMatching(/runtime is canned or agent-sdk/),
      expect.stringMatching(/Only a connection set in the env file names env variables/),
    ]);
    expect(events).toEqual([]);
  });

  it("refuses anything that looks like a secret, and never repeats it", async () => {
    const { foreman, events } = await factory();
    const planted = ["xoxb-1-planted", "xapp-1-planted", "sk-ant-oat01-planted", "1//0planted-refresh-token", "ya29.planted", "GOCSPX-planted"];

    for (const secret of planted) {
      const result = await foreman.execute({
        type: "SetConnectionState",
        name: "slack",
        state: "needs-attention",
        problem: `Slack said no to ${secret}`,
      });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(secret);
    }
    const named = await foreman.execute({ type: "SetConnectionState", name: "xoxb-1-planted-as-name", state: "connected" } as never);
    const field = await foreman.execute({ type: "SetConnectionState", name: "slack", state: "connected", details: { "xapp-1-planted": 1 } } as never);
    expect(JSON.stringify([named, field])).not.toContain("planted");
    expect(events).toEqual([]);
  });

  it("keeps when the Assistant's Claude token was last checked, and whether it worked; a check is a time", async () => {
    const { foreman } = await factory();
    const details = { runtime: "agent-sdk", credentials: "claude-token", tokenCheckedAt: "2026-12-04T09:30:00.000Z", tokenWorks: true } as const;

    const accepted = await foreman.execute({ type: "SetConnectionState", name: "assistant-model", state: "connected", details });
    const refused = await foreman.execute({
      type: "SetConnectionState",
      name: "assistant-model",
      state: "connected",
      details: { ...details, tokenCheckedAt: "yesterday" },
    });

    expect(accepted).toEqual({ ok: true });
    expect(foreman.connections()[2]).toMatchObject({ details });
    expect(refused).toEqual({ ok: false, error: "The Assistant's model's tokenCheckedAt is an ISO-8601 time." });
  });

  it("keeps connection state out of the checkpoint: the server works it out again at each start", async () => {
    const { foreman, ports } = await factory();
    await foreman.execute({ type: "SetConnectionState", name: "slack", state: "connected", details: { workspace: "Acme" } });
    await foreman.execute({ type: "StartOrder", request: "Something to checkpoint", targetRepo: "kobikis/example-app" });

    expect(ports.stateStore.text).toBeDefined();
    expect(ports.stateStore.text).not.toContain("Acme");
  });
});
