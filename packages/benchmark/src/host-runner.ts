import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { runBranch, type RunEvent, type RunHandle, type RunRequest, type TestRunRequest, type TestRunResult } from "@software-factory/foreman";
import { CannedAgentRunner, cannedCost, InMemoryRepo, ScriptedAgentRunner, type CannedAgentRunnerOptions } from "@software-factory/foreman/fakes";
import { commitOnto, git, hasCommit } from "./git.ts";
import type { OrderRunner } from "./sides/order-leash.ts";
import type { TaskFiles } from "./task.ts";

/** What a pretend agent does in a plain session: the files it writes, what that costs, and how it ends when it isn't finished. */
export interface PretendWork {
  readonly files?: TaskFiles;
  /** None: it is cut off without saying. */
  readonly costUsd?: number;
  readonly failure?: Omit<Extract<RunEvent, { type: "RunFailed" }>, "type" | "runId">;
}

/**
 * The scripted agent runner on real clones, without Docker: a plain session
 * leaves what `sessionWork` says on its branch, and a test run's command really
 * runs, with `sh`, on this machine in a throwaway checkout. So it is only for
 * repos and commands made up for it: the tests' and the pretend Benchmark's.
 */
export class HostRunner extends ScriptedAgentRunner {
  readonly #clone: (targetRepo: string) => Promise<string>;
  /** A plain session's work. Undefined: a test plays the agent itself. */
  sessionWork: (request: RunRequest) => PretendWork | Promise<PretendWork> | undefined = () => undefined;
  /** A test run's result without running it, as when a sandbox doesn't start; undefined runs it. */
  testResult: (request: TestRunRequest) => TestRunResult | undefined = () => undefined;

  constructor(clone: (targetRepo: string) => Promise<string>) {
    super();
    this.#clone = clone;
  }

  override async startRun(request: RunRequest, onEvent: (event: RunEvent) => Promise<void>): Promise<RunHandle> {
    const handle = await super.startRun(request, onEvent);
    const work = request.plainSession === true ? this.sessionWork(request) : undefined;
    if (work !== undefined) setImmediate(() => void this.#play(handle.runId, request, work));
    return handle;
  }

  async #play(runId: string, request: RunRequest, working: PretendWork | Promise<PretendWork>): Promise<void> {
    const { files = {}, costUsd, failure } = await working;
    const clone = await this.#clone(request.targetRepo!);
    const branch = runBranch(request, runId);
    await git(clone, ["update-ref", `refs/heads/${branch}`, await commitOnto(clone, `refs/heads/${request.baseBranch}`, files, "A pretend agent's work")]);
    if (costUsd !== undefined) await this.reportCost(runId, cannedCost(costUsd), [request.model!]);
    await (failure === undefined ? this.finish(runId, "Done.", { branch }) : this.failAs(runId, failure));
  }

  override async runTests(request: TestRunRequest, onResult: (result: TestRunResult) => Promise<void>): Promise<void> {
    await super.runTests(request, onResult);
    const index = this.testRuns.length - 1;
    const scripted = this.testResult(request);
    void (scripted === undefined ? this.#run(request) : Promise.resolve(scripted)).then((result) => this.finishTests(result, index));
  }

  async #run(request: TestRunRequest): Promise<TestRunResult> {
    const clone = await this.#clone(request.targetRepo);
    const folder = await mkdtemp(join(tmpdir(), "sf-benchmark-tests-"));
    const checkout = join(folder, "checkout");
    await git(clone, ["worktree", "add", "--quiet", "-b", request.testBranch, checkout, request.branch]);
    try {
      return await promisify(execFile)("sh", ["-c", `(${request.test.command}) 2>&1`], { cwd: checkout }).then(
        ({ stdout }) => ({ outcome: "passed", output: stdout }) as const,
        (error: { stdout: string }) => ({ outcome: "failed", output: error.stdout }) as const,
      );
    } finally {
      await git(clone, ["worktree", "remove", "--force", checkout]);
      await git(clone, ["branch", "--quiet", "-D", request.testBranch]);
      await rm(folder, { recursive: true, force: true });
    }
  }
}

/**
 * The canned agents of an Order, on real clones: they grill, write a spec,
 * cut Tickets, review and verify as in the factory's own demo, and each
 * Ticket's commit is a real one, with `filesFor` its repo in it.
 */
export function cannedOrderRunner(clone: (targetRepo: string) => Promise<string>, filesFor: (targetRepo: string) => TaskFiles, options: Omit<CannedAgentRunnerOptions, "repo"> = {}): OrderRunner & CannedAgentRunner {
  class ClonedRepo extends InMemoryRepo {
    override async commit(targetRepo: string, branch: string, subject: string, files: TaskFiles, base = "main"): Promise<string> {
      const dir = await clone(targetRepo);
      const started = await hasCommit(dir, `refs/heads/${branch}`);
      const commit = await commitOnto(dir, `refs/heads/${started ? branch : base}`, { ...files, ...filesFor(targetRepo) }, subject);
      await git(dir, ["update-ref", `refs/heads/${branch}`, commit]);
      return commit;
    }
  }
  // Nothing of a canned Run goes on once it is stopped.
  return Object.assign(new CannedAgentRunner({ ...options, repo: new ClonedRepo() }), { whenIdle: async () => {} });
}
