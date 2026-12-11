import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { RunEvent, RunRequest } from "@software-factory/foreman";
import { SandcastleAgentRunner, type ClaudeCredential } from "./index.ts";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";

// The factory's Claude credential per Run (README "Connections"): each Run
// takes the credential there is when it starts (the env file's, else the
// Claude for the factory card's) and keeps it for all its turns, so a key
// saved or disconnected on the card reaches only the Runs that start after.

/** Built at run time, never printed: no key-shaped text sits in the source. */
const plantedKey = (marker: string): ClaudeCredential => ({ name: "ANTHROPIC_API_KEY", value: ["sk-ant-", "api03-", marker, randomBytes(8).toString("hex")].join("") });

const REQUEST: RunRequest = { role: "frontend", prompt: "Build it", orderId: "0c9e4f7a-1111-2222-3333-444455556666", targetRepo: "kobikis/example-app", image: "software-factory-sandbox:0123456789ab" };

function harness(initial: ClaudeCredential | undefined) {
  let current = initial;
  const sandbox = new ScriptedSandbox();
  const runner = new SandcastleAgentRunner({ sandbox, claudeCredential: () => current });
  const events: RunEvent[] = [];
  const onEvent = async (event: RunEvent) => void events.push(event);
  const reported = <T extends RunEvent["type"]>(type: T, runId: string) =>
    vi.waitFor(() => {
      const found = events.findLast((event) => event.type === type && event.runId === runId);
      if (!found) throw new Error(`no ${type} yet`);
      return found as Extract<RunEvent, { type: T }>;
    });
  return { sandbox, runner, onEvent, reported, events, set: (next: ClaudeCredential | undefined) => void (current = next) };
}

/** Ends a turn with a question, so the Run waits on the owner. */
function ask(turn: Awaited<ReturnType<ScriptedSandbox["next"]>>, session: string) {
  const text = `<questions>${JSON.stringify([{ question: "Which?" }])}</questions>`;
  turn.stream(line.init(session), line.result({ text, sessionId: session })).exit();
}

describe("the factory's Claude credential, per Run", () => {
  it("is taken when a Run starts and kept for all its turns; a Run started after a new key is saved gets the new one", async () => {
    const first = plantedKey("FIRST");
    const second = plantedKey("SECOND");
    const { sandbox, runner, onEvent, reported, set } = harness(first);
    const { runId: earlier } = await runner.startRun(REQUEST, onEvent);
    const opening = await sandbox.next();
    expect(opening.invocation.claude).toEqual(first);

    set(second);
    ask(opening, "session-1");
    await reported("RunAsked", earlier);
    await runner.resumeRun(earlier, "This one.");
    const resumed = await sandbox.next();
    const { runId: later } = await runner.startRun(REQUEST, onEvent);
    const fresh = await sandbox.next();

    expect(resumed.invocation.claude).toEqual(first);
    expect(fresh.invocation.claude).toEqual(second);
    // The Supervisor asks for the same credential the Run started with.
    expect(runner.claudeCredentialOf(earlier)).toEqual(first);
    expect(runner.claudeCredentialOf(later)).toEqual(second);
    expect(runner.claudeCredentialOf("no-such-run")).toBeUndefined();
  });

  it("refuses a new Run when there is none, saying where to set one, without starting a sandbox", async () => {
    const { sandbox, runner, onEvent, reported } = harness(undefined);

    const { runId } = await runner.startRun(REQUEST, onEvent);

    expect(await reported("RunFailed", runId)).toEqual({
      type: "RunFailed",
      runId,
      reason:
        "The factory has no Claude credential, so the Run was not started: paste an Anthropic API key on Factory settings → Claude for the factory, " +
        "or set ANTHROPIC_API_KEY in the env file, then retry.",
      retry: false,
    });
    expect(sandbox.invocations).toEqual([]);
  });

  it("keeps a working Run going after the key is disconnected, and refuses the Runs that start after", async () => {
    const key = plantedKey("KEPT");
    const { sandbox, runner, onEvent, reported, set } = harness(key);
    const { runId: working } = await runner.startRun(REQUEST, onEvent);
    ask(await sandbox.next(), "session-2");
    await reported("RunAsked", working);

    set(undefined);
    await runner.resumeRun(working, "Go on.");
    const resumed = await sandbox.next();
    const { runId: refused } = await runner.startRun(REQUEST, onEvent);

    expect(resumed.invocation.claude).toEqual(key);
    expect((await reported("RunFailed", refused)).reason).toMatch(/Claude for the factory/);
    expect(sandbox.invocations).toHaveLength(2);
  });

  it("is never kept with a Run waiting on the owner across a restart", async () => {
    const key = plantedKey("SAVED");
    const saved: unknown[] = [];
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({
      sandbox,
      claudeCredential: () => key,
      store: { load: async () => undefined, save: async (state: unknown) => void saved.push(JSON.stringify(state)) },
    });
    const events: RunEvent[] = [];
    const { runId } = await runner.startRun(REQUEST, async (event) => void events.push(event));
    ask(await sandbox.next(), "session-3");
    await vi.waitFor(() => expect(events.some((event) => event.type === "RunAsked" && event.runId === runId)).toBe(true));
    await vi.waitFor(() => expect(saved.length).toBeGreaterThan(0));

    expect(saved.join("\n")).not.toContain(key.value);
  });
});
