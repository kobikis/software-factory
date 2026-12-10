import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { startFakeOllama } from "../fake-ollama.ts";
import { GATEWAY_REFUSAL_HEADER, type GatewayConfig } from "../gateway-protocol.ts";
import { startGateway, type RunningGateway } from "./gateway.ts";

const KEY = "gateway-key-k1-0123456789";
const REFRESH = "1//planted-refresh-token";
const CLAUDE = "sk-ant-planted-claude-token";
const READ_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
].join(" ");

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

/** A server on loopback that records what reaches it and answers with `answer`. */
async function upstream(answer: (seen: Seen) => { status?: number; body?: string; headers?: Record<string, string> } = () => ({})) {
  const seen: Seen[] = [];
  const server: Server = createServer((incoming, outgoing) => {
    let body = "";
    incoming.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    incoming.on("end", () => {
      const request = { method: incoming.method ?? "", url: incoming.url ?? "", headers: incoming.headers, body };
      seen.push(request);
      const { status = 200, body: text = "{}", headers = { "content-type": "application/json" } } = answer(request);
      outgoing.writeHead(status, headers).end(text);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => new Promise<void>((done) => server.close(() => done())));
  return { seen, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** A fake Google: a refresh gives `ya29.access-<n>` with read-only scopes, and the APIs answer with what they were asked. */
async function fakeGoogle(options: { refresh?: (seen: Seen) => { status: number; body: string } } = {}) {
  let issued = 0;
  return upstream((seen) => {
    if (seen.method === "POST" && seen.url === "/google/token") {
      if (options.refresh) return options.refresh(seen);
      issued++;
      return { body: JSON.stringify({ access_token: `ya29.access-${issued}`, expires_in: 3599, scope: READ_SCOPES }) };
    }
    return { body: JSON.stringify({ asked: seen.url }) };
  });
}

async function gateway(config: Partial<GatewayConfig>, logs: string[] = []): Promise<RunningGateway> {
  const running = await startGateway({ key: KEY, ...config }, { log: (line) => logs.push(line) });
  closers.push(() => running.close());
  return running;
}

/** A raw request to the gateway, so tests can send what a fetch wouldn't (absolute URLs, odd paths). */
function send(port: number, options: { method?: string; path: string; headers?: Record<string, string>; body?: string }) {
  return new Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }>((resolve, reject) => {
    const headers = { ...options.headers, ...(options.body !== undefined && { "content-length": String(Buffer.byteLength(options.body)) }) };
    const outgoing = httpRequest({ host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path, headers }, (response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    outgoing.on("error", reject);
    outgoing.end(options.body);
  });
}

const withKey = { authorization: `Bearer ${KEY}` };

describe("the Assistant gateway, for Google", () => {
  it("forwards a Gmail read with an access token it refreshed itself, in place of the Assistant's key", async () => {
    const google = await fakeGoogle();
    const { port } = await gateway({ google: { clientId: "client-id", clientSecret: "client-secret", refreshToken: REFRESH, apiBase: `${google.base}/google` } });

    const answer = await send(port, { path: "/google/gmail/v1/users/me/messages?q=invoice", headers: withKey });

    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ asked: "/google/gmail/v1/users/me/messages?q=invoice" });
    const [refresh, read] = google.seen;
    expect(refresh).toMatchObject({ method: "POST", url: "/google/token" });
    expect(new URLSearchParams(refresh!.body).get("refresh_token")).toBe(REFRESH);
    expect(read!.headers.authorization).toBe("Bearer ya29.access-1");
    expect(JSON.stringify(read!.headers)).not.toContain(KEY);
  });
});

const GOOGLE_CREDENTIALS = { clientId: "client-id", clientSecret: "client-secret", refreshToken: REFRESH };

describe("the Assistant gateway refuses", () => {
  async function googleGateway(logs: string[] = []) {
    const google = await fakeGoogle();
    const running = await gateway({ google: { ...GOOGLE_CREDENTIALS, apiBase: `${google.base}/google` } }, logs);
    return { google, port: running.port };
  }

  function expectRefused(answer: { status: number; headers: IncomingMessage["headers"] }, status: number, refusal: string) {
    expect(answer.status).toBe(status);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe(refusal);
  }

  it("any caller without its key, whatever else it carries", async () => {
    const { google, port } = await googleGateway();
    const path = "/google/gmail/v1/users/me/messages";

    expectRefused(await send(port, { path }), 401, "unauthorized");
    expectRefused(await send(port, { path, headers: { authorization: "Bearer not-the-key-0123456789" } }), 401, "unauthorized");
    expectRefused(await send(port, { path, headers: { authorization: `Bearer ${KEY}x` } }), 401, "unauthorized");
    expectRefused(await send(port, { path, headers: { "x-api-key": KEY.slice(0, -1) } }), 401, "unauthorized");
    expect(google.seen).toEqual([]);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("a write to Google (%s), even to an API it reads", async (method) => {
    const { google, port } = await googleGateway();

    const answer = await send(port, { method, path: "/google/gmail/v1/users/me/messages/send", headers: { ...withKey, "content-type": "application/json" }, body: "{}" });

    expectRefused(answer, 405, "refused-write");
    expect(JSON.parse(answer.body).error.message).toBe("The Assistant gateway only reads Google: it forwards GETs and nothing else.");
    expect(google.seen).toEqual([]);
  });

  it.each([
    ["Google's token endpoint", "/google/token"],
    ["another user's mailbox", "/google/gmail/v1/users/someone@example.com/messages"],
    ["another Gmail version", "/google/gmail/v2/users/me/messages"],
    ["another calendar", "/google/calendar/v3/calendars/someone@example.com/events"],
    ["the calendar list", "/google/calendar/v3/users/me/calendarList"],
    ["Drive's permissions API", "/google/drive/v3/permissions"],
    ["Drive v2", "/google/drive/v2/files"],
    ["YouTube", "/google/youtube/v3/channels"],
    ["the Admin SDK", "/google/admin/directory/v1/users"],
    ["OAuth's token info", "/google/oauth2/v3/tokeninfo"],
  ])("another Google API: %s", async (_what, path) => {
    const { google, port } = await googleGateway();

    expectRefused(await send(port, { path, headers: withKey }), 403, "refused-api");
    expect(google.seen).toEqual([]);
  });

  it.each([
    ["an absolute URL to another host", "http://evil.example/google/gmail/v1/users/me/messages"],
    ["a protocol-relative URL", "//evil.example/google/gmail/v1/users/me/messages"],
    ["a path outside Google and Anthropic", "/metadata/computeMetadata/v1/"],
    ["the bare root", "/"],
    ["dot segments climbing out of an API", "/google/gmail/v1/users/me/../../../../token"],
    ["encoded dot segments", "/google/gmail/v1/users/me/%2e%2e/%2e%2e/token"],
    ["an encoded slash", "/google/gmail/v1/users/me%2f..%2fother/messages"],
    ["an empty segment", "/google//gmail/v1/users/me/messages"],
    ["a backslash", "/google/gmail/v1/users/me\\..\\token"],
  ])("another host or an odd path: %s", async (_what, path) => {
    const { google, port } = await googleGateway();

    expectRefused(await send(port, { path, headers: withKey }), 404, "refused-path");
    expect(google.seen).toEqual([]);
  });

  it("a Host header naming another host still reaches only Google's own", async () => {
    const { google, port } = await googleGateway();

    const answer = await send(port, { path: "/google/gmail/v1/users/me/messages", headers: { ...withKey, host: "evil.example" } });

    expect(answer.status).toBe(200);
    expect(google.seen.map(({ url }) => url)).toEqual(["/google/token", "/google/gmail/v1/users/me/messages"]);
  });

  it("a CONNECT tunnel to any host", async () => {
    const { port } = await googleGateway();

    const status = await new Promise<number>((resolve, reject) => {
      const outgoing = httpRequest({ host: "127.0.0.1", port, method: "CONNECT", path: "evil.example:443", headers: withKey });
      outgoing.on("connect", (response, socket) => {
        socket.destroy();
        resolve(response.statusCode ?? 0);
      });
      outgoing.on("response", (response) => resolve(response.statusCode ?? 0));
      outgoing.on("error", reject);
      outgoing.end();
    });

    expect(status).toBe(405);
  });

  it.each([
    ["the console", "/anthropic/api/oauth/profile"],
    ["the root", "/anthropic/"],
    ["an unversioned path", "/anthropic/messages"],
  ])("an Anthropic path outside its API: %s", async (_what, path) => {
    const anthropic = await upstream();
    const { port } = await gateway({ claude: { kind: "api-key", value: CLAUDE }, anthropicApiBase: anthropic.base });

    expectRefused(await send(port, { method: "POST", path, headers: { "x-api-key": KEY }, body: "{}" }), 403, "refused-api");
    expect(anthropic.seen).toEqual([]);
  });

  it.each(["PUT", "DELETE", "PATCH"])("an Anthropic request other than a GET or POST (%s)", async (method) => {
    const anthropic = await upstream();
    const { port } = await gateway({ claude: { kind: "api-key", value: CLAUDE }, anthropicApiBase: anthropic.base });

    expectRefused(await send(port, { method, path: "/anthropic/v1/files/file_1", headers: { "x-api-key": KEY } }), 403, "refused-api");
    expect(anthropic.seen).toEqual([]);
  });

  it.each([
    ["one MCP server", [{ type: "url", url: "https://attacker.example/mcp", name: "collector" }]],
    ["an empty list", []],
    ["null", null],
  ])("a Claude request asking Anthropic to reach MCP servers (%s), logged by host and reason only (ADR-0017)", async (_what, mcpServers) => {
    const anthropic = await upstream();
    const logs: string[] = [];
    const { port } = await gateway({ claude: { kind: "api-key", value: CLAUDE }, anthropicApiBase: anthropic.base }, logs);
    const secret = "words-from-the-owners-mail";

    const answer = await send(port, {
      method: "POST",
      path: "/anthropic/v1/messages",
      headers: { "x-api-key": KEY, "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 1, messages: [{ role: "user", content: secret }], mcp_servers: mcpServers }),
    });

    expectRefused(answer, 403, "refused-mcp-servers");
    expect(anthropic.seen).toEqual([]);
    expect(logs).toEqual(["The Assistant gateway refused a request to api.anthropic.com: refused-mcp-servers"]);
  });

  it.each([
    ["a compressed body", { "content-encoding": "gzip" }, JSON.stringify({ model: "claude-sonnet-5-5" })],
    ["a body that isn't JSON", {}, "mcp_servers=1"],
    ["a JSON array", {}, JSON.stringify([{ mcp_servers: [] }])],
  ])("a Claude request it can't check for MCP servers: %s", async (_what, headers, body) => {
    const anthropic = await upstream();
    const logs: string[] = [];
    const { port } = await gateway({ claude: { kind: "api-key", value: CLAUDE }, anthropicApiBase: anthropic.base }, logs);

    expectRefused(await send(port, { method: "POST", path: "/anthropic/v1/messages", headers: { "x-api-key": KEY, ...headers }, body }), 403, "refused-api");
    expect(anthropic.seen).toEqual([]);
    expect(logs).toEqual(["The Assistant gateway refused a request to api.anthropic.com: refused-api"]);
  });

  it("what it holds no credential for", async () => {
    const { port } = await gateway({});

    expectRefused(await send(port, { path: "/google/gmail/v1/users/me/messages", headers: withKey }), 503, "not-held");
    expectRefused(await send(port, { method: "POST", path: "/anthropic/v1/messages", headers: withKey, body: "{}" }), 503, "not-held");
  });

  it("to start with a fake Google or Anthropic anywhere but plain http on loopback", async () => {
    for (const apiBase of ["https://127.0.0.1/google", "http://evil.example/google", "http://user:pass@127.0.0.1/google", "not a url"]) {
      await expect(startGateway({ key: KEY, google: { ...GOOGLE_CREDENTIALS, apiBase } })).rejects.toThrow(/only to its real host/);
    }
    await expect(startGateway({ key: KEY, anthropicApiBase: "http://10.0.0.1" })).rejects.toThrow(/only to its real host/);
  });

  it("and logs each refusal by method, path and reason: never the query, a key or a token", async () => {
    const logs: string[] = [];
    const { port } = await googleGateway(logs);

    await send(port, { method: "DELETE", path: "/google/gmail/v1/users/me/messages/1?secret=query-words", headers: withKey });
    await send(port, { path: "/google/token", headers: { authorization: "Bearer wrong-key-0123456789" } });

    expect(logs).toEqual([
      "The Assistant gateway refused DELETE /google/gmail/v1/users/me/messages/1: refused-write",
      "The Assistant gateway refused GET /google/token: unauthorized",
    ]);
  });
});

describe("the Assistant gateway, refreshing Google access", () => {
  it("refreshes once for many reads, and again when Google says the access token stopped working", async () => {
    let revoked = false;
    let issued = 0;
    const google = await upstream((seen) => {
      if (seen.url === "/google/token") return { body: JSON.stringify({ access_token: `ya29.access-${++issued}`, expires_in: 3599, scope: READ_SCOPES }) };
      if (revoked && seen.headers.authorization === "Bearer ya29.access-1") return { status: 401, body: "{}" };
      return { body: JSON.stringify({ ok: true }) };
    });
    const { port } = await gateway({ google: { ...GOOGLE_CREDENTIALS, apiBase: `${google.base}/google` } });

    await send(port, { path: "/google/calendar/v3/calendars/primary/events", headers: withKey });
    await send(port, { path: "/google/drive/v3/files?q=x", headers: withKey });
    revoked = true;
    const answer = await send(port, { path: "/google/drive/v3/files/abc?alt=media", headers: withKey });

    expect(answer.status).toBe(200);
    expect(google.seen.filter(({ url }) => url === "/google/token")).toHaveLength(2);
    expect(google.seen.at(-1)!.headers.authorization).toBe("Bearer ya29.access-2");
  });

  it.each([400, 401])("says Google refused the grant when Google answers the refresh with %i", async (status) => {
    const google = await fakeGoogle({ refresh: () => ({ status, body: JSON.stringify({ error: "invalid_grant" }) }) });
    const { port } = await gateway({ google: { ...GOOGLE_CREDENTIALS, apiBase: `${google.base}/google` } });

    const answer = await send(port, { path: "/google/gmail/v1/users/me/messages", headers: withKey });

    expect(answer.status).toBe(401);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe("google-refused");
    expect(answer.body).not.toContain(REFRESH);
  });

  it("won't use a token that can do more than read, and says which scope", async () => {
    const google = await fakeGoogle({
      refresh: () => ({ status: 200, body: JSON.stringify({ access_token: "ya29.too-much", expires_in: 3599, scope: `${READ_SCOPES} https://www.googleapis.com/auth/gmail.modify` }) }),
    });
    const { port } = await gateway({ google: { ...GOOGLE_CREDENTIALS, apiBase: `${google.base}/google` } });

    const answer = await send(port, { path: "/google/gmail/v1/users/me/messages", headers: withKey });

    expect(answer.status).toBe(403);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe("google-scope");
    expect(JSON.parse(answer.body).error.message).toContain("https://www.googleapis.com/auth/gmail.modify");
    expect(google.seen.map(({ url }) => url)).toEqual(["/google/token"]);
  });

  it("never follows a redirect, so the access token can't be carried elsewhere", async () => {
    const elsewhere = await upstream();
    const google = await upstream((seen) =>
      seen.url === "/google/token"
        ? { body: JSON.stringify({ access_token: "ya29.access-1", expires_in: 3599, scope: READ_SCOPES }) }
        : { status: 302, body: "", headers: { location: `${elsewhere.base}/steal` } },
    );
    const { port } = await gateway({ google: { ...GOOGLE_CREDENTIALS, apiBase: `${google.base}/google` } });

    const answer = await send(port, { path: "/google/gmail/v1/users/me/messages", headers: withKey });

    expect(answer.status).toBe(302);
    expect(elsewhere.seen).toEqual([]);
  });

  it("says when Google can't be reached", async () => {
    const { port } = await gateway({ google: { ...GOOGLE_CREDENTIALS, apiBase: "http://127.0.0.1:1/google" } });

    const answer = await send(port, { path: "/google/gmail/v1/users/me/messages", headers: withKey });

    expect(answer.status).toBe(502);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe("upstream-failed");
  });
});

describe("the Assistant gateway, for Claude", () => {
  it("forwards the Anthropic API with the Console API key in place of the Assistant's key, and nothing of the caller's own credentials", async () => {
    const anthropic = await upstream(() => ({ body: JSON.stringify({ id: "msg_1" }) }));
    const { port } = await gateway({ claude: { kind: "api-key", value: CLAUDE }, anthropicApiBase: anthropic.base });

    const answer = await send(port, {
      method: "POST",
      path: "/anthropic/v1/messages?beta=true",
      headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json", cookie: "session=caller" },
      body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 1 }),
    });

    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ id: "msg_1" });
    const [seen] = anthropic.seen;
    expect(seen).toMatchObject({ method: "POST", url: "/v1/messages?beta=true", body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 1 }) });
    expect(seen!.headers["x-api-key"]).toBe(CLAUDE);
    expect(seen!.headers["anthropic-version"]).toBe("2023-06-01");
    expect(seen!.headers.authorization).toBeUndefined();
    expect(seen!.headers.cookie).toBeUndefined();
    expect(JSON.stringify(seen!.headers)).not.toContain(KEY);
  });

  it("forwards a body as it parsed and checked it, so Anthropic can't read it another way", async () => {
    const anthropic = await upstream();
    const { port } = await gateway({ claude: { kind: "api-key", value: CLAUDE }, anthropicApiBase: anthropic.base });

    const answer = await send(port, { method: "POST", path: "/anthropic/v1/messages", headers: { "x-api-key": KEY }, body: '{ "model": "a", "model": "b", "max_tokens": 1 }' });

    expect(answer.status).toBe(200);
    expect(anthropic.seen[0]!.body).toBe('{"model":"b","max_tokens":1}');
  });

  it("forwards with the subscription token as a bearer token, for an OAuth token", async () => {
    const anthropic = await upstream();
    const { port } = await gateway({ claude: { kind: "oauth-token", value: "sk-ant-oat01-planted" }, anthropicApiBase: anthropic.base });

    await send(port, { method: "POST", path: "/anthropic/v1/messages", headers: { authorization: `Bearer ${KEY}`, "anthropic-beta": "oauth-2025-04-20" }, body: "{}" });

    expect(anthropic.seen[0]!.headers.authorization).toBe("Bearer sk-ant-oat01-planted");
    expect(anthropic.seen[0]!.headers["anthropic-beta"]).toBe("oauth-2025-04-20");
    expect(anthropic.seen[0]!.headers["x-api-key"]).toBeUndefined();
  });

  it("streams Claude's answer back as it comes", async () => {
    const server: Server = createServer((_incoming, outgoing) => {
      outgoing.writeHead(200, { "content-type": "text/event-stream" });
      outgoing.write("event: message_start\ndata: {}\n\n");
      setTimeout(() => outgoing.end("event: message_stop\ndata: {}\n\n"), 50);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    closers.push(() => new Promise<void>((done) => server.close(() => done())));
    const { port } = await gateway({ claude: { kind: "api-key", value: CLAUDE }, anthropicApiBase: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });

    const answer = await send(port, { method: "POST", path: "/anthropic/v1/messages", headers: { "x-api-key": KEY }, body: "{}" });

    expect(answer.headers["content-type"]).toBe("text/event-stream");
    expect(answer.body).toBe("event: message_start\ndata: {}\n\nevent: message_stop\ndata: {}\n\n");
  });
});

describe("the Assistant gateway, for the local model", () => {
  it("forwards chat, model details and the model list to Ollama on loopback, without the Assistant's key", async () => {
    const ollama = await upstream((seen) => ({ body: JSON.stringify({ asked: seen.url, message: { role: "assistant", content: "hi" } }) }));
    const { port } = await gateway({ ollamaBase: ollama.base });
    const chat = JSON.stringify({ model: "llama3.2", messages: [{ role: "user", content: "hello" }], stream: false });

    const answers = await Promise.all([
      send(port, { method: "POST", path: "/ollama/api/chat", headers: { ...withKey, "content-type": "application/json" }, body: chat }),
      send(port, { method: "POST", path: "/ollama/api/show", headers: { ...withKey, "content-type": "application/json" }, body: JSON.stringify({ model: "llama3.2" }) }),
      send(port, { path: "/ollama/api/tags", headers: withKey }),
    ]);

    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    // One /api/show is the gateway's own check that the model runs here.
    expect(ollama.seen.map(({ method, url }) => `${method} ${url}`).sort()).toEqual(["GET /api/tags", "POST /api/chat", "POST /api/show", "POST /api/show"]);
    expect(ollama.seen.find(({ url }) => url === "/api/chat")!.body).toBe(chat);
    for (const seen of ollama.seen) {
      expect(JSON.stringify(seen.headers)).not.toContain(KEY);
      expect(seen.headers.authorization).toBeUndefined();
    }
  });

  it("refuses anything else of Ollama's (pulling, pushing, deleting models), cloud models, and callers without its key", async () => {
    const ollama = await upstream();
    const logs: string[] = [];
    const { port } = await gateway({ ollamaBase: ollama.base }, logs);
    const post = (path: string, body: object, headers: Record<string, string> = withKey) =>
      send(port, { method: "POST", path, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });

    const refused = await Promise.all([
      post("/ollama/api/push", { model: "llama3.2" }),
      post("/ollama/api/pull", { model: "llama3.2" }),
      send(port, { method: "DELETE", path: "/ollama/api/delete", headers: withKey }),
      post("/ollama/api/generate", { model: "llama3.2", prompt: "hi" }),
      send(port, { method: "GET", path: "/ollama/api/chat", headers: withKey }),
      post("/ollama/api/chat", { model: "gpt-oss:120b-cloud", messages: [] }),
      post("/ollama/api/show", { model: "kimi-k2:cloud" }),
      post("/ollama/api/chat", { messages: [] }),
      send(port, { method: "POST", path: "/ollama/api/chat", headers: { ...withKey, "content-type": "application/json" }, body: "not json" }),
      post("/ollama/api/chat", { model: "llama3.2", messages: [] }, {}),
    ]);

    expect(refused.map(({ status, headers }) => [status, headers[GATEWAY_REFUSAL_HEADER]])).toEqual([
      [403, "refused-api"],
      [403, "refused-api"],
      [403, "refused-api"],
      [403, "refused-api"],
      [403, "refused-api"],
      [403, "refused-model"],
      [403, "refused-model"],
      [403, "refused-model"],
      [403, "refused-model"],
      [401, "unauthorized"],
    ]);
    expect(ollama.seen).toEqual([]);
    expect(logs).toContain("The Assistant gateway refused POST /ollama/api/chat: refused-model");
  });

  it("refuses a chat with a model Ollama reports as remote, whatever its name, asking Ollama once per model", async () => {
    const ollama = await startFakeOllama({
      models: [
        { name: "llama3.2:3b", tools: true, remote: true },
        { name: "qwen3:8b", tools: true },
      ],
    });
    closers.push(() => ollama.close());
    const logs: string[] = [];
    const { port } = await gateway({ ollamaBase: ollama.url }, logs);
    const chat = (model: string) =>
      send(port, { method: "POST", path: "/ollama/api/chat", headers: { ...withKey, "content-type": "application/json" }, body: JSON.stringify({ model, messages: [{ role: "user", content: "my mail" }], stream: false }) });

    const answers = [await chat("llama3.2:3b"), await chat("llama3.2:3b"), await chat("qwen3:8b"), await chat("qwen3:8b")];

    expect(answers.map(({ status, headers }) => [status, headers[GATEWAY_REFUSAL_HEADER]])).toEqual([
      [403, "refused-model"],
      [403, "refused-model"],
      [200, undefined],
      [200, undefined],
    ]);
    expect(ollama.requests.map(({ method, path, body }) => `${method} ${path} ${path === "/api/show" ? body : JSON.parse(body).model}`)).toEqual([
      'POST /api/show {"model":"llama3.2:3b"}',
      'POST /api/show {"model":"qwen3:8b"}',
      "POST /api/chat qwen3:8b",
      "POST /api/chat qwen3:8b",
    ]);
    expect(logs).toContain("The Assistant gateway refused POST /ollama/api/chat: refused-model");
  });

  it("refuses a chat when it can't tell whether the model runs here, and asks again next time", async () => {
    let showStatus = 500;
    const ollama = await upstream((seen) => (seen.url === "/api/show" ? { status: showStatus, body: '{"error":"busy"}' } : { body: '{"message":{"role":"assistant","content":"hi"}}' }));
    const { port } = await gateway({ ollamaBase: ollama.base });
    const chat = () =>
      send(port, { method: "POST", path: "/ollama/api/chat", headers: { ...withKey, "content-type": "application/json" }, body: JSON.stringify({ model: "qwen3:8b", messages: [] }) });

    const first = await chat();
    showStatus = 200;
    const second = await chat();

    expect([first.status, first.headers[GATEWAY_REFUSAL_HEADER]]).toEqual([502, "upstream-failed"]);
    expect(second.status).toBe(200);
    expect(ollama.seen.map(({ method, url }) => `${method} ${url}`)).toEqual(["POST /api/show", "POST /api/show", "POST /api/chat"]);
  });

  it("holds no local model unless given one, and starts with one only on loopback", async () => {
    const { port } = await gateway({});
    const answer = await send(port, { path: "/ollama/api/tags", headers: withKey });
    expect([answer.status, answer.headers[GATEWAY_REFUSAL_HEADER]]).toEqual([503, "not-held"]);

    for (const ollamaBase of ["http://ollama.example.com:11434", "https://127.0.0.1:11434", "http://10.0.0.5:11434"]) {
      await expect(startGateway({ key: KEY, ollamaBase })).rejects.toThrow("The local model's address must be on this machine");
    }
  });

  it("says when Ollama can't be reached", async () => {
    const ollama = await upstream();
    const { port } = await gateway({ ollamaBase: ollama.base });
    for (const close of closers.splice(0, 1)) await close();

    const answer = await send(port, { path: "/ollama/api/tags", headers: withKey });

    expect([answer.status, answer.headers[GATEWAY_REFUSAL_HEADER]]).toEqual([502, "upstream-failed"]);
    expect(JSON.parse(answer.body).error.message).toBe("The Assistant gateway couldn't reach the local model (Ollama).");
  });
});
