import { assistantProcessEnv, gatewayConfigFromEnv } from "@software-factory/assistant";
import { claudeCredentialFromEnv } from "@software-factory/agent-runner-sandcastle";
import { createForeman, type ConnectionView, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets, InMemoryStateStore } from "@software-factory/foreman/fakes";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assistantLaunchEnv } from "./assistant-launch-env";
import { checkClaudeCredential, fakeClaudeFetch, type ClaudeCredentialCheck } from "./claude-credential-check";
import type { Env } from "./connection-changes";
import { effectiveEnv, resolveConnections } from "./connections";
import { createFactoryClaudeConnection } from "./factory-claude";

// Claude for the factory's server side (README "Connections"): the card's
// check, connect and disconnect, against the fake Claude, with secrets in
// memory and the connection env (what new Runs and the Supervisor read) recorded.

/** Built at run time, never printed: no key-shaped text sits in the source. */
const plantedKey = (marker = "") => ["sk-ant-", "api03-", `PLANTED${marker}`, randomBytes(12).toString("hex")].join("");
const plantedToken = () => ["sk-ant-", "oat01-", "PLANTED", randomBytes(12).toString("hex")].join("");

/** The fake Claude the e2e server uses, recording the headers each check sent. */
function fakeClaude() {
  const sent: Headers[] = [];
  const check: ClaudeCredentialCheck = (credential) =>
    checkClaudeCredential(credential, {
      fetch: async (input, init) => {
        sent.push(new Request(input, init).headers);
        return fakeClaudeFetch(input, init);
      },
    });
  return { check, sent };
}

async function setUp({ env = {}, stored = {}, check }: { env?: Env; stored?: ConstructorParameters<typeof InMemoryConnectionSecrets>[0]; check?: ClaudeCredentialCheck } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-05T10:00:00Z") });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const secrets = new InMemoryConnectionSecrets(stored);
  const claude = fakeClaude();
  const checks = new InMemoryStateStore();
  let connectionEnv: Env = effectiveEnv(env, await resolveConnections(env, secrets));
  const connection = createFactoryClaudeConnection({
    foreman,
    secrets,
    env: () => env,
    setConnectionEnv: (next) => void (connectionEnv = next),
    checkCredential: check ?? claude.check,
    checks,
    now: () => new Date("2026-12-05T10:00:00Z"),
  });
  const card = () => foreman.connections().find((view) => view.name === "factory-claude") as Extract<ConnectionView, { name: "factory-claude" }>;
  /** The credential a Run started now would get, as the agent runner and the Supervisor read it. */
  const credentialNow = () => claudeCredentialFromEnv(connectionEnv);
  const reasons = () => events.flatMap((event) => (event.type === "ConnectionChanged" && event.connection.name === "factory-claude" ? [event.reason] : []));
  return { foreman, events, secrets, connection, card, credentialNow, reasons, ports, checks, claude, connectionEnv: () => connectionEnv };
}

describe("connecting the factory's Anthropic API key from the card", () => {
  it("checks the key with Claude (as x-api-key), keeps it as factory-anthropic-api-key, and new Runs get it without a restart", async () => {
    const { connection, card, secrets, credentialNow, reasons, claude } = await setUp();
    const key = plantedKey();
    await connection.report("start");
    expect(card()).toMatchObject({ state: "not-connected", details: {} });
    expect(credentialNow()).toBeUndefined();

    expect(await connection.check({ apiKey: ` ${key} ` })).toEqual({ ok: true, works: true, message: "Claude took the API key." });
    expect(await secrets.read("factory-anthropic-api-key")).toBeUndefined();
    const connected = await connection.connect({ apiKey: key });

    expect(connected).toEqual({ ok: true, message: "Connected. Every Run that starts from now on, and the Supervisor, use this key; Runs already working keep the credential they started with." });
    expect(await secrets.read("factory-anthropic-api-key")).toBe(key);
    expect(credentialNow()).toEqual({ name: "ANTHROPIC_API_KEY", value: key });
    expect(card()).toMatchObject({ state: "connected", details: { credential: "api-key", keyCheckedAt: "2026-12-05T10:00:00.000Z", keyWorks: true } });
    expect(reasons()).toEqual(["start", "checked", "connected"]);
    expect(claude.sent.map((headers) => [headers.get("x-api-key") === key, headers.get("authorization")])).toEqual([
      [true, null],
      [true, null],
    ]);
  });

  it("takes any Anthropic key Claude takes, whatever follows sk-ant- (keys don't all start sk-ant-api)", async () => {
    const { connection, credentialNow } = await setUp();
    const userKey = ["sk-ant-", "usr01-", "PLANTED", randomBytes(12).toString("hex")].join("");

    expect((await connection.connect({ apiKey: userKey })).ok).toBe(true);
    expect(credentialNow()).toEqual({ name: "ANTHROPIC_API_KEY", value: userKey });
  });

  it("refuses in plain words what isn't an API key, a subscription token, a key Claude refused, and Claude out of reach, keeping nothing", async () => {
    const outOfReach: ClaudeCredentialCheck = (credential) =>
      checkClaudeCredential(credential, {
        fetch: async () => {
          throw new TypeError("getaddrinfo ENOTFOUND api.anthropic.com");
        },
      });
    const { connection, secrets, credentialNow, reasons } = await setUp();
    const token = plantedToken();

    const refusals = [
      await connection.connect({ apiKey: "" }),
      await connection.connect({ apiKey: "not-a-key-PLANTED" }),
      await connection.connect({ apiKey: token }),
      await connection.connect({ apiKey: plantedKey("refused") }),
    ];
    const away = await setUp({ check: outOfReach });
    const unreachable = await away.connection.connect({ apiKey: plantedKey() });

    expect(refusals).toEqual([
      { ok: false, status: 400, error: "Paste the API key first." },
      { ok: false, status: 422, keyProblem: "That isn't an Anthropic API key (they start sk-ant-). Make one in the Claude Console." },
      {
        ok: false,
        status: 422,
        keyProblem: "That's a Claude subscription token, which this card doesn't take: it takes an Anthropic API key (they start sk-ant-). Make one in the Claude Console.",
      },
      { ok: false, status: 422, keyProblem: "Claude refused the API key: it's wrong or revoked. Make a new one in the Claude Console." },
    ]);
    expect(unreachable).toMatchObject({ ok: false, status: 422, keyProblem: expect.stringMatching(/^Couldn't reach Claude: .*ENOTFOUND/) });
    expect(await secrets.read("factory-anthropic-api-key")).toBeUndefined();
    expect(await away.secrets.read("factory-anthropic-api-key")).toBeUndefined();
    expect(credentialNow()).toBeUndefined();
    // Every key the card refuses is history (without the key), whether it was refused before asking Claude or by Claude.
    expect(reasons()).toEqual(["refused", "refused", "refused"]);
    expect(away.reasons()).toEqual(["refused"]);
    expect(await connection.check({ apiKey: token })).toMatchObject({ ok: false, status: 422 });
    expect(reasons()).toEqual(["refused", "refused", "refused", "refused"]);
    expect(JSON.stringify([refusals, unreachable])).not.toContain("PLANTED");
  });

  it("disconnects: deletes the key, and new Runs get no credential from the card", async () => {
    const key = plantedKey();
    const { connection, card, secrets, credentialNow, reasons } = await setUp({ stored: { "factory-anthropic-api-key": key } });
    expect(credentialNow()).toEqual({ name: "ANTHROPIC_API_KEY", value: key });

    const result = await connection.disconnect();

    expect(result).toEqual({
      ok: true,
      message: "Disconnected. The factory's API key is deleted here; new real Runs are refused until there's a key again. Delete it in the Claude Console too if you won't use it again.",
    });
    expect(await secrets.read("factory-anthropic-api-key")).toBeUndefined();
    expect(credentialNow()).toBeUndefined();
    expect(card()).toMatchObject({ state: "not-connected" });
    expect(reasons()).toEqual(["disconnected"]);
  });

  it("checks the saved key when none is pasted: Claude refusing it needs attention, until a check works again", async () => {
    const refused = plantedKey("refused");
    const { connection, card } = await setUp({ stored: { "factory-anthropic-api-key": refused } });

    expect(await connection.check({})).toEqual({ ok: true, works: false, message: "Claude refused the API key: it's wrong or revoked. Make a new one in the Claude Console." });
    expect(card()).toMatchObject({
      state: "needs-attention",
      details: { credential: "api-key", keyWorks: false },
      problem: "Claude refused the factory's API key at the last check: Runs can't reach Claude with it. Make a new one in the Claude Console and connect it.",
    });

    const replaced = await connection.connect({ apiKey: plantedKey() });
    expect(replaced.ok).toBe(true);
    expect(card()).toMatchObject({ state: "connected", details: { keyWorks: true } });
    expect(card()).not.toHaveProperty("problem");
  });
});

describe("the env file wins", () => {
  it("shows the env file's API key as set there, naming the variable, and refuses to change it from the card", async () => {
    const envKey = plantedKey("env");
    const { connection, card, credentialNow, secrets } = await setUp({ env: { ANTHROPIC_API_KEY: envKey }, stored: { "factory-anthropic-api-key": plantedKey("card") } });
    await connection.report("start");

    expect(card()).toEqual({
      name: "factory-claude",
      state: "from-env",
      details: { credential: "api-key" },
      envVariables: ["ANTHROPIC_API_KEY"],
      changedAt: "2026-12-05T10:00:00.000Z",
    });
    const refusal = {
      ok: false,
      status: 409,
      error: "The env file sets the factory's Claude credential (ANTHROPIC_API_KEY). Change it there, or remove it to manage it here.",
    };
    expect(await connection.check({ apiKey: plantedKey() })).toEqual(refusal);
    expect(await connection.connect({ apiKey: plantedKey() })).toEqual(refusal);
    expect(await connection.disconnect()).toEqual(refusal);
    expect(credentialNow()).toEqual({ name: "ANTHROPIC_API_KEY", value: envKey });
    expect(await secrets.read("factory-anthropic-api-key")).toMatch(/PLANTEDcard/);
  });

  it("shows a subscription token in the env file as what the factory runs on, and offers nothing to change", async () => {
    const token = plantedToken();
    const { connection, card, credentialNow } = await setUp({ env: { CLAUDE_CODE_OAUTH_TOKEN: token }, stored: { "factory-anthropic-api-key": plantedKey("card") } });
    await connection.report("start");

    expect(card()).toMatchObject({ state: "from-env", details: { credential: "subscription-token" }, envVariables: ["CLAUDE_CODE_OAUTH_TOKEN"] });
    expect(await connection.connect({ apiKey: plantedKey() })).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("(CLAUDE_CODE_OAUTH_TOKEN)") });
    expect(credentialNow()).toEqual({ name: "CLAUDE_CODE_OAUTH_TOKEN", value: token });
  });

  it("orders the credentials: env ANTHROPIC_API_KEY, then env CLAUDE_CODE_OAUTH_TOKEN, then the card's key, then none", async () => {
    const envKey = plantedKey("env");
    const token = plantedToken();
    const cardKey = plantedKey("card");
    const stored = { "factory-anthropic-api-key": cardKey };

    expect((await setUp({ env: { ANTHROPIC_API_KEY: envKey, CLAUDE_CODE_OAUTH_TOKEN: token }, stored })).credentialNow()).toEqual({ name: "ANTHROPIC_API_KEY", value: envKey });
    expect((await setUp({ env: { CLAUDE_CODE_OAUTH_TOKEN: token }, stored })).credentialNow()).toEqual({ name: "CLAUDE_CODE_OAUTH_TOKEN", value: token });
    expect((await setUp({ stored })).credentialNow()).toEqual({ name: "ANTHROPIC_API_KEY", value: cardKey });
    expect((await setUp()).credentialNow()).toBeUndefined();
  });
});

describe("no key from the card leaves the server's connector", () => {
  afterEach(() => vi.restoreAllMocks());

  it("puts a key saved and checked on the card in no event, event log, checkpoint, log line, answer, kept check or Assistant env", async () => {
    const logged: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    const key = plantedKey();
    const { connection, events, ports, foreman, checks, connectionEnv } = await setUp({ env: { PATH: "/usr/bin:/bin" } });

    const answers = [await connection.check({ apiKey: key }), await connection.connect({ apiKey: key }), await connection.check({})];
    await connection.report("start");
    await foreman.execute({ type: "StartOrder", request: "Checkpoint this", targetRepo: "kobikis/example-app" });
    const launch = assistantLaunchEnv(connectionEnv());
    const gateway = gatewayConfigFromEnv(launch, "sf-gateway-test-key");
    const assistant = assistantProcessEnv(launch, "/data", gateway && { holds: gateway.holds, url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" });

    expect(connectionEnv().ANTHROPIC_API_KEY).toBe(key);
    const everything = JSON.stringify({
      answers,
      events,
      eventLog: await ports.eventLog.read(),
      checkpoint: ports.stateStore.text,
      checks: await checks.load(),
      logged,
      connections: foreman.connections(),
      gateway,
      assistant,
    });
    expect(ports.stateStore.text).toBeDefined();
    expect(everything).not.toContain(key);
    expect(everything).not.toContain("PLANTED");
  });
});
