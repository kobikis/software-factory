import { assistantProcessEnv } from "@software-factory/assistant";
import { createForeman, type ConnectionView, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets, InMemoryStateStore } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssistantModelConnection } from "./assistant-model";
import type { ClaudeTokenCheck } from "./claude-token-check";

const TOKEN = "sk-ant-oat01-PLANTED-assistant-token";

async function setUp({
  env = {},
  stored = {},
  checks = new InMemoryStateStore(),
  running: runningAtStart,
}: {
  env?: Record<string, string>;
  stored?: ConstructorParameters<typeof InMemoryConnectionSecrets>[0];
  /** The factory's data folder's last token check, as a restart finds it. */
  checks?: InMemoryStateStore;
  /** What the running Assistant says it runs before any restart. */
  running?: "canned" | "agent-sdk";
} = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const secrets = new InMemoryConnectionSecrets(stored);
  /** The env the Assistant's process would start with after each restart. */
  const restarts: Record<string, string>[] = [];
  let connectionEnv: Readonly<Record<string, string | undefined>> = env;
  /** What the running Assistant's process says answers the owner: what it was started with. */
  let running = runningAtStart;
  const checked: string[] = [];
  const checkToken: ClaudeTokenCheck = async (token) => {
    checked.push(token);
    return token.includes("refused")
      ? { ok: false, message: "Claude refused the token: it's wrong, expired or revoked." }
      : { ok: true, message: "Claude took the token." };
  };
  const model = createAssistantModelConnection({
    foreman,
    secrets,
    env: () => env,
    setConnectionEnv: (next) => void (connectionEnv = next),
    restartAssistant: async () => {
      const started = assistantProcessEnv(connectionEnv, "/data");
      restarts.push(started);
      running = started.ASSISTANT_RUNTIME === "agent-sdk" ? "agent-sdk" : "canned";
    },
    assistantRuntime: async () => running,
    checks,
    checkToken,
    now: () => new Date("2026-12-04T10:05:00Z"),
  });
  const card = () => foreman.connections().find((connection) => connection.name === "assistant-model") as Extract<ConnectionView, { name: "assistant-model" }>;
  return { ports, foreman, events, secrets, model, restarts, checked, card, checks, connectionEnv: () => connectionEnv };
}

describe("the Assistant's model, from the Connections page", () => {
  it("saves the runtime and token in the Keychain and restarts the Assistant, which starts with them", async () => {
    const { model, secrets, restarts, card } = await setUp();

    const result = await model.save({ runtime: "agent-sdk", token: TOKEN });

    expect(result).toEqual({ ok: true, message: "Saved. The Assistant restarted with Claude on the Agent SDK and its own Claude token." });
    expect(await secrets.read("assistant-runtime")).toBe("agent-sdk");
    expect(await secrets.read("assistant-claude-token")).toBe(TOKEN);
    expect(restarts).toEqual([{ ASSISTANT_RUNTIME: "agent-sdk", ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: TOKEN, ASSISTANT_DATA_DIR: "/data" }]);
    expect(card()).toMatchObject({
      state: "connected",
      details: { runtime: "agent-sdk", credentials: "claude-token" },
    });
  });

  it("keeps the stored token when only the runtime changes, and restarts only when something changed", async () => {
    const { model, restarts, card } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } });

    const switched = await model.save({ runtime: "canned" });
    const again = await model.save({ runtime: "canned" });

    expect(switched).toEqual({ ok: true, message: "Saved. The Assistant restarted with canned answers." });
    expect(again).toEqual({ ok: true, message: "Nothing changed, so the Assistant didn't restart." });
    expect(restarts).toEqual([{ ASSISTANT_RUNTIME: "canned", ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: TOKEN, ASSISTANT_DATA_DIR: "/data" }]);
    expect(card()).toMatchObject({ state: "connected", details: { runtime: "canned", credentials: "claude-token" } });
  });

  it("refuses Claude without a token, an unknown runtime, a Console API key and a token that isn't one line, saving nothing", async () => {
    const { model, secrets, restarts } = await setUp();

    const results = await Promise.all([
      model.save({ runtime: "agent-sdk" }),
      model.save({ runtime: "gpt" }),
      model.save({ runtime: "agent-sdk", token: "sk-ant-api03-PLANTED" }),
      model.save({ runtime: "agent-sdk", token: "sk-ant-oat01-a\nb" }),
    ]);

    expect(results).toEqual([
      { ok: false, status: 400, error: "Paste the Assistant's Claude token first: on Claude it needs credentials of its own." },
      { ok: false, status: 400, error: "The runtime is canned or agent-sdk." },
      { ok: false, status: 400, error: "That's a Console API key, not a Claude token. Make a token with `claude setup-token`." },
      { ok: false, status: 400, error: "A connection secret must be one line of printable text." },
    ]);
    expect(await secrets.read("assistant-runtime")).toBeUndefined();
    expect(restarts).toEqual([]);
    expect(JSON.stringify(results)).not.toContain("PLANTED");
  });

  it("leaves the env file's values alone: the card is read-only then", async () => {
    const { model, secrets, restarts } = await setUp({ env: { ASSISTANT_RUNTIME: "canned" } });

    const results = [await model.save({ runtime: "agent-sdk", token: TOKEN }), await model.remove()];

    for (const result of results) {
      expect(result).toEqual({
        ok: false,
        status: 409,
        error: "The env file sets the Assistant's model (ASSISTANT_RUNTIME). Change it there, or remove it to manage it here.",
      });
    }
    expect(await secrets.read("assistant-claude-token")).toBeUndefined();
    expect(restarts).toEqual([]);
  });

  it("removes the token and runtime, so the Assistant restarts canned", async () => {
    const { model, secrets, restarts, card } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } });

    const result = await model.remove();

    expect(result).toEqual({ ok: true, message: "Removed the Assistant's token. It restarted with canned answers." });
    expect(await secrets.read("assistant-claude-token")).toBeUndefined();
    expect(await secrets.read("assistant-runtime")).toBeUndefined();
    expect(restarts).toEqual([{ ASSISTANT_DATA_DIR: "/data" }]);
    expect(card()).toMatchObject({ state: "not-connected", details: { runtime: "canned" } });
  });

  it("checks a pasted token only when asked, and the card says when, once that token is saved", async () => {
    const { model, checked, card, restarts } = await setUp();

    const result = await model.check({ token: TOKEN });

    expect(result).toEqual({ ok: true, works: true, message: "Claude took the token." });
    expect(checked).toEqual([TOKEN]);
    expect(card().details).toEqual({ runtime: "canned" });
    expect(restarts).toEqual([]);

    await model.save({ runtime: "agent-sdk", token: TOKEN });
    expect(checked).toHaveLength(1);
    expect(card().details).toEqual({ runtime: "agent-sdk", credentials: "claude-token", tokenCheckedAt: "2026-12-04T10:05:00.000Z", tokenWorks: true });
  });

  it("checks the saved token, and says it needs attention when Claude refuses it", async () => {
    const refused = "sk-ant-oat01-refused-PLANTED";
    const { model, card, checked } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": refused } });

    const result = await model.check({});

    expect(checked).toEqual([refused]);
    expect(result).toEqual({ ok: true, works: false, message: "Claude refused the token: it's wrong, expired or revoked." });
    expect(card()).toMatchObject({
      state: "needs-attention",
      details: { runtime: "agent-sdk", credentials: "claude-token", tokenCheckedAt: "2026-12-04T10:05:00.000Z", tokenWorks: false },
      problem: "Claude refused its token at the last check. Paste a new one from `claude setup-token`.",
    });
  });

  it("remembers the last check of the token in use across a restart of the factory, keeping nothing of the token", async () => {
    const stored = { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } as const;
    const before = await setUp({ stored });
    await before.model.check({});

    // The factory restarts: a new server side, with the same Keychain and data folder.
    const after = await setUp({ stored, checks: before.checks, running: "agent-sdk" });
    await after.model.report("start");

    expect(after.card().details).toEqual({ runtime: "agent-sdk", credentials: "claude-token", tokenCheckedAt: "2026-12-04T10:05:00.000Z", tokenWorks: true });
    expect(before.checks.text).not.toContain("PLANTED");
    expect(JSON.parse(before.checks.text!)).toEqual({ at: "2026-12-04T10:05:00.000Z", works: true });
  });

  it("forgets the last check once a new token is saved or the token is removed", async () => {
    const { model, card } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } });
    await model.check({});

    await model.save({ runtime: "agent-sdk", token: "sk-ant-oat01-another-PLANTED" });

    expect(card().details).toEqual({ runtime: "agent-sdk", credentials: "claude-token" });
  });

  it("records every save, removal and check as a change, even when the card looks the same", async () => {
    const { model, events } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } });

    await model.save({ runtime: "agent-sdk", token: "sk-ant-oat01-second-PLANTED" });
    await model.save({ runtime: "agent-sdk", token: "sk-ant-oat01-third-PLANTED" });
    await model.remove();

    expect(events.flatMap((event) => (event.type === "ConnectionChanged" ? [event.reason] : []))).toEqual(["changed", "changed", "disconnected"]);
  });

  it("shows the runtime the running Assistant says it runs, and needs attention when that isn't what is saved", async () => {
    const { model, card } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN }, running: "canned" });

    await model.report("start");

    expect(card()).toMatchObject({
      state: "needs-attention",
      details: { runtime: "canned", credentials: "claude-token" },
      problem: "The Assistant is running canned answers, not Claude on the Agent SDK as set. Save again to restart it.",
    });
  });

  it("has nothing to check without a token", async () => {
    const { model, checked } = await setUp();

    expect(await model.check({})).toEqual({ ok: false, status: 400, error: "There's no token to check: paste one first." });
    expect(checked).toEqual([]);
  });
});

describe("the Assistant's token stays where it belongs", () => {
  afterEach(() => vi.restoreAllMocks());

  it("never reaches an event, the event log, the checkpoint, the Brain, a log line, the factory's own env or a reply", async () => {
    const logged: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    const { model, ports, foreman, events, restarts, connectionEnv } = await setUp();
    const processEnvBefore = JSON.stringify(process.env);

    const replies = [
      await model.check({ token: TOKEN }),
      await model.save({ runtime: "agent-sdk", token: TOKEN }),
      await model.check({}),
      await model.save({ runtime: "canned" }),
    ];
    await foreman.execute({ type: "StartOrder", request: "Checkpoint this", targetRepo: "kobikis/example-app" });

    // The one place it goes: the env the Assistant's process starts with, and only as its own variable.
    expect(restarts.at(-1)).toMatchObject({ ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    expect(Object.entries(connectionEnv()).filter(([, value]) => value === TOKEN).map(([name]) => name)).toEqual(["ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN"]);
    expect(JSON.stringify(process.env)).toBe(processEnvBefore);
    expect(events.filter((event) => event.type === "ConnectionChanged").length).toBeGreaterThan(0);
    const brain = await Promise.all((await ports.brainStore.list("")).map((path) => ports.brainStore.read(path)));
    const everything = JSON.stringify({
      replies,
      events,
      eventLog: await ports.eventLog.read(),
      checkpoint: ports.stateStore.text,
      brain,
      logged,
      connections: foreman.connections(),
    });
    expect(ports.stateStore.text).toBeDefined();
    expect(everything).not.toContain("PLANTED");
  });
});
