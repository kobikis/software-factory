import { describe, expect, it, vi } from "vitest";
import { checkDiff, DEFAULT_DIFF_CHECK_RULES, diffCheckSettings, type RunEvent, type RunRequest } from "@software-factory/foreman";
import { InMemoryStateStore } from "@software-factory/foreman/fakes";
import { SandcastleAgentRunner } from "./index.ts";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";

const BASE = "factory/order-0c9e4f7a/integration";

const IMPLEMENTER: RunRequest = {
  role: "backend",
  prompt: "/mattpocock-skills:tdd Implement Ticket #34: Cart",
  orderId: "0c9e4f7a-1111-2222-3333-444455556666",
  ticketId: "34",
  targetRepo: "kobikis/example-app",
  image: "software-factory-sandbox:0123456789ab",
  baseBranch: BASE,
  diffCheck: DEFAULT_DIFF_CHECK_RULES,
};

const DONE = "Built the cart.\n<promise>COMPLETE</promise>";

/** A pass's diff: one new file with these lines. */
function newFile(path: string, lines: readonly string[]): string {
  return [`diff --git a/${path} b/${path}`, "new file mode 100644", "--- /dev/null", `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((text) => `+${text}`), ""].join("\n");
}

function harness() {
  const sandbox = new ScriptedSandbox();
  const store = new InMemoryStateStore();
  const runner = new SandcastleAgentRunner({ sandbox, store });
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
  return { sandbox, store, runner, events, onEvent, reported };
}

describe("the runner's Diff check", () => {
  it("scans the pass's changes against the branch it started from, and reports the result on the Run", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const { runId } = await runner.startRun(IMPLEMENTER, onEvent);
    const turn = await sandbox.next();
    const diff = newFile("src/cart.test.ts", ['it.only("adds an item", () => {});']);
    sandbox.passDiffs.set(turn.invocation.branch, diff);

    turn.stream(line.init("s"), line.result({ text: DONE })).exit({ commits: ["c0ffee1"] });

    const finished = await reported("RunFinished");
    expect(sandbox.diffRequests).toEqual([{ targetRepo: "kobikis/example-app", branch: turn.invocation.branch, baseBranch: BASE }]);
    expect(finished).toEqual({
      type: "RunFinished",
      runId,
      summary: "Built the cart.",
      branch: turn.invocation.branch,
      commits: ["c0ffee1"],
      diffCheck: await checkDiff(diff, DEFAULT_DIFF_CHECK_RULES),
    });
    expect(finished.diffCheck?.findings).toEqual([{ rule: "skipped-test", severity: "fail", path: "src/cart.test.ts", line: 1, detail: ".only(" }]);
  });

  it("reports a clean check of a pass with nothing wrong", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    await runner.startRun(IMPLEMENTER, onEvent);
    const turn = await sandbox.next();
    sandbox.passDiffs.set(turn.invocation.branch, newFile("src/cart.ts", ["export const cart = [];"]));

    turn.stream(line.init("s"), line.result({ text: DONE })).exit({ commits: ["c0ffee1"] });

    expect((await reported("RunFinished")).diffCheck).toEqual({ files: 1, findings: [] });
  });

  it("looks for credentials in each of the pass's commits, not just in what the files end up as", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    await runner.startRun(IMPLEMENTER, onEvent);
    const turn = await sandbox.next();
    const key = ["AKIA", "PLANTEDFAKE12345"].join("");
    sandbox.passDiffs.set(turn.invocation.branch, newFile("src/config.ts", ["export const key = process.env.KEY;"]));
    sandbox.passHistories.set(turn.invocation.branch, `commit ${"d".repeat(40)}\n\n${newFile("src/config.ts", [`export const key = "${key}";`])}`);

    turn.stream(line.init("s"), line.result({ text: DONE })).exit({ commits: ["c0ffee1"] });

    expect((await reported("RunFinished")).diffCheck?.findings).toEqual([
      { rule: "credential", severity: "fail", path: "src/config.ts", line: 1, detail: "an AWS access key, added in commit ddddddd" },
    ]);
  });

  it("applies the Run Recipe's own patterns and mode from the request's rules", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const { rules } = diffCheckSettings(
      ["## Diff check", "", "- mode: warn", "- pattern no-console: /console\\.log\\(/ in src/**", "- pattern no-fixme: /FIXME/i"].join("\n"),
    );
    await runner.startRun({ ...IMPLEMENTER, diffCheck: rules }, onEvent);
    const turn = await sandbox.next();
    sandbox.passDiffs.set(turn.invocation.branch, newFile("src/cart.ts", ["export const cart = [];", "console.log(cart); // fixme"]));

    turn.stream(line.init("s"), line.result({ text: DONE })).exit({ commits: ["c0ffee1"] });

    expect((await reported("RunFinished")).diffCheck?.findings).toEqual([
      { rule: "pattern", severity: "warn", path: "src/cart.ts", line: 2, detail: "no-console" },
      { rule: "pattern", severity: "warn", path: "src/cart.ts", line: 2, detail: "no-fixme" },
    ]);
  });

  it("checks only Runs whose request has rules", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const { diffCheck: _rules, ...unchecked } = IMPLEMENTER;
    await runner.startRun(unchecked, onEvent);

    (await sandbox.next()).stream(line.init("s"), line.result({ text: DONE })).exit({ commits: ["c0ffee1"] });

    expect((await reported("RunFinished")).diffCheck).toBeUndefined();
    expect(sandbox.diffRequests).toEqual([]);
  });

  it("fails the Run, to be retried, when the pass's changes can't be read", async () => {
    const { sandbox, runner, onEvent, reported, events } = harness();
    const { runId } = await runner.startRun(IMPLEMENTER, onEvent);
    sandbox.passDiffFailure = new Error("fatal: bad revision");

    (await sandbox.next()).stream(line.init("s"), line.result({ text: DONE })).exit({ commits: ["c0ffee1"] });

    expect(await reported("RunFailed")).toEqual({
      type: "RunFailed",
      runId,
      reason: "The Diff check couldn't read the pass's changes: fatal: bad revision",
    });
    expect(events.some((event) => event.type === "RunFinished")).toBe(false);
  });

  it("fails the Run when the sandbox can't show a pass's changes at all", async () => {
    const sandbox = new ScriptedSandbox();
    const blind = new SandcastleAgentRunner({ sandbox: { invoke: (invocation) => sandbox.invoke(invocation) } });
    const events: RunEvent[] = [];
    const { runId } = await blind.startRun(IMPLEMENTER, async (event) => {
      events.push(event);
    });

    (await sandbox.next()).stream(line.init("s"), line.result({ text: DONE })).exit({ commits: ["c0ffee1"] });

    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: "RunFailed", runId, reason: "The Diff check couldn't read the pass's changes: this sandbox can't show them." }));
  });

  it("never shows, logs or stores a planted credential's value", async () => {
    // A planted fake, assembled at run time.
    const token = ["ghp", "Pl4nt3dV4lu3".repeat(3)].join("_");
    const logged = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    try {
      const { sandbox, store, runner, events, onEvent, reported } = harness();
      await runner.startRun(IMPLEMENTER, onEvent);
      const turn = await sandbox.next();
      sandbox.passDiffs.set(turn.invocation.branch, newFile("src/config.ts", [`export const token = "${token}";`]));

      turn.stream(line.init("s"), line.result({ text: DONE })).exit({ commits: ["c0ffee1"] });

      const finished = await reported("RunFinished");
      expect(finished.diffCheck?.findings).toEqual([{ rule: "credential", severity: "fail", path: "src/config.ts", line: 1, detail: "a GitHub token" }]);
      await vi.waitFor(() => expect(store.saves).toBeGreaterThan(0));
      const everything = JSON.stringify({ events, stored: store.text, logs: logged.map((spy) => spy.mock.calls) });
      expect(everything).not.toContain(token);
      expect(everything).not.toContain("Pl4nt3dV4lu3");
    } finally {
      for (const spy of logged) spy.mockRestore();
    }
  });
});
