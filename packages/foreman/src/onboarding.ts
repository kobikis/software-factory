import type { ForemanContext } from "./context.ts";
import { repoPageHeader, repoPagePath } from "./dossier.ts";
import { deliveredText, isDelivered, pullRequestName } from "./delivered-branches.ts";
import { ONBOARDING_DELIVERED_BRANCH, onboardingTestsBranch } from "./branches.ts";
import type { InboxItem, InboxResolution, OnboardingItem } from "./inbox.ts";
import { isLocalRepo } from "./target-repos.ts";
import { ORIGIN_NAMES, type OrderView, type Surface } from "./orders.ts";
import type { BrainPage, FinishCheckRequest, ForemanPorts, RepoPullRequest, RunEvent, SandboxImageBuild, TestRunResult } from "./ports/index.ts";
import { SANDBOX_BUILD_TIMEOUT_MS, SANDBOX_DOCKERFILE_PATH, shortFormProblem } from "./ports/sandbox-images.ts";
import type { ProvenOn } from "./readiness.ts";
import { duration } from "./retries.ts";
import { createBehindMerges } from "./behind-merges.ts";
import { lintCommand, testCommand } from "./run-recipe.ts";
import { skillPrompt } from "./skills.ts";
import { MAX_SANDBOX_FAILURES, SANDBOX_RETRY_BACKOFF_MS } from "./sandbox-failures.ts";
import { errorText, plural, timeLimitWords } from "./text.ts";

import { ONBOARDING_ROLE } from "./phase-roles.ts";

export { ONBOARDING_ROLE };

/**
 * What Onboarding adds to a Target Repo, by the role each file plays. The
 * skills config is what `setup-matt-pocock-skills` writes (plus an
 * `## Agent skills` block in CLAUDE.md or AGENTS.md).
 */
export const ONBOARDING_FILES = {
  skillsConfig: "docs/agents/issue-tracker.md",
  sandboxImage: SANDBOX_DOCKERFILE_PATH,
  agentMap: "docs/agents/agent-map.md",
  runRecipe: "docs/agents/run-recipe.md",
} as const;

/**
 * The Onboarding files a repo onboarded by hand must have. The sandbox
 * image's Dockerfile isn't one: a repo the Base image covers has none.
 */
export const REQUIRED_ONBOARDING_FILES = [ONBOARDING_FILES.skillsConfig, ONBOARDING_FILES.agentMap, ONBOARDING_FILES.runRecipe] as const;

/**
 * The `.sandcastle/Dockerfile` Onboarding writes for a repo that needs more
 * than the sandbox Base image has (ADR-0018): the short form, exactly as
 * docs/reference.md "Sandbox images" shows it (`SHORT_FORM_DOCKERFILE_EXAMPLE`),
 * with commented-out placeholders where the repo's own steps go. The
 * factory's machinery (the finish-check hook, the npm guards, Claude Code and
 * the skills plugin, the hardening) is in the Base image, and the factory
 * adds its own last stage to every repo's image. A test keeps this, the Base
 * image's definition and the last stage in step.
 */
export const SANDBOX_DOCKERFILE = `ARG FACTORY_BASE_IMAGE
FROM \${FACTORY_BASE_IMAGE}

# System packages, as root (the base image ends as agent).
USER root
# RUN apt-get update \\
#   && apt-get install -y --no-install-recommends <this repo's system packages> \\
#   && rm -rf /var/lib/apt/lists/*

# Tools the agent installs for itself, as agent.
USER agent
# RUN <this repo's own tools, e.g. curl -LsSf https://astral.sh/uv/install.sh | sh && uv python install 3.12>
`;

/** How an Onboarding Run says the repo has no tests yet, so its Run Recipe has no Test section. */
const NO_TESTS_MARK = "<no-tests/>";

/** What the owner is told when Onboarding wrote no Test section. */
const NO_TESTS_NOTE = "No tests yet, so there's no Test section; the factory will propose one once there are tests.";

/** How an Onboarding Run says the repo has no lint command it could use, so its Run Recipe has no Lint section. */
const NO_LINT_MARK = "<no-lint/>";

/** What the owner is told when the Run Recipe the Onboarding leaves has no Lint command. */
const NO_LINT_NOTE = "No lint command set up, so there's no Lint section; the factory will propose one once the repo has a lint command.";

/** How many times a failed check of an Onboarding (its image's build, its Test command) resumes its Run before the Run fails. */
export const MAX_ONBOARDING_CHECK_RETRIES = 2;

/** The most of a failed check's output the agent and the owner are given: its end, where builds and test runners sum up. */
const CHECK_OUTPUT_CHARS = 4000;

/** The end of `output`, from a line start, at most CHECK_OUTPUT_CHARS long. */
function outputTail(output: string): string {
  const trimmed = output.trimEnd();
  if (trimmed.length <= CHECK_OUTPUT_CHARS) return trimmed;
  const end = trimmed.slice(-CHECK_OUTPUT_CHARS);
  const newline = end.indexOf("\n");
  return newline === -1 ? end : end.slice(newline + 1);
}

/** A failed check of an Onboarding: what failed, in a sentence, and the end of its output. */
interface CheckFailure {
  readonly what: string;
  readonly output: string;
}

/** `text` ending as a sentence does. */
function sentence(text: string): string {
  return /[.!?]$/.test(text.trimEnd()) ? text.trimEnd() : `${text.trimEnd()}.`;
}

/** `what`, then the end of the output in a code block, if there is any. */
function failureText({ what, output }: CheckFailure): string {
  const tail = outputTail(output);
  return tail === "" ? what : `${what}\n\nThe end of its output:\n\n\`\`\`\n${tail}\n\`\`\``;
}

/** The prompt that resumes an Onboarding Run whose check failed, the `retry`th time. */
function checkFailedPrompt(failure: CheckFailure, retry: number): string {
  return [
    `The factory checked your Onboarding before opening its pull request, and it failed (${retry} of ${MAX_ONBOARDING_CHECK_RETRIES}): ${failureText(failure)}`,
    "",
    `Fix it on the same branch and commit. If the repo needs something the base image doesn't have, add it to \`${ONBOARDING_FILES.sandboxImage}\` in the short form; if it doesn't, leave that file out. Then end with your summary as before, saying whether you wrote \`${ONBOARDING_FILES.sandboxImage}\` and why. The factory checks again; after ${plural(MAX_ONBOARDING_CHECK_RETRIES, "try", "tries")} the Onboarding fails.`,
  ].join("\n");
}

/** What the Run Recipe an Onboarding leaves has: a runnable Test section, a Lint command. */
interface RecipeLeft {
  readonly tests: boolean;
  readonly lint: boolean;
}

/**
 * The Onboarding Run's summary, without its no-tests and no-lint marks, and
 * with a note for the owner for each of tests and Lint the Run Recipe lacks.
 * The Run Recipe on the Onboarding branch decides (`left`); the marks are only
 * a hint, for when that recipe couldn't be read.
 */
function withRecipeNotes(summary: string, left: RecipeLeft | undefined): string {
  const said = summary.replaceAll(NO_TESTS_MARK, "").replaceAll(NO_LINT_MARK, "").trim();
  const notes = [
    ...((left?.tests ?? !summary.includes(NO_TESTS_MARK)) ? [] : [NO_TESTS_NOTE]),
    ...((left?.lint ?? !summary.includes(NO_LINT_MARK)) ? [] : [NO_LINT_NOTE]),
  ];
  return [...(said === "" ? [] : [said]), ...notes].join("\n\n");
}

/** The owner turned down an earlier Onboarding PR. */
export interface OnboardingRejection {
  readonly comment: string;
  readonly pullRequest?: RepoPullRequest;
}

/**
 * The prompt for an Onboarding Run. Nobody watches the Run live and the owner
 * reviews everything as one pull request, so the setup skill's questions are
 * answered up front.
 */
export function onboardingPrompt(targetRepo: string, rejection?: OnboardingRejection): string {
  const lines = [
    skillPrompt("setup-matt-pocock-skills", targetRepo),
    "",
    `You are onboarding ${targetRepo} as a Target Repo of the Software Factory. The owner reviews everything you write as one pull request, so don't stop to confirm drafts. Take these answers as given:`,
    isLocalRepo(targetRepo)
      ? "- Issue tracker: local Markdown files. The factory keeps this repo's issues itself, outside the repo, so write no issue files."
      : "- Issue tracker: GitHub, this repo's GitHub Issues.",
    "- Triage labels: keep the five defaults. Don't create labels on GitHub; the factory creates them when it first uses them.",
    "- Domain docs: single-context (GLOSSARY.md and docs/adr/ at the repo root).",
    "- If neither CLAUDE.md nor AGENTS.md exists, create CLAUDE.md.",
    "",
    "Then also write:",
    `1. \`${ONBOARDING_FILES.sandboxImage}\`, only if this repo needs something to build or test it that the factory's sandbox base image doesn't have. Every Run of the repo works in the base image, or in the image built on it from this file. The base image is Debian bookworm (\`node:22-bookworm\`) with Node 22 and npm, git, curl, jq, the GitHub CLI, Playwright with Chromium, Debian's Python 3.11 and the usual build tools (gcc, make). If the base image has everything the repo needs, write no \`${ONBOARDING_FILES.sandboxImage}\`. Otherwise write it in the short form below and add only what the repo needs: system packages after \`USER root\`, tools the agent installs for itself (uv and its Pythons, rustup) after \`USER agent\`; replace the commented-out placeholders and drop a section the repo doesn't need. Keep the first two lines as they are, with no \`# syntax=\` or other parser directive above them and no second \`FROM\`. Nothing else from the factory goes in it (no hardening, finish check, npm config, Claude Code, skills plugin, \`agent\` user or \`ENTRYPOINT\`: the base image has them), and nothing is copied from the repo (the build sees only the Dockerfile). No \`|| true\` on an install: a package that doesn't exist must fail the build. If you write it, add \`.sandcastle/.gitignore\` ignoring \`logs/\` and \`worktrees/\`. Never create \`.sandcastle/.env\` or \`.sandcastle/.env.example\` (ignore \`sandcastle init\` advice to put GH_TOKEN there): the factory passes every Run's secrets itself, from the Run Recipe's Required secrets, and refuses to run a repo whose clone has \`.sandcastle/.env\`.`,
    `2. \`${ONBOARDING_FILES.agentMap}\`, a short agent map (under 60 lines): what the repo is, where its main code, tests and docs live, the commands to install, build, test and lint it, and anything an agent must not touch.`,
    `3. \`${ONBOARDING_FILES.runRecipe}\`, a draft Run Recipe: how to boot, seed and health-check the app so a Verifier can exercise it. Use these sections: \`## Boot\` (commands that start the app from a fresh clone inside the sandbox, and the port it listens on), \`## Seed\` (commands that load dev data, or "None"), \`## Health check\` (a command or URL that succeeds only once the app is ready, and how long to wait), \`## Required secrets\` (one bullet per environment variable the app needs, starting with its name in backticks, then what it is for and where a dev or test value comes from; never a real value; "None" if it needs none. The factory injects each into Runs from the host's secret store), \`## Test\` (the one command that runs the repo's tests from a fresh clone inside the sandbox, installing what it needs, in a \`sh\` code block, then a line "Time limit: <n> minutes" if it needs more than 10, at most 15. Before an Implementer may finish a Ticket, the factory's finish check runs it and keeps the agent working while it fails. If the repo has no tests yet, leave \`## Test\` out and end your final message with \`${NO_TESTS_MARK}\` on a line of its own: the factory tells the owner, and proposes a Test section once an Order adds tests) and \`## Lint\` (optional: one command that only checks the code, never fixing it, from what the repo already has set up: its \`lint\` or \`typecheck\` scripts, \`tsc --noEmit\` where it has a tsconfig, or a ruff, flake8 or mypy it configures; a formatter check only if the repo has a script for it. Several commands joined with \`&&\` in a \`sh\` code block, never \`--fix\`, and never a new tool or config. Then a line "Time limit: <n> minutes" only if it needs more than 2, at most 3. The finish check runs it before the tests. Run it yourself: if it fails on the current code, leave \`## Lint\` out and say why in your summary; don't change the code to make it pass. With no lint command, or one that fails, end your final message with \`${NO_LINT_MARK}\` on a line of its own: the factory tells the owner, and proposes a Lint section once the repo has one). If the app needs another GitHub repo's app running to work (say its dev server proxies \`/api\` to an api on \`localhost:8000\`), add \`## Companions\`: one bullet per such repo, \`- owner/name: port <n>\`, the port that app listens on; the Verifier starts each one beside this app, from its own Run Recipe.`,
    "   Installing packages in Boot and Test: the image's npm runs no dependency's install scripts and installs no version published under 3 days ago. If the repo needs a package's install script (a native module, say), run `npm rebuild --ignore-scripts=false <package>` after installing, for that package only, and say why in the Run Recipe; never turn install scripts back on for every package. For Python, use `pip install --only-binary :all:` (wheels only, so no package's build script runs at install); a package with no wheel gets `--no-binary <package>` and a line saying why.",
    "4. Link the agent map and the Run Recipe from the `## Agent skills` block.",
    "",
    `Commit everything on the current branch. Don't push and don't open a pull request: the factory does both. Before it opens the pull request, the factory builds your \`${ONBOARDING_FILES.sandboxImage}\` on its base image (or takes the base image when you wrote none) and runs the Run Recipe's Test command in that image, from a fresh clone of your branch; if either fails, you get the end of its output to fix it. If the repo already has all of this, change nothing.`,
    `End with a short summary of what you found and what you wrote; it becomes the pull request's description. In it, say whether you wrote \`${ONBOARDING_FILES.sandboxImage}\` and why: what the repo needs that the base image doesn't have, or that the base image has everything it needs.`,
    "",
    `The short form of \`${ONBOARDING_FILES.sandboxImage}\`, for when the repo needs one:`,
    "```dockerfile",
    SANDBOX_DOCKERFILE.trimEnd(),
    "```",
  ];
  if (rejection) {
    const where = rejection.pullRequest ? ` (${rejection.pullRequest.url})` : "";
    lines.push(
      "",
      `The owner rejected the previous Onboarding${where}, saying:`,
      rejection.comment,
      "",
      "You start again from the default branch. Redo the Onboarding with that in mind.",
    );
  }
  return lines.join("\n");
}

const ONBOARDING_HEADING = "## Onboarding";
const SURFACE_NAMES = { slack: "Slack", ui: "UI" } as const;

/** True if a Target Repo's Brain page records that the repo was onboarded. */
export function recordsOnboarding(page: string): boolean {
  return page.split("\n").some((line) => line.trimEnd() === ONBOARDING_HEADING);
}

/** How an Onboarding ended, as the repo's Brain page records it. */
export interface OnboardingRecord {
  readonly targetRepo: string;
  /** The owner's approval on a Surface; none when the factory saw them merge the Delivered branch themselves. */
  readonly approval: InboxResolution;
  /** The merged Onboarding PR or Delivered branch; none when the repo already had everything. */
  readonly pullRequest?: RepoPullRequest;
  /** Whether the repo has a `.sandcastle/Dockerfile`; without one it runs on the Base image. Default: it has. */
  readonly sandboxImage?: boolean;
}

/**
 * The Target Repo's Brain page with its Onboarding recorded. The section links
 * to the files in the repo rather than copying them (a Local repo's are named,
 * as they live only in the owner's folder), and sits above the Dossiers, which
 * are appended at the end of the page. A repeat Onboarding replaces the section.
 */
export function recordOnboarding(existing: string | undefined, record: OnboardingRecord): BrainPage {
  const { targetRepo, approval, pullRequest, sandboxImage = true } = record;
  const local = isLocalRepo(targetRepo);
  const file = (label: string, path: string, kind = "blob") =>
    local ? `\`${path}\`` : `[${label}](https://github.com/${targetRepo}/${kind}/HEAD/${path})`;
  const how = pullRequest ? `through ${pullRequestName(pullRequest, "markdown")}` : "as it already was";
  const by = approval.from === undefined ? "merged by the owner" : `approved via ${ORIGIN_NAMES[approval.from]}`;
  const section = [
    ONBOARDING_HEADING,
    "",
    `Onboarded ${approval.at.slice(0, 10)} ${how}, ${by}.`,
    "",
    `- Skills config: ${file("docs/agents/", "docs/agents", "tree")}`,
    sandboxImage
      ? `- Sandbox image definition: ${file(ONBOARDING_FILES.sandboxImage, ONBOARDING_FILES.sandboxImage)}`
      : `- Sandbox image: the base image (no \`${ONBOARDING_FILES.sandboxImage}\`)`,
    `- Agent map: ${file(ONBOARDING_FILES.agentMap, ONBOARDING_FILES.agentMap)}`,
    `- Run Recipe: ${file(ONBOARDING_FILES.runRecipe, ONBOARDING_FILES.runRecipe)}`,
    "",
  ];
  const lines = (existing ?? `${repoPageHeader(targetRepo)}## Dossiers\n\n`).split("\n");
  const start = lines.findIndex((line) => line.trimEnd() === ONBOARDING_HEADING);
  if (start !== -1) {
    const next = lines.findIndex((line, index) => index > start && line.startsWith("## "));
    lines.splice(start, (next === -1 ? lines.length : next) - start, ...section);
  } else {
    const dossiers = lines.findIndex((line) => line.trimEnd() === "## Dossiers");
    if (dossiers === -1) lines.push("", ...section);
    else lines.splice(dossiers, 0, ...section);
  }
  return { path: repoPagePath(targetRepo), content: lines.join("\n") };
}

/** The sandbox image an Onboarding's Test command ran in before its PR. */
interface CheckedImage {
  /** The base image (no `.sandcastle/Dockerfile`), the one built from it, or FACTORY_SANDBOX_IMAGE. */
  readonly kind: "base" | "built" | "override";
  readonly image: string;
}

/** What the Foreman checked before opening the Onboarding PR: the image built (or taken), and the Test command that passed in it, if any. */
interface OnboardingCheck {
  /** Whether the Onboarding branch has a `.sandcastle/Dockerfile`. */
  readonly dockerfile: boolean;
  readonly image: CheckedImage;
  readonly test?: FinishCheckRequest;
  /** The branch's commit that `test` runs on; none when it couldn't be read. */
  readonly commit?: string;
}

/** The image, as the conversation and the agent are told where the tests ran. */
function imageName(image: CheckedImage): string {
  switch (image.kind) {
    case "base":
      return "the base image";
    case "built":
      return `\`${image.image}\``;
    case "override":
      return `\`${image.image}\` (FACTORY_SANDBOX_IMAGE)`;
  }
}

/** The PR description's lines on the image and the tests. */
function checkLines(check: OnboardingCheck): string[] {
  const image =
    check.image.kind === "base"
      ? `- Sandbox image: the base image (no \`${ONBOARDING_FILES.sandboxImage}\`).`
      : check.image.kind === "built"
        ? `- Sandbox image: built \`${check.image.image}\` from \`${ONBOARDING_FILES.sandboxImage}\` on the base image, with the factory's last stage.`
        : `- Sandbox image: \`${check.image.image}\` (FACTORY_SANDBOX_IMAGE is set, so nothing was built).`;
  const tests = check.test ? `- Tests: \`${check.test.command}\` passed in it.` : "- Tests: none ran, as the Run Recipe has no Test section.";
  return [image, tests];
}

/** The Onboarding PR's description: what it adds, what the factory checked before opening it, then what the Run said about it. */
function pullRequestBody(targetRepo: string, summary: string, check?: OnboardingCheck): string {
  return [
    `Onboards ${targetRepo} as a Target Repo of the Software Factory. Approving it in the factory's Inbox merges it, and the repo's waiting Orders go on to grilling.`,
    "",
    `- Skills config for Matt Pocock's skills (GitHub tracker, default triage labels, single-context docs)`,
    ...(check === undefined || check.dockerfile
      ? [`- Sandbox image definition: \`${ONBOARDING_FILES.sandboxImage}\``]
      : []),
    `- Agent map: \`${ONBOARDING_FILES.agentMap}\``,
    `- Run Recipe: \`${ONBOARDING_FILES.runRecipe}\``,
    ...(check === undefined ? [] : ["", "## Checked before this PR", "", ...checkLines(check)]),
    ...(summary === "" ? [] : ["", "## What the Onboarding Run says", "", summary]),
  ].join("\n");
}

/** What the Onboarding needs from the Foreman. Everything it changes goes through these. */
export interface OnboardingContext
  extends Pick<ForemanContext, "now" | "save" | "emit" | "post" | "openInboxItem" | "closeInboxItem" | "inbox" | "serially"> {
  readonly ports: ForemanPorts;
  /**
   * What an Onboarding branch's `.sandcastle/Dockerfile` is built on: the
   * Base image's tag, or FACTORY_SANDBOX_IMAGE (`override`), which every Run
   * uses and nothing is built on. Undefined while there is no Base image.
   */
  sandboxBase(): { readonly image: string; readonly override?: true } | undefined;
  /**
   * The Onboarding branch's tests passed on `commit`, in an image that Runs
   * use too. The repo's Readiness check needn't repeat them if that commit,
   * and no merge commit, is what the default branch becomes.
   */
  testsPassed(proven: ProvenOn): void;
  /** Replaces an open Inbox item with `item`, its newer self, on every Surface. */
  updateInboxItem(item: InboxItem): Promise<void>;
  /** Continues the Order's finished Onboarding Run in its same session with `prompt`. False if it couldn't, and the Run failed. */
  continueRun(order: OrderView, runId: string, prompt: string): Promise<boolean>;
  /** Fails the Run with `reason`: for an Onboarding Run, its Run failed item with Retry. */
  failRun(runId: string, reason: string): Promise<void>;
  order(id: string): OrderView | undefined;
  orders(): readonly OrderView[];
  /** Starts a Run for one of the Order's phases, in `targetRepo`'s clone (default: the Order's first repo). Returns the Order with the Run last, or undefined if it couldn't start. */
  startRun(order: OrderView, role: string, prompt: string, targetRepo?: string): Promise<OrderView | undefined>;
  /** Starts a Run for the Order now, or holds it while the Order may not start Runs (its cap, the monthly ceiling). */
  startWhenAllowed(order: OrderView, start: () => Promise<void>): Promise<void>;
  /** Onboarding is over for this Order: on to grilling. */
  startGrilling(order: OrderView): Promise<void>;
  /** Runs `task` after `delayMs`, in turn with the Foreman's commands and Run events. */
  later(delayMs: number, task: () => Promise<void>): void;
}

/**
 * Onboarding: the one-time preparation that makes a repo a Target Repo.
 *
 * A Target Repo counts as onboarded when its Brain page records an Onboarding
 * (`## Onboarding`), or when its default branch already has the skills config,
 * the agent map and the Run Recipe (a repo onboarded by hand; its
 * `.sandcastle/Dockerfile` only if the Base image lacks something it needs). Otherwise a new Order waits in the Onboarding phase while
 * one Onboarding Run prepares the repo; its work becomes one pull request that
 * waits in the Inbox. Approving merges it, records it on the Brain page, and
 * sends every Order waiting on the repo on to grilling. Rejecting closes the
 * PR and starts a fresh Onboarding Run with the owner's comment.
 */
export interface Onboarding {
  /** Holds a new Order in Onboarding if its Target Repo isn't onboarded yet. True if it now waits. */
  admit(order: OrderView): Promise<boolean>;
  /** True for an Onboarding Run. */
  owns(runId: string): boolean;
  /** An Onboarding Run finished: its branch becomes the Onboarding PR, waiting in the Inbox. */
  runFinished(order: OrderView, event: Extract<RunEvent, { type: "RunFinished" }>): Promise<void>;
  /** The owner's decision on an Onboarding Inbox item. */
  /**
   * The owner's decision on an Onboarding Inbox item. Without a Surface, the
   * factory saw the owner merge the Delivered branch themselves.
   */
  resolve(item: OnboardingItem, decision: { approve: boolean; from?: Surface; comment: string }): Promise<{ error?: string }>;
  /** The Order's Onboarding Run was cut off (by the plan's usage limit): a fresh one starts once the Order may start Runs. */
  restart(order: OrderView): Promise<void>;
  /**
   * The owner's Retry of the Order's failed Onboarding Run: a fresh one starts
   * once the Order may start Runs, unless another Order onboards the repo
   * meanwhile, which this one then waits for. An Order no longer onboarding
   * has nothing to retry.
   */
  retry(order: OrderView): Promise<void>;
  /** The Order was abandoned: its PR closes, and another Order waiting on the repo takes the Onboarding over. */
  abandoned(order: OrderView): Promise<void>;
  /**
   * After a restart, for an Order in Onboarding: if nothing onboards its repo
   * now (no Onboarding Run at work, no Onboarding PR in the Inbox), its
   * Onboarding Run starts again.
   */
  recover(order: OrderView): Promise<void>;
  /** What to keep across a restart: which Runs are Onboarding Runs, and each Order's open Onboarding PR. */
  snapshot(): OnboardingState;
  restore(state: OnboardingState): void;
}

/** Onboarding's part of the factory's checkpoint. */
export interface OnboardingState {
  readonly runs: readonly string[];
  readonly pullRequests: readonly (readonly [string, RepoPullRequest])[];
}

/**
 * True when the Target Repo's Brain page records an Onboarding, or its default
 * branch already has every file Onboarding must add (a repo onboarded by
 * hand), with or without a `.sandcastle/Dockerfile`.
 */
export async function repoIsOnboarded(ports: Pick<ForemanPorts, "brainStore" | "repoHost">, targetRepo: string): Promise<boolean> {
  const page = await ports.brainStore.read(repoPagePath(targetRepo));
  if (page !== undefined && recordsOnboarding(page)) return true;
  return ports.repoHost.hasFiles(targetRepo, REQUIRED_ONBOARDING_FILES);
}

export function createOnboarding(context: OnboardingContext): Onboarding {
  const { ports } = context;
  const runs = new Set<string>();
  /** Each Order's open Onboarding PR. */
  const pullRequests = new Map<string, RepoPullRequest>();
  /** Orders whose Onboarding Run waits to start until the Order may start Runs (its cap, the monthly ceiling). */
  const held = new Set<string>();
  /** Orders whose finished Onboarding Run is being checked before its PR (its image built, its tests run): the Run, by Order. */
  const checking = new Map<string, string>();
  /** How many times each Onboarding Run was resumed because its check failed. Not kept across a restart, which starts a fresh Onboarding. */
  const retries = new Map<string, number>();
  /** How many times in a row each Onboarding Run's check couldn't run (Docker down, no Base image): not the agent's tries. */
  const infrastructureFailures = new Map<string, number>();

  const isOnboarded = (targetRepo: string) => repoIsOnboarded(ports, targetRepo);
  /** Approved Onboarding PRs that were behind main, brought up to date and waiting for their Checks. */
  const behindMerges = createBehindMerges({ ...context, ports, order: (id) => context.order(id) });

  /** The first of the Order's Target Repos that isn't onboarded yet, if any. One that can't be told is onboarded again. */
  async function notOnboarded(order: OrderView): Promise<string | undefined> {
    for (const targetRepo of order.targetRepos) {
      try {
        if (!(await isOnboarded(targetRepo))) return targetRepo;
      } catch (error) {
        console.error(`Foreman could not tell whether ${targetRepo} is onboarded; onboarding it`, error);
        return targetRepo;
      }
    }
    return undefined;
  }

  /**
   * The Order waits in Onboarding for `targetRepo`: its Onboarding Run starts
   * on that repo, unless another Order onboards it already, which this one
   * then waits for.
   */
  async function onboard(order: OrderView, targetRepo: string): Promise<void> {
    const { onboardingRepo: _, ...rest } = context.order(order.id)!;
    const waiting = context.save({ ...rest, phase: "Onboarding", ...(targetRepo !== order.targetRepo && { onboardingRepo: targetRepo }) });
    if (order.phase !== "Onboarding") await context.emit({ type: "OrderPhaseChanged", at: context.now(), order: waiting });
    if (inProgress(targetRepo, waiting.id)) {
      await context.post(waiting, {
        author: "Factory",
        text: `Waiting for ${targetRepo}'s Onboarding, which another Order started.`,
      });
    } else {
      await startOnboardingRunWhenAllowed(waiting);
    }
  }

  /**
   * Whether the Run Recipe the Onboarding leaves the repo with has a runnable
   * Test section and a Lint command: read on the Run's branch, or on the
   * default branch when the Run changed nothing. Undefined when it couldn't be read.
   */
  async function recipeLeft(targetRepo: string, event: Extract<RunEvent, { type: "RunFinished" }>): Promise<RecipeLeft | undefined> {
    try {
      const recipe =
        event.branch !== undefined && (event.commits?.length ?? 0) > 0
          ? await ports.repo.readFile(targetRepo, event.branch, ONBOARDING_FILES.runRecipe)
          : await ports.repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe);
      return { tests: recipe !== undefined && testCommand(recipe) !== undefined, lint: recipe !== undefined && lintCommand(recipe) !== undefined };
    } catch (error) {
      console.error(`Foreman could not read the Run Recipe the Onboarding of ${targetRepo} leaves`, error);
      return undefined;
    }
  }

  /** Whether the repo's default branch has a `.sandcastle/Dockerfile`, as its Brain page records it; when that can't be told, it has. */
  async function hasSandboxDockerfile(targetRepo: string): Promise<boolean> {
    try {
      return await ports.repoHost.hasFiles(targetRepo, [ONBOARDING_FILES.sandboxImage]);
    } catch (error) {
      console.error(`Foreman could not tell whether ${targetRepo} has a ${ONBOARDING_FILES.sandboxImage}`, error);
      return true;
    }
  }

  /** True while an Order (other than `except`) is onboarding the repo: its Onboarding Run waits to start or is working, or its PR waits in the Inbox. */
  function inProgress(targetRepo: string, except?: string): boolean {
    return context.orders().some(
      (order) =>
        order.id !== except &&
        repoOf(order) === targetRepo &&
        order.phase === "Onboarding" &&
        (held.has(order.id) ||
          checking.has(order.id) ||
          order.runs.some((run) => runs.has(run.id) && (run.status === "Running" || run.status === "WaitingOnOwner")) ||
          context.inbox().some((item) => item.kind === "Onboarding" && item.orderId === order.id)),
    );
  }

  /** Starts the Order's Onboarding Run once the Order may start Runs. */
  async function startOnboardingRunWhenAllowed(order: OrderView, rejection?: OnboardingRejection): Promise<void> {
    held.add(order.id);
    await context.startWhenAllowed(order, () => {
      held.delete(order.id);
      return startOnboardingRun(order, rejection);
    });
  }

  async function startOnboardingRun(order: OrderView, rejection?: OnboardingRejection): Promise<void> {
    const started = await context.startRun(order, ONBOARDING_ROLE, onboardingPrompt(repoOf(order), rejection), repoOf(order));
    if (!started) {
      await context.post(context.order(order.id)!, {
        author: "Factory",
        text: `Couldn't start the Onboarding Run for ${repoOf(order)}.`,
      });
      return;
    }
    const runId = started.runs.at(-1)!.id;
    runs.add(runId);
    await context.emit({ type: "RunStarted", at: context.now(), order: started, runId });
  }

  /**
   * Opens the Onboarding PR for the Run's branch (or, with no branch, asks the
   * owner to confirm the repo as it is), and puts it in the Inbox.
   */
  async function propose(order: OrderView, proposal: { readonly branch: string; readonly check: OnboardingCheck } | undefined, summary: string): Promise<void> {
    let pullRequest: RepoPullRequest | undefined;
    let head: string | undefined;
    if (proposal !== undefined) {
      try {
        head = await ports.repo.tip(repoOf(order), proposal.branch);
        pullRequest = await ports.repoHost.proposeBranch({
          targetRepo: repoOf(order),
          branch: proposal.branch,
          title: `Onboard ${repoOf(order)} to the Software Factory`,
          body: pullRequestBody(repoOf(order), summary, proposal.check),
          deliverAs: ONBOARDING_DELIVERED_BRANCH,
        });
      } catch (error) {
        const what = isLocalRepo(repoOf(order)) ? "deliver the Onboarding of" : "open the Onboarding PR for";
        await context.post(order, { author: "Factory", text: `Couldn't ${what} ${repoOf(order)}: ${errorText(error)}` });
        return;
      }
      pullRequests.set(order.id, pullRequest);
    }
    const posted = await context.post(order, {
      author: "Factory",
      text: !pullRequest
        ? `The Onboarding Run found nothing to change in ${repoOf(order)}.`
        : isDelivered(pullRequest)
          ? deliveredText(`the Onboarding of ${repoOf(order)}`, pullRequest.delivered)
          : `Onboarding PR for ${repoOf(order)}: ${pullRequest.url}`,
    });
    await context.openInboxItem({
      kind: "Onboarding",
      orderId: posted.id,
      title: !pullRequest
        ? `Confirm ${repoOf(order)} is onboarded as it is`
        : isDelivered(pullRequest)
          ? `Merge the Onboarding of ${repoOf(order)} (${pullRequestName(pullRequest)}) into ${pullRequest.delivered.defaultBranch}`
          : `Approve onboarding ${repoOf(order)} (merges ${pullRequestName(pullRequest)})`,
      targetRepo: repoOf(order),
      summary,
      ...(pullRequest && { pullRequest }),
      ...(pullRequest && !isDelivered(pullRequest) && head !== undefined && { head }),
    });
  }

  /** The finished Onboarding Run whose branch is being checked before its PR. */
  interface Checked {
    readonly orderId: string;
    readonly runId: string;
    readonly branch: string;
    readonly summary: string;
  }

  /** The check still counts: its Order still onboards, with this Run, and wasn't abandoned meanwhile. */
  function current(checked: Checked): OrderView | undefined {
    const order = context.order(checked.orderId);
    return order?.phase === "Onboarding" && checking.get(checked.orderId) === checked.runId ? order : undefined;
  }

  async function say(order: OrderView, text: string): Promise<void> {
    await context.post(order, { author: "Factory", text });
  }

  /**
   * Before the Onboarding PR opens, the Foreman proves its sandbox image: it
   * builds the branch's `.sandcastle/Dockerfile` (if any) on the Base image,
   * with the factory's last stage, then runs the branch's Run Recipe Test
   * command in that image through the runner, as the local tests run. The
   * build is the branch's, never the default branch's, and its image is its
   * own (its own tag and log, never the repo's), given to no Run and removed
   * once checked. A build or tests that ran and failed resume the Run with
   * the end of the output, up to MAX_ONBOARDING_CHECK_RETRIES times; then
   * the Run fails with it. A check that couldn't run (`couldNotRun`) is
   * tried again instead, without the agent.
   */
  async function check(checked: Checked): Promise<void> {
    const order = context.order(checked.orderId)!;
    const targetRepo = repoOf(order);
    checking.set(checked.orderId, checked.runId);
    let dockerfile: string | undefined;
    let recipe: string | undefined;
    try {
      [dockerfile, recipe] = await Promise.all([
        ports.repo.readFile(targetRepo, checked.branch, SANDBOX_DOCKERFILE_PATH),
        ports.repo.readFile(targetRepo, checked.branch, ONBOARDING_FILES.runRecipe),
      ]);
    } catch (error) {
      checking.delete(checked.orderId);
      await context.failRun(checked.runId, `Couldn't read the Onboarding branch to check it before its PR: ${errorText(error)}`);
      return;
    }
    const test = recipe === undefined ? undefined : testCommand(recipe);
    const hasDockerfile = dockerfile !== undefined && dockerfile.trim() !== "";
    const base = context.sandboxBase();
    if (base === undefined) return couldNotRun(checked, "the sandbox base image isn't built yet");
    if (base.override) return runTests(checked, { dockerfile: hasDockerfile, image: { kind: "override", image: base.image }, ...(test && { test }) });
    if (!hasDockerfile) return runTests(checked, { dockerfile: false, image: { kind: "base", image: base.image }, ...(test && { test }) });
    const problem = shortFormProblem(dockerfile!);
    if (problem !== undefined) {
      return failed(checked, { what: `Its \`${SANDBOX_DOCKERFILE_PATH}\` isn't in the short form: ${problem}.`, output: "" });
    }
    await say(order, `Checking the Onboarding of ${targetRepo} before its PR: building its \`${SANDBOX_DOCKERFILE_PATH}\` on the base image.`);
    void ports.sandboxImages
      .ensureRepo({ targetRepo, dockerfile: dockerfile!, baseImage: base.image }, { onboarding: true })
      .catch((error: unknown): SandboxImageBuild => ({ ok: false, image: targetRepo, error: errorText(error), logTail: "" }))
      .then((result) => context.serially(() => built(checked, result, test)))
      .catch((error: unknown) => console.error(`Foreman could not take the build of ${targetRepo}'s Onboarding image`, error));
  }

  /** Onboarding's proof image is its own (`sandcastle-onboarding:…`), given to no Run: removed once its check is over, whatever the outcome. */
  function discard(image: CheckedImage): void {
    if (image.kind !== "built") return;
    ports.sandboxImages.removeImage(image.image).catch((error: unknown) => console.error(`Foreman could not remove the Onboarding's image ${image.image}`, error));
  }

  async function built(checked: Checked, result: SandboxImageBuild, test: FinishCheckRequest | undefined): Promise<void> {
    if (!current(checked)) {
      if (result.ok) discard({ kind: "built", image: result.image });
      return;
    }
    if (!result.ok && result.notStarted === true) return couldNotRun(checked, `its image's build couldn't start: ${result.error}`);
    if (!result.ok) {
      const how = result.timedOut === true ? `didn't build on the base image within ${duration(SANDBOX_BUILD_TIMEOUT_MS)}` : "didn't build on the base image";
      await failed(checked, { what: `Its \`${SANDBOX_DOCKERFILE_PATH}\` ${how}: ${result.error}`, output: result.logTail });
      return;
    }
    await runTests(checked, { dockerfile: true, image: { kind: "built", image: result.image }, ...(test && { test }) });
  }

  /** Runs the branch's Test command in the checked image; with none, the PR opens at once. */
  async function runTests(checked: Checked, proof: OnboardingCheck): Promise<void> {
    const order = current(checked);
    if (!order) return discard(proof.image);
    const { test } = proof;
    if (test === undefined) {
      discard(proof.image);
      return passed(checked, proof);
    }
    await say(order, `Checking the Onboarding of ${repoOf(order)} before its PR: running its Test command (\`${test.command}\`) in ${imageName(proof.image)}.`);
    const commit = await ports.repo.tip(repoOf(order), checked.branch).catch(() => undefined);
    const ended = (result: TestRunResult) => context.serially(() => tested(checked, { ...proof, ...(commit !== undefined && { commit }) }, result));
    try {
      await ports.agentRunner.runTests(
        { orderId: order.id, targetRepo: repoOf(order), branch: checked.branch, testBranch: onboardingTestsBranch(order.id), test, image: proof.image.image, ...(test.lint && { lint: test.lint }) },
        ended,
      );
    } catch (error) {
      await tested(checked, proof, { outcome: "failed", error: errorText(error), sandbox: true });
    }
  }

  async function tested(checked: Checked, proof: OnboardingCheck, result: TestRunResult): Promise<void> {
    discard(proof.image);
    const order = current(checked);
    if (!order) return;
    if (result.outcome === "passed") {
      // An image built for the proof alone is gone now, and never the one the repo's Runs use.
      if (proof.commit !== undefined && proof.image.kind !== "built") context.testsPassed({ targetRepo: repoOf(order), commit: proof.commit, image: proof.image.image });
      return passed(checked, proof);
    }
    if (result.sandbox === true) return couldNotRun(checked, `its Test command's sandbox couldn't start: ${result.error ?? "no reason given."}`);
    const tests = `Its Test command (\`${proof.test!.command}\`)`;
    const where = imageName(proof.image);
    const { lint } = result;
    if (lint?.outcome === "failed" && result.error === undefined) {
      const how = lint.timedOut === true ? `ran past its time limit${lint.timeLimitSeconds === undefined ? "" : ` of ${timeLimitWords(lint.timeLimitSeconds)}`} in ${where}, which counts as failing,` : `failed in ${where},`;
      await failed(checked, { what: `Its Lint command (\`${lint.command}\`) ${how} so its Test command (\`${proof.test!.command}\`) didn't run.`, output: lint.output ?? "" });
      return;
    }
    const what =
      result.error !== undefined
        ? `${tests} couldn't run in ${where}: ${result.error}`
        : result.timedOut === true
          ? `${tests} ran past its time limit in ${where}, which counts as failing.`
          : `${tests} failed in ${where}.`;
    await failed(checked, { what, output: result.output ?? "" });
  }

  /**
   * The check couldn't run, which isn't the Onboarding's doing (Docker down,
   * a test sandbox that couldn't start, no Base image yet): it runs again
   * after SANDBOX_RETRY_BACKOFF_MS, as the local tests do, without using one
   * of the agent's tries. After MAX_SANDBOX_FAILURES in a row the Onboarding
   * Run fails with the reason (its Run failed item).
   */
  async function couldNotRun(checked: Checked, reason: string): Promise<void> {
    const order = current(checked);
    if (!order) return;
    const failures = (infrastructureFailures.get(checked.runId) ?? 0) + 1;
    if (failures >= MAX_SANDBOX_FAILURES) {
      checking.delete(checked.orderId);
      infrastructureFailures.delete(checked.runId);
      retries.delete(checked.runId);
      await context.failRun(checked.runId, `The Onboarding's check before its PR couldn't run ${plural(failures, "time")} in a row, which isn't the Onboarding's doing: ${reason}`);
      return;
    }
    infrastructureFailures.set(checked.runId, failures);
    context.later(SANDBOX_RETRY_BACKOFF_MS, async () => {
      if (current(checked)) await check(checked);
    });
    await say(
      order,
      `The Onboarding's check before its PR couldn't run, which isn't the Onboarding's doing: ${sentence(reason)} It is tried again in ${plural(SANDBOX_RETRY_BACKOFF_MS / 1000, "second")} (${failures} of ${MAX_SANDBOX_FAILURES}).`,
    );
  }

  async function passed(checked: Checked, proof: OnboardingCheck): Promise<void> {
    const order = current(checked);
    if (!order) return;
    checking.delete(checked.orderId);
    retries.delete(checked.runId);
    infrastructureFailures.delete(checked.runId);
    await propose(order, { branch: checked.branch, check: proof }, checked.summary);
  }

  /** The check failed: the Run goes on to fix it, in its same session, or, out of tries, fails with the output. */
  async function failed(checked: Checked, failure: CheckFailure): Promise<void> {
    const order = current(checked);
    if (!order) return;
    checking.delete(checked.orderId);
    infrastructureFailures.delete(checked.runId);
    const done = retries.get(checked.runId) ?? 0;
    if (done >= MAX_ONBOARDING_CHECK_RETRIES) {
      retries.delete(checked.runId);
      await context.failRun(
        checked.runId,
        `The Onboarding's check before its PR still failed after ${plural(MAX_ONBOARDING_CHECK_RETRIES, "try", "tries")}: ${failureText(failure)}`,
      );
      return;
    }
    const retry = done + 1;
    retries.set(checked.runId, retry);
    if (!(await context.continueRun(order, checked.runId, checkFailedPrompt(failure, retry)))) return;
    await say(context.order(order.id)!, `The Onboarding's check before its PR failed: ${sentence(failure.what)} The Onboarding Run goes on to fix it (${retry} of ${MAX_ONBOARDING_CHECK_RETRIES}).`);
  }

  /**
   * Approving an Onboarding: its PR is merged (one behind main is brought up
   * to date first and merges once its Checks pass, the item open meanwhile),
   * the repo recorded on the Brain, and every Order waiting on it goes on.
   */
  async function approved(item: OnboardingItem, from?: Surface): Promise<{ error?: string }> {
    const order = context.order(item.orderId)!;
    // A Delivered branch is the owner's to merge: approving it (Done, or the merge seen) only closes the item.
    if (item.pullRequest && !isDelivered(item.pullRequest)) {
      const { number, url } = item.pullRequest;
      const refusal = behindMerges.refusal(item.id);
      if (refusal !== undefined) return { error: refusal };
      const outcome = await behindMerges.merge({
        itemId: item.id,
        orderId: order.id,
        targetRepo: item.targetRepo,
        number,
        url,
        ...(from && { from }),
        ...(item.head !== undefined && { head: item.head }),
        headMoved: async (head) => {
          const open = context.inbox().find((candidate): candidate is OnboardingItem => candidate.id === item.id && candidate.kind === "Onboarding");
          if (open) await context.updateInboxItem({ ...open, head });
        },
        approveAgain: async () => {
          const latest = context.inbox().find((open): open is OnboardingItem => open.id === item.id && open.kind === "Onboarding");
          return latest && (await approved(latest, from)).error;
        },
      });
      if ("error" in outcome) return { error: `Couldn't merge the Onboarding PR #${number}: ${outcome.error}` };
      if ("waiting" in outcome) return {};
    }
    pullRequests.delete(order.id);
    const approval = await context.closeInboxItem(item, { outcome: "Approved", ...(from && { from }) });
    // A Local repo's clone fetches the owner's main again, so what follows sees the merged Onboarding files.
    if (isLocalRepo(item.targetRepo)) {
      try {
        await ports.localRepos.refresh(item.targetRepo);
      } catch (error) {
        await context.post(context.order(order.id)!, {
          author: "Factory",
          text: `Couldn't refresh the factory's clone of ${item.targetRepo}: ${errorText(error)}`,
        });
      }
    }
    try {
      const page = recordOnboarding(await ports.brainStore.read(repoPagePath(item.targetRepo)), {
        targetRepo: item.targetRepo,
        approval,
        ...(item.pullRequest && { pullRequest: item.pullRequest }),
        sandboxImage: await hasSandboxDockerfile(item.targetRepo),
      });
      await ports.brainStore.commit({ message: `Record the Onboarding of ${item.targetRepo}`, pages: [page] });
    } catch (error) {
      await context.post(context.order(order.id)!, {
        author: "Factory",
        text: `Couldn't record the Onboarding on the Brain: ${errorText(error)}`,
      });
    }
    const waiting = context
      .orders()
      .filter((candidate) => repoOf(candidate) === item.targetRepo && candidate.phase === "Onboarding");
    for (const { id } of waiting) {
      // A failed Onboarding Run's Retry is moot once the repo is onboarded.
      for (const failed of context.inbox().filter((candidate) => candidate.kind === "RunFailed" && candidate.orderId === id && candidate.step === "onboarding")) {
        await context.closeInboxItem(failed, { outcome: "Withdrawn", comment: `${item.targetRepo} is onboarded.` });
      }
      const posted = await context.post(context.order(id)!, {
        author: "Factory",
        text: `${item.targetRepo} is onboarded.`,
        ...(from && { from }),
      });
      // A multi-repo Order onboards its next repo that needs it, and grills once none does.
      const next = await notOnboarded(posted);
      if (next !== undefined) {
        await onboard(posted, next);
        continue;
      }
      const { onboardingRepo: _, ...onboarded } = posted;
      await context.startGrilling(posted.onboardingRepo === undefined ? posted : context.save(onboarded));
    }
    return {};
  }

  return {
    async admit(order) {
      const targetRepo = await notOnboarded(order);
      if (targetRepo === undefined) return false;
      await onboard(order, targetRepo);
      return true;
    },

    owns(runId) {
      return runs.has(runId);
    },

    restart(order) {
      return startOnboardingRunWhenAllowed(order);
    },

    async retry(order) {
      if (order.phase !== "Onboarding") return;
      if (inProgress(repoOf(order))) {
        await context.post(order, { author: "Factory", text: `Waiting for ${repoOf(order)}'s Onboarding, which another Order started.` });
        return;
      }
      await startOnboardingRunWhenAllowed(order);
    },

    async runFinished(order, event) {
      const summary = withRecipeNotes(event.summary?.trim() ?? "", await recipeLeft(repoOf(order), event));
      // A resumed Run's branch has the commits of its earlier turns, whether or not this one added any.
      if (event.branch !== undefined && ((event.commits?.length ?? 0) > 0 || retries.has(event.runId))) {
        await check({ orderId: order.id, runId: event.runId, branch: event.branch, summary });
        return;
      }
      await propose(order, undefined, summary);
    },

    async resolve(item, { approve, from, comment }) {
      const order = context.order(item.orderId)!;
      if (!approve) {
        behindMerges.stop(item.id);
        await context.closeInboxItem(item, { outcome: "Rejected", ...(from && { from }), comment });
        if (item.pullRequest) {
          pullRequests.delete(order.id);
          try {
            await ports.repoHost.closePullRequest(item.targetRepo, item.pullRequest.number, `Rejected in the factory's Inbox: ${comment}`);
          } catch (error) {
            console.error(`Foreman could not close the rejected Onboarding PR ${item.pullRequest.number}`, error);
          }
        }
        const commented = await context.post(order, { author: "Owner", text: comment, ...(from && { from }) });
        await startOnboardingRunWhenAllowed(commented, { comment, ...(item.pullRequest && { pullRequest: item.pullRequest }) });
        return {};
      }
      return approved(item, from);
    },

    async recover(order) {
      if (order.phase !== "Onboarding" || inProgress(repoOf(order))) return;
      await startOnboardingRunWhenAllowed(order);
    },

    snapshot() {
      return { runs: [...runs], pullRequests: [...pullRequests] };
    },

    restore(state) {
      for (const runId of state.runs) runs.add(runId);
      for (const [orderId, pullRequest] of state.pullRequests) pullRequests.set(orderId, pullRequest);
    },

    async abandoned(order) {
      held.delete(order.id);
      checking.delete(order.id);
      const pullRequest = pullRequests.get(order.id);
      if (pullRequest) {
        pullRequests.delete(order.id);
        try {
          await ports.repoHost.closePullRequest(repoOf(order), pullRequest.number, "Its Order was abandoned.");
        } catch (error) {
          console.error(`Foreman could not close the Onboarding PR #${pullRequest.number}`, error);
        }
      }
      if (inProgress(repoOf(order))) return;
      const next = context
        .orders()
        .find((candidate) => repoOf(candidate) === repoOf(order) && candidate.phase === "Onboarding");
      if (next) await startOnboardingRunWhenAllowed(next);
    },
  };
}

/** The repo the Order is onboarding now: a multi-repo Order onboards its repos one after another, the first by default. */
function repoOf(order: OrderView): string {
  return order.onboardingRepo ?? order.targetRepo;
}
