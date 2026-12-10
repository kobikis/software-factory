import { createHash, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { FakeOAuthServer } from "@software-factory/foreman/fake-oauth";
import { FakeMcpServer, FAKE_MCP_TOOLS, startFakeMcpServer } from "../fake-mcp.ts";
import { checkMcpConnections, type GatewayMcpConnection, type GatewayMcpOAuthCredential, type McpOAuthClientAuth } from "../gateway-protocol.ts";
import { startGateway, type RunningGateway } from "./gateway.ts";
import type { McpRefreshTokenRenewal } from "./mcp-oauth.ts";
import type { McpSignInRefused } from "../gateway-protocol.ts";
import { loopbackMcpTransport } from "./mcp-transport.ts";

// An OAuth MCP connection at the Assistant gateway (ADR-0017): the factory
// hands the gateway only the refresh token and its client. The gateway
// trades them at the token endpoint for an access token for the
// connection's resource, signs in to the MCP server with it as a bearer
// token, and refreshes it itself. A refused refresh is `sign-in-expired`. A
// fake authorization server and a fake MCP server stand in for the real
// ones, on loopback through the gateway's real (test-only) transport.

const KEY = "gateway-key-mcp-oauth-0123456789";
const URL_ = "https://mcp.notes.example/mcp";
const TOKEN_ENDPOINT = "https://mcp.notes.example/token";
const REDIRECT = "http://127.0.0.1:3000/api/connections/mcp/callback";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** A secret made at run time, so no real one is ever in the source. */
function planted(kind: string): string {
  return [kind, "-PLANTED", randomUUID().replaceAll("-", "")].join("");
}

/** The fake MCP server with its authorization server, on loopback. */
async function server() {
  const fake = new FakeMcpServer();
  const oauth = fake.useOAuth();
  const started = await startFakeMcpServer(fake);
  closers.push(() => started.close());
  return { fake, oauth, base: started.url };
}

/** The owner's consent and the code exchange, as the factory does them: the credential it would hand the gateway. */
function signIn(oauth: FakeOAuthServer, clientAuth: McpOAuthClientAuth = "none"): GatewayMcpOAuthCredential {
  const clientId = `owner-app-${randomUUID()}`;
  const clientSecret = clientAuth === "none" ? undefined : planted("client-secret");
  oauth.addClient(clientId, { ...(clientSecret !== undefined && { secret: clientSecret }), redirectUris: [REDIRECT], auth: clientAuth });
  const verifier = planted("verifier");
  const authorize = new URL("https://mcp.notes.example/authorize");
  for (const [name, value] of Object.entries({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    state: "state-1",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: URL_,
  })) {
    authorize.searchParams.set(name, value);
  }
  const code = oauth.consent(authorize.toString()).get("code")!;
  const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier, resource: URL_, client_id: clientId });
  if (clientAuth === "client_secret_post") form.set("client_secret", clientSecret!);
  const headers: Record<string, string> =
    clientAuth === "client_secret_basic" ? { authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}` } : {};
  if (clientAuth === "client_secret_basic") form.delete("client_id");
  const answer = oauth.handle({ method: "POST", url: TOKEN_ENDPOINT, headers, body: form.toString() })!;
  const refreshToken = (JSON.parse(answer.body) as { refresh_token: string }).refresh_token;
  oauth.tokenRequests.length = 0;
  return { kind: "oauth", refreshToken, tokenEndpoint: TOKEN_ENDPOINT, resource: URL_, clientId, ...(clientSecret !== undefined && { clientSecret }), clientAuth };
}

function connection(credential: GatewayMcpOAuthCredential | undefined, fields: Partial<GatewayMcpConnection> = {}): GatewayMcpConnection {
  return { name: "notes", url: URL_, signIn: "oauth", enabled: true, tools: [], ...(credential !== undefined && { credential }), ...fields };
}

async function gateway(
  mcp: readonly GatewayMcpConnection[],
  base: string,
  extra: { logs?: string[]; renewals?: McpRefreshTokenRenewal[]; refused?: McpSignInRefused[]; now?: () => number; resolve?: (host: string) => readonly string[] } = {},
): Promise<RunningGateway> {
  const loopback = loopbackMcpTransport(base);
  const transport = extra.resolve === undefined ? loopback : { ...loopback, resolve: async (host: string) => extra.resolve!(host) };
  const running = await startGateway(
    { key: KEY, mcp },
    {
      log: (line) => extra.logs?.push(line),
      mcp: transport,
      ...(extra.now !== undefined && { now: extra.now }),
      onMcpRefreshTokenRenewed: (renewal) => extra.renewals?.push(renewal),
      onMcpSignInRefused: (refused) => extra.refused?.push(refused),
    },
  );
  closers.push(() => running.close());
  return running;
}

describe("the gateway signs in to an OAuth MCP connection (ADR-0017)", () => {
  it("trades the refresh token for an access token for the connection's resource, and lists the tools with it as a bearer token", async () => {
    const { fake, oauth, base } = await server();
    const credential = signIn(oauth);
    const running = await gateway([connection(credential)], base);

    expect(await running.listMcpTools("notes")).toMatchObject({ ok: true, tools: FAKE_MCP_TOOLS });

    expect(oauth.tokenRequests).toEqual([{ grantType: "refresh_token", resource: URL_, clientId: credential.clientId, clientAuth: "none", codeVerifier: false, status: 200 }]);
    const mcpRequests = fake.seen.filter((request) => request.rpc !== undefined || request.method === "DELETE");
    expect(mcpRequests.map((request) => request.rpc ?? request.method)).toEqual(["initialize", "notifications/initialized", "tools/list", "DELETE"]);
    // Every MCP request carried the access token, never the refresh token.
    expect(mcpRequests.every((request) => oauth.accepts(request.authorization))).toBe(true);
    expect(JSON.stringify(fake.seen)).not.toContain(credential.refreshToken);
  });

  it.each(["client_secret_basic", "client_secret_post"] as const)("proves the client with its secret as %s", async (clientAuth) => {
    const { oauth, base } = await server();
    const running = await gateway([connection(signIn(oauth, clientAuth))], base);

    expect(await running.listMcpTools("notes")).toMatchObject({ ok: true });

    expect(oauth.tokenRequests).toMatchObject([{ grantType: "refresh_token", clientAuth, status: 200 }]);
  });

  it("keeps the access token until it nears its end, then refreshes again", async () => {
    const { oauth, base } = await server();
    let clock = Date.parse("2026-12-10T10:00:00Z");
    const running = await gateway([connection(signIn(oauth))], base, { now: () => clock });

    await running.listMcpTools("notes");
    await running.listMcpTools("notes");
    expect(oauth.tokenRequests).toHaveLength(1);

    // The fake's tokens last an hour; the gateway stops a minute early.
    clock += 59 * 60_000 + 1;
    expect(await running.listMcpTools("notes")).toMatchObject({ ok: true });
    expect(oauth.tokenRequests).toHaveLength(2);
  });

  it("refreshes once more when the server no longer takes the access token it held", async () => {
    const { oauth, base } = await server();
    const running = await gateway([connection(signIn(oauth))], base);
    await running.listMcpTools("notes");

    oauth.expireAccessTokens();

    expect(await running.listMcpTools("notes")).toMatchObject({ ok: true, tools: FAKE_MCP_TOOLS });
    expect(oauth.tokenRequests).toHaveLength(2);
  });

  it("says the sign-in expired when the authorization server refuses the refresh token, and never reaches the MCP server", async () => {
    const { fake, oauth, base } = await server();
    const running = await gateway([connection(signIn(oauth))], base);
    oauth.expire();

    expect(await running.listMcpTools("notes")).toEqual({
      ok: false,
      refusal: "sign-in-expired",
      reason: "The MCP server's sign-in expired: its authorization server refused the Assistant's refresh token. Press Connect on its card to sign in again.",
    });
    expect(fake.seen.filter((request) => request.rpc !== undefined)).toEqual([]);
  });

  it("uses the refresh token a rotating server hands it, and hands it back to the factory, even before the factory's set carries it", async () => {
    const { oauth, base } = await server();
    oauth.rotate = true;
    const credential = signIn(oauth);
    let clock = Date.parse("2026-12-10T10:00:00Z");
    const renewals: McpRefreshTokenRenewal[] = [];
    const running = await gateway([connection(credential)], base, { renewals, now: () => clock });

    expect(await running.listMcpTools("notes")).toMatchObject({ ok: true });
    expect(renewals).toEqual([{ name: "notes", refreshToken: expect.stringMatching(/^fake-refresh-/), replaces: credential.refreshToken }]);

    // The factory's set still names the old one (it hasn't heard yet): the gateway refreshes with the new one.
    running.setMcpConnections([connection(credential)]);
    clock += 2 * 60 * 60_000;
    expect(await running.listMcpTools("notes")).toMatchObject({ ok: true });
    expect(oauth.tokenRequests.map((request) => request.status)).toEqual([200, 200]);
    expect(renewals).toHaveLength(2);
    expect(renewals[1]!.replaces).toBe(renewals[0]!.refreshToken);
  });

  it("refuses a token endpoint that resolves to a private address", async () => {
    const { oauth, base } = await server();
    const running = await gateway([connection({ ...signIn(oauth), tokenEndpoint: "https://login.internal.example/token" })], base, {
      resolve: (host) => (host === "login.internal.example" ? ["10.0.0.5"] : ["93.184.215.14"]),
    });

    expect(await running.listMcpTools("notes")).toEqual({
      ok: false,
      refusal: "refused-host",
      reason: "The MCP server's token endpoint must be HTTPS on the public internet, never this Mac, the local network, the tailnet or Docker.",
    });
    expect(oauth.tokenRequests).toEqual([]);
  });

  it("is refused by the MCP server without a credential: an OAuth connection the factory hasn't signed in", async () => {
    const { base } = await server();
    const running = await gateway([connection(undefined)], base);

    expect(await running.listMcpTools("notes")).toEqual({ ok: false, refusal: "server-refused", reason: "The MCP server refused the Assistant's credential." });
  });

  it("never logs a token or the client's secret", async () => {
    const { fake, oauth, base } = await server();
    oauth.rotate = true;
    const credential = signIn(oauth, "client_secret_post");
    const logs: string[] = [];
    const renewals: McpRefreshTokenRenewal[] = [];
    const running = await gateway([connection(credential)], base, { logs, renewals });

    const listed = await running.listMcpTools("notes");
    oauth.expire();
    const expired = await running.listMcpTools("notes");

    const text = logs.join("\n");
    expect(text).toContain("notes");
    const secrets = [credential.refreshToken, credential.clientSecret!, renewals[0]!.refreshToken, ...fake.seen.flatMap((request) => request.authorization ?? [])];
    for (const secret of secrets) {
      expect(text).not.toContain(secret.replace(/^Bearer /, ""));
      expect(JSON.stringify([listed, expired])).not.toContain(secret.replace(/^Bearer /, ""));
    }
  });
});

describe("the gateway calls an On tool of an OAuth MCP connection (ADR-0017)", () => {
  const SEARCH = FAKE_MCP_TOOLS[0]!;

  async function call(running: RunningGateway) {
    const response = await fetch(`http://127.0.0.1:${running.port}/mcp/notes`, {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ tool: SEARCH.name, arguments: { query: "plans" } }),
    });
    return { status: response.status, refusal: response.headers.get("x-sf-gateway"), body: (await response.json()) as Record<string, unknown> };
  }

  it("signs in to the server's tools/call with an access token it refreshed itself", async () => {
    const { fake, oauth, base } = await server();
    const credential = signIn(oauth);
    const running = await gateway([connection(credential, { tools: [{ name: SEARCH.name, switch: "on", pinned: SEARCH }] })], base);

    expect(await call(running)).toMatchObject({ status: 200, refusal: null, body: { isError: false } });

    expect(fake.calls).toEqual([{ name: SEARCH.name, arguments: { query: "plans" } }]);
    const mcpRequests = fake.seen.filter((request) => request.rpc !== undefined);
    expect(mcpRequests.map((request) => request.rpc)).toContain("tools/call");
    expect(mcpRequests.every((request) => oauth.accepts(request.authorization))).toBe(true);
    // The listing the call is checked against and the call itself share one access token.
    expect(oauth.tokenRequests).toHaveLength(1);
  });

  it("makes an approved call to an Ask tool, and its fresh listing, with access tokens it refreshed itself", async () => {
    const create = FAKE_MCP_TOOLS[1]!;
    const { fake, oauth, base } = await server();
    const running = await gateway([connection(signIn(oauth), { tools: [{ name: create.name, switch: "ask", pinned: create }] })], base);

    const result = await running.callApprovedMcpTool("item-1", { connection: "notes", tool: create.name, arguments: { title: "Plan" } });

    expect(result).toMatchObject({ ok: true, isError: false });
    expect(fake.calls).toEqual([{ name: create.name, arguments: { title: "Plan" } }]);
    const mcpRequests = fake.seen.filter((request) => request.rpc !== undefined);
    expect(mcpRequests.map((request) => request.rpc)).toEqual(expect.arrayContaining(["tools/list", "tools/call"]));
    expect(mcpRequests.every((request) => oauth.accepts(request.authorization))).toBe(true);
  });

  it("refuses the call as sign-in-expired once the authorization server no longer takes the refresh token", async () => {
    const { fake, oauth, base } = await server();
    const running = await gateway([connection(signIn(oauth), { tools: [{ name: SEARCH.name, switch: "on", pinned: SEARCH }] })], base);
    oauth.expire();

    expect(await call(running)).toMatchObject({ status: 502, refusal: "sign-in-expired" });
    expect(fake.calls).toEqual([]);
  });

  it("tells the factory at once when an On call or an approved call finds the sign-in expired, by connection and reason only", async () => {
    const create = FAKE_MCP_TOOLS[1]!;
    const { oauth, base } = await server();
    const credential = signIn(oauth);
    const refused: McpSignInRefused[] = [];
    const running = await gateway(
      [connection(credential, { tools: [{ name: SEARCH.name, switch: "on", pinned: SEARCH }, { name: create.name, switch: "ask", pinned: create }] })],
      base,
      { refused },
    );
    oauth.expire();

    await call(running);
    await running.callApprovedMcpTool("item-1", { connection: "notes", tool: create.name, arguments: { title: "Plan" } });

    expect(refused).toEqual([
      { name: "notes", refusal: "sign-in-expired", reason: expect.any(String) },
      { name: "notes", refusal: "sign-in-expired", reason: expect.any(String) },
    ]);
    expect(JSON.stringify(refused)).not.toContain(credential.refreshToken);
    expect(JSON.stringify(refused)).not.toContain("Plan");
  });

  it("tells the factory nothing of a call refused for any other reason", async () => {
    const { oauth, base } = await server();
    const refused: McpSignInRefused[] = [];
    const running = await gateway([connection(signIn(oauth), { tools: [{ name: SEARCH.name, switch: "off" }] })], base, { refused });

    expect(await call(running)).toMatchObject({ refusal: "off" });
    expect(refused).toEqual([]);
  });
});

describe("the gateway takes an OAuth credential only as the factory could have sent it (ADR-0017)", () => {
  it("drops one with a token on two lines, a token endpoint that isn't HTTPS, a secret without a way to send it, or on a connection that doesn't sign in with OAuth", () => {
    const good: GatewayMcpOAuthCredential = {
      kind: "oauth",
      refreshToken: planted("refresh"),
      tokenEndpoint: TOKEN_ENDPOINT,
      resource: URL_,
      clientId: "app",
      clientAuth: "none",
    };
    const taken = checkMcpConnections([
      connection(good, { name: "fine" }),
      connection({ ...good, refreshToken: `${good.refreshToken}\r\nx-evil: 1` }, { name: "line-break" }),
      connection({ ...good, tokenEndpoint: "http://mcp.notes.example/token" }, { name: "plain-http" }),
      connection({ ...good, clientAuth: "client_secret_basic" }, { name: "no-secret" }),
      connection(good, { name: "header-sign-in", signIn: "header-token" }),
    ]);

    expect(taken.map((one) => [one.name, one.credential])).toEqual([
      ["fine", good],
      ["line-break", undefined],
      ["plain-http", undefined],
      ["no-secret", undefined],
      ["header-sign-in", undefined],
    ]);
  });
});
