import type { ForemanContext } from "./context.ts";
import { scenarioVerdict, verifyingRoundSummary } from "./inbox-view.ts";
import { BRAIN_PATHS } from "./brain.ts";
import { lessonRepo, type BrainChanges } from "./brain-changes.ts";
import { deliveredText, isDelivered, pullRequestName } from "./delivered-branches.ts";
import { lessonBranch, lessonDeliveredBranch } from "./branches.ts";
import { readHoldoutPage, withholdScenarioText, type HoldoutScenario } from "./holdout.ts";
import { holdoutSuitePath, readOrderSuite, withScenariosInCrossSuite, withScenariosInSuite, withScenariosRetired, CROSS_REPO_SUITE_PATH } from "./holdout-suite.ts";
import type { BrainChangeItem } from "./inbox.ts";
import { LESSON_AREAS, LESSON_AUDIENCES } from "./lesson-tags.ts";
import { factoryIssueRequest } from "./factory-issues.ts";
import { retireRequest } from "./lesson-retirement.ts";
import { isLessonId, lessonId, lessonPagePath, readBrainLessons, readLessonPage, type BrainLesson } from "./lessons.ts";
import { diffCheckSettings, type DiffCheckSettings } from "./diff-check-settings.ts";
import { hasRepoGates } from "./repo-gates.ts";
import { blockAttribute, ruleName, ruleRequest, shouldEnforce, takeDiffCheckRules, withDiffCheckRule, type ProposedRule } from "./lesson-rules.ts";
import { lineDiff } from "./line-diff.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import type { OrderView, RunView, Surface } from "./orders.ts";
import type { BrainStore, ForemanPorts, RepoPullRequest } from "./ports/index.ts";
import { hasSection, lintSection, testCommand, testSection, withLintSection, withTestSection } from "./run-recipe.ts";
import { skillPrompt } from "./skills.ts";
import { errorText, listed, plural, usd } from "./text.ts";
import { isLocalRepo } from "./target-repos.ts";
import { sameRepo, ticketName } from "./ticket-ids.ts";
import { orderTimeReport, timeReportLines } from "./time-report.ts";

import { RETRO_ROLE } from "./phase-roles.ts";

export { RETRO_ROLE };

/** The files a repo lesson goes to when it names none: the repo's agent instructions, the first that exists. */
export const AGENT_INSTRUCTIONS = ["CLAUDE.md", "AGENTS.md"] as const;

/** The title of the Retro's proposal to give a Run Recipe without one a Test section. */
export const TEST_SECTION_LESSON = "Add a Test section to the Run Recipe";

/** The block in which a Retro Run names the test command the Order's work left the repo with (a multi-repo Order's naming the repo). */
const TEST_COMMAND_BLOCK = /<test-command((?:\s+[a-z]+\s*=\s*"[^"]*")*)\s*>([\s\S]*?)<\/test-command>/g;

/** The title of the Retro's proposal to give a Run Recipe with tests but no Lint heading a Lint section. */
export const LINT_SECTION_LESSON = "Add a Lint section to the Run Recipe";

/** The block in which a Retro Run names the check-only lint command the merged code has (a multi-repo Order's naming the repo). */
const LINT_COMMAND_BLOCK = /<lint-command((?:\s+[a-z]+\s*=\s*"[^"]*")*)\s*>([\s\S]*?)<\/lint-command>/g;

/** The commands a Retro Run named in `block`s, the first for each repo (none named: the Order's first), and its retro without the blocks. */
function takeCommands(summary: string, block: RegExp): { retro: string; commands: { readonly repo?: string; readonly command: string }[] } {
  const commands: { repo?: string; command: string }[] = [];
  for (const match of summary.matchAll(block)) {
    const command = match[2]!.trim();
    const repo = blockAttribute(match[1] ?? "", "repo") || undefined;
    if (command === "" || /^none\.?$/i.test(command) || commands.some((named) => named.repo === repo)) continue;
    commands.push({ ...(repo !== undefined && { repo }), command });
  }
  return { retro: summary.replace(block, "").trim(), commands };
}

/** True if the Run Recipe has no Test section that runs a command, so the finish check is skipped on the repo. */
function lacksTestSection(recipe: string | undefined): recipe is string {
  return recipe !== undefined && testCommand(recipe) === undefined;
}

/**
 * True if the Run Recipe runs tests but has no Lint heading at all, so the
 * Retro asks for a lint command. A Lint section that says None is the owner's
 * choice, and isn't asked about.
 */
function asksForLint(recipe: string | undefined): recipe is string {
  return recipe !== undefined && testCommand(recipe) !== undefined && !hasSection(recipe, "Lint");
}

/** True for the Retro's proposal of a Lint section, which is written into the Run Recipe after its Test section, not as a lesson. */
function isLintSectionLesson(proposal: { readonly title: string }, path: string): boolean {
  return path === ONBOARDING_FILES.runRecipe && proposal.title === LINT_SECTION_LESSON;
}

/** True for the Retro's proposal of a Test section, which is written into the Run Recipe as that section, not as a lesson. */
function isTestSectionLesson(proposal: { readonly title: string }, path: string): boolean {
  return path === ONBOARDING_FILES.runRecipe && proposal.title === TEST_SECTION_LESSON;
}

/** What the Retro needs from the Foreman it runs in. */
export interface RetroDeps extends Pick<ForemanContext, "now" | "order" | "save" | "emit" | "post" | "inbox"> {
  readonly ports: ForemanPorts;
  /** The Brain as the Foreman writes it, with closed Dossiers guarded. */
  readonly brain: BrainStore;
  readonly brainChanges: BrainChanges;
  /** Starts the Retro Run when the Order may start Runs (caps, plan limits, Coding Hours). Undefined if it couldn't start. */
  startRun(order: OrderView, request: { readonly role: string; readonly prompt: string; readonly readOnly: true }): Promise<string | undefined>;
  startWhenAllowed(order: OrderView, start: () => Promise<void>): Promise<void>;
  /** The Order closed: what it held, and the question whether to continue past its cap, go. */
  orderClosed(orderId: string): Promise<void>;
  /** The factory's own GitHub repo, if it runs from a checkout of one. */
  readonly factoryRepo: string | undefined;
  /** The Setting: how many recurrences make a lesson a Diff check rule. */
  promoteAfter(): number;
}

/** The Run as one line of the record: who, on what, how it ended, and what it cost. */
function runLine(order: OrderView, run: RunView): string {
  const who = `${run.role.toUpperCase()}${run.reviewer ? " Reviewer" : ""}`;
  const on = run.ticketId === undefined ? "" : ` on ${ticketName(order, run.ticketId)}${run.attempt !== undefined ? ` (attempt ${run.attempt})` : ""}`;
  const verdict = run.verdict === undefined ? "" : `, ${run.verdict === "Passed" ? "passed" : "requested changes"}`;
  const failure = run.failure === undefined ? "" : `: ${run.failure}`;
  return `- ${run.id} ${who}${on}: ${run.status}${verdict}${failure} (${usd(run.cost?.estimatedUsd ?? 0)})`;
}

/** The Order's Tickets, one line each. */
function ticketLines(order: OrderView): string[] {
  if (order.tickets.length === 0) return ["None."];
  return order.tickets.map((ticket) => {
    const attempts = order.runs.filter((run) => run.ticketId === ticket.id && !run.reviewer).length;
    const parts = [
      ticket.state,
      plural(attempts, "Implementer Run"),
      plural(ticket.commits?.length ?? 0, "commit"),
      ...(ticket.fixesVerifyingRound !== undefined ? [`fixes Verifying round ${ticket.fixesVerifyingRound}`] : []),
      usd(ticket.cost?.estimatedUsd ?? 0),
    ];
    return `- ${ticketName(order, ticket.id)} ${ticket.title} (${ticket.roles.join(", ")}): ${parts.join(", ")}`;
  });
}

function costLines(order: OrderView): string[] {
  const { total, byRole } = order.cost;
  return [
    `- Total: ${usd(total.estimatedUsd)} estimated (${total.inputTokens} input tokens besides ${total.cacheReadInputTokens} read from and ${total.cacheCreationInputTokens} written to the prompt cache, ${total.outputTokens} output tokens)`,
    ...byRole.map(({ role, cost }) => `- ${role.toUpperCase()}: ${usd(cost?.estimatedUsd ?? 0)}`),
  ];
}

/** How to read the Order's Tickets on GitHub from the sandbox: through its gateway, since `gh` can't use it. A Local repo's aren't there. */
function trackerLines(order: OrderView): string[] {
  const repos = order.targetRepos.filter((repo) => !isLocalRepo(repo));
  if (repos.length === 0) return [];
  return [
    "To read the Tickets, their comments (`/comments`) and pull requests (`/pulls/<number>`), use GitHub's API; it's read-only, and `gh` doesn't work in this sandbox:",
    ...repos.map((repo) => `- \`curl -s -H "Authorization: Bearer $FACTORY_GATEWAY_TOKEN" "$FACTORY_GITHUB_API_URL/repos/${repo}/issues/<number>"\``),
    "If `$FACTORY_GITHUB_API_URL` isn't set, work from the record below.",
  ];
}

/** Each Verifying round's score. The scenarios themselves never leave the Verifier. */
function roundSummaries(order: OrderView): string[] {
  const rounds = order.holdout?.rounds ?? [];
  if (rounds.length === 0) return ["None."];
  return rounds.map((round) => {
    if (!round.results) return `- Round ${round.number}: no verdict`;
    return `- Round ${round.number}: ${verifyingRoundSummary(round)!.text}`;
  });
}

/**
 * The Retro Run's prompt. The retro skill normally reads the session's logs,
 * which aren't in the sandbox, so the Order's record is given instead, with
 * the Dossier in the Brain for the rest. It never carries a Holdout Scenario.
 */
export function retroPrompt(order: OrderView, options: RetroPromptOptions = {}): string {
  const multiRepo = order.targetRepos.length > 1;
  return [
    skillPrompt("retro", `the Software Factory Order "${order.request}" on ${listed(order.targetRepos)}`),
    "",
    `The owner just merged this Order into main. Its Runs' sessions aren't on this machine, so your primary sources are the Order's record below${order.dossier ? `, its Dossier in the Brain at ${order.dossier} (read it with read_brain_page; it starts with the grilling transcript)` : ""} and its Tickets on the tracker.`,
    ...trackerLines(order),
    "You are read-only: don't change, commit or push anything. The owner isn't watching, so don't ask questions.",
    "",
    "## The Order's record",
    "",
    `- Request: ${order.request}`,
    multiRepo ? `- Target Repos: ${listed(order.targetRepos)}` : `- Target Repo: ${order.targetRepo}`,
    ...(order.spec ? [`- Spec: ${order.spec.title} (${order.spec.url})`] : []),
    "",
    "### Tickets",
    ...ticketLines(order),
    "",
    "### Runs",
    ...order.runs.map((run) => runLine(order, run)),
    "",
    "### Verifying",
    ...roundSummaries(order),
    "",
    "### Cost",
    ...costLines(order),
    "",
    "## Lessons",
    "",
    "Propose each improvement worth keeping as a lesson, one block each in your final message:",
    ...(multiRepo ? repoLessonRequest(order) : [
      '<brain-proposal>{"kind": "lesson", "scope": "repo", "title": "…", "text": "markdown"}</brain-proposal>',
      `Use "scope": "repo" for a lesson about ${order.targetRepo} alone: the owner gets it as a pull request against the repo's agent instructions (${AGENT_INSTRUCTIONS.join(" or ")}). Add "path": "<a markdown file in the repo>", e.g. "CODING_STANDARDS.md", to target another file instead.`,
    ]),
    'Use "scope": "factory" for a lesson about how the factory works across repos: it is kept in the Brain, and only the agents it is aimed at read it. Aim it with "audience" and "areas":',
    '<brain-proposal>{"kind": "lesson", "scope": "factory", "title": "…", "text": "markdown", "audience": ["implementer", "backend"], "areas": ["auth"]}</brain-proposal>',
    `- "audience": who reads it, any of ${LESSON_AUDIENCES.join(", ")}. A kind of Run (pm, implementer, reviewer, verifier) reaches every Run of that kind; a Role (backend, frontend, data, devops) reaches that Role's Implementers and Reviewers; a Lens (security, privacy, doubt, docs) reaches that Lens. Leave it out for everyone.`,
    `- "areas": which areas of code it applies to, any of ${LESSON_AREAS.join(", ")}. A Run on a Ticket reads it only if the Ticket touches one of them. Leave it out for all.`,
    "The owner approves or rejects each one.",
    "",
    // A lesson due a rule is offered only for the rule, so its count stops rising.
    ...knownLessons(
      (options.lessons ?? []).filter(
        (lesson) => ![...(options.enforce?.lessons ?? []), ...(options.enforceIn ?? []).flatMap((due) => due.lessons)].some((due) => due.path === lesson.path),
      ),
    ),
    ...retireRequest(options.lessons ?? []),
    ...factoryIssueRequest(options.factoryRepo, order.targetRepos),
    ...(options.enforce ? ruleRequest(options.enforce.lessons, order.targetRepo, options.enforce.settings, options.enforce.promoteAfter, false, options.factoryRepo !== undefined) : []),
    ...(options.enforceIn ?? []).flatMap((due) => ruleRequest(due.lessons, due.targetRepo, due.settings, due.promoteAfter, true, options.factoryRepo !== undefined)),
    ...(options.asksForTestCommand === true ? testCommandRequest() : []),
    ...((options.testCommandRepos ?? []).length > 0 ? testCommandsRequest(options.testCommandRepos!) : []),
    ...(options.asksForLintCommand === true ? lintCommandRequest() : []),
    ...((options.lintCommandRepos ?? []).length > 0 ? lintCommandsRequest(options.lintCommandRepos!) : []),
    "End with the retro as your final message: the candidates in order of severity, in markdown. It is kept in the Order's Dossier.",
  ].join("\n");
}

/**
 * How a multi-repo Order's Retro files lessons: each repo lesson names the
 * repo it is about, and a lesson about the contract between repos is a
 * cross-repo decision, kept once in the Brain.
 */
function repoLessonRequest(order: OrderView): string[] {
  const repos = order.targetRepos;
  return [
    `<brain-proposal>{"kind": "lesson", "scope": "repo", "repo": "${repos[0]}", "title": "…", "text": "markdown"}</brain-proposal>`,
    `Use "scope": "repo" for a lesson about one of the Order's repos alone, and name that repo in "repo" (one of ${listed(repos)}): the owner gets it as a pull request against that repo's agent instructions (${AGENT_INSTRUCTIONS.join(" or ")}). Add "path": "<a markdown file in the repo>", e.g. "CODING_STANDARDS.md", to target another file instead.`,
    "A lesson about the contract between two of the Order's repos (an endpoint and its caller, a payload's shape, the order they merge in) belongs to neither repo alone: propose it as a cross-repo decision, kept once in the Brain's decisions and naming the repos it binds:",
    `<brain-proposal>{"kind": "decision", "repos": [${repos.slice(0, 2).map((repo) => JSON.stringify(repo)).join(", ")}], "title": "…", "text": "markdown"}</brain-proposal>`,
  ];
}

/** What the Retro prompt asks for besides lessons. */
export interface RetroPromptOptions {
  /** The Run Recipe has no Test section, so the Retro is asked for the test command. */
  readonly asksForTestCommand?: boolean;
  /** The factory's own GitHub repo, for which the Retro may propose issues. None: it isn't asked for any. */
  readonly factoryRepo?: string;
  /** The Brain's lessons, listed by id so the Retro can say one recurred. */
  readonly lessons?: readonly BrainLesson[];
  /** Lessons that recurred `promoteAfter` times, for which the Retro is asked for Diff check rules against the Run Recipe's settings. */
  readonly enforce?: { readonly lessons: readonly BrainLesson[]; readonly settings: DiffCheckSettings; readonly promoteAfter: number };
  /** A multi-repo Order's: the repos whose Run Recipe has no Test section, for each of which the Retro is asked for the test command. */
  readonly testCommandRepos?: readonly string[];
  /** The Run Recipe has a Test command but no Lint heading, so the Retro is asked for a lint command. */
  readonly asksForLintCommand?: boolean;
  /** A multi-repo Order's: the repos whose Run Recipe has a Test command but no Lint heading. */
  readonly lintCommandRepos?: readonly string[];
  /** A multi-repo Order's `enforce`, per repo: the lessons due a rule there, against that repo's Run Recipe's settings. */
  readonly enforceIn?: readonly { readonly targetRepo: string; readonly lessons: readonly BrainLesson[]; readonly settings: DiffCheckSettings; readonly promoteAfter: number }[];
}

/** The Brain's lessons by id, the most-recurring first, and how to say this Order repeated one. */
function knownLessons(lessons: readonly BrainLesson[]): string[] {
  if (lessons.length === 0) return [];
  const listed = [...lessons].sort((a, b) => b.recurrences - a.recurrences || a.path.localeCompare(b.path));
  return [
    "## Lessons the Brain already has",
    "",
    "If this Order made a mistake one of these lessons already warns about, don't propose it again as a new lesson: say which lesson it repeats and how it happened this time, in a block of its own. Approving it counts one more recurrence on that lesson.",
    '<brain-proposal>{"kind": "lesson", "repeats": "<lesson id>", "text": "how it happened again in this Order"}</brain-proposal>',
    "",
    ...listed.map((lesson) => `- \`${lessonId(lesson.path)}\`: ${lesson.title} (recurred ${plural(lesson.recurrences, "time")})${lesson.issue === undefined ? "" : `, has an issue: ${lesson.issue}`}`),
    "",
  ];
}

/** Asks the Retro Run for the test command to put in a Run Recipe that has no Test section. */
function testCommandRequest(): string[] {
  return [
    "## The Run Recipe's Test section",
    "",
    `The Run Recipe (\`${ONBOARDING_FILES.runRecipe}\`) on main has no Test section, so every Implementer Run on this repo finishes without the factory's finish check.`,
    "If the merged code now has a way to run its tests (a `test` script in package.json, pytest, a Makefile `test` target, ...), name the one command that runs them from a fresh clone inside the sandbox, installing what it needs, in a block of its own in your final message:",
    "<test-command>npm ci && npm test</test-command>",
    "Name only a command the code on main really has, and leave the block out if it has no tests. The owner approves adding it to the Run Recipe as its Test section.",
    "",
  ];
}

/** Asks a multi-repo Order's Retro Run for the test command of each of `repos`, whose Run Recipes have no Test section. */
function testCommandsRequest(repos: readonly string[]): string[] {
  return [
    "## The Run Recipes' Test sections",
    "",
    `The Run Recipe (\`${ONBOARDING_FILES.runRecipe}\`) of ${listed(repos)} on main has no Test section, so every Implementer Run on ${repos.length === 1 ? "that repo" : "those repos"} finishes without the factory's finish check.`,
    "For each of them whose merged code now has a way to run its tests (a `test` script in package.json, pytest, a Makefile `test` target, ...), name the one command that runs them from a fresh clone inside the sandbox, installing what it needs, in a block of its own in your final message naming the repo:",
    `<test-command repo="${repos[0]}">npm ci && npm test</test-command>`,
    "Name only a command the code on main really has, and leave the block out for a repo that has no tests. The owner approves adding it to that repo's Run Recipe as its Test section.",
    "",
  ];
}

/** What a lint command must be, for the Lint section's request. */
const LINT_RULES =
  "Name only a check-only command the merged code really has set up (its `lint` or `typecheck` scripts, `tsc --noEmit` with its tsconfig, a configured ruff, flake8 or mypy; a formatter check only if it has a script for it), joining several with `&&`: never `--fix`, never a new tool or config.";

/** Asks the Retro Run for the lint command to put in a Run Recipe that has a Test section but no Lint section. */
function lintCommandRequest(): string[] {
  return [
    "## The Run Recipe's Lint section",
    "",
    `The Run Recipe (\`${ONBOARDING_FILES.runRecipe}\`) on main has no Lint section, so the factory's finish check runs only the tests.`,
    "If the merged code has a way to lint or typecheck it, name the command in a block of its own in your final message:",
    "<lint-command>npm run lint && npm run typecheck</lint-command>",
    `${LINT_RULES} Leave the block out if it has none. The owner approves adding it to the Run Recipe as its Lint section, which runs before the tests.`,
    "",
  ];
}

/** Asks a multi-repo Order's Retro Run for the lint command of each of `repos`, whose Run Recipes have a Test section but no Lint section. */
function lintCommandsRequest(repos: readonly string[]): string[] {
  return [
    "## The Run Recipes' Lint sections",
    "",
    `The Run Recipe (\`${ONBOARDING_FILES.runRecipe}\`) of ${listed(repos)} on main has no Lint section, so the factory's finish check runs only the tests there.`,
    "For each of them whose merged code has a way to lint or typecheck it, name the command in a block of its own in your final message naming the repo:",
    `<lint-command repo="${repos[0]}">npm run lint && npm run typecheck</lint-command>`,
    `${LINT_RULES} Leave the block out for a repo that has none. The owner approves adding it to that repo's Run Recipe as its Lint section, which runs before the tests.`,
    "",
  ];
}

/** "Holdout Suite of a", or "Holdout Suites of a and b". */
function suitesName(repos: readonly string[]): string {
  if (repos.length === 1) return `Holdout Suite of ${repos[0]}`;
  return `Holdout Suites of ${repos.slice(0, -1).join(", ")} and ${repos.at(-1)}`;
}

/** What the closing message says of the scenarios that joined the Holdout Suite: nothing when none did. */
function joinedText({ added, repos }: { readonly added: number; readonly repos: readonly string[] }): string {
  return added > 0 ? ` ${plural(added, "Holdout Scenario")} joined the ${suitesName(repos)}.` : "";
}

/**
 * After the merge Gate merges: a Retro Run on Matt Pocock's retro skill
 * proposes lessons, which wait in the Inbox (ADR-0003). When it ends, the
 * Order's Dossier gets its final sections and is closed for good, the Order's
 * Holdout Scenarios join its Target Repo's Holdout Suite, and the Order closes.
 */
export function createRetro(deps: RetroDeps) {
  const { ports, brain } = deps;
  /** The Retro Runs, by the Order each works for. */
  const retroRuns = new Map<string, string>();

  /** The Order merged: its Retro Run starts as soon as the Order may start Runs. */
  async function start(orderId: string): Promise<void> {
    await deps.startWhenAllowed(deps.order(orderId), async () => {
      const order = deps.order(orderId);
      if (order.phase !== "Retro") return;
      const lessons = await readBrainLessons(brain);
      const promoteAfter = deps.promoteAfter();
      const prompt = retroPrompt(order, { ...(await retroAsks(order, lessons, promoteAfter)), ...(deps.factoryRepo !== undefined && { factoryRepo: deps.factoryRepo }) });
      const runId = await deps.startRun(order, { role: RETRO_ROLE, prompt, readOnly: true });
      if (runId === undefined) {
        await close(orderId, "The Retro Run couldn't start, so there is no retro.");
        return;
      }
      retroRuns.set(runId, orderId);
    });
  }

  /** What the Retro is asked besides lessons, from each Target Repo's Run Recipe: a Test section where it has none, Diff check rules for lessons due them there. */
  async function retroAsks(order: OrderView, lessons: readonly BrainLesson[], promoteAfter: number): Promise<RetroPromptOptions> {
    if (order.targetRepos.length === 1) {
      const recipe = await runRecipe(order.targetRepo);
      const settings = diffCheckSettings(recipe);
      const enforce = { lessons: lessons.filter((lesson) => shouldEnforce(lesson, order.targetRepo, promoteAfter, settings)), settings, promoteAfter };
      return { asksForTestCommand: lacksTestSection(recipe), asksForLintCommand: asksForLint(recipe), lessons, enforce };
    }
    const testCommandRepos: string[] = [];
    const lintCommandRepos: string[] = [];
    const enforceIn: NonNullable<RetroPromptOptions["enforceIn"]>[number][] = [];
    for (const targetRepo of order.targetRepos) {
      const recipe = await runRecipe(targetRepo);
      if (lacksTestSection(recipe)) testCommandRepos.push(targetRepo);
      if (asksForLint(recipe)) lintCommandRepos.push(targetRepo);
      const settings = diffCheckSettings(recipe);
      const due = lessons.filter((lesson) => shouldEnforce(lesson, targetRepo, promoteAfter, settings));
      if (due.length > 0) enforceIn.push({ targetRepo, lessons: due, settings, promoteAfter });
    }
    return { lessons, testCommandRepos, lintCommandRepos, enforceIn };
  }

  /** True if the Run is a Retro Run. */
  function owns(runId: string): boolean {
    return retroRuns.has(runId);
  }

  /** The Retro Run finished: what it said is the retro, and a test command or Diff check rules it named may become proposals. */
  async function finished(orderId: string, runId: string, summary: string): Promise<void> {
    retroRuns.delete(runId);
    const named = takeCommands(summary, TEST_COMMAND_BLOCK);
    for (const { command, repo } of named.commands) await proposeTestSection(orderId, runId, command, repo);
    const lint = takeCommands(named.retro, LINT_COMMAND_BLOCK);
    for (const { command, repo } of lint.commands) await proposeLintSection(orderId, runId, command, repo);
    const { retro, rules } = takeDiffCheckRules(lint.retro);
    for (const rule of rules) await proposeRule(orderId, runId, rule);
    await close(orderId, retro === "" ? "The Retro Run finished without a retro." : retro);
  }

  /**
   * The Retro Run proposed a Diff check rule enforcing a lesson that recurred
   * `promoteAfter` times. If the lesson is still due one on this Target Repo
   * and the rule joins the Run Recipe's Diff check section cleanly, the change
   * waits in the Inbox, shown against the recipe on the default branch.
   */
  async function proposeRule(orderId: string, runId: string, rule: ProposedRule): Promise<void> {
    const order = deps.order(orderId);
    const run = order.runs.find((candidate) => candidate.id === runId);
    if (run === undefined) return;
    const targetRepo = repoNamed(order, rule.repo);
    const checked = targetRepo === undefined ? { ok: false as const, why: `${rule.repo} isn't one of the Order's Target Repos` } : await checkRule(order, rule, targetRepo);
    if (!checked.ok) {
      await deps.post(order, { author: "Factory", text: `Ignored the Diff check rule the Retro Run proposed for the lesson ${rule.lesson || "it didn't name"}: ${checked.why}.` });
      return;
    }
    const { lesson, recipe, changed } = checked;
    await deps.brainChanges.queueFromFactory(
      order,
      run,
      {
        kind: "lesson",
        scope: "repo",
        path: ONBOARDING_FILES.runRecipe,
        title: lesson.title,
        text: changed.line,
        enforces: rule.lesson,
        ...(order.targetRepos.length > 1 && { repo: targetRepo! }),
      },
      { path: ONBOARDING_FILES.runRecipe, lines: lineDiff(recipe, changed.recipe) },
    );
  }

  /** The rule as a Run Recipe change, or why it can't be one: its lesson must be in the Brain, due a rule, and not enforced on the repo yet. */
  async function checkRule(
    order: OrderView,
    rule: ProposedRule,
    targetRepo: string,
  ): Promise<{ ok: true; lesson: BrainLesson; recipe: string; changed: { recipe: string; line: string } } | { ok: false; why: string }> {
    const path = isLessonId(rule.lesson) ? lessonPagePath(rule.lesson) : undefined;
    const page = path === undefined ? undefined : await brain.read(path);
    if (path === undefined || page === undefined) return { ok: false, why: "the Brain has no such lesson" };
    const lesson = readLessonPage(path, page);
    const promoteAfter = deps.promoteAfter();
    if (lesson.recurrences < promoteAfter) return { ok: false, why: `it recurred ${plural(lesson.recurrences, "time")}, fewer than the ${promoteAfter} that make a rule` };
    if (lesson.issue !== undefined) return { ok: false, why: `it has an issue in the factory's own repo: ${lesson.issue}` };
    const recipe = await runRecipe(targetRepo);
    if (!shouldEnforce(lesson, targetRepo, promoteAfter, diffCheckSettings(recipe))) return { ok: false, why: `the Run Recipe of ${targetRepo} already enforces it` };
    if (recipe === undefined) return { ok: false, why: `${targetRepo} has no Run Recipe to add it to` };
    const changed = withDiffCheckRule(recipe, rule.line);
    return changed.ok ? { ok: true, lesson, recipe, changed } : { ok: false, why: changed.error };
  }

  /** The Target Repo a Retro block names, as the Order spells it (none named: the Order's first), or undefined if it isn't one of the Order's. */
  function repoNamed(order: OrderView, repo: string | undefined): string | undefined {
    if (repo === undefined) return order.targetRepo;
    return order.targetRepos.find((candidate) => sameRepo(candidate, repo));
  }

  /** The Target Repo's Run Recipe on its default branch, or undefined if it has none or it can't be read. */
  async function runRecipe(targetRepo: string): Promise<string | undefined> {
    try {
      return await ports.repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe);
    } catch (error) {
      console.error(`Foreman could not read the Run Recipe of ${targetRepo}`, error);
      return undefined;
    }
  }

  /**
   * The Retro Run named the test command the Order's work left the repo with.
   * If the Run Recipe on the default branch still has no Test section, adding
   * one waits in the Inbox like any repo lesson.
   */
  async function proposeTestSection(orderId: string, runId: string, command: string, named?: string): Promise<void> {
    const order = deps.order(orderId);
    const run = order.runs.find((candidate) => candidate.id === runId);
    const targetRepo = repoNamed(order, named);
    if (targetRepo === undefined) {
      await deps.post(order, { author: "Factory", text: `Ignored the test command the Retro Run named for ${named}: it isn't one of the Order's Target Repos.` });
      return;
    }
    if (run === undefined || !lacksTestSection(await runRecipe(targetRepo))) return;
    if (/```|~~~/.test(command) || command.length > 1000) {
      await deps.post(order, { author: "Factory", text: "Ignored the test command the Retro Run named: it isn't a plain command." });
      return;
    }
    await deps.brainChanges.propose(order, run, {
      kind: "lesson",
      scope: "repo",
      path: ONBOARDING_FILES.runRecipe,
      title: TEST_SECTION_LESSON,
      text: testSection(command),
      // A multi-repo Order's goes to the repo the Retro named, whose Run Recipe has no Test section.
      ...(order.targetRepos.length > 1 && { repo: targetRepo }),
    });
  }

  /**
   * The Retro Run named the lint command the merged code has. If the Run
   * Recipe on the default branch still has no Lint heading, adding a Lint
   * section waits in the Inbox like any repo lesson, apart from any Test one.
   */
  async function proposeLintSection(orderId: string, runId: string, command: string, named?: string): Promise<void> {
    const order = deps.order(orderId);
    const run = order.runs.find((candidate) => candidate.id === runId);
    const targetRepo = repoNamed(order, named);
    if (targetRepo === undefined) {
      await deps.post(order, { author: "Factory", text: `Ignored the lint command the Retro Run named for ${named}: it isn't one of the Order's Target Repos.` });
      return;
    }
    const recipe = await runRecipe(targetRepo);
    if (run === undefined || recipe === undefined || hasSection(recipe, "Lint")) return;
    if (/```|~~~/.test(command) || command.length > 1000) {
      await deps.post(order, { author: "Factory", text: "Ignored the lint command the Retro Run named: it isn't a plain command." });
      return;
    }
    await deps.brainChanges.propose(order, run, {
      kind: "lesson",
      scope: "repo",
      path: ONBOARDING_FILES.runRecipe,
      title: LINT_SECTION_LESSON,
      text: lintSection(command),
      ...(order.targetRepos.length > 1 && { repo: targetRepo }),
    });
  }

  /** The Retro Run failed or stalled. A retro isn't worth holding the Order open for: it closes without one. */
  async function failed(orderId: string, runId: string, reason: string): Promise<void> {
    retroRuns.delete(runId);
    await close(orderId, `The Retro Run failed: ${reason}`);
  }

  /** The Retro Run hit the plan's usage limit: it starts again from scratch once Runs may start. */
  async function restart(orderId: string, runId: string): Promise<void> {
    retroRuns.delete(runId);
    await start(orderId);
  }

  /** The Order's own Holdout Scenarios and the suite scenarios its Verifying rounds checked, read from the Brain. */
  async function scenariosOf(order: OrderView): Promise<{ own: readonly HoldoutScenario[]; all: readonly HoldoutScenario[] }> {
    try {
      const own = order.holdout ? readHoldoutPage((await ports.brainStore.read(order.holdout.path)) ?? "") : [];
      const { scenarios: suite } = await readOrderSuite((path) => ports.brainStore.read(path), order.targetRepos);
      return { own, all: [...own, ...suite] };
    } catch (error) {
      console.error(`Foreman could not read the Holdout Scenarios of Order ${order.id}`, error);
      return { own: [], all: [] };
    }
  }

  /** Ends the Order: the Dossier's final sections, then the Holdout Suite, then the Dossier closes and so does the Order. */
  async function close(orderId: string, retro: string): Promise<void> {
    const order = deps.order(orderId);
    if (order.phase !== "Retro") return;
    const { own, all } = await scenariosOf(order);
    await finishDossier(order, retro, all);
    await retireOutdated(order);
    const joined = await growSuite(order, own);
    const pullRequest = order.mergeGate?.pullRequest;
    // A multi-repo Order's Dossier lists each repo's PR under this line.
    await deps.brainChanges.closeDossierOf(
      deps.order(orderId),
      hasRepoGates(order)
        ? "Merged into main; closed"
        : !pullRequest
          ? "Closed"
          : `Merged into main from ${pullRequestName(pullRequest, "parenthesized")}; closed`,
    );
    const closed = deps.save({ ...deps.order(orderId), phase: "Closed", closedAt: deps.now() });
    await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: closed });
    await deps.orderClosed(orderId);
    const suite = joinedText(joined);
    await deps.post(deps.order(orderId), { author: "Factory", text: `Order closed. Its Dossier is final and frozen.${suite}` });
  }

  /** Appends the Dossier's final sections in one commit: Tickets, decisions, Run outcomes, Verifying evidence, Cost, where the time went and the retro. */
  async function finishDossier(order: OrderView, retro: string, scenarios: readonly HoldoutScenario[]): Promise<void> {
    if (order.dossier === undefined) return;
    try {
      const page = await brain.read(order.dossier);
      if (page === undefined) return;
      const sections = [
        "## Tickets",
        "",
        ...ticketLines(order),
        "",
        "## Decisions",
        "",
        ...(await decisionLines(order)),
        "",
        "## Run outcomes",
        "",
        ...order.runs.map((run) => runLine(order, run)),
        "",
        "## Verifying rounds",
        "",
        ...verifyingLines(order, scenarios),
        "## Cost",
        "",
        ...costLines(order),
        "",
        "## Where the time went",
        "",
        ...(await timeLines(order)),
        "",
        "## Retro",
        "",
        // An agent's words can't quote a Holdout Scenario into a page agents can search.
        withholdScenarioText(retro.trim(), scenarios),
        "",
      ];
      await brain.commit({
        message: `Finish the Dossier for "${order.request}": Tickets, decisions, Run outcomes, evidence, Cost and retro`,
        pages: [{ path: order.dossier, content: `${page.trimEnd()}\n\n${sections.join("\n")}` }],
      });
    } catch (error) {
      await deps.post(order, { author: "Factory", text: `Couldn't finish the Order's Dossier: ${errorText(error)}` });
    }
  }

  /** The Order's time report, from the event log (time-report.ts); a log that can't be read says so rather than failing the Dossier. */
  async function timeLines(order: OrderView): Promise<string[]> {
    try {
      return timeReportLines(orderTimeReport(order, await ports.eventLog.read(), deps.now()));
    } catch (error) {
      return [`Couldn't read the event log: ${errorText(error)}`];
    }
  }

  /** The decisions recorded for the Order: decision pages that link to its Dossier, and proposals still waiting. */
  async function decisionLines(order: OrderView): Promise<string[]> {
    const lines: string[] = [];
    const dossierFile = order.dossier!;
    for (const path of await brain.list(BRAIN_PATHS.decisions)) {
      if (path === `${BRAIN_PATHS.decisions}/index.md`) continue;
      const page = (await brain.read(path)) ?? "";
      if (!page.includes(`](../${dossierFile})`)) continue;
      const title = /^# (.+)$/m.exec(page)?.[1] ?? path;
      lines.push(`- [${title}](../${path})`);
    }
    for (const item of deps.inbox()) {
      if (item.kind !== "BrainChange" || item.orderId !== order.id) continue;
      lines.push(`- Waiting for the owner: ${item.title}`);
    }
    return lines.length > 0 ? lines : ["None besides the spec Gate and the merge Gate."];
  }

  /** Each Verifying round's verdicts with their evidence. Any quote of a scenario is withheld, as this page is searchable. */
  function verifyingLines(order: OrderView, scenarios: readonly HoldoutScenario[]): string[] {
    const rounds = order.holdout?.rounds ?? [];
    if (rounds.length === 0) return ["None.", ""];
    return rounds.flatMap((round) => {
      if (!round.results) return [`### Round ${round.number}: no verdict`, ""];
      return [
        `### Round ${round.number}: ${verifyingRoundSummary(round)!.text}`,
        "",
        ...round.results.map((result) => {
          const fix = result.fixTicketId === undefined ? "" : ` Fix Ticket ${ticketName(order, result.fixTicketId)}.`;
          return `- ${result.scenarioId}: ${scenarioVerdict(result)}. ${withholdScenarioText(result.evidence, scenarios)}${fix}`;
        }),
        "",
      ];
    });
  }

  /**
   * The Holdout Suite scenarios the last Verifying round found outdated are
   * retired from their pages, in one commit: the owner merged with them named
   * at the merge Gate.
   */
  async function retireOutdated(order: OrderView): Promise<void> {
    const last = order.holdout?.rounds.findLast((round) => round.results);
    const outdated = new Set((last?.results ?? []).filter((result) => result.outdated === true).map((result) => result.scenarioId));
    if (outdated.size === 0) return;
    try {
      // Numbered as in that round, whatever joined the suite since.
      const { scenarios } = await readOrderSuite((path) => brain.read(path), order.targetRepos, last!.suite ?? {});
      const texts = new Set(scenarios.filter((scenario) => outdated.has(scenario.id)).map((scenario) => scenario.text));
      const pages = [];
      let retired = 0;
      for (const path of [...order.targetRepos.map(holdoutSuitePath), CROSS_REPO_SUITE_PATH]) {
        const page = await brain.read(path);
        if (page === undefined) continue;
        const changed = withScenariosRetired(page, order, texts);
        if (changed.retired === 0) continue;
        pages.push({ path, content: changed.content });
        retired += changed.retired;
      }
      if (retired === 0) return;
      await brain.commit({ message: `Retire ${plural(retired, "outdated Holdout Scenario")} at the close of "${order.request}"`, pages });
      await deps.post(order, { author: "Factory", text: `Retired ${plural(retired, "outdated Holdout Scenario")} from the Holdout Suite: no later Order is checked against ${retired === 1 ? "it" : "them"}.` });
    } catch (error) {
      await deps.post(order, { author: "Factory", text: `Couldn't retire the outdated Holdout Scenarios: ${errorText(error)}` });
    }
  }

  /**
   * The Order's scenarios that passed its last Verifying round join the
   * Holdout Suite, in one commit: a scenario needing one repo that repo's
   * suite page, one needing several the cross-repo suite, kept there once for
   * every repo it names (#212). Returns how many joined and the repos whose
   * suites they joined.
   */
  async function growSuite(order: OrderView, own: readonly HoldoutScenario[]): Promise<{ readonly added: number; readonly repos: readonly string[] }> {
    const none = { added: 0, repos: [] };
    const last = [...(order.holdout?.rounds ?? [])].reverse().find((round) => round.results)?.results ?? [];
    const passing = own.filter((scenario) => last.some((result) => result.scenarioId === scenario.id && result.passed));
    if (passing.length === 0) return none;
    // A scenario saved without repos needs only the Order's repo (it was saved before Orders had several).
    const reposOf = (scenario: HoldoutScenario) => scenario.repos ?? [order.targetRepo];
    try {
      const pages = [];
      let added = 0;
      const repos = new Set<string>();
      for (const repo of order.targetRepos) {
        const joining = passing.filter((scenario) => reposOf(scenario).length === 1 && reposOf(scenario)[0] === repo);
        if (joining.length === 0) continue;
        const grown = withScenariosInSuite(await brain.read(holdoutSuitePath(repo)), repo, order, joining);
        if (grown.added === 0) continue;
        pages.push(grown.page);
        added += grown.added;
        repos.add(repo);
      }
      const crossRepo = passing.filter((scenario) => reposOf(scenario).length > 1);
      if (crossRepo.length > 0) {
        const grown = withScenariosInCrossSuite(await brain.read(CROSS_REPO_SUITE_PATH), order, crossRepo);
        if (grown.added > 0) {
          pages.push(grown.page);
          added += grown.added;
          for (const scenario of crossRepo) for (const repo of reposOf(scenario)) repos.add(repo);
        }
      }
      if (added === 0) return none;
      const joinedRepos = order.targetRepos.filter((repo) => repos.has(repo));
      await brain.commit({ message: `Add ${plural(added, "Holdout Scenario")} from "${order.request}" to the ${suitesName(joinedRepos)}`, pages });
      return { added, repos: joinedRepos };
    } catch (error) {
      await deps.post(order, { author: "Factory", text: `Couldn't add the Order's Holdout Scenarios to the Holdout Suite: ${errorText(error)}` });
      return none;
    }
  }

  /**
   * The owner approved a repo lesson: it is written into the Target Repo's
   * agent instructions (or the file it names) on a branch of its own, and
   * proposed as a pull request for the owner to merge. Throws if it can't be.
   */
  async function proposeRepoLesson(item: BrainChangeItem, approval: { readonly at: string; readonly from: Surface }): Promise<RepoPullRequest> {
    const { proposal } = item;
    if (proposal.kind !== "lesson") throw new Error("Only a lesson goes to a Target Repo.");
    const order = deps.order(item.orderId);
    if (proposal.enforces !== undefined) return deliverRule(order, { ...proposal, enforces: proposal.enforces }, item, approval);
    const targetRepo = lessonRepo(proposal, order);
    const path = proposal.path ?? (await instructionsFile(targetRepo));
    const existing = (await ports.repoHost.readFile(targetRepo, path)) ?? "";
    let content: string;
    if (isTestSectionLesson(proposal, path)) {
      if (!lacksTestSection(existing)) throw new Error("the Run Recipe on the default branch already has a Test section; reject this proposal");
      content = withTestSection(existing, proposal.text.trim());
    } else if (isLintSectionLesson(proposal, path)) {
      if (hasSection(existing, "Lint")) throw new Error("the Run Recipe on the default branch already has a Lint section; reject this proposal");
      content = withLintSection(existing, proposal.text.trim());
    } else {
      const section = `## Lesson: ${proposal.title}\n\n${proposal.text.trim()}\n`;
      content = existing.trim() === "" ? section : `${existing.trimEnd()}\n\n${section}`;
    }
    const branch = lessonBranch(order.id, item.id);
    await ports.repo.commitFiles(targetRepo, { branch, message: `Add a lesson: ${proposal.title}`, files: { [path]: content } });
    const pullRequest = await ports.repoHost.proposeBranch({
      targetRepo,
      branch,
      title: `Lesson: ${proposal.title}`,
      body: [
        proposal.text.trim(),
        "",
        `From the retro of the Order "${order.request}", approved ${approval.at}. Adds it to \`${path}\`.`,
        "",
        "Opened by the Software Factory. Only the owner merges it.",
      ].join("\n"),
      deliverAs: lessonDeliveredBranch(item.id),
    });
    await deps.post(deps.order(order.id), {
      author: "Factory",
      text: isDelivered(pullRequest)
        ? deliveredText(`the lesson "${proposal.title}"`, pullRequest.delivered)
        : `Opened PR #${pullRequest.number} on ${targetRepo} with the lesson "${proposal.title}".`,
      from: approval.from,
    });
    return pullRequest;
  }

  /**
   * The owner approved a Diff check rule: it joins the Run Recipe on the
   * default branch as it is now, on a branch of its own proposed as a pull
   * request (or a Delivered branch), and its lesson is marked enforced on the
   * Target Repo. Throws if the rule no longer fits the recipe or can't be proposed.
   */
  async function deliverRule(
    order: OrderView,
    proposal: Extract<BrainChangeItem["proposal"], { kind: "lesson" }> & { readonly enforces: string },
    item: BrainChangeItem,
    approval: { readonly at: string; readonly from: Surface },
  ): Promise<RepoPullRequest> {
    const path = ONBOARDING_FILES.runRecipe;
    const targetRepo = lessonRepo(proposal, order);
    const recipe = await ports.repoHost.readFile(targetRepo, path);
    if (recipe === undefined) throw new Error(`${targetRepo} has no Run Recipe on its default branch any more`);
    const changed = withDiffCheckRule(recipe, proposal.text);
    if (!changed.ok) throw new Error(`the rule no longer fits the Run Recipe on the default branch (${changed.error}); reject this proposal`);
    const branch = lessonBranch(order.id, item.id);
    await ports.repo.commitFiles(targetRepo, { branch, message: `Add a Diff check rule: ${proposal.title}`, files: { [path]: changed.recipe } });
    const pullRequest = await ports.repoHost.proposeBranch({
      targetRepo,
      branch,
      title: `Diff check rule: ${proposal.title}`,
      body: [
        `Adds \`${changed.line.slice(2)}\` to the Diff check section of \`${path}\`.`,
        "",
        `It enforces the lesson "${proposal.title}" (${lessonPagePath(proposal.enforces)} in the factory's Brain), whose mistake kept recurring despite the lesson. From the retro of the Order "${order.request}", approved ${approval.at}.`,
        "",
        "Opened by the Software Factory. Only the owner merges it.",
      ].join("\n"),
      deliverAs: lessonDeliveredBranch(item.id),
    });
    const what = `the Diff check rule for the lesson "${proposal.title}"`;
    await deps.post(deps.order(order.id), {
      author: "Factory",
      text: isDelivered(pullRequest) ? deliveredText(what, pullRequest.delivered) : `Opened PR #${pullRequest.number} on ${targetRepo} with ${what}.`,
      from: approval.from,
    });
    try {
      await deps.brainChanges.markEnforced(proposal.enforces, targetRepo, ruleName(changed.line));
    } catch (error) {
      await deps.post(deps.order(order.id), { author: "Factory", text: `Couldn't mark the lesson "${proposal.title}" enforced in the Brain: ${errorText(error)}` });
    }
    return pullRequest;
  }

  /** The repo's agent instructions: CLAUDE.md or AGENTS.md, whichever it has, else a new CLAUDE.md. */
  async function instructionsFile(targetRepo: string): Promise<string> {
    for (const path of AGENT_INSTRUCTIONS) {
      if (await ports.repoHost.hasFiles(targetRepo, [path])) return path;
    }
    return AGENT_INSTRUCTIONS[0];
  }

  /** After a restart, for an Order in Retro: its Retro Run starts unless one is still at work. */
  async function recover(orderId: string): Promise<void> {
    const order = deps.order(orderId);
    if (order.phase !== "Retro") return;
    const active = order.runs.some(
      (run) => retroRuns.get(run.id) === orderId && (run.status === "Running" || run.status === "WaitingOnOwner"),
    );
    if (active) return;
    for (const [runId, owner] of [...retroRuns]) if (owner === orderId) retroRuns.delete(runId);
    await start(orderId);
  }

  return {
    start,
    owns,
    finished,
    failed,
    restart,
    recover,
    proposeRepoLesson,
    /** What to keep across a restart: which Runs are Retro Runs, and whose. */
    snapshot(): RetroState {
      return { runs: [...retroRuns] };
    },
    restore(state: RetroState): void {
      for (const [runId, orderId] of state.runs) retroRuns.set(runId, orderId);
    },
  };
}

export type Retro = ReturnType<typeof createRetro>;

/** The Retro's part of the factory's checkpoint. */
export interface RetroState {
  /** Each Retro Run and the Order it works for. */
  readonly runs: readonly (readonly [string, string])[];
}
