import { assistantProcessEnv, gatewayConfigFromEnv } from "@software-factory/assistant";
import { createForeman, type ConnectionView, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { FAKE_ASSISTANT_CLIENT, FakeGoogle, type FakeAssistantConsent } from "./fake-google";
import { assistantLaunchEnv } from "./assistant-launch-env";
import { createGoogleAssistantConnection, GOOGLE_ASSISTANT_SCOPES, grantedScopes, type GoogleAssistantProvider } from "./google-assistant";

const ORIGIN = "http://127.0.0.1:3555";
const READ_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
];
const CLIENT = { "google-assistant-client-id": FAKE_ASSISTANT_CLIENT.clientId, "google-assistant-client-secret": FAKE_ASSISTANT_CLIENT.clientSecret };

async function setUp({
  env = {},
  stored = CLIENT,
  provider,
}: { env?: Record<string, string>; stored?: ConstructorParameters<typeof InMemoryConnectionSecrets>[0]; provider?: (google: FakeGoogle) => GoogleAssistantProvider } = {}) {
  let clock = Date.parse("2026-12-04T10:00:00Z");
  const ports = createFakePorts({ now: new Date(clock) });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  ports.assistant.reportConnectors("not-connected");
  await foreman.refreshAssistantConnectors();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const google = new FakeGoogle({ now: () => clock });
  const secrets = new InMemoryConnectionSecrets(stored);
  let connectionEnv: Readonly<Record<string, string | undefined>> = env;
  /** What each restart starts: the Assistant gateway with what it holds (if anything), and the Assistant's process with its env. */
  const restarts: { gateway?: ReturnType<typeof gatewayConfigFromEnv>; assistant: Record<string, string> }[] = [];
  let gatewayReason: "gateway-down" | undefined;
  const logged: string[] = [];
  const connection = createGoogleAssistantConnection({
    foreman,
    secrets,
    env: () => env,
    setConnectionEnv: (next) => void (connectionEnv = next),
    // As the server's restartAssistant does: restart it (beside its gateway, as ProcessAssistant does), then ask it again what it reads.
    restartAssistant: async () => {
      const gateway = gatewayConfigFromEnv(connectionEnv, "sf-gateway-test-key");
      const assistant = assistantProcessEnv(connectionEnv, "/data", gateway && { holds: gateway.holds, url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" });
      restarts.push({ ...(gateway !== undefined && { gateway }), assistant });
      ports.assistant.restartWithConnectors(assistant.ASSISTANT_GATEWAY_GOOGLE === "1" ? "connected" : "not-connected");
      await foreman.refreshAssistantConnectors();
    },
    assistantConnectorsReason: () => gatewayReason,
    provider: provider?.(google) ?? google,
    now: () => new Date(clock),
    log: (line) => logged.push(line),
  });
  const card = () => foreman.connections().find((view) => view.name === "google-assistant") as Extract<ConnectionView, { name: "google-assistant" }>;

  /** The owner presses Connect Google, does `consent` on Google's page, and Google sends the browser back. */
  async function connect(consent: FakeAssistantConsent, tweak: (back: URLSearchParams, attemptId: string) => { query: URLSearchParams; attemptId: string } = (query, attemptId) => ({ query, attemptId })) {
    const started = await connection.start(ORIGIN);
    if (!started.ok) throw new Error(started.error);
    const answer = google.authorizeAssistant(new URL(started.url).searchParams, consent);
    if ("error" in answer) throw new Error(answer.error);
    const back = new URL(answer.redirect);
    const { query, attemptId } = tweak(back.searchParams, started.attemptId);
    return connection.finish({ query, attemptId });
  }

  return {
    ports,
    foreman,
    events,
    google,
    secrets,
    connection,
    restarts,
    gatewayDown: (down: boolean) => void (gatewayReason = down ? "gateway-down" : undefined),
    logged,
    card,
    connect,
    tick: (ms: number) => void (clock += ms),
  };
}

describe("connecting Google for the Assistant", () => {
  it("asks Google for read-only Gmail, Calendar and Drive and who the owner is, with a fresh state and PKCE challenge, coming back to loopback", async () => {
    const { connection } = await setUp();

    const [first, second] = [await connection.start(ORIGIN), await connection.start(ORIGIN)];

    if (!first.ok || !second.ok) throw new Error("refused");
    const params = new URL(first.url).searchParams;
    expect(Object.fromEntries([...params].filter(([name]) => !["state", "code_challenge", "nonce"].includes(name)))).toEqual({
      client_id: FAKE_ASSISTANT_CLIENT.clientId,
      redirect_uri: `${ORIGIN}/api/connections/google/callback`,
      response_type: "code",
      scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/drive.readonly openid email",
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
    });
    expect(GOOGLE_ASSISTANT_SCOPES.join(" ")).toBe(params.get("scope"));
    const again = new URL(second.url).searchParams;
    for (const name of ["state", "code_challenge", "nonce"]) {
      expect(params.get(name)).toMatch(/^[\w-]{43,}$/);
      expect(again.get(name)).not.toBe(params.get(name));
    }
    expect(first.attemptId).not.toBe(second.attemptId);
    // The client secret never goes into the URL the browser gets.
    expect(first.url).not.toContain(FAKE_ASSISTANT_CLIENT.clientSecret);
  });

  it("keeps only the refresh token and the account, and hands the token to the Assistant gateway alone; the Assistant restarts with the gateway's address", async () => {
    const { connect, secrets, restarts, card, logged } = await setUp();
    const processEnvBefore = JSON.stringify(process.env);

    const result = await connect({ email: "owner@example.com" });

    expect(result).toEqual({ outcome: "connected", message: "Connected. The Assistant restarted and reads owner@example.com's Gmail, Calendar and Drive, read-only." });
    expect(await secrets.read("google-assistant-refresh")).toMatch(/^1\/\/fake-refresh-/);
    expect(JSON.parse((await secrets.read("google-assistant-grant"))!)).toEqual({ account: "owner@example.com", scopes: READ_SCOPES, grantedAt: "2026-12-04T10:00:00.000Z" });
    expect(restarts).toHaveLength(1);
    expect(restarts[0]).toEqual({
      gateway: {
        holds: { google: true },
        config: {
          key: "sf-gateway-test-key",
          google: { clientId: FAKE_ASSISTANT_CLIENT.clientId, clientSecret: FAKE_ASSISTANT_CLIENT.clientSecret, refreshToken: await secrets.read("google-assistant-refresh") },
        },
      },
      assistant: {
        ASSISTANT_DATA_DIR: "/data",
        ASSISTANT_GATEWAY_URL: "http://127.0.0.1:4100",
        ASSISTANT_GATEWAY_KEY: "sf-gateway-test-key",
        ASSISTANT_GATEWAY_GOOGLE: "1",
      },
    });
    expect(card()).toMatchObject({ state: "connected", details: { account: "owner@example.com", scopes: READ_SCOPES, client: true } });
    expect(logged).toEqual([]);
    // Only the Assistant's process gets it: the factory's own env never holds it.
    const token = (await secrets.read("google-assistant-refresh"))!;
    expect(JSON.stringify(process.env)).toBe(processEnvBefore);
    expect(JSON.stringify(process.env)).not.toContain(token);
  });

  it("shows when the grant ends when the owner said the consent screen is in Testing", async () => {
    const { connection, connect, card } = await setUp();
    await connection.saveClient({ testing: true });

    await connect({ email: "owner@example.com" });

    expect(card().details).toMatchObject({ testing: true, expiresAt: "2026-12-11T10:00:00.000Z" });
  });

  describe("refuses, keeping nothing", () => {
    it("a grant with access beyond reading, saying which, and revokes it with Google", async () => {
      const { connect, secrets, google, restarts, card } = await setUp();

      const result = await connect({ email: "owner@example.com", extraScopes: ["https://www.googleapis.com/auth/gmail.modify"] });

      expect(result).toEqual({
        outcome: "extra-scope",
        extra: ["gmail.modify"],
        message:
          "Google granted more than read-only access (gmail.modify), so the factory refused the grant and revoked it with Google. Remove that access for the client at myaccount.google.com/permissions, then connect again.",
      });
      expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
      expect(google.assistantGrants()).toEqual([{ account: "owner@example.com", state: "revoked" }]);
      expect(restarts).toEqual([]);
      expect(card().state).toBe("not-connected");
    });

    it("a grant missing one of the read-only scopes, and revokes it", async () => {
      const { connect, secrets, google } = await setUp();

      const result = await connect({ email: "owner@example.com", withhold: ["https://www.googleapis.com/auth/drive.readonly"] });

      expect(result.outcome).toBe("missing-scope");
      expect(result.message).toBe("Google didn't grant read-only access to Drive. Connect again and tick every box on Google's consent screen.");
      expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
      expect(google.assistantGrants()).toEqual([{ account: "owner@example.com", state: "revoked" }]);
    });

    it("when the owner cancels on Google's page", async () => {
      const { connect, secrets } = await setUp();

      expect(await connect({ email: "owner@example.com", deny: true })).toMatchObject({ outcome: "denied" });
      expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
    });

    it("a callback whose state isn't the attempt's (someone else's sign-in, forged)", async () => {
      const { connect, secrets, logged } = await setUp();

      const result = await connect({ email: "attacker@example.com" }, (query, attemptId) => {
        query.set("state", "forged-state");
        return { query, attemptId };
      });

      expect(result).toMatchObject({ outcome: "failed" });
      expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
      expect(logged).toEqual(["Google for the Assistant refused: state-mismatch"]);
    });

    it("a code from another attempt, even with this attempt's state: PKCE ties the code to its own attempt", async () => {
      const { connection, google, secrets, logged } = await setUp();
      const mine = await connection.start(ORIGIN);
      const theirs = await connection.start(ORIGIN);
      if (!mine.ok || !theirs.ok) throw new Error("refused");
      const answer = google.authorizeAssistant(new URL(theirs.url).searchParams, { email: "attacker@example.com" });
      if ("error" in answer) throw new Error(answer.error);
      const query = new URL(answer.redirect).searchParams;
      query.set("state", new URL(mine.url).searchParams.get("state")!);

      const result = await connection.finish({ query, attemptId: mine.attemptId });

      expect(result).toMatchObject({ outcome: "failed" });
      expect(logged).toEqual(["Google for the Assistant refused: code-exchange-failed"]);
      expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
    });

    it("a callback without the browser's attempt, one used already, or one older than 10 minutes", async () => {
      const { connection, google, secrets, tick, logged } = await setUp();
      const started = await connection.start(ORIGIN);
      if (!started.ok) throw new Error("refused");
      const answer = google.authorizeAssistant(new URL(started.url).searchParams, { email: "owner@example.com" });
      if ("error" in answer) throw new Error(answer.error);
      const query = new URL(answer.redirect).searchParams;

      expect(await connection.finish({ query, attemptId: undefined })).toMatchObject({ outcome: "expired" });
      expect(await connection.finish({ query, attemptId: "made-up" })).toMatchObject({ outcome: "expired" });
      const late = await connection.start(ORIGIN);
      if (!late.ok) throw new Error("refused");
      tick(11 * 60_000);
      expect(await connection.finish({ query, attemptId: late.attemptId })).toMatchObject({ outcome: "expired" });

      const fresh = await connection.start(ORIGIN);
      if (!fresh.ok) throw new Error("refused");
      const freshAnswer = google.authorizeAssistant(new URL(fresh.url).searchParams, { email: "owner@example.com" });
      if ("error" in freshAnswer) throw new Error(freshAnswer.error);
      const freshQuery = new URL(freshAnswer.redirect).searchParams;
      expect(await connection.finish({ query: freshQuery, attemptId: fresh.attemptId })).toMatchObject({ outcome: "connected" });
      await connection.disconnect();
      // The attempt is spent: the same callback again keeps nothing.
      expect(await connection.finish({ query: freshQuery, attemptId: fresh.attemptId })).toMatchObject({ outcome: "expired" });
      expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
      expect(logged).toEqual(["Google for the Assistant refused: no-attempt", "Google for the Assistant refused: no-attempt", "Google for the Assistant refused: attempt-expired", "Google for the Assistant refused: no-attempt"]);
    });

    it("an account Google hasn't verified, or an ID token that isn't Google's", async () => {
      const { connect, secrets } = await setUp();

      expect(await connect({ email: "owner@example.com", emailVerified: false })).toMatchObject({ outcome: "failed" });
      expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
    });

    it("a grant without a refresh token", async () => {
      const { connect, secrets } = await setUp({
        provider: (google) => ({
          authorizationEndpoint: (origin) => google.authorizationEndpoint(origin),
          signingKey: (kid) => google.signingKey(kid),
          revoke: (token) => google.revoke(token),
          redeemCode: async (exchange) => {
            const grant = await google.redeemCode(exchange);
            if (grant === undefined) return undefined;
            const { refreshToken: _, ...rest } = grant;
            return rest;
          },
        }),
      });

      expect(await connect({ email: "owner@example.com" })).toMatchObject({ outcome: "no-refresh-token" });
      expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
    });
  });

  describe("won't start", () => {
    it("without the owner's client, or from a browser that isn't on the factory's machine", async () => {
      const { connection } = await setUp({ stored: {} });
      expect(await connection.start(ORIGIN)).toEqual({ ok: false, status: 400, error: "Save your Google client's ID and secret first." });

      const withClient = (await setUp()).connection;
      expect(await withClient.start("https://factory.tailnet.ts.net")).toEqual({
        ok: false,
        status: 400,
        error: "Connect Google from a browser on the factory's own machine (http://127.0.0.1): Google sends a Desktop app client back only to loopback.",
      });
    });

    it("while the env file sets Google for the Assistant", async () => {
      const { connection } = await setUp({ env: { ASSISTANT_CONNECTORS: "demo" } });

      expect(await connection.start(ORIGIN)).toMatchObject({ ok: false, status: 409 });
      expect(await connection.saveClient({ clientId: FAKE_ASSISTANT_CLIENT.clientId, clientSecret: "x" })).toMatchObject({ ok: false, status: 409 });
      expect(await connection.disconnect()).toMatchObject({ ok: false, status: 409 });
    });
  });
});

describe("the owner's Google client", () => {
  it("is saved once, checked for shape, and shown as saved without its values", async () => {
    const { connection, secrets, card } = await setUp({ stored: {} });

    expect(await connection.saveClient({ clientId: "", clientSecret: "" })).toEqual({ ok: false, status: 400, error: "Paste the client ID and the client secret." });
    expect(await connection.saveClient({ clientId: "my-client", clientSecret: "s3cret" })).toEqual({
      ok: false,
      status: 400,
      error: "That isn't a Google OAuth client ID: it ends in .apps.googleusercontent.com.",
    });
    expect(await connection.saveClient({ clientId: FAKE_ASSISTANT_CLIENT.clientId, clientSecret: FAKE_ASSISTANT_CLIENT.clientSecret, testing: true })).toEqual({
      ok: true,
      message: "Saved your Google client. Now connect Google.",
    });

    expect(await secrets.read("google-assistant-client-id")).toBe(FAKE_ASSISTANT_CLIENT.clientId);
    expect(await secrets.read("google-assistant-client-secret")).toBe(FAKE_ASSISTANT_CLIENT.clientSecret);
    expect(await secrets.read("google-assistant-testing")).toBe("true");
    expect(card()).toMatchObject({ state: "not-connected", details: { client: true, testing: true } });
    expect(JSON.stringify(card())).not.toContain(FAKE_ASSISTANT_CLIENT.clientSecret);
  });

  it("can't be swapped while connected (the grant belongs to it), but its Testing setting can change", async () => {
    const { connection, connect, card } = await setUp();
    await connect({ email: "owner@example.com" });

    expect(await connection.saveClient({ clientId: "other-client.apps.googleusercontent.com", clientSecret: "other" })).toEqual({
      ok: false,
      status: 409,
      error: "Disconnect Google first: the Assistant's grant belongs to the saved client.",
    });
    expect(await connection.saveClient({ testing: true })).toEqual({ ok: true, message: "Saved: the consent screen is in Testing." });
    expect(card().details).toMatchObject({ testing: true, expiresAt: "2026-12-11T10:00:00.000Z" });
  });

  it("is forgotten on request, when not connected", async () => {
    const { connection, secrets, card } = await setUp();

    expect(await connection.forgetClient()).toEqual({ ok: true, message: "Forgot your Google client." });
    expect(await secrets.read("google-assistant-client-id")).toBeUndefined();
    expect(card()).toMatchObject({ state: "not-connected", details: {} });
  });
});

describe("a grant Google stops taking", () => {
  it("needs attention once the Assistant says Google refused its token, and Reconnect fixes it", async () => {
    const { ports, connect, card, google } = await setUp();
    await connect({ email: "owner@example.com" });

    google.spoilAssistantGrants("revoked");
    ports.assistant.changeConnectors("refused");

    await expect.poll(() => card().state).toBe("needs-attention");
    expect(card()).toMatchObject({
      details: { account: "owner@example.com" },
      problem: "Google refused the Assistant's access: the grant was revoked or has expired. Reconnect to give it a new one.",
    });

    expect(await connect({ email: "owner@example.com" })).toMatchObject({ outcome: "connected" });
    expect(card()).toMatchObject({ state: "connected", details: { account: "owner@example.com" } });
    expect(card()).not.toHaveProperty("problem");
  });

  it("is never Connected while the Assistant says it isn't: a grant kept here but unused needs attention", async () => {
    const { ports, connection, foreman, card } = await setUp({
      stored: { ...CLIENT, "google-assistant-refresh": "1//kept-refresh", "google-assistant-grant": JSON.stringify({ account: "owner@example.com", scopes: READ_SCOPES, grantedAt: "2026-12-04T09:00:00.000Z" }) },
    });
    ports.assistant.restartWithConnectors("not-connected");
    await foreman.refreshAssistantConnectors();

    await connection.report("start");

    expect(card()).toMatchObject({
      state: "needs-attention",
      details: { account: "owner@example.com" },
      problem: "The Assistant says it isn't connected to Google, although its grant is kept here. Reconnect to give it the grant again.",
    });
  });

  it("says when the Assistant isn't connected because its Assistant gateway is down, and follows it back", async () => {
    const { ports, connection, foreman, card, gatewayDown } = await setUp({
      stored: { ...CLIENT, "google-assistant-refresh": "1//kept-refresh", "google-assistant-grant": JSON.stringify({ account: "owner@example.com", scopes: READ_SCOPES, grantedAt: "2026-12-04T09:00:00.000Z" }) },
    });
    ports.assistant.restartWithConnectors("connected");
    await foreman.refreshAssistantConnectors();
    await connection.report("start");
    expect(card().state).toBe("connected");

    // Its gateway stops answering: the Assistant says it isn't connected, and why.
    gatewayDown(true);
    ports.assistant.changeConnectors("not-connected");

    await vi.waitFor(() =>
      expect(card()).toMatchObject({
        state: "needs-attention",
        problem: expect.stringMatching(/^The Assistant gateway, which holds its Google token, isn't running/),
      }),
    );
    gatewayDown(false);
    ports.assistant.changeConnectors("connected");
    await vi.waitFor(() => expect(card().state).toBe("connected"));
  });
});

describe("the Google card's history", () => {
  it("records each connect and disconnect, saying which, and what the Assistant says only when it changes the card", async () => {
    const { connection, connect, ports, events } = await setUp();

    await connect({ email: "owner@example.com" });
    ports.assistant.changeConnectors("refused");
    await expect.poll(() => events.filter((event) => event.type === "ConnectionChanged").length).toBe(2);
    ports.assistant.changeConnectors("refused");
    await connection.disconnect();

    expect(events.flatMap((event) => (event.type === "ConnectionChanged" ? [`${event.reason}: ${event.connection.state}`] : []))).toEqual([
      "connected: connected",
      "refused: needs-attention",
      "disconnected: not-connected",
    ]);
  });
});

describe("disconnecting Google", () => {
  it("revokes the grant with Google, deletes the token, keeps the client, and restarts the Assistant without it", async () => {
    const { connection, connect, google, secrets, restarts, card } = await setUp();
    await connect({ email: "owner@example.com" });

    const result = await connection.disconnect();

    expect(result).toEqual({ ok: true, message: "Disconnected. Google revoked the Assistant's access, and its token is deleted." });
    expect(google.assistantGrants()).toEqual([{ account: "owner@example.com", state: "revoked" }]);
    expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
    expect(await secrets.read("google-assistant-grant")).toBeUndefined();
    expect(await secrets.read("google-assistant-client-id")).toBe(FAKE_ASSISTANT_CLIENT.clientId);
    expect(restarts.at(-1)).toEqual({ assistant: { ASSISTANT_DATA_DIR: "/data" } });
    expect(card()).toMatchObject({ state: "not-connected", details: { client: true } });
  });

  it("still deletes the token when Google can't be reached, and says how to revoke it by hand", async () => {
    const { connection, connect, secrets } = await setUp({
      provider: (google) => ({
        authorizationEndpoint: (origin) => google.authorizationEndpoint(origin),
        signingKey: (kid) => google.signingKey(kid),
        redeemCode: (exchange) => google.redeemCode(exchange),
        revoke: async () => "failed",
      }),
    });
    await connect({ email: "owner@example.com" });

    expect(await connection.disconnect()).toEqual({
      ok: true,
      message: "Disconnected and deleted the token, but Google didn't confirm the revoke. Remove the access at myaccount.google.com/permissions.",
    });
    expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
  });
});

describe("the granted scopes", () => {
  it("are the three read-only ones, with who the owner is", () => {
    expect(grantedScopes(`openid https://www.googleapis.com/auth/userinfo.email ${READ_SCOPES.join(" ")}`)).toEqual({ ok: true, scopes: READ_SCOPES });
    expect(grantedScopes(`email openid ${READ_SCOPES.join(" ")}`)).toEqual({ ok: true, scopes: READ_SCOPES });
  });

  it.each([
    ["https://www.googleapis.com/auth/gmail.modify", "gmail.modify"],
    ["https://www.googleapis.com/auth/drive", "drive"],
    ["https://www.googleapis.com/auth/userinfo.profile", "userinfo.profile"],
    ["https://mail.google.com/", "https://mail.google.com/"],
  ])("refuse anything beyond them: %s", (extra, named) => {
    expect(grantedScopes(`${READ_SCOPES.join(" ")} openid ${extra}`)).toEqual({ ok: false, outcome: "extra-scope", scopes: [named] });
  });

  it("refuse a grant missing a read-only scope", () => {
    expect(grantedScopes(`openid email ${READ_SCOPES.slice(0, 2).join(" ")}`)).toEqual({ ok: false, outcome: "missing-scope", scopes: ["Drive"] });
  });
});

describe("where the Assistant's process sends its Google token", () => {
  it("is the fake Google only while the factory runs with it: otherwise the address is dropped from the Assistant's env", () => {
    const env = { ASSISTANT_GOOGLE_REFRESH_TOKEN: "1//t", ASSISTANT_GOOGLE_API_BASE: "http://127.0.0.1:3555/api/fake-google/assistant" };

    expect(assistantLaunchEnv(env)).toEqual({ ASSISTANT_GOOGLE_REFRESH_TOKEN: "1//t" });
    expect(assistantLaunchEnv({ ...env, FACTORY_FAKE_GOOGLE_ASSISTANT: "1" })).toMatchObject(env);
  });

  it("is never a fake Anthropic: the factory has none, so that address is always dropped", () => {
    const env = { ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-t", ASSISTANT_ANTHROPIC_API_BASE: "http://127.0.0.1:9999" };

    expect(assistantLaunchEnv(env)).toEqual({ ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-t" });
    expect(assistantLaunchEnv({ ...env, FACTORY_FAKE_GOOGLE_ASSISTANT: "1" })).toEqual({ ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-t", FACTORY_FAKE_GOOGLE_ASSISTANT: "1" });
  });
});

describe("no secret leaves the Google connection", () => {
  it("puts no client secret, refresh, access or ID token in events, the event log, the checkpoint, a log line, an answer or the card", async () => {
    const { connection, connect, ports, events, google, logged, card, foreman } = await setUp({ stored: {} });
    const answers: unknown[] = [];
    answers.push(await connection.saveClient({ clientId: FAKE_ASSISTANT_CLIENT.clientId, clientSecret: FAKE_ASSISTANT_CLIENT.clientSecret, testing: true }));
    answers.push(await connect({ email: "owner@example.com" }));
    answers.push(await connect({ email: "owner@example.com", extraScopes: ["https://www.googleapis.com/auth/drive"] }));
    answers.push(await connect({ email: "x@example.com" }, (query, attemptId) => (query.set("state", "forged"), { query, attemptId })));
    ports.assistant.changeConnectors("refused");
    answers.push(await connect({ email: "owner@example.com" }));
    answers.push(await connection.disconnect());
    await foreman.execute({ type: "StartOrder", request: "Checkpoint this", targetRepo: "kobikis/example-app" });

    const secrets = [FAKE_ASSISTANT_CLIENT.clientSecret, ...google.issuedAssistantTokens(), ...google.issuedIdTokens()];
    expect(secrets.length).toBeGreaterThan(5);
    const everything = JSON.stringify({ answers, events, eventLog: await ports.eventLog.read(), checkpoint: ports.stateStore.text, logged, card: card() });
    expect(ports.stateStore.text).toBeDefined();
    expect(events.some((event) => event.type === "ConnectionChanged")).toBe(true);
    for (const secret of secrets) expect(everything).not.toContain(secret);
  });
});
