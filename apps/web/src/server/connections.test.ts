import { assistantProcessEnv } from "@software-factory/assistant";
import { createForeman, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectionStates, effectiveEnv, reportConnections, resolveConnections } from "./connections";

const SLACK_ENV = { SLACK_BOT_TOKEN: "xoxb-env-bot", SLACK_APP_TOKEN: "xapp-env-app", SLACK_FACTORY_CHANNEL: "CENV" };

describe("where each connection's values come from", () => {
  it("takes nothing from anywhere when nothing is set", async () => {
    const resolved = await resolveConnections({}, new InMemoryConnectionSecrets());

    expect(connectionStates(resolved)).toEqual([
      { type: "SetConnectionState", name: "slack", state: "not-connected" },
      { type: "SetConnectionState", name: "google-assistant", state: "not-connected" },
      { type: "SetConnectionState", name: "assistant-model", state: "not-connected", details: { runtime: "canned" } },
    ]);
  });

  it("shows today's env values as from-env, naming the variables but never their values", async () => {
    const resolved = await resolveConnections(
      {
        ...SLACK_ENV,
        ASSISTANT_RUNTIME: "agent-sdk",
        ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-env",
        ASSISTANT_GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com",
        ASSISTANT_GOOGLE_CLIENT_SECRET: "GOCSPX-env",
        ASSISTANT_GOOGLE_REFRESH_TOKEN: "1//env-refresh",
      },
      new InMemoryConnectionSecrets(),
    );

    expect(connectionStates(resolved)).toEqual([
      {
        type: "SetConnectionState",
        name: "slack",
        state: "from-env",
        details: { channel: "CENV" },
        envVariables: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
      },
      {
        type: "SetConnectionState",
        name: "google-assistant",
        state: "from-env",
        details: {},
        envVariables: ["ASSISTANT_GOOGLE_CLIENT_ID", "ASSISTANT_GOOGLE_CLIENT_SECRET", "ASSISTANT_GOOGLE_REFRESH_TOKEN"],
      },
      {
        type: "SetConnectionState",
        name: "assistant-model",
        state: "from-env",
        details: { runtime: "agent-sdk", credentials: "claude-token" },
        envVariables: ["ASSISTANT_RUNTIME", "ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN"],
      },
    ]);
  });

  it("lets the env file win over the Keychain, for the whole connection", async () => {
    const secrets = new InMemoryConnectionSecrets({ "slack-bot": "xoxb-keychain-bot", "slack-app": "xapp-keychain-app", "slack-channel": "CKEYCHAIN" });

    const resolved = await resolveConnections({ SLACK_BOT_TOKEN: "xoxb-env-bot" }, secrets);

    expect(resolved.slack).toEqual({ source: "env", values: { SLACK_BOT_TOKEN: "xoxb-env-bot" } });
    expect(connectionStates(resolved)[0]).toEqual({
      type: "SetConnectionState",
      name: "slack",
      state: "from-env",
      details: {},
      envVariables: ["SLACK_BOT_TOKEN"],
      problem: "Slack is off: set SLACK_APP_TOKEN and SLACK_FACTORY_CHANNEL in the env file too.",
    });
  });

  it("uses the Keychain's values when the env file has none", async () => {
    const secrets = new InMemoryConnectionSecrets({
      "slack-bot": "xoxb-keychain-bot",
      "slack-app": "xapp-keychain-app",
      "slack-channel": "CKEYCHAIN",
      "assistant-runtime": "agent-sdk",
      "assistant-api-key": "sk-ant-api-keychain",
    });

    const resolved = await resolveConnections({}, secrets);

    expect(resolved.slack).toEqual({
      source: "keychain",
      values: { SLACK_BOT_TOKEN: "xoxb-keychain-bot", SLACK_APP_TOKEN: "xapp-keychain-app", SLACK_FACTORY_CHANNEL: "CKEYCHAIN" },
    });
    expect(connectionStates(resolved)).toEqual([
      { type: "SetConnectionState", name: "slack", state: "connected", details: { channel: "CKEYCHAIN" } },
      { type: "SetConnectionState", name: "google-assistant", state: "not-connected" },
      { type: "SetConnectionState", name: "assistant-model", state: "connected", details: { runtime: "agent-sdk", credentials: "api-key" } },
    ]);
  });

  it("needs attention when the Keychain holds only some of a connection's values, or can't be read", async () => {
    const secrets = new InMemoryConnectionSecrets({ "google-assistant-refresh": "1//keychain-refresh" });
    const locked = {
      read: async () => {
        throw new Error("Couldn't read slack-bot from the Keychain (security exit 51): User interaction is not allowed.");
      },
      write: async () => {},
      delete: async () => {},
    };

    const [partial, unreadable] = await Promise.all([resolveConnections({}, secrets), resolveConnections({}, locked)]);

    expect(connectionStates(partial)[1]).toEqual({
      type: "SetConnectionState",
      name: "google-assistant",
      state: "needs-attention",
      problem: "The Keychain holds only some of its values. Connect it again.",
    });
    expect(connectionStates(unreadable)[0]).toEqual({
      type: "SetConnectionState",
      name: "slack",
      state: "needs-attention",
      problem: "Couldn't read slack-bot from the Keychain (security exit 51): User interaction is not allowed.",
    });
  });

  it("shows the fake Slack and the demo connectors as set in the env file", async () => {
    const resolved = await resolveConnections({ FACTORY_FAKE_SLACK: "1", ASSISTANT_CONNECTORS: "demo", ASSISTANT_RUNTIME: "canned" }, new InMemoryConnectionSecrets());

    expect(connectionStates(resolved, { fakeSlackChannel: "CFACTORY" })).toEqual([
      { type: "SetConnectionState", name: "slack", state: "from-env", details: { fake: true, channel: "CFACTORY" }, envVariables: ["FACTORY_FAKE_SLACK"] },
      { type: "SetConnectionState", name: "google-assistant", state: "from-env", details: { demo: true }, envVariables: ["ASSISTANT_CONNECTORS"] },
      { type: "SetConnectionState", name: "assistant-model", state: "from-env", details: { runtime: "canned" }, envVariables: ["ASSISTANT_RUNTIME"] },
    ]);
  });

  it("says when Slack's values are there but Slack wouldn't connect", async () => {
    const [fromEnv, fromKeychain] = await Promise.all([
      resolveConnections(SLACK_ENV, new InMemoryConnectionSecrets()),
      resolveConnections({}, new InMemoryConnectionSecrets({ "slack-bot": "xoxb-1", "slack-app": "xapp-1", "slack-channel": "C1" })),
    ]);
    const refused = { slackProblem: "Slack refused to connect. The server log says why." };

    expect(connectionStates(fromEnv, refused)[0]).toMatchObject({ state: "from-env", problem: refused.slackProblem });
    expect(connectionStates(fromKeychain, refused)[0]).toMatchObject({ state: "needs-attention", problem: refused.slackProblem });
  });

  it("shows who Slack is connected as when the server asked Slack at start", async () => {
    const resolved = await resolveConnections({}, new InMemoryConnectionSecrets({ "slack-bot": "xoxb-1", "slack-app": "xapp-1", "slack-channel": "C1" }));

    expect(connectionStates(resolved, { slackDetails: { workspace: "Acme", bot: "factory", channel: "#factory" } })[0]).toEqual({
      type: "SetConnectionState",
      name: "slack",
      state: "connected",
      details: { workspace: "Acme", bot: "factory", channel: "#factory" },
    });
  });

  it("gives the Assistant's process its Keychain values, and nothing of Slack's", async () => {
    const secrets = new InMemoryConnectionSecrets({
      "slack-bot": "xoxb-keychain-bot",
      "slack-app": "xapp-keychain-app",
      "slack-channel": "CKEYCHAIN",
      "assistant-claude-token": "sk-ant-oat01-keychain",
    });
    const env = { PATH: "/usr/bin", ASSISTANT_MODEL: "claude-sonnet-5-5" };

    const effective = effectiveEnv(env, await resolveConnections(env, secrets));

    expect(effective.SLACK_BOT_TOKEN).toBe("xoxb-keychain-bot");
    expect(assistantProcessEnv(effective, "/data")).toEqual({
      PATH: "/usr/bin",
      ASSISTANT_MODEL: "claude-sonnet-5-5",
      ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-keychain",
      ASSISTANT_DATA_DIR: "/data",
    });
  });
});

describe("no secret leaves the server's connectors", () => {
  afterEach(() => vi.restoreAllMocks());

  it("puts no planted secret in the events, the event log, the checkpoint, the Brain or a log line", async () => {
    const planted = {
      env: { SLACK_BOT_TOKEN: "xoxb-PLANTED-env-bot", SLACK_APP_TOKEN: "xapp-PLANTED-env-app", SLACK_FACTORY_CHANNEL: "CPLANTED" },
      keychain: {
        "google-assistant-client-id": "PLANTED-client-id",
        "google-assistant-client-secret": "PLANTED-client-secret",
        "google-assistant-refresh": "PLANTED-refresh-token",
        "assistant-runtime": "agent-sdk",
        "assistant-claude-token": "PLANTED-claude-token",
      },
    } as const;
    const secretValues = [planted.env.SLACK_BOT_TOKEN, planted.env.SLACK_APP_TOKEN, ...Object.values(planted.keychain).filter((value) => value.startsWith("PLANTED"))];
    const logged: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman(ports, { reconcileEveryMs: 0 });
    await foreman.ready();
    const events: ForemanEvent[] = [];
    foreman.subscribe((event) => events.push(event));

    const resolved = await resolveConnections(planted.env, new InMemoryConnectionSecrets(planted.keychain));
    await reportConnections(foreman, connectionStates(resolved, { slackProblem: "Slack refused to connect. The server log says why." }));
    await foreman.execute({ type: "StartOrder", request: "Checkpoint this", targetRepo: "kobikis/example-app" });

    expect(events.filter((event) => event.type === "ConnectionChanged")).toHaveLength(3);
    const brain = await Promise.all((await ports.brainStore.list("")).map((path) => ports.brainStore.read(path)));
    const everything = JSON.stringify({
      events,
      eventLog: await ports.eventLog.read(),
      checkpoint: ports.stateStore.text,
      brain,
      logged,
      connections: foreman.connections(),
    });
    expect(ports.stateStore.text).toBeDefined();
    for (const secret of secretValues) expect(everything).not.toContain(secret);
  });
});
