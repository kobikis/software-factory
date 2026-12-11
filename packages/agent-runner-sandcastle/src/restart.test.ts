import { describe, expect, it, vi } from "vitest";
import type { RunEvent, RunRequest } from "@software-factory/foreman";
import { InMemoryStateStore } from "@software-factory/foreman/fakes";
import { SandcastleAgentRunner } from "./index.ts";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";

const REQUEST: RunRequest = {
  role: "backend",
  prompt: "/mattpocock-skills:tdd Implement Ticket #7: Persist the theme",
  orderId: "0c9e4f7a-1111-2222-3333-444455556666",
  ticketId: "7",
  targetRepo: "kobikis/example-app",
  image: "software-factory-sandbox:0123456789ab",
  secrets: { DATABASE_URL: "postgres://dev-only-SECRET@localhost/app" },
};

function recorder() {
  const events: RunEvent[] = [];
  const onEvent = async (event: RunEvent) => {
    events.push(event);
  };
  async function reported<T extends RunEvent["type"]>(type: T): Promise<Extract<RunEvent, { type: T }>> {
    return vi.waitFor(() => {
      const found = events.findLast((event) => event.type === type);
      if (!found) throw new Error(`no ${type} yet`);
      return found as Extract<RunEvent, { type: T }>;
    });
  }
  return { events, onEvent, reported };
}

describe("SandcastleAgentRunner across a restart of the factory", () => {
  it("keeps a waiting Run's session, so the runner after the restart resumes it in that session", async () => {
    const store = new InMemoryStateStore();
    const before = recorder();
    const sandbox = new ScriptedSandbox();
    const { runId } = await new SandcastleAgentRunner({ sandbox, store }).startRun(REQUEST, before.onEvent);
    (await sandbox.next()).stream(line.init("session-7"), line.result({ text: "Follow the OS setting?", sessionId: "session-7" })).exit({ commits: ["a1"] });
    await before.reported("RunAsked");
    await vi.waitFor(() => expect(store.text).toContain("session-7"));

    const after = recorder();
    const sandboxAfter = new ScriptedSandbox();
    const restarted = new SandcastleAgentRunner({ sandbox: sandboxAfter, store });
    const secrets = { DATABASE_URL: "postgres://dev-only-SECRET@localhost/app" };
    expect(await restarted.reattach(runId, after.onEvent, { secrets })).toBe("waiting");
    await restarted.resumeRun(runId, "Yes.");

    const turn = await sandboxAfter.next();
    expect(turn.invocation).toMatchObject({
      prompt: "Yes.",
      resumeSession: "session-7",
      branch: "factory/order-0c9e4f7a/ticket-7",
      env: secrets,
      // In the image it started in, whatever the factory builds meanwhile.
      image: "software-factory-sandbox:0123456789ab",
    });
    turn.stream(line.init("session-7"), line.result({ text: "Done.\n<promise>COMPLETE</promise>", sessionId: "session-7" })).exit({ commits: ["b2"] });
    expect(await after.reported("RunFinished")).toMatchObject({ runId, commits: ["a1", "b2"] });
  });

  it("fails a waiting Run saved without an image (by a runner from before Runs had one) as a sandbox failure, so the Foreman starts it again", async () => {
    const store = new InMemoryStateStore();
    const sandbox = new ScriptedSandbox();
    const { runId } = await new SandcastleAgentRunner({ sandbox, store }).startRun(REQUEST, recorder().onEvent);
    (await sandbox.next()).stream(line.init("session-7"), line.result({ text: "Follow the OS setting?", sessionId: "session-7" })).exit();
    await vi.waitFor(() => expect(store.text).toContain("session-7"));
    // The runner before per-Run images saved its waiting Runs without one.
    const saved = JSON.parse(store.text!) as { runs: { request: { image?: string } }[] };
    for (const run of saved.runs) delete run.request.image;
    await store.save(saved);
    const after = recorder();
    const restarted = new SandcastleAgentRunner({ sandbox: new ScriptedSandbox(), store });
    expect(await restarted.reattach(runId, after.onEvent)).toBe("waiting");

    await restarted.resumeRun(runId, "Yes.");

    expect(await after.reported("RunFailed")).toMatchObject({ runId, sandbox: true });
  });

  it("has lost a Run that was working when the factory went down, and one it never had", async () => {
    const store = new InMemoryStateStore();
    const sandbox = new ScriptedSandbox();
    const { runId } = await new SandcastleAgentRunner({ sandbox, store }).startRun(REQUEST, recorder().onEvent);
    await sandbox.next();

    const restarted = new SandcastleAgentRunner({ sandbox: new ScriptedSandbox(), store });

    expect(await restarted.reattach(runId, recorder().onEvent)).toBe("lost");
    expect(await restarted.reattach("no-such-run", recorder().onEvent)).toBe("lost");
  });

  it("hands a Run it still has back to whoever re-attaches it", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox });
    const { runId } = await runner.startRun(REQUEST, recorder().onEvent);
    const turn = await sandbox.next();
    const after = recorder();

    expect(await runner.reattach(runId, after.onEvent)).toBe("working");
    turn.stream(line.init("s"), line.result({ text: "Done.\n<promise>COMPLETE</promise>" })).exit();
    expect(await after.reported("RunFinished")).toMatchObject({ runId });
  });

  it("never keeps a secret's value", async () => {
    const store = new InMemoryStateStore();
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox, store });
    const { reported, onEvent } = recorder();
    const { runId } = await runner.startRun(REQUEST, onEvent);
    (await sandbox.next()).stream(line.init("s"), line.result({ text: "Q?" })).exit();
    await reported("RunAsked");
    await runner.resumeRun(runId, "A.", { secrets: { STRIPE_API_KEY: "sk_live_PROD_SECRET" } });
    (await sandbox.next()).stream(line.init("s"), line.result({ text: "Q2?" })).exit();
    await vi.waitFor(() => expect(store.saves).toBeGreaterThan(1));

    expect(store.text).toContain(runId);
    expect(store.text).not.toContain("SECRET");
  });
});
