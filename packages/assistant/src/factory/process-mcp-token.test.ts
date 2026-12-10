import type { AssistantMcpConnection, AssistantMcpRefreshTokenRenewal, AssistantMcpSignInRefused } from "@software-factory/foreman";
import type { FakeOAuthServer } from "@software-factory/foreman/fake-oauth";
import type { ChildProcess, ForkOptions } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_MCP_TOOLS, FakeMcpServer, startFakeMcpServer } from "../fake-mcp.ts";
import { FakeAssistantContainers } from "./fake-containers.ts";
import { inMode, MODES, type Mode } from "./test-modes.ts";

// A header-token MCP connection's token, and an OAuth connection's refresh
// token and client secret, on the factory's side (ADR-0017):
// it reaches the Assistant gateway only on its stdin start-up line and over
// its IPC channel, and never the Assistant (its env, argv, container spec,
// protocol messages or memory folder) or the gateway's env, argv or log.
// The gateway is a real process here, reaching a fake MCP server that takes
// only that token, on loopback (ASSISTANT_MCP_TEST_BASE).

const launched = vi.hoisted(() => [] as { module: string; args: readonly string[]; env: Record<string, string>; stdin: string[]; told: unknown[]; output: string[] }[]);
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    fork: (module: string, args: readonly string[], options: ForkOptions) => {
      const stdio = options.stdio as ("pipe" | "ignore" | "inherit")[];
      const child: ChildProcess = real.fork(module, args, { ...options, stdio: [stdio[0], "pipe", "pipe", "ipc"] });
      const record = { module, args, env: { ...(options.env as Record<string, string>) }, stdin: [] as string[], told: [] as unknown[], output: [] as string[] };
      launched.push(record);
      child.stdout!.on("data", (chunk: Buffer) => record.output.push(chunk.toString("utf8")));
      child.stderr!.on("data", (chunk: Buffer) => record.output.push(chunk.toString("utf8")));
      if (child.stdin) {
        const end = child.stdin.end.bind(child.stdin) as (chunk?: unknown) => unknown;
        child.stdin.end = ((chunk?: unknown) => {
          if (typeof chunk === "string") record.stdin.push(chunk);
          return end(chunk);
        }) as typeof child.stdin.end;
      }
      const send = child.send.bind(child) as (message: unknown) => boolean;
      child.send = ((message: unknown) => {
        record.told.push(message);
        return send(message);
      }) as ChildProcess["send"];
      return child;
    },
  };
});

const { ProcessAssistant } = await import("./process-assistant.ts");

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  launched.splice(0);
});

const gatewayLaunch = () => launched.filter((record) => record.module.endsWith(join("gateway", "main.ts")));
const assistantLaunch = () => launched.filter((record) => !record.module.endsWith(join("gateway", "main.ts")));

/** A token made at run time, so it is found only where the factory put it. */
function planted(): string {
  return ["mcp-token-", "PLANTED", randomUUID().replaceAll("-", "")].join("");
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path, "utf8"));
}

async function setUp(mode: Mode, token: string) {
  const server = new FakeMcpServer();
  server.requireHeader = { name: "x-api-key", value: token };
  const fake = await startFakeMcpServer(server);
  closers.push(() => fake.close());
  const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-mcp-token-"))), "assistant");
  const options = inMode(mode, { dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "", ASSISTANT_MCP_TEST_BASE: fake.url } });
  const instance = new ProcessAssistant(options);
  closers.push(() => instance.stop());
  return { fake, instance, dataDir, containers: options.containers as FakeAssistantContainers | undefined };
}

function notes(token: string): AssistantMcpConnection {
  return {
    name: "notes",
    url: "https://mcp.notes.example/mcp",
    signIn: "header-token",
    enabled: true,
    tools: [{ name: "search_notes", switch: "on", pinned: FAKE_MCP_TOOLS[0]! }],
    credential: { kind: "header-token", header: "X-Api-Key", token },
  };
}

describe.each(MODES)("a header token reaches only the Assistant gateway, with the Assistant run as a %s", (mode) => {
  it("goes on the gateway's start-up line and over IPC, and the gateway signs in with it; nothing else holds it", async () => {
    const first = planted();
    const { fake, instance, dataDir, containers } = await setUp(mode, first);
    instance.setMcpConnections([notes(first)]);

    expect(await instance.listMcpTools("notes")).toMatchObject({ ok: true, tools: FAKE_MCP_TOOLS });
    expect(fake.server.seen.every((request) => request.authorized)).toBe(true);
    expect(JSON.parse(gatewayLaunch()[0]!.stdin.join("")).mcp).toEqual([notes(first)]);

    // The owner replaces the token: the gateway gets it over IPC.
    const second = planted();
    fake.server.requireHeader = { name: "x-api-key", value: second };
    instance.setMcpConnections([notes(second)]);
    expect(await instance.listMcpTools("notes")).toMatchObject({ ok: true, tools: FAKE_MCP_TOOLS });
    expect(gatewayLaunch()[0]!.told).toContainEqual({ type: "McpSetConnections", requestId: expect.any(String), connections: [notes(second)] });

    await instance.connectors();
    for (const token of [first, second]) {
      for (const record of launched) {
        expect(JSON.stringify(record.env)).not.toContain(token);
        expect(record.args.join(" ")).not.toContain(token);
        expect(record.output.join("")).not.toContain(token);
      }
      for (const record of assistantLaunch()) {
        expect(record.stdin.join("")).not.toContain(token);
        expect(JSON.stringify(record.told)).not.toContain(token);
      }
      // What `docker inspect` would show, and the container's first line on stdin.
      if (containers !== undefined) expect(JSON.stringify([containers.specs, containers.runArgs, containers.firstLines])).not.toContain(token);
      for (const text of filesUnder(dataDir)) expect(text).not.toContain(token);
    }
    expect(gatewayLaunch()).toHaveLength(1);
  }, 30_000);

  it("a call the server refuses the token for is told to the factory at once, by connection and reason, never with the token", async () => {
    const token = planted();
    const { fake, instance } = await setUp(mode, token);
    const refused: AssistantMcpSignInRefused[] = [];
    instance.onMcpSignInRefused((refusal) => refused.push(refusal));
    const create = FAKE_MCP_TOOLS[1]!;
    instance.setMcpConnections([{ ...notes(token), tools: [{ name: create.name, switch: "ask", pinned: create }] }]);
    expect(await instance.listMcpTools("notes")).toMatchObject({ ok: true });
    fake.server.requireHeader = { name: "x-api-key", value: planted() };

    const outcome = await instance.callMcpTool({ callId: "item-1", taskId: "task-1", call: { connection: "notes", tool: create.name, arguments: { title: "Plan" } } });

    expect(outcome).toMatchObject({ performed: false });
    await expect.poll(() => refused).toEqual([{ name: "notes", refusal: "server-refused", reason: "The MCP server refused the Assistant's credential." }]);
    expect(JSON.stringify(refused)).not.toContain(token);
  }, 30_000);
});

/** The owner's consent and the code exchange against the fake authorization server, as the factory does them: the OAuth credential it hands the gateway. */
function oauthSignIn(oauth: FakeOAuthServer): AssistantMcpConnection["credential"] & { kind: "oauth" } {
  const redirect = "http://127.0.0.1:3000/api/connections/mcp/callback";
  const clientId = `owner-app-${randomUUID()}`;
  const clientSecret = ["client-secret-", "PLANTED", randomUUID().replaceAll("-", "")].join("");
  oauth.addClient(clientId, { secret: clientSecret, redirectUris: [redirect], auth: "client_secret_post" });
  const verifier = randomUUID() + randomUUID();
  const authorize = new URL("https://mcp.notes.example/authorize");
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    state: "s",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: "https://mcp.notes.example/mcp",
  }).toString();
  const code = oauth.consent(authorize.toString()).get("code")!;
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirect,
    code_verifier: verifier,
    resource: "https://mcp.notes.example/mcp",
    client_id: clientId,
    client_secret: clientSecret,
  });
  const answer = oauth.handle({ method: "POST", url: "https://mcp.notes.example/token", headers: {}, body: form.toString() })!;
  const refreshToken = (JSON.parse(answer.body) as { refresh_token: string }).refresh_token;
  return { kind: "oauth", refreshToken, tokenEndpoint: "https://mcp.notes.example/token", resource: "https://mcp.notes.example/mcp", clientId, clientSecret, clientAuth: "client_secret_post" };
}

describe.each(MODES)("an OAuth sign-in reaches only the Assistant gateway, with the Assistant run as a %s", (mode) => {
  it("the gateway refreshes with it and hands a rotated refresh token back to the factory alone; nothing else holds any of it", async () => {
    const { fake, instance, dataDir, containers } = await setUp(mode, planted());
    fake.server.requireHeader = undefined;
    const oauth = fake.server.useOAuth();
    oauth.rotate = true;
    const credential = oauthSignIn(oauth);
    const renewals: AssistantMcpRefreshTokenRenewal[] = [];
    instance.onMcpRefreshTokenRenewed((renewal) => renewals.push(renewal));
    instance.setMcpConnections([{ ...notes(""), signIn: "oauth", credential }]);

    expect(await instance.listMcpTools("notes")).toMatchObject({ ok: true, tools: FAKE_MCP_TOOLS });
    await expect.poll(() => renewals).toEqual([{ name: "notes", refreshToken: expect.stringMatching(/^fake-refresh-/), replaces: credential.refreshToken }]);

    await instance.connectors();
    const accessTokens = fake.server.seen.flatMap((request) => (request.authorization === undefined ? [] : [request.authorization.replace(/^Bearer /, "")]));
    expect(accessTokens.length).toBeGreaterThan(0);
    for (const secret of [credential.refreshToken, credential.clientSecret!, renewals[0]!.refreshToken, ...accessTokens]) {
      for (const record of launched) {
        expect(JSON.stringify(record.env)).not.toContain(secret);
        expect(record.args.join(" ")).not.toContain(secret);
        expect(record.output.join("")).not.toContain(secret);
      }
      for (const record of assistantLaunch()) {
        expect(record.stdin.join("")).not.toContain(secret);
        expect(JSON.stringify(record.told)).not.toContain(secret);
      }
      if (containers !== undefined) expect(JSON.stringify([containers.specs, containers.runArgs, containers.firstLines])).not.toContain(secret);
      for (const text of filesUnder(dataDir)) expect(text).not.toContain(secret);
    }
  }, 30_000);
});
