import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { startFakeOllama } from "../fake-ollama.ts";
import { GATEWAY_REFUSAL_HEADER, type GatewayConfig } from "../gateway-protocol.ts";
import { startGateway, type RunningGateway } from "./gateway.ts";

const KEY = "gateway-key-k1-0123456789";
const CLAUDE = "sk-ant-planted-claude-token";
// Built at run time, so no token-shaped text sits in the source.
const GITHUB_TOKEN = ["github_pat_", "PLANTEDgatewayToken0123456789abcdef"].join("");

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

describe("the Assistant gateway refuses", () => {
  /** A gateway holding a GitHub token, forwarding to a recording server: any credential it could carry somewhere. */
  async function githubGateway(logs: string[] = []) {
    const github = await upstream((seen) => ({ body: JSON.stringify({ asked: seen.url }) }));
    const running = await gateway({ github: { token: GITHUB_TOKEN, apiBase: github.base } }, logs);
    return { github, port: running.port };
  }
  const READ = "/github/search/issues?q=invoice";

  function expectRefused(answer: { status: number; headers: IncomingMessage["headers"] }, status: number, refusal: string) {
    expect(answer.status).toBe(status);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe(refusal);
  }

  it("any caller without its key, whatever else it carries", async () => {
    const { github, port } = await githubGateway();
    const path = READ;

    expectRefused(await send(port, { path }), 401, "unauthorized");
    expectRefused(await send(port, { path, headers: { authorization: "Bearer not-the-key-0123456789" } }), 401, "unauthorized");
    expectRefused(await send(port, { path, headers: { authorization: `Bearer ${KEY}x` } }), 401, "unauthorized");
    expectRefused(await send(port, { path, headers: { "x-api-key": KEY.slice(0, -1) } }), 401, "unauthorized");
    expect(github.seen).toEqual([]);
  });

  it.each([
    ["a Gmail read", "/google/gmail/v1/users/me/messages?q=invoice"],
    ["a Calendar read", "/google/calendar/v3/calendars/primary/events"],
    ["a Drive read", "/google/drive/v3/files?q=plan"],
    ["Google's token endpoint", "/google/token"],
  ])("anything for Google (%s): the Assistant reaches Google only through MCP connections (spec #225)", async (_what, path) => {
    const { github, port } = await githubGateway();

    expectRefused(await send(port, { path, headers: withKey }), 404, "refused-path");
    expect(github.seen).toEqual([]);
  });

  it.each([
    ["an absolute URL to another host", "http://evil.example/github/search/issues"],
    ["a protocol-relative URL", "//evil.example/github/search/issues"],
    ["a path outside GitHub and Anthropic", "/metadata/computeMetadata/v1/"],
    ["the bare root", "/"],
    ["dot segments climbing out of an API", "/github/search/../../../../user"],
    ["encoded dot segments", "/github/search/%2e%2e/%2e%2e/user"],
    ["an encoded slash", "/github/repos/o/n%2f..%2fother/issues"],
    ["an empty segment", "/github//search/issues"],
    ["a backslash", "/github/search\\..\\user"],
  ])("another host or an odd path: %s", async (_what, path) => {
    const { github, port } = await githubGateway();

    expectRefused(await send(port, { path, headers: withKey }), 404, "refused-path");
    expect(github.seen).toEqual([]);
  });

  it("a Host header naming another host still reaches only GitHub's own", async () => {
    const { github, port } = await githubGateway();

    const answer = await send(port, { path: READ, headers: { ...withKey, host: "evil.example" } });

    expect(answer.status).toBe(200);
    expect(github.seen.map(({ url }) => url)).toEqual(["/search/issues?q=invoice"]);
  });

  it("a CONNECT tunnel to any host", async () => {
    const { port } = await githubGateway();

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

    expectRefused(await send(port, { path: READ, headers: withKey }), 503, "not-held");
    expectRefused(await send(port, { method: "POST", path: "/anthropic/v1/messages", headers: withKey, body: "{}" }), 503, "not-held");
  });

  it("to start with a fake GitHub or Anthropic anywhere but plain http on loopback", async () => {
    for (const apiBase of ["https://127.0.0.1/github", "http://evil.example/github", "http://user:pass@127.0.0.1/github", "not a url"]) {
      await expect(startGateway({ key: KEY, github: { token: GITHUB_TOKEN, apiBase } })).rejects.toThrow(/only to its real host/);
    }
    await expect(startGateway({ key: KEY, anthropicApiBase: "http://10.0.0.1" })).rejects.toThrow(/only to its real host/);
  });

  it("and logs each refusal by method, path and reason: never the query, a key or a token", async () => {
    const logs: string[] = [];
    const { port } = await githubGateway(logs);

    await send(port, { method: "DELETE", path: "/github/repos/o/n/issues/1?secret=query-words", headers: withKey });
    await send(port, { path: "/github/user", headers: { authorization: "Bearer wrong-key-0123456789" } });

    expect(logs).toEqual([
      "The Assistant gateway refused DELETE /github/repos/o/n/issues/1: refused-write",
      "The Assistant gateway refused GET /github/user: unauthorized",
    ]);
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
