import { DEFAULT_SETTINGS } from "@software-factory/foreman";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CannedSupervisor, FakeSandboxImages, InMemoryBrainStore, InMemoryEvidenceStore } from "@software-factory/foreman/fakes";
import type { RunnableBenchmark } from "./command.ts";
import { commitOnto, git } from "./git.ts";
import { cannedOrderRunner, HostRunner, type PretendWork } from "./host-runner.ts";
import { baseline } from "./sides/baseline.ts";
import { factory, type FactoryOptions } from "./sides/factory.ts";
import { taskCopies } from "./task-copy.ts";
import { TASKS_FOLDER, type TaskFiles } from "./task.ts";

/** The made-up repo every pretend task changes, as its starting commit has it. */
const GREETER: TaskFiles = {
  "greet.sh": "echo Hello\n",
  "test.sh": "sh greet.sh | grep -q Hello && echo it greets\n",
  "docs/agents/issue-tracker.md": "# Issue tracker\n",
  "docs/agents/agent-map.md": "# Agent map\n",
  "docs/agents/run-recipe.md": "# Run Recipe\n\n## Boot\n\n```sh\nsh greet.sh\n```\n\n## Health check\n\nIt prints Hello.\n\n## Test\n\n```sh\nsh test.sh\n```\n",
};

interface PretendTask {
  readonly request: string;
  /** What `greet.sh Ada` must print. */
  readonly prints: string;
  /** What each side's pretend agent does with it. */
  readonly work: PretendWork;
}

/** One task for each way a run can end up in the report. */
const TASKS: Readonly<Record<string, PretendTask>> = {
  "greet-by-name": {
    request: "Greet a visitor by the name they give.",
    prints: "Hello Ada",
    work: { files: { "greet.sh": "echo Hello $1\n" }, costUsd: 1.2 },
  },
  "greet-loudly": {
    request: "Greet a visitor by name, all in capitals. Without a name, greet as before.",
    prints: "HELLO ADA",
    work: { files: { "greet.sh": 'echo "HELLO $1" | tr a-z A-Z\n' }, costUsd: 0.85 },
  },
  "say-goodbye": {
    request: "Say goodbye to a visitor after greeting them.",
    prints: "Goodbye",
    work: { files: { "goodbye.sh": "echo Farewell\n" }, costUsd: 2.1 },
  },
  "translate-the-greeting": {
    request: "Greet a visitor in the language of their system.",
    prints: "Bonjour",
    work: { files: { "notes.md": "Half-done.\n" }, costUsd: 15.04, failure: { reason: "It reached its per-Run budget.", budgetReached: true } },
  },
};

/** How the pretend PM cuts any of them: they are all small. */
const ONE_TICKET = `\`\`\`json\n${JSON.stringify([{ key: "T1", title: "Change the greeting", body: "What was asked for.\n\n## Acceptance criteria\n\n- [ ] It greets as asked", roles: ["backend"], risk: "low", areas: ["api"], touches: ["*.sh"], blockedBy: [] }])}\n\`\`\``;

/**
 * `run --pretend`: the whole command on a made-up repo and tasks in a temp
 * folder, with pretend agents. Copies, commits and test runs are real, on
 * this machine; there is no Docker, network, Claude credential or Brain, and
 * nothing of the owner's is read. The folder stays, so its report can be read.
 */
export async function openPretendBenchmark(): Promise<RunnableBenchmark> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "sf-benchmark-pretend-")));
  const repos = join(root, "made-up-repos");
  const greeter = join(repos, "greeter");
  await mkdir(greeter, { recursive: true });
  await git(greeter, ["init", "--quiet", "--template=", "--initial-branch=main"]);
  const empty = (await git(greeter, ["-c", "user.name=Pretend", "-c", "user.email=pretend@example.com", "commit-tree", (await git(greeter, ["mktree"])).trim(), "-m", "Start"])).trim();
  const startingCommit = await commitOnto(greeter, empty, GREETER, "Say hello");
  const realChange = await commitOnto(greeter, startingCommit, { "CHANGELOG.md": "Where the real change would be.\n" }, "The real change");
  await git(greeter, ["update-ref", "refs/heads/main", realChange]);

  const brain = new InMemoryBrainStore();
  await brain.commit({
    message: "Made-up tasks",
    pages: Object.entries(TASKS).map(([id, task]) => ({ path: `${TASKS_FOLDER}/${id}.md`, content: page(id, task, startingCommit, realChange) })),
  });
  const dataDir = join(root, "benchmark");
  const copies = taskCopies({ dataDir, localReposRoot: repos, home: root });
  const runner = new HostRunner((targetRepo) => copies.localRepos.clone(targetRepo));
  runner.sessionWork = async (request) => {
    // Long enough to see it work.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    return TASKS[request.orderId.replace(/^benchmark-/, "")]!.work;
  };
  const evidence = new InMemoryEvidenceStore();
  const models = { pm: "pretend-model", implementer: "pretend-model", reviewer: "pretend-model", verifier: "pretend-model", supervisor: "pretend-model" };
  const order: FactoryOptions = {
    runner: cannedOrderRunner(
      (targetRepo) => copies.localRepos.clone(targetRepo),
      (targetRepo) => TASKS[targetRepo.replace(/^local\//, "")]!.work.files ?? {},
      { ticketRunMs: 500, reviewRunMs: 200, evidenceStore: evidence, ticketsMessage: ONE_TICKET },
    ),
    supervisor: new CannedSupervisor(),
    copies,
    evidence,
    // Canned agents never look anything up.
    brain: { serve() {} },
    settings: { ...DEFAULT_SETTINGS, models, assessEveryMs: 0 },
    dataDir,
  };
  return {
    pretend: true,
    brain,
    copies,
    runner,
    images: new FakeSandboxImages(),
    checked: { isReady: async () => true, record: async () => {} },
    dataDir,
    sides: [baseline({ runner, model: models.implementer }), factory(order), factory({ ...order, withoutReviewers: true })],
    claude: { ok: true, what: "none, as the agents are pretend" },
    allowSpending() {},
    factoryCommit: "pretend",
    now: () => new Date(),
    sleep: async () => {},
    close: async () => {},
  };
}

function page(id: string, { request, prints }: PretendTask, startingCommit: string, realChange: string): string {
  return [
    `# ${id}`,
    `- Target Repo: local/greeter\n- Starting commit: ${startingCommit}\n- Real change: ${realChange}`,
    `## Request\n\n${request}`,
    "## Hidden tests",
    "### Command\n\n```sh\nsh hidden/test.sh\n```",
    `### \`hidden/test.sh\`\n\n\`\`\`sh\nsh greet.sh Ada | grep "${prints}" || { echo "expected ${prints}, got: $(sh greet.sh Ada)"; exit 1; }\n\`\`\``,
    "",
  ].join("\n\n");
}
