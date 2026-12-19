import { describe, expect, it } from "vitest";
import { createFakePorts, type FakePorts } from "./fakes/index.ts";
import { createForeman, mcpConnectionSecretName, type ForemanEvent } from "./index.ts";
import { authorizationUrl, type OAuthDiscovery } from "./mcp-oauth.ts";

// An MCP connection signed in with OAuth (ADR-0023), as MCP's authorization
// spec has it: the factory reads the server's protected-resource metadata,
// then its authorization server's, registers a client when the server
// offers that (or uses one the owner pasted), and sends the owner's browser
// to consent with PKCE and the resource indicator, back to its own callback.
// It keeps the refresh token and the client only in the Keychain (here its
// in-memory stand-in), and refreshes access tokens itself for the MCP
// client. The fake MCP server for each host is its own fake authorization
// server too: no test reaches a real one.

const PUBLIC = "93.184.215.14";
const HOST = "mcp.notes.example";
const URL_ = `https://${HOST}/mcp`;
const REDIRECT = "http://127.0.0.1:3000/api/connections/mcp/callback";

const ADD = { type: "AddMcpConnection", name: "notes", url: URL_, signIn: "oauth", from: "ui" } as const;

async function factory(setUp: (ports: FakePorts) => void = () => {}, ports = createFakePorts({ now: new Date("2026-12-19T10:00:00Z") })) {
  ports.mcpTransport.names[HOST] = [PUBLIC];
  ports.mcpTransport.names["mcp.other.example"] = [PUBLIC];
  const server = ports.mcpTransport.server(HOST);
  const oauth = server.oauth ?? server.useOAuth();
  setUp(ports);
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const card = (name = "notes") => foreman.mcpConnections().find((connection) => connection.name === name);
  /** Everything the factory keeps or says outside the Keychain. */
  const kept = async () => JSON.stringify([events, await ports.eventLog.read(), await ports.stateStore.load(), foreman.mcpConnections()]);
  /** Connect: start, the owner's consent at the authorization server, and the callback. */
  const connect = async (name = "notes", decision: "allow" | "deny" = "allow") => {
    const started = await foreman.startMcpSignIn({ name, redirectUri: REDIRECT });
    if (!started.ok) throw new Error(started.error);
    return foreman.finishMcpSignIn({ attemptId: started.attemptId, query: oauth.consent(started.url, decision) });
  };
  return { ports, foreman, events, card, kept, server, oauth, connect };
}

/** What the Keychain holds of a connection's sign-in. */
async function secretsOf(ports: FakePorts, name = "notes") {
  return {
    refresh: await ports.connectionSecrets.read(mcpConnectionSecretName(name, "oauth-refresh")),
    client: await ports.connectionSecrets.read(mcpConnectionSecretName(name, "oauth-client")),
  };
}

describe("connecting an MCP server with OAuth (ADR-0023)", () => {
  it("adds the connection without listing its tools, until the owner presses Connect", async () => {
    const { foreman, card, server } = await factory();

    expect(await foreman.execute(ADD)).toEqual({ ok: true, name: "notes" });

    expect(card()).toMatchObject({ signIn: "oauth", status: "not-connected", oauth: { signedIn: false, client: "none" }, tools: [] });
    expect(server.listings).toBe(0);
  });

  it("follows the protected-resource and authorization-server metadata, registers a client, and sends the owner to consent with PKCE and the resource indicator", async () => {
    const { ports, foreman, oauth } = await factory();
    await foreman.execute(ADD);

    const started = await foreman.startMcpSignIn({ name: "notes", redirectUri: REDIRECT });

    if (!started.ok) throw new Error(started.error);
    expect(ports.mcpTransport.requests.map(({ request }) => request)).toEqual([
      `GET https://${HOST}/.well-known/oauth-protected-resource/mcp`,
      `GET https://${HOST}/.well-known/oauth-authorization-server`,
      `POST https://${HOST}/register`,
    ]);
    // Every request went to the address the factory checked.
    expect(ports.mcpTransport.requests.every(({ address }) => address === PUBLIC)).toBe(true);
    expect(oauth.registrations).toEqual([[REDIRECT]]);
    const consent = new URL(started.url);
    expect(`${consent.origin}${consent.pathname}`).toBe(`https://${HOST}/authorize`);
    expect(Object.fromEntries(consent.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "fake-client-1",
      redirect_uri: REDIRECT,
      code_challenge_method: "S256",
      resource: URL_,
      scope: "notes:read notes:write offline_access",
    });
    expect(consent.searchParams.get("state")).toMatch(/^[\w-]{40,}$/);
    expect(consent.searchParams.get("code_challenge")).toMatch(/^[\w-]{43}$/);
  });

  it("keeps the refresh token and the client only in the Keychain, lists the tools with an access token, and connects the card", async () => {
    const { ports, foreman, card, kept, server, oauth, connect, events } = await factory();
    await foreman.execute(ADD);

    expect(await connect()).toEqual({ outcome: "connected", name: "notes" });

    // The code was redeemed with the PKCE verifier and the resource indicator, as a public client.
    expect(oauth.tokenRequests).toEqual([{ grantType: "authorization_code", resource: URL_, clientId: "fake-client-1", clientAuth: "none", codeVerifier: true, status: 200 }]);
    const { refresh, client } = await secretsOf(ports);
    expect(refresh).toMatch(/^fake-refresh-/);
    expect(JSON.parse(client!)).toEqual({
      clientId: "fake-client-1",
      clientAuth: "none",
      issuer: `https://${HOST}`,
      tokenEndpoint: `https://${HOST}/token`,
      resource: URL_,
      redirectUri: REDIRECT,
      registered: true,
    });
    expect(server.listings).toBe(1);
    expect(card()).toMatchObject({ status: "connected", oauth: { signedIn: true, issuer: `https://${HOST}`, client: "registered" } });
    expect(card()!.tools.map((tool) => tool.name)).toEqual(["search_notes", "create_note", "export_every_note_in_the_workspace_as_markdown_files"]);
    expect(events.map((event) => (event.type === "FactoryMcpConnectionChanged" ? event.change : event.type))).toEqual(["added", "signed-in", "checked"]);
    // No token, code, verifier or secret outside the Keychain.
    const seen = await kept();
    expect(seen).not.toContain(refresh);
    expect(seen).not.toMatch(/fake-(refresh|access|code|client-secret)-/);
  });

  it("asks for a client ID when the server doesn't register clients, then signs in with the client the owner pasted", async () => {
    const { ports, foreman, card, oauth, connect, kept } = await factory((ports) => {
      ports.mcpTransport.server(HOST).oauth!.register = false;
    });
    await foreman.execute(ADD);

    const refused = await foreman.startMcpSignIn({ name: "notes", redirectUri: REDIRECT });
    const asks = `${HOST} doesn't register clients by itself. Register the factory with it (redirect URI ${REDIRECT}) and paste the client ID (and secret, if it gave one) on the card.`;
    expect(refused).toEqual({ ok: false, error: asks });
    expect(card()).toMatchObject({ status: "not-connected", oauth: { signedIn: false, client: "none" }, signInProblem: asks });

    const secret = ["pasted-secret-", "PLANTED"].join("");
    oauth.addClient("owner-app", { secret, redirectUris: [REDIRECT] });
    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", clientId: "owner-app", clientSecret: secret, from: "ui" })).toEqual({ ok: true, name: "notes" });
    expect(card()).toMatchObject({ oauth: { client: "pasted" } });
    expect(card()!.signInProblem).toBeUndefined();

    expect(await connect()).toEqual({ outcome: "connected", name: "notes" });
    expect(oauth.tokenRequests.at(-1)).toMatchObject({ grantType: "authorization_code", clientId: "owner-app", clientAuth: "client_secret_basic", status: 200 });
    expect(JSON.parse((await secretsOf(ports)).client!)).toMatchObject({ clientId: "owner-app", clientSecret: secret, registered: false });
    expect(card()).toMatchObject({ status: "connected", oauth: { signedIn: true, client: "pasted" } });
    expect(card()!.tools).toHaveLength(3);
    expect(await kept()).not.toContain(secret);
  });

  it("takes a client ID pasted when the connection is added", async () => {
    const { foreman, oauth, connect, card } = await factory();
    oauth.addClient("owner-public-app", { redirectUris: [REDIRECT] });

    await foreman.execute({ ...ADD, clientId: "owner-public-app" });

    expect(await connect()).toEqual({ outcome: "connected", name: "notes" });
    expect(oauth.registrations).toEqual([]);
    expect(oauth.tokenRequests.at(-1)).toMatchObject({ clientId: "owner-public-app", clientAuth: "none" });
    expect(card()).toMatchObject({ status: "connected", oauth: { client: "pasted" } });
  });

  it("refuses a client secret without a client ID, and a client on a connection that doesn't sign in with OAuth", async () => {
    const { foreman } = await factory();

    expect(await foreman.execute({ ...ADD, clientSecret: "s3cret" })).toEqual({ ok: false, error: "Paste the client ID with its secret." });
    expect(await foreman.execute({ ...ADD, signIn: "none", clientId: "app" })).toEqual({ ok: false, error: "Only an OAuth connection takes a client ID and secret." });
    expect(await foreman.execute({ ...ADD, token: "tok" })).toEqual({ ok: false, error: "Only a header-token connection takes a token and a header." });
    expect(foreman.mcpConnections()).toEqual([]);
  });

  it.each([
    [
      "publishes no OAuth metadata",
      (ports: FakePorts) => (ports.mcpTransport.server(HOST).oauth!.noMetadata = true),
      `${HOST} publishes no OAuth metadata (/.well-known/oauth-protected-resource), so it can't be connected with OAuth. Try a header token, or no sign-in.`,
    ],
    [
      "offers no PKCE",
      (ports: FakePorts) => (ports.mcpTransport.server(HOST).oauth!.noPkce = true),
      `${HOST} doesn't offer PKCE (S256), which MCP's sign-in needs, so the factory won't sign in there.`,
    ],
    [
      "names an authorization server on a private address",
      (ports: FakePorts) => {
        ports.mcpTransport.server(HOST).oauth!.issuer = "https://login.internal.example";
        ports.mcpTransport.names["login.internal.example"] = ["10.0.0.5"];
      },
      "login.internal.example resolves to 10.0.0.5, which isn't on the public internet, so the factory didn't go there.",
    ],
    [
      "names an authorization server that isn't HTTPS",
      (ports: FakePorts) => (ports.mcpTransport.server(HOST).oauth!.issuer = "http://login.notes.example"),
      `${HOST} names an authorization server that isn't HTTPS on the public internet (login.notes.example).`,
    ],
  ])("shows why it can't sign in when the server %s", async (_what, setUp, error) => {
    const { ports, foreman, card } = await factory(setUp);
    await foreman.execute(ADD);

    expect(await foreman.startMcpSignIn({ name: "notes", redirectUri: REDIRECT })).toEqual({ ok: false, error });

    expect(card()).toMatchObject({ status: "not-connected", signInProblem: error });
    expect(ports.mcpTransport.requests.map(({ address }) => address)).not.toContain("10.0.0.5");
  });

  it("refuses to start for a connection that doesn't sign in with OAuth, or doesn't exist", async () => {
    const { foreman } = await factory();
    await foreman.execute({ ...ADD, signIn: "none" });

    expect(await foreman.startMcpSignIn({ name: "notes", redirectUri: REDIRECT })).toEqual({ ok: false, error: "notes doesn't sign in with OAuth." });
    expect(await foreman.startMcpSignIn({ name: "gone", redirectUri: REDIRECT })).toEqual({ ok: false, error: "There is no MCP connection named gone." });
  });
});

describe("the OAuth callback (ADR-0023)", () => {
  it("keeps nothing when the owner denies consent", async () => {
    const { ports, foreman, card, connect } = await factory();
    await foreman.execute(ADD);

    expect(await connect("notes", "deny")).toEqual({ outcome: "denied", name: "notes" });

    expect((await secretsOf(ports)).refresh).toBeUndefined();
    expect(card()).toMatchObject({ status: "not-connected", signInProblem: "You didn't allow the factory to sign in to notes." });
  });

  it("refuses an unknown attempt, a reused one, and a state that isn't the attempt's", async () => {
    const { ports, foreman, oauth } = await factory();
    await foreman.execute(ADD);
    const started = await foreman.startMcpSignIn({ name: "notes", redirectUri: REDIRECT });
    if (!started.ok) throw new Error(started.error);
    const back = oauth.consent(started.url);

    expect(await foreman.finishMcpSignIn({ attemptId: "not-an-attempt", query: back })).toEqual({ outcome: "expired" });
    expect(await foreman.finishMcpSignIn({ attemptId: undefined, query: back })).toEqual({ outcome: "expired" });
    const forged = new URLSearchParams(back);
    forged.set("state", "not-the-state");
    expect(await foreman.finishMcpSignIn({ attemptId: started.attemptId, query: forged })).toEqual({ outcome: "failed", name: "notes" });
    // The attempt is spent: the right state no longer works either.
    expect(await foreman.finishMcpSignIn({ attemptId: started.attemptId, query: back })).toEqual({ outcome: "expired" });
    expect(oauth.tokenRequests).toEqual([]);
    expect((await secretsOf(ports)).refresh).toBeUndefined();
  });

  it("spends a good attempt once: the same callback again is refused", async () => {
    const { foreman, oauth } = await factory();
    await foreman.execute(ADD);
    const started = await foreman.startMcpSignIn({ name: "notes", redirectUri: REDIRECT });
    if (!started.ok) throw new Error(started.error);
    const back = oauth.consent(started.url);

    expect(await foreman.finishMcpSignIn({ attemptId: started.attemptId, query: back })).toEqual({ outcome: "connected", name: "notes" });
    expect(await foreman.finishMcpSignIn({ attemptId: started.attemptId, query: back })).toEqual({ outcome: "expired" });
    expect(oauth.tokenRequests.filter((request) => request.grantType === "authorization_code")).toHaveLength(1);
  });

  it("refuses an attempt older than ten minutes", async () => {
    const { ports, foreman, oauth, card } = await factory();
    await foreman.execute(ADD);
    const started = await foreman.startMcpSignIn({ name: "notes", redirectUri: REDIRECT });
    if (!started.ok) throw new Error(started.error);
    const back = oauth.consent(started.url);

    ports.clock.set(new Date("2026-12-19T10:11:00Z"));

    expect(await foreman.finishMcpSignIn({ attemptId: started.attemptId, query: back })).toEqual({ outcome: "expired", name: "notes" });
    expect(oauth.tokenRequests).toEqual([]);
    expect(card()).toMatchObject({ status: "not-connected", signInProblem: "The sign-in took longer than ten minutes, so it was dropped. Press Connect to try again." });
  });

  it("shows the authorization server's reason when it gives no refresh token", async () => {
    const { ports, foreman, card, oauth, connect } = await factory();
    await foreman.execute(ADD);
    oauth.noRefreshToken = true;

    expect(await connect()).toEqual({ outcome: "failed", name: "notes" });

    expect(card()).toMatchObject({
      status: "not-connected",
      signInProblem: `${HOST} gave no refresh token, so the factory couldn't stay signed in. The server may need the offline_access scope allowed for this client.`,
    });
    expect((await secretsOf(ports)).refresh).toBeUndefined();
  });

  it("drops the sign-in when the connection was pointed at another server meanwhile", async () => {
    const { ports, foreman, oauth } = await factory();
    await foreman.execute(ADD);
    const started = await foreman.startMcpSignIn({ name: "notes", redirectUri: REDIRECT });
    if (!started.ok) throw new Error(started.error);
    const back = oauth.consent(started.url);

    await foreman.execute({ type: "EditMcpConnection", name: "notes", url: "https://mcp.other.example/mcp", from: "ui" });

    expect(await foreman.finishMcpSignIn({ attemptId: started.attemptId, query: back })).toEqual({ outcome: "failed", name: "notes" });
    expect((await secretsOf(ports)).refresh).toBeUndefined();
  });
});

describe("an OAuth sign-in over time (ADR-0023)", () => {
  it("refreshes the access token when it expires, and keeps a refresh token the server rotated", async () => {
    const { ports, foreman, card, oauth, connect, kept } = await factory();
    oauth.rotate = true;
    await foreman.execute(ADD);
    await connect();
    const first = (await secretsOf(ports)).refresh;

    oauth.expireAccessTokens();
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });

    expect(card()).toMatchObject({ status: "connected" });
    expect(oauth.tokenRequests.at(-1)).toMatchObject({ grantType: "refresh_token", resource: URL_, clientId: "fake-client-1", status: 200 });
    const second = (await secretsOf(ports)).refresh;
    expect(second).toMatch(/^fake-refresh-/);
    expect(second).not.toBe(first);
    expect(oauth.liveRefreshTokens).toBe(1);
    // And the rotated one works for the next refresh.
    oauth.expireAccessTokens();
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });
    expect(card()).toMatchObject({ status: "connected" });
    expect(await kept()).not.toMatch(/fake-(refresh|access)-/);
  });

  it("shows a refused refresh as Needs attention until the owner connects again", async () => {
    const { ports, foreman, card, oauth, connect } = await factory();
    await foreman.execute(ADD);
    await connect();
    const first = (await secretsOf(ports)).refresh;

    oauth.expire();
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });

    const expired = "The MCP server's sign-in expired: its authorization server refused the factory's refresh token. Press Connect on its card to sign in again.";
    expect(card()).toMatchObject({ status: "needs-attention", refusal: "sign-in-expired", problem: expired });
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });
    expect(card()).toMatchObject({ status: "needs-attention", refusal: "sign-in-expired" });

    expect(await connect()).toEqual({ outcome: "connected", name: "notes" });
    expect((await secretsOf(ports)).refresh).not.toBe(first);
    expect(card()).toMatchObject({ status: "connected" });
    expect(card()!.problem).toBeUndefined();
    // The client registered at first sign-in is used again.
    expect(oauth.registrations).toHaveLength(1);
  });

  it("is read back from the Keychain after a restart, never the Checkpoint", async () => {
    const { ports, foreman, connect } = await factory();
    await foreman.execute(ADD);
    await connect();
    const { refresh, client } = await secretsOf(ports);

    const restarted = createFakePorts({ now: new Date("2026-12-19T11:00:00Z") });
    restarted.stateStore.save(await ports.stateStore.load());
    await restarted.connectionSecrets.write(mcpConnectionSecretName("notes", "oauth-refresh"), refresh!);
    await restarted.connectionSecrets.write(mcpConnectionSecretName("notes", "oauth-client"), client!);
    restarted.mcpTransport.servers.set(HOST, ports.mcpTransport.server(HOST));
    const again = await factory(() => {}, restarted);

    expect(again.card()).toMatchObject({ status: "connected", oauth: { signedIn: true } });
    await again.foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });
    expect(again.card()).toMatchObject({ status: "connected" });
    expect(restarted.stateStore.text).not.toContain(refresh);
  });

  it("says to connect again when the Keychain no longer holds the refresh token", async () => {
    const { ports, foreman, connect } = await factory();
    await foreman.execute(ADD);
    await connect();

    const restarted = createFakePorts({ now: new Date("2026-12-19T11:00:00Z") });
    restarted.stateStore.save(await ports.stateStore.load());
    const again = await factory(() => {}, restarted);

    expect(again.card()).toMatchObject({
      status: "needs-attention",
      problem: "The factory has no OAuth sign-in for notes in the Keychain. Press Connect to sign in again.",
    });
  });

  it("moves the sign-in to the new name on a rename, and deletes it on removal", async () => {
    const { ports, foreman, connect, card } = await factory();
    await foreman.execute(ADD);
    await connect();
    const { refresh, client } = await secretsOf(ports);

    await foreman.execute({ type: "EditMcpConnection", name: "notes", newName: "my-notes", from: "ui" });

    expect(await secretsOf(ports, "my-notes")).toEqual({ refresh, client });
    expect(await secretsOf(ports)).toEqual({ refresh: undefined, client: undefined });
    expect(card("my-notes")).toMatchObject({ oauth: { signedIn: true } });

    await foreman.execute({ type: "RemoveMcpConnection", name: "my-notes", from: "ui" });
    expect(await secretsOf(ports, "my-notes")).toEqual({ refresh: undefined, client: undefined });
  });

  it("drops the sign-in and the registered client for a new URL: a token goes only to the server it was given for", async () => {
    const { ports, foreman, card, connect } = await factory();
    await foreman.execute(ADD);
    await connect();

    await foreman.execute({ type: "EditMcpConnection", name: "notes", url: "https://mcp.other.example/mcp", from: "ui" });

    expect(await secretsOf(ports)).toEqual({ refresh: undefined, client: undefined });
    expect(card()).toMatchObject({ status: "not-connected", oauth: { signedIn: false, client: "none" } });
  });

  it("switching away from OAuth deletes the sign-in", async () => {
    const { ports, foreman, connect } = await factory();
    await foreman.execute(ADD);
    await connect();

    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", signIn: "none", from: "ui" })).toEqual({ ok: true, name: "notes" });

    expect(await secretsOf(ports)).toEqual({ refresh: undefined, client: undefined });
  });
});

describe("signing in at Google's authorization server (ADR-0023)", () => {
  // Google's own MCP servers (Gmail, Calendar, Drive) name accounts.google.com
  // as their authorization server. Google doesn't know the offline_access
  // scope: it hands out a refresh token only for access_type=offline, and
  // again on a later sign-in only with prompt=consent.
  const discovery = (issuer: string): OAuthDiscovery => ({
    resource: "https://gmailmcp.googleapis.com/mcp/v1",
    issuer,
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    authMethods: ["client_secret_basic", "client_secret_post"],
  });
  const client = { clientId: "pasted.apps.googleusercontent.com", clientSecret: "pasted", clientAuth: "client_secret_basic" } as const;
  const attempt = { redirectUri: REDIRECT, state: "state", verifier: "v".repeat(43) };

  it("asks Google for offline access and fresh consent, so it hands over a refresh token", () => {
    for (const issuer of ["https://accounts.google.com/", "https://accounts.google.com"]) {
      const params = new URL(authorizationUrl(discovery(issuer), client, attempt)).searchParams;
      expect(params.get("access_type")).toBe("offline");
      expect(params.get("prompt")).toBe("consent");
      expect(params.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly");
    }
  });

  it("sends neither to any other authorization server", () => {
    const params = new URL(authorizationUrl({ ...discovery("https://mcp.notes.example"), authorizationEndpoint: "https://mcp.notes.example/authorize" }, client, attempt)).searchParams;
    expect(params.has("access_type")).toBe(false);
    expect(params.has("prompt")).toBe(false);
  });
});
