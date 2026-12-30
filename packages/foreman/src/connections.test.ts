import { describe, expect, it } from "vitest";
import { createForeman, type ConnectionName, type Foreman, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

/** One connection by name, wherever the page lists it. */
function named(foreman: Foreman, name: ConnectionName) {
  return foreman.connections().find((connection) => connection.name === name);
}

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

describe("Connections", () => {
  it("starts with Claude for the factory, Codex and Slack, none connected: the Assistant's connections moved with it to kobikis/qbot", async () => {
    const { foreman } = await factory();

    expect(foreman.connections()).toEqual([
      { name: "factory-claude", state: "not-connected", details: {} },
      { name: "codex", state: "not-connected", details: {} },
      { name: "slack", state: "not-connected", details: {} },
    ]);
  });

  it("records each change of a connection's state as a ConnectionChanged event, with its details", async () => {
    const { foreman, events, ports } = await factory();

    const result = await foreman.setConnectionState({
      name: "slack",
      state: "from-env",
      details: { channel: "C123" },
      envVariables: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
    }, "start");

    expect(result).toEqual({ ok: true });
    const slack = {
      name: "slack",
      state: "from-env",
      details: { channel: "C123" },
      envVariables: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
      changedAt: "2026-12-04T10:00:00.000Z",
    };
    expect(named(foreman, "slack")).toEqual(slack);
    expect(events).toEqual([{ type: "ConnectionChanged", at: "2026-12-04T10:00:00.000Z", reason: "start", connection: slack }]);
    expect((await ports.eventLog.read()).map((record) => record.type)).toEqual(["ConnectionChanged"]);
  });

  it("records every change the owner makes, even when the card looks the same, saying why", async () => {
    const { foreman, events } = await factory();
    const state = { name: "factory-claude", state: "connected", details: { credential: "api-key" } } as const;

    await foreman.setConnectionState(state, "start");
    // A new token saved over the old one: the card reads the same, but the change is history.
    await foreman.setConnectionState(state, "changed");
    await foreman.setConnectionState(state, "checked");

    expect(events.map((event) => (event.type === "ConnectionChanged" ? event.reason : event.type))).toEqual(["start", "changed", "checked"]);
  });

  it("records how Slack's owner changed: claimed from Slack, typed on the card, or cleared, with the owner's Slack name", async () => {
    const { foreman, events } = await factory();
    const owned = { name: "slack", state: "connected", details: { owner: "U0OWNER", ownerName: "Olive Owner" } } as const;

    await foreman.setConnectionState(owned, "owner-claimed");
    await foreman.setConnectionState(owned, "owner-typed");
    await foreman.setConnectionState({ name: "slack", state: "connected" }, "owner-cleared");

    expect(events.map((event) => event.type === "ConnectionChanged" && event.reason)).toEqual(["owner-claimed", "owner-typed", "owner-cleared"]);
    const named = await foreman.setConnectionState({ name: "slack", state: "connected", details: { owner: "U0OWNER", ownerName: " " } }, "owner-typed");
    expect(named).toEqual({ ok: false, error: "Slack's ownerName must be some text." });
  });

  it("records what the factory finds by itself only when it changes the card", async () => {
    const { foreman, events } = await factory();
    const refused = { name: "slack", state: "needs-attention", problem: "Slack refused the bot token." } as const;

    await foreman.setConnectionState(refused, "refused", { onlyIfChanged: true });
    await foreman.setConnectionState(refused, "refused", { onlyIfChanged: true });

    expect(events.map((event) => event.type === "ConnectionChanged" && event.reason)).toEqual(["refused"]);
  });

  it("takes no connection state as a command: no Surface can set it, only the server", async () => {
    const { foreman, events } = await factory();

    const result = await foreman.execute({ type: "SetConnectionState", name: "slack", state: "connected" } as never);

    expect(result).toEqual({ ok: false, error: "Unknown command." });
    expect(named(foreman, "slack")).toMatchObject({ state: "not-connected" });
    expect(events).toEqual([]);
  });

  it("drops the details, problem and env variables the new state doesn't carry", async () => {
    const { foreman } = await factory();
    await foreman.setConnectionState({
      name: "slack",
      state: "needs-attention",
      details: { workspace: "Acme" },
      problem: "Slack refused the stored token.",
    }, "changed");

    await foreman.setConnectionState({ name: "slack", state: "not-connected" }, "changed");

    expect(named(foreman, "slack")).toEqual({
      name: "slack",
      state: "not-connected",
      details: {},
      changedAt: "2026-12-04T10:00:00.000Z",
    });
  });

  it("refuses an unknown connection or state, and details the connection doesn't have", async () => {
    const { foreman, events } = await factory();

    const refusals = await Promise.all([
      foreman.setConnectionState({ name: "github", state: "connected" } as never, "changed"),
      foreman.setConnectionState({ name: "slack", state: "on" } as never, "changed"),
      foreman.setConnectionState({ name: "slack", state: "connected", details: { token: "abc" } } as never, "changed"),
      foreman.setConnectionState({ name: "telegram", state: "connected" } as never, "changed"),
      foreman.setConnectionState({ name: "slack", state: "connected", envVariables: ["SLACK_BOT_TOKEN"] }, "changed"),
    ]);

    expect(refusals.map((result) => result.ok)).toEqual([false, false, false, false, false]);
    expect(refusals.map((result) => (result.ok ? "" : result.error))).toEqual([
      expect.stringMatching(/no connection called "github"/),
      expect.stringMatching(/connected, not-connected, needs-attention or from-env/),
      expect.stringMatching(/Slack has no detail called "token"/),
      expect.stringMatching(/no connection called "telegram"; they are factory-claude, codex, slack\./),
      expect.stringMatching(/Only a connection set in the env file names env variables/),
    ]);
    expect(events).toEqual([]);
  });

  it("refuses anything that looks like a secret, and never repeats it", async () => {
    const { foreman, events } = await factory();
    const planted = [
      "xoxb-1-planted",
      "xapp-1-planted",
      "sk-ant-oat01-planted",
      "1//0planted-refresh-token",
      "ya29.planted",
      "GOCSPX-planted",
      "7123456789:AAplanted-telegram-bot-token_0123456789",
    ];

    for (const secret of planted) {
      const result = await foreman.setConnectionState({
        name: "slack",
        state: "needs-attention",
        problem: `Slack said no to ${secret}`,
      }, "changed");
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(secret);
    }
    const named = await foreman.setConnectionState({ name: "xoxb-1-planted-as-name", state: "connected" } as never, "changed");
    const field = await foreman.setConnectionState({ name: "slack", state: "connected", details: { "xapp-1-planted": 1 } } as never, "changed");
    expect(JSON.stringify([named, field])).not.toContain("planted");
    expect(events).toEqual([]);
  });



  it("keeps which Claude credential the factory runs on and its last key check, never the key", async () => {
    const { foreman, events } = await factory();
    const details = { credential: "api-key", keyCheckedAt: "2026-12-04T09:30:00.000Z", keyWorks: true } as const;

    const accepted = await foreman.setConnectionState({ name: "factory-claude", state: "connected", details }, "connected");
    const subscription = await foreman.setConnectionState(
      { name: "factory-claude", state: "from-env", details: { credential: "subscription-token" }, envVariables: ["CLAUDE_CODE_OAUTH_TOKEN"] },
      "start",
    );
    const wrongKind = await foreman.setConnectionState({ name: "factory-claude", state: "connected", details: { credential: "password" } } as never, "changed");
    const wrongTime = await foreman.setConnectionState({ name: "factory-claude", state: "connected", details: { keyCheckedAt: "yesterday" } }, "changed");
    const key = await foreman.setConnectionState({ name: "factory-claude", state: "needs-attention", problem: "Claude refused sk-ant-api03-planted" }, "refused");

    expect([accepted, subscription]).toEqual([{ ok: true }, { ok: true }]);
    expect(wrongKind).toEqual({ ok: false, error: "Claude for the factory's credential is api-key or subscription-token." });
    expect(wrongTime).toEqual({ ok: false, error: "Claude for the factory's keyCheckedAt is an ISO-8601 time." });
    expect(key.ok).toBe(false);
    expect(JSON.stringify([key, events])).not.toContain("planted");
    expect(named(foreman, "factory-claude")).toMatchObject({ state: "from-env", details: { credential: "subscription-token" } });
  });



  it("keeps connection state out of the checkpoint: the server works it out again at each start", async () => {
    const { foreman, ports } = await factory();
    await foreman.setConnectionState({ name: "slack", state: "connected", details: { workspace: "Acme" } }, "changed");
    await foreman.execute({ type: "StartOrder", request: "Something to checkpoint", targetRepo: "kobikis/example-app" });

    expect(ports.stateStore.text).toBeDefined();
    expect(ports.stateStore.text).not.toContain("Acme");
  });
});
