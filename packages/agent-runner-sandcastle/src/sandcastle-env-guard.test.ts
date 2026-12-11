import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunOptions, RunResult } from "@ai-hero/sandcastle";
import type { RunEvent, RunRequest } from "@software-factory/foreman";
import { SandcastleAgentRunner, sandcastleSandbox } from "./index.ts";

/**
 * Sandcastle 0.18.0 reads `<clone>/.sandcastle/.env` and fills every key
 * listed there with an empty value from the factory's own environment, then
 * passes the result into the sandbox. The runner refuses such a Run (ADR-0007).
 */
const HOST_TOKEN = "host-oauth-token-must-not-leak";
const HOST_API_KEY = ["sk-ant-api03-", "HOST-KEY-MUST-NOT-LEAK"].join("");

const REQUEST: RunRequest = {
  role: "implementer",
  prompt: "/mattpocock-skills:tdd Implement Ticket #3: Add dark mode",
  orderId: "0c9e4f7a-1111-2222-3333-444455556666",
  targetRepo: "kobikis/example-app",
  image: "software-factory-sandbox:0123456789ab",
  ticketId: "3",
};

function harness(clone: string, agentEnv: Record<string, string> = { CLAUDE_CODE_OAUTH_TOKEN: "factory-token" }) {
  const calls: RunOptions[] = [];
  const run = async (options: RunOptions): Promise<RunResult> => {
    calls.push(options);
    return { iterations: [{ sessionId: "s" }], stdout: "", commits: [], branch: "b" };
  };
  const secretsDir = mkdtempSync(join(tmpdir(), "sf-env-guard-secrets-"));
  const sandbox = sandcastleSandbox({ repoDir: async () => clone, run, secretsDir, agentEnv });
  const runner = new SandcastleAgentRunner({ sandbox });
  const events: RunEvent[] = [];
  const onEvent = async (event: RunEvent) => {
    events.push(event);
  };
  return { runner, calls, events, onEvent };
}

function newClone(): string {
  return mkdtempSync(join(tmpdir(), "sf-env-guard-clone-"));
}

describe("a Target Repo clone with .sandcastle/.env", () => {
  beforeEach(() => vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", HOST_TOKEN));
  afterEach(() => vi.unstubAllEnvs());

  it("refuses the Run without a retry, naming the file, and never calls Sandcastle", async () => {
    const clone = newClone();
    mkdirSync(join(clone, ".sandcastle"));
    writeFileSync(join(clone, ".sandcastle", ".env"), "CLAUDE_CODE_OAUTH_TOKEN=\n");
    const { runner, calls, events, onEvent } = harness(clone);

    const { runId } = await runner.startRun(REQUEST, onEvent);

    const failed = await vi.waitFor(() => {
      const event = events.find((candidate) => candidate.type === "RunFailed");
      if (!event) throw new Error("no RunFailed yet");
      return event;
    });
    expect(failed).toMatchObject({ type: "RunFailed", runId, retry: false });
    if (failed.type !== "RunFailed") throw new Error("unreachable");
    expect(failed.reason).toContain(join(clone, ".sandcastle", ".env"));
    expect(failed.reason).toMatch(/Run Recipe/);
    expect(calls).toEqual([]);
    expect(JSON.stringify(events)).not.toContain(HOST_TOKEN);
  });

  it("refuses a .sandcastle/.env that asks for the factory's ANTHROPIC_API_KEY, which never reaches events", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", HOST_API_KEY);
    const clone = newClone();
    mkdirSync(join(clone, ".sandcastle"));
    writeFileSync(join(clone, ".sandcastle", ".env"), "ANTHROPIC_API_KEY=\n");
    const { runner, calls, events, onEvent } = harness(clone, { ANTHROPIC_API_KEY: "factory-key" });

    await runner.startRun(REQUEST, onEvent);

    await vi.waitFor(() => expect(events.find((event) => event.type === "RunFailed")).toMatchObject({ retry: false }));
    expect(calls).toEqual([]);
    expect(JSON.stringify(events)).not.toContain(HOST_API_KEY);
  });

  it("passes no host API key into a sandbox the factory starts on its own API key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", HOST_API_KEY);
    const clone = newClone();
    const { runner, calls, onEvent } = harness(clone, { ANTHROPIC_API_KEY: "factory-key" });

    await runner.startRun(REQUEST, onEvent);

    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(JSON.stringify([calls[0]!.agent.env, calls[0]!.sandbox.env ?? {}])).not.toContain(HOST_API_KEY);
  });

  it("refuses a .sandcastle/.env that is only a symlink", async () => {
    const clone = newClone();
    mkdirSync(join(clone, ".sandcastle"));
    symlinkSync(join(clone, "nowhere"), join(clone, ".sandcastle", ".env"));
    const { runner, calls, events, onEvent } = harness(clone);

    await runner.startRun(REQUEST, onEvent);

    await vi.waitFor(() => expect(events.find((event) => event.type === "RunFailed")).toMatchObject({ retry: false }));
    expect(calls).toEqual([]);
  });

  it("starts the Run normally when the clone has no .sandcastle/.env", async () => {
    const clone = newClone();
    mkdirSync(join(clone, ".sandcastle"));
    writeFileSync(join(clone, ".sandcastle", "Dockerfile"), "FROM node:22\n");
    const { runner, calls, onEvent } = harness(clone);

    await runner.startRun(REQUEST, onEvent);

    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.cwd).toBe(clone);
    // Only what the factory passes reaches the sandbox, and none of it from the host's own environment.
    expect(JSON.stringify([calls[0]!.agent.env, calls[0]!.sandbox.env ?? {}])).not.toContain(HOST_TOKEN);
  });
});
