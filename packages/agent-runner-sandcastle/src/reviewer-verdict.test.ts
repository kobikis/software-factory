import { describe, expect, it, vi } from "vitest";
import { createForeman, type RunEvent, type RunHandle, type RunRequest } from "@software-factory/foreman";
import { createFakePorts, ScriptedAgentRunner } from "@software-factory/foreman/fakes";
import { SandcastleAgentRunner } from "./index.ts";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";

const TARGET_REPO = "kobikis/example-app";

/**
 * The Foreman's own Runs stay scripted, but every read-only Reviewer or Lens
 * Run goes through the real runner over a scripted sandbox, so its final text
 * is read as in production.
 */
class ReviewersInSandcastle extends ScriptedAgentRunner {
  readonly sandbox = new ScriptedSandbox();
  readonly #sandcastle = new SandcastleAgentRunner({ sandbox: this.sandbox });
  readonly #reviewers = new Set<string>();

  override async startRun(request: RunRequest, onEvent: (event: RunEvent) => Promise<void>): Promise<RunHandle> {
    if (request.readOnly !== true) return super.startRun(request, onEvent);
    const handle = await this.#sandcastle.startRun(request, onEvent);
    this.#reviewers.add(handle.runId);
    return handle;
  }

  override async stopRun(runId: string): Promise<void> {
    if (this.#reviewers.has(runId)) return this.#sandcastle.stopRun(runId);
    return super.stopRun(runId);
  }
}

const TICKETS = [{ key: "T1", title: "Persist the choice", body: "Remember the theme.", roles: ["backend"], risk: "low", blockedBy: [] }];

async function underReview() {
  const agentRunner = new ReviewersInSandcastle();
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), agentRunner });
  const foreman = createForeman(ports);
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  await agentRunner.finish("run-1");
  await agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await agentRunner.finish("run-3", "```json\n" + JSON.stringify(TICKETS) + "\n```");
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  const ticket = () => order().tickets[0]!;
  const integrationBranch = `factory/order-${started.orderId.slice(0, 8)}/integration`;
  const branch = `factory/order-${started.orderId.slice(0, 8)}/ticket-${ticket().id}`;
  const sha = await ports.repo.commit(TARGET_REPO, branch, "Save the theme", { "src/store.ts": "save" }, integrationBranch);
  await agentRunner.finish(ticket().runId!, "Saved the theme.", { branch, commits: [sha] });
  return { foreman, agentRunner, order, ticket };
}

describe("a Reviewer that ends with its verdict and no completion signal", () => {
  it("passes the work: its review counts and no Question goes to the owner", async () => {
    const { foreman, agentRunner, order, ticket } = await underReview();
    const turn = await agentRunner.sandbox.next();
    expect(turn.invocation.readOnly).toBe(true);

    const verdict = "Looks right: the theme is saved.\n\n<verdict>pass</verdict>";
    turn.stream(line.init("session-r"), line.result({ text: verdict, sessionId: "session-r" })).exit();

    await vi.waitFor(() => expect(ticket().state).toBe("Done"));
    expect(order().runs.find((run) => run.reviewer === true)).toMatchObject({ status: "Finished", verdict: "Passed" });
    expect(foreman.inbox().filter((item) => item.kind === "Question")).toEqual([]);
  });

  it("sends the work back with its findings on a changes verdict, without asking the owner", async () => {
    const { foreman, agentRunner, order, ticket } = await underReview();
    const implementer = ticket().runId;
    const turn = await agentRunner.sandbox.next();

    const verdict = "1. **Blocking:** the theme isn't read back on load.\n\n<verdict>changes</verdict>";
    turn.stream(line.init("session-r"), line.result({ text: verdict, sessionId: "session-r" })).exit();

    await vi.waitFor(() => expect(ticket().runId).not.toBe(implementer));
    expect(ticket().state).toBe("Running");
    expect(order().runs.find((run) => run.reviewer === true)).toMatchObject({ status: "Finished", verdict: "ChangesRequested" });
    expect(agentRunner.runs.find((run) => run.runId === ticket().runId)!.request.prompt).toContain("the theme isn't read back on load.");
    expect(foreman.inbox().filter((item) => item.kind === "Question")).toEqual([]);
  });
});
