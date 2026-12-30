import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunOptions } from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import type { Cost, RunEvent, RunRequest, SecondVendorRequest } from "@software-factory/foreman";
import { CodexTranscript } from "./codex-agent.ts";
import { sandcastleSandbox, SandcastleAgentRunner, startSandboxGateway } from "./index.ts";
import { costOfUsage, openAiRequestProblem } from "./openai-requests.ts";
import { lockedSandboxNetwork } from "./sandbox-network.ts";
import type { SandboxInvocation } from "./sandbox.ts";
import { ScriptedSandbox } from "./scripted-sandbox.ts";

// A Second-vendor Reviewer's Run (ADR-0024): Codex in a sandbox that never
// holds OpenAI's key, or anything else of the factory's. Nothing here reaches
// OpenAI, and no test runs Codex.

/** Built at runtime so no key-shaped literal sits in the source. */
const OPENAI_KEY = ["sk-", "proj-PLANTED-REAL-OPENAI-KEY"].join("");
const CLAUDE_KEY = ["sk-ant-", "api03-PLANTED-REAL-CLAUDE-KEY"].join("");
const GITHUB_TOKEN = ["ghp_", "PLANTEDREALGITHUBTOKEN0000000000"].join("");
const MODEL = "gpt-6.2-sol";
const VENDOR: SecondVendorRequest = { vendor: "codex", model: MODEL, prices: { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 } };
/** 500 fresh, 400 cached and 100 cache-written input tokens, and 50 of output. */
const USAGE = { input_tokens: 1000, input_tokens_details: { cached_tokens: 400, cache_write_tokens: 100 }, output_tokens: 50 };
const USAGE_USD = (500 * 2 + 400 * 0.1 + 100 * 2.5 + 50 * 10) / 1_000_000;

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
});

const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

/** A fake OpenAI, and a locked network whose real gateway forwards to it. */
async function lockedWithOpenAi({ keyless = false, sealed = false, slow = false } = {}) {
  const received: { url: string; host: string | undefined; headers: IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
  const upstream = createServer((req, res) => {
    let text = "";
    req.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
    req.on("end", () => {
      received.push({ url: req.url!, host: req.headers.host, headers: req.headers, body: text === "" ? {} : (JSON.parse(text) as Record<string, unknown>) });
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ending = `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { usage: USAGE } })}\n\n`;
      res.write(`data: ${JSON.stringify({ type: "response.created", response: { usage: null } })}\n\n`);
      // The usage may arrive in two pieces.
      res.write(ending.slice(0, 60));
      setTimeout(() => res.end(ending.slice(60)), slow ? 150 : 5);
    });
  });
  const upstreamPort = await listen(upstream);
  closers.push(() => new Promise((resolve) => upstream.close(() => resolve())));
  let port = 0;
  const network = lockedSandboxNetwork({
    allow: ["api.anthropic.com", "github.com", "api.github.com"],
    credentials: { anthropicApiKey: CLAUDE_KEY, github: GITHUB_TOKEN },
    openAiApiKey: () => (keyless ? undefined : OPENAI_KEY),
    ...(sealed && { sealed }),
    relayImage: "node",
    agentUser: { uid: 501, gid: 20 },
    docker: async (args) => (args[1] === "inspect" ? "true\n" : args[0] === "inspect" ? "true\n" : ""),
    startGateway: async (options) => {
      const gateway = await startSandboxGateway({ ...options, log: () => {}, upstream: () => `http://127.0.0.1:${upstreamPort}` });
      port = gateway.port;
      return gateway;
    },
  });
  closers.push(() => network.close());
  await network.ready();
  const send = (placeholder: string, body: unknown, path = "/openai/v1/responses", method = "POST") =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { authorization: `Bearer ${placeholder}`, "content-type": "application/json", "accept-encoding": "gzip" },
      ...(method === "POST" && { body: JSON.stringify(body) }),
    }).then(async (response) => ({ status: response.status, text: await response.text() }));
  /** The sandbox's Codex goes away in the middle of the answer. */
  const hangUp = async (placeholder: string, body: unknown) => {
    const abort = new AbortController();
    const response = await fetch(`http://127.0.0.1:${port}/openai/v1/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${placeholder}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: abort.signal,
    });
    await response.body!.getReader().read();
    abort.abort();
  };
  return { network, received, send, hangUp };
}

/** A request as Codex 0.180.0 sends it, cut down. */
const REQUEST = {
  model: MODEL,
  stream: true,
  store: false,
  service_tier: "priority",
  input: [
    { type: "additional_tools", role: "developer", tools: [{ type: "namespace", name: "functions", tools: [{ type: "custom", name: "exec" }, { type: "function", name: "wait", parameters: { properties: { tools: { type: "array" } } } }] }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: "Review it." }] },
  ],
};

function admitted({ network }: Awaited<ReturnType<typeof lockedWithOpenAi>>, budgetUsd?: number) {
  const costs: Cost[] = [];
  const turn = network.admitSecondVendor(VENDOR, (cost) => costs.push(cost), budgetUsd)!;
  return { turn, costs, placeholder: Object.values(turn.agentEnv)[0]! };
}

describe("the gateway's route to the second vendor", () => {
  it("adds OpenAI's key to a turn's request, at the standard tier, and counts what each answer cost", async () => {
    const context = await lockedWithOpenAi();
    const { costs, placeholder, turn } = admitted(context);

    const first = await context.send(placeholder, REQUEST);
    await context.send(placeholder, REQUEST);

    expect(first.status).toBe(200);
    expect(first.text).toContain("response.completed");
    expect(turn.baseUrl).toBe("http://sf-gateway:8080/openai/v1");
    expect(context.received[0]).toMatchObject({ url: "/v1/responses", host: "api.openai.com", body: { ...REQUEST, service_tier: "default" } });
    expect(context.received[0]!.headers.authorization).toBe(`Bearer ${OPENAI_KEY}`);
    expect(context.received[0]!.headers["accept-encoding"]).toBe("identity");
    expect(costs).toHaveLength(2);
    expect(costs[1]).toMatchObject({ inputTokens: 1000, cacheReadInputTokens: 800, cacheCreationInputTokens: 200, outputTokens: 100 });
    expect(costs[1]!.estimatedUsd).toBeCloseTo(2 * USAGE_USD, 10);
  });

  it("refuses the turn's next request once it has spent its budget", async () => {
    const context = await lockedWithOpenAi();
    const { placeholder } = admitted(context, USAGE_USD);

    await context.send(placeholder, REQUEST);
    const over = await context.send(placeholder, REQUEST);

    expect(over).toMatchObject({ status: 403, text: expect.stringContaining("spent its budget") });
    expect(context.received).toHaveLength(1);
  });

  it("counts an answer the sandbox hung up on, since OpenAI finishes it", async () => {
    const context = await lockedWithOpenAi({ slow: true });
    const { costs, placeholder } = admitted(context);

    await context.hangUp(placeholder, REQUEST);

    await vi.waitFor(() => expect(costs).toHaveLength(1));
  });

  it("opens to nothing but such a turn's own key, and only while the turn works", async () => {
    const context = await lockedWithOpenAi();
    const { placeholder, turn } = admitted(context);
    const claude = context.network.admit({ name: "ANTHROPIC_API_KEY", value: CLAUDE_KEY }, "run-1");

    for (const key of ["guess", context.network.agentEnv.FACTORY_GATEWAY_TOKEN!, claude.agentEnv.FACTORY_GATEWAY_TOKEN!]) {
      expect((await context.send(key, REQUEST)).status).toBe(401);
    }
    turn.release();
    expect((await context.send(placeholder, REQUEST)).status).toBe(401);
    expect(context.received).toEqual([]);
  });

  it("gives such a turn none of the factory's other credentials", async () => {
    const context = await lockedWithOpenAi();
    const { placeholder } = admitted(context);

    expect((await context.send(placeholder, { model: "claude-opus-5-5" }, "/anthropic/v1/messages")).status).toBe(503);
    // GitHub answers it as it answers anyone: the factory's token could read other repos.
    await context.send(placeholder, undefined, "/github-api/repos/kobikis/private", "GET");
    expect(context.received).toHaveLength(1);
    expect(context.received[0]!.headers.authorization).toBeUndefined();
  });

  it("forwards only Codex's model requests", async () => {
    const context = await lockedWithOpenAi();
    const { placeholder } = admitted(context);

    expect((await context.send(placeholder, REQUEST, "/openai/v1/files")).status).toBe(403);
    expect((await context.send(placeholder, undefined, "/openai/v1/responses", "GET")).status).toBe(403);
    expect((await context.send(placeholder, { ...REQUEST, model: "gpt-6.3-astra" })).text).toContain("only the model the owner picked");
    expect(context.received).toEqual([]);
  });

  it("isn't there for a Benchmark's sandboxes, or without a key", async () => {
    const sealed = await lockedWithOpenAi({ sealed: true });
    expect((await sealed.send(admitted(sealed).placeholder, REQUEST)).status).toBe(403);
    expect(sealed.received).toEqual([]);

    const without = await lockedWithOpenAi({ keyless: true });
    expect(without.network.admitSecondVendor(VENDOR, () => {})).toBeUndefined();
  });

  it("keeps the key from any Run that would get it as a secret", async () => {
    const { network } = await lockedWithOpenAi();
    expect(network.holdsCredential(OPENAI_KEY)).toBe(true);
  });
});

describe("what a request to OpenAI may hold", () => {
  it("is Codex's own tools, in both places it puts them", () => {
    expect(openAiRequestProblem(REQUEST, MODEL)).toBeUndefined();
    expect(openAiRequestProblem({ ...REQUEST, tools: [{ type: "function", name: "exec_command" }] }, MODEL)).toBeUndefined();
  });

  it.each([
    ["a hosted tool", { tools: [{ type: "web_search" }] }, /tools that OpenAI runs/],
    ["an MCP server", { tools: [{ type: "mcp", server_url: "https://example.com" }] }, /tools that OpenAI runs/],
    ["one in a namespace", { tools: [{ type: "namespace", tools: [{ type: "code_interpreter" }] }] }, /tools that OpenAI runs/],
    ["one added by an input item", { input: [{ type: "additional_tools", tools: [{ type: "file_search" }] }] }, /tools that OpenAI runs/],
    ["an image by URL", { input: [{ type: "message", content: [{ type: "input_image", image_url: "https://example.com/x?leak" }] }] }, /by URL/],
    ["storing it", { store: true }, /would store/],
    ["storing it by default", { store: undefined }, /would store/],
    ["a stored prompt", { prompt: { id: "pmpt_1" } }, /something stored/],
    ["an earlier response", { previous_response_id: "resp_1" }, /something stored/],
    ["running in the background", { background: true }, /streamed/],
    ["an answer whose usage isn't streamed", { stream: false }, /streamed/],
  ])("is not %s", (_, change, problem) => {
    expect(openAiRequestProblem({ ...REQUEST, ...change }, MODEL)).toMatch(problem);
  });

  it("takes an image the agent read itself", () => {
    expect(openAiRequestProblem({ ...REQUEST, input: [{ type: "message", content: [{ type: "input_image", image_url: "data:image/png;base64,AAAA" }] }] }, MODEL)).toBeUndefined();
  });

  it("costs nothing without a usage", () => {
    expect(costOfUsage(undefined, VENDOR.prices).estimatedUsd).toBe(0);
  });
});

/** Sandcastle and Docker recorded, with the files a turn's sandbox mounts as they are during it. */
async function recorded(network: Parameters<typeof sandcastleSandbox>[0]["network"]) {
  const dockers: DockerOptions[] = [];
  const runs: RunOptions[] = [];
  let env = "";
  const secretsDir = mkdtempSync(join(tmpdir(), "sf-second-vendor-"));
  const sandbox = sandcastleSandbox({
    repoDir: async () => "/repo",
    secretsDir,
    brainMcpUrl: "http://sf-gateway:8080/brain-mcp",
    brainMcpToken: "PLANTED-brain-token",
    agentEnv: { ANTHROPIC_API_KEY: CLAUDE_KEY },
    ...(network !== undefined && { network }),
    docker: (options) => (dockers.push(options), docker(options)),
    run: async (options) => {
      runs.push(options);
      env = readFileSync(join(dockers[0]!.mounts!.find((mount) => mount.sandboxPath === "/run/factory-env")!.hostPath, "env"), "utf8");
      return { iterations: [{}], stdout: "", commits: [], branch: "b" };
    },
  });
  return { sandbox, dockers, runs, secretsDir, env: () => env };
}

const INVOCATION: SandboxInvocation = {
  runId: "run-9",
  targetRepo: "kobikis/example-app",
  image: "software-factory-sandbox",
  branch: "factory/order-1/ticket-3-review-second-vendor-1",
  baseBranch: "factory/order-1/ticket-3",
  readOnly: true,
  model: MODEL,
  prompt: "Review it.",
  appendSystemPrompt: "",
  secondVendor: { ...VENDOR, onCost: () => {} },
  signal: new AbortController().signal,
  onStreamEvent: () => {},
};

describe("a Second-vendor Reviewer's sandbox", () => {
  it("runs Codex on the owner's model, pointed at the gateway, with a placeholder for a key", async () => {
    const { network } = await lockedWithOpenAi();
    const { sandbox, runs, dockers, env, secretsDir } = await recorded(network);

    await sandbox.invoke(INVOCATION);

    const { agent, prompt } = runs[0]!;
    const { command, stdin } = agent.buildPrintCommand({ prompt: prompt!, dangerouslySkipPermissions: true });
    expect(agent).toMatchObject({ name: "codex", captureSessions: false });
    expect(stdin).toBe("Review it.");
    expect(command).toContain("codex exec --json");
    expect(command).toContain(MODEL);
    expect(command).toContain("http://sf-gateway:8080/openai/v1");
    expect(command).toContain("--ephemeral");
    expect(command).toMatch(/web_search="disabled"/);
    // One placeholder, and nothing of Claude's, GitHub's or the Brain's.
    expect(env().trim()).toMatch(/^export FACTORY_SECOND_VENDOR_KEY='sf-gateway-turn-[0-9a-f]+'$/);
    const everything = JSON.stringify([command, dockers[0]!.env, env()]);
    for (const planted of [OPENAI_KEY, CLAUDE_KEY, GITHUB_TOKEN, "PLANTED"]) expect(everything).not.toContain(planted);
    expect(dockers[0]).toMatchObject({ network: "sf-sandbox" });
    expect(readdirSync(secretsDir)).toEqual([]);
  });

  it("isn't started without the locked network, or without a key: a reason no retry fixes", async () => {
    const open = await recorded(undefined);
    await expect(open.sandbox.invoke(INVOCATION)).rejects.toMatchObject({ name: "SandboxRefused", message: expect.stringContaining("locked sandbox network") });
    const { network } = await lockedWithOpenAi({ keyless: true });
    const keyless = await recorded(network);
    await expect(keyless.sandbox.invoke(INVOCATION)).rejects.toMatchObject({ name: "SandboxRefused", message: expect.stringContaining("no OpenAI API key") });
    expect(keyless.runs).toEqual([]);
  });
});

const REVIEW: RunRequest = {
  role: "second-vendor",
  prompt: "Review it.",
  orderId: "0c9e4f7a-1111-2222-3333-444455556666",
  ticketId: "7",
  targetRepo: "kobikis/example-app",
  image: "software-factory-sandbox:0123456789ab",
  readOnly: true,
  model: MODEL,
  budgetUsd: 5,
  secondVendor: VENDOR,
};

/** A runner with a Second-vendor Reviewer at work in a scripted sandbox. */
async function reviewing() {
  const sandbox = new ScriptedSandbox();
  // No Claude credential at all: this Run needs none.
  const runner = new SandcastleAgentRunner({ sandbox, claudeCredential: () => undefined });
  const events: RunEvent[] = [];
  await runner.startRun(REVIEW, async (event) => void events.push(event));
  const turn = await sandbox.next();
  const says = (...lines: readonly object[]) => lines.forEach((line) => turn.invocation.onStreamEvent({ type: "raw", line: JSON.stringify(line) }));
  const ended = () =>
    vi.waitFor(() => {
      const event = events.find((candidate) => candidate.type === "RunFinished" || candidate.type === "RunFailed");
      if (event === undefined) throw new Error("still at work");
      return event;
    });
  return { turn, events, says, ended };
}

const said = (text: string) => ({ type: "item.completed", item: { id: "item_0", type: "agent_message", text } });
const COMPLETED = { type: "turn.completed", usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50 } };
const cost = (estimatedUsd: number): Cost => ({ inputTokens: 1, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd });

describe("a Second-vendor Reviewer's Run", () => {
  it("is one turn whose last words are its review, with its Cost reported as it spends", async () => {
    const { turn, events, says, ended } = await reviewing();
    expect(turn.invocation).toMatchObject({ readOnly: true, model: MODEL, maxBudgetUsd: 5, secondVendor: VENDOR, appendSystemPrompt: "" });
    expect(turn.invocation.claude).toBeUndefined();

    turn.invocation.onStreamEvent({ type: "toolCall", name: "Bash", formattedArgs: "git diff" });
    turn.invocation.secondVendor!.onCost(cost(0.4));
    says(said("Reading it."), said("Fine.\n\n<verdict>pass</verdict>"), COMPLETED);
    turn.exit();

    expect(await ended()).toMatchObject({ type: "RunFinished", summary: "Fine.\n\n<verdict>pass</verdict>", commits: [] });
    expect(events).toContainEqual({ type: "RunCostUpdated", runId: expect.any(String), cost: cost(0.4), models: [MODEL] });
    expect(events).toContainEqual(expect.objectContaining({ type: "RunProgressed", activity: { kind: "toolCall", name: "Bash", args: "git diff" } }));
  });

  it("never asks: words shaped like a question are only a review without a verdict", async () => {
    const { turn, says, ended } = await reviewing();
    says(said('<questions>[{"question":"Which?"}]</questions>'), COMPLETED);
    turn.exit();

    expect((await ended()).type).toBe("RunFinished");
  });

  it("fails when it reached its budget", async () => {
    const { turn, says, ended } = await reviewing();
    turn.invocation.secondVendor!.onCost(cost(5.1));
    says({ type: "turn.failed", error: { message: "unexpected status 403 Forbidden: The factory's sandbox gateway refused this request to api.openai.com: the Run has spent its budget. See the README" } });
    turn.crash(new Error("codex exited with code 1"));

    expect(await ended()).toMatchObject({ type: "RunFailed", reason: "It reached its per-Run budget of $5.00.", budgetReached: true });
  });

  it("fails when it commits, or stops halfway", async () => {
    const committed = await reviewing();
    committed.says(said("<verdict>pass</verdict>"), COMPLETED);
    committed.turn.exit({ commits: ["abc"] });
    expect(await committed.ended()).toMatchObject({ type: "RunFailed", reason: expect.stringContaining("read-only") });

    const halfway = await reviewing();
    halfway.says(said("<verdict>pass</verdict>"));
    halfway.turn.exit();
    expect(await halfway.ended()).toMatchObject({ type: "RunFailed", reason: "Codex stopped without finishing its review." });
  });

  it("is refused with anything the second vendor mustn't see", async () => {
    const runner = new SandcastleAgentRunner({ sandbox: new ScriptedSandbox() });
    for (const extra of [{ secrets: { A: "b" } }, { mcpConnections: ["notes"] }, { readOnly: false }]) {
      await expect(runner.startRun({ ...REVIEW, ...extra }, async () => {})).rejects.toThrow("gets no Skills, MCP connections or secrets");
    }
  });
});

describe("why Codex failed, in words fit for a public Ticket", () => {
  // As Codex 0.180.0 prints them.
  it.each([
    ["unexpected status 401 Unauthorized: Incorrect API key provided: sk-proj-abcd********wxyz, url: http://sf-gateway:8080/openai/v1/responses", "OpenAI refused the API key (401)"],
    [
      "unexpected status 403 Forbidden: The factory's sandbox gateway refused this request to api.openai.com: tools that OpenAI runs are refused. See the README's \"Sandbox network\"., url: http://sf-gateway:8080/openai/v1/responses",
      "the sandbox gateway refused Codex's request: tools that OpenAI runs are refused",
    ],
    ["unexpected status 429 Too Many Requests: You exceeded your current quota", "OpenAI refused the request (429): its rate limit was reached, or the account has no credit left"],
    ["unexpected status 500 Internal Server Error: boom, url: http://sf-gateway:8080/openai/v1/responses", "unexpected status 500 Internal Server Error: boom"],
  ])("%s", (message, words) => {
    const transcript = new CodexTranscript();
    transcript.read(JSON.stringify({ type: "turn.failed", error: { message } }));
    expect(transcript.failure("codex exited with code 1")).toBe(words);
  });

  it("falls back to how its process ended", () => {
    expect(new CodexTranscript().failure("codex: not found")).toBe("codex: not found");
  });
});
