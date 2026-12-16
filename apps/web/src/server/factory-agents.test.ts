import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { SandcastleAgentRunner, sandcastleAgentRunnerFromEnv, type Sandbox, type SandboxInvocation } from "@software-factory/agent-runner-sandcastle";
import { createForeman, SUPERVISOR_INSTRUCTIONS, type ConnectionView, type RunEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets, InMemoryStateStore } from "@software-factory/foreman/fakes";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkClaudeCredential, fakeClaudeFetch } from "./claude-credential-check";
import type { Env } from "./connection-changes";
import { effectiveEnv, resolveConnections } from "./connections";
import { realAgents } from "./factory-agents";
import { createFactoryClaudeConnection } from "./factory-claude";

// The server's config seam for real agents (FACTORY_AGENT_RUNNER=sandcastle):
// the factory starts with no Claude credential at all, and the coding agents
// and the Supervisor pick up a key saved on Claude for the factory from the
// next Run, without a restart. No Docker and no model: a recording sandbox
// and a recording Agent SDK stand in.

/** Built at run time, never printed. */
const plantedKey = () => ["sk-ant-", "api03-", "PLANTED", randomBytes(12).toString("hex")].join("");

const REQUEST = { role: "frontend", prompt: "Build it", orderId: "0c9e4f7a-1111-2222-3333-444455556666", targetRepo: "kobikis/example-app", image: "software-factory-sandbox:0123456789ab" };

/** The real agents' env file with no Claude credential in it. */
function realEnv(): Env {
  const home = mkdtempSync(join(tmpdir(), "sf-real-agents-"));
  return { FACTORY_AGENT_RUNNER: "sandcastle", FACTORY_REPOS_DIR: join(home, "repos"), FACTORY_EVIDENCE_DIR: join(home, "evidence"), PATH: "/usr/bin:/bin" };
}

/** A sandbox that records each agent turn and never starts one. */
function recordingSandbox() {
  const invocations: SandboxInvocation[] = [];
  const sandbox: Sandbox = { invoke: (invocation) => (invocations.push(invocation), new Promise(() => {})) };
  return { sandbox, invocations };
}

/** The Agent SDK's `query`, recording each assessment's env, answering with an empty score. */
function recordingQuery() {
  const envs: Record<string, string | undefined>[] = [];
  const query = (params: { prompt: string; options: Options }) => {
    envs.push(params.options.env ?? {});
    return (async function* () {
      yield { type: "result", subtype: "success", is_error: false, result: "{}", total_cost_usd: 0, modelUsage: {} } as unknown as SDKMessage;
    })();
  };
  return { query, envs };
}

describe("real agents start without a Claude credential, and use the card's key once it is saved", () => {
  it("builds the real runner and Supervisor from an env file with no credential, and says what to do", () => {
    const env = realEnv();
    const dataDir = mkdtempSync(join(tmpdir(), "sf-real-agents-data-"));

    const started = () => realAgents({ env, connectionEnv: () => env, dataDir, runner: (claude) => sandcastleAgentRunnerFromEnv(env, undefined, undefined, undefined, undefined, claude) });

    expect(started).not.toThrow();
    expect(started().notice).toMatch(/no Claude credential yet.*Claude for the factory.*ANTHROPIC_API_KEY/);
  });

  it("refuses Runs and assessments until a key is saved on the card, then gives it to the next Run and the Supervisor, without a restart", async () => {
    const env = realEnv();
    const ports = createFakePorts({ now: new Date("2026-12-05T10:00:00Z") });
    const foreman = createForeman(ports, { reconcileEveryMs: 0 });
    await foreman.ready();
    const secrets = new InMemoryConnectionSecrets();
    let connectionEnv: Env = effectiveEnv(env, await resolveConnections(env, secrets));
    const card = createFactoryClaudeConnection({
      foreman,
      secrets,
      env: () => env,
      setConnectionEnv: (next) => void (connectionEnv = next),
      checkCredential: (credential) => checkClaudeCredential(credential, { fetch: fakeClaudeFetch }),
      checks: new InMemoryStateStore(),
      now: () => new Date("2026-12-05T10:00:00Z"),
    });
    const { sandbox, invocations } = recordingSandbox();
    const { query, envs } = recordingQuery();
    const { agentRunner, supervisor } = realAgents({
      env,
      connectionEnv: () => connectionEnv,
      dataDir: mkdtempSync(join(tmpdir(), "sf-real-agents-data-")),
      runner: (claude) => new SandcastleAgentRunner({ sandbox, claudeCredential: claude }),
      query,
    });
    const events: RunEvent[] = [];
    const onEvent = async (event: RunEvent) => void events.push(event);
    await card.report("start");
    const view = () => foreman.connections().find((connection) => connection.name === "factory-claude") as ConnectionView;
    expect(view()).toMatchObject({ state: "not-connected" });

    const { runId: refused } = await agentRunner.startRun(REQUEST, onEvent);
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: "RunFailed", runId: refused, retry: false })));
    await expect(supervisor.assess({ runId: refused, orderId: REQUEST.orderId, model: "claude-haiku-5-5", instructions: SUPERVISOR_INSTRUCTIONS, observation: "{}" })).rejects.toThrow(
      /Claude for the factory.*ANTHROPIC_API_KEY/,
    );

    const key = plantedKey();
    expect((await card.connect({ apiKey: key })).ok).toBe(true);
    const { runId } = await agentRunner.startRun(REQUEST, onEvent);
    await vi.waitFor(() => expect(invocations).toHaveLength(1));
    await supervisor.assess({ runId, orderId: REQUEST.orderId, model: "claude-haiku-5-5", instructions: SUPERVISOR_INSTRUCTIONS, observation: "{}" });

    expect(view()).toMatchObject({ state: "connected" });
    expect(invocations[0]!.claude).toEqual({ name: "ANTHROPIC_API_KEY", value: key });
    expect(envs).toHaveLength(1);
    expect(envs[0]!.ANTHROPIC_API_KEY).toBe(key);
  });
});
