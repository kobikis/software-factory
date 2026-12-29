import { BRAIN_PATHS } from "./brain.ts";
import { dossierPath } from "./dossier.ts";
import type { HoldoutView, OrderView } from "./orders.ts";
import type { BrainPage, CompanionApp } from "./ports/index.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import type { BootSteps } from "./run-recipe.ts";
import type { DocsSection } from "./run-recipe-docs.ts";
import { readOnlyRepoPath } from "./read-only-repos.ts";
import { takeTaggedBlock } from "./tagged-block.ts";
import { isTicketRole, TICKET_ROLES, type TicketRole } from "./tickets.ts";

/**
 * Holdout Scenarios (ADR-0006): plain-language acceptance scenarios the
 * grilling PM writes, kept in the Brain under their Order and never in the
 * Target Repo, the tracker or any Implementer's or Reviewer's prompt. Only the
 * Verifier reads them.
 */
export const HOLDOUT_FOLDER = `${BRAIN_PATHS.holdout}/orders`;

export const MIN_SCENARIOS = 3;
export const MAX_SCENARIOS = 10;

/** One Holdout Scenario, numbered in the order the PM wrote it. */
export interface HoldoutScenario {
  /** "H1", "H2", … */
  readonly id: string;
  readonly text: string;
  /**
   * The repos it needs running together (#212), in the Order's order. None
   * for a scenario of a one-repo Order, or one saved before Orders had
   * several repos: it needs only the repo its Order or suite is about.
   */
  readonly repos?: readonly string[];
}

/** A Holdout Scenario as the grilling PM wrote it, before it is numbered. */
export interface WrittenScenario {
  readonly text: string;
  /** The repos it needs running: only for a multi-repo Order, where it is never empty. */
  readonly repos?: readonly string[];
}

/** Where an Order's Holdout Scenarios live in the Brain: beside its Dossier's name, in the Verifier-only folder. */
export function holdoutPath(order: OrderView): string {
  return `${HOLDOUT_FOLDER}/${dossierPath(order).split("/").at(-1)}`;
}

const TAG = "holdout-scenarios";

/** What the grilling PM is asked for on top of grilling. */
export const HOLDOUT_REQUEST = [
  `When grilling is done, write ${MIN_SCENARIOS} to ${MAX_SCENARIOS} plain-language Holdout Scenarios: concrete things a person could try against the finished work to judge whether it does what the owner asked.`,
  "Implementers never see them, so don't mention them in your questions or anywhere else.",
  `End your final message with them as a JSON array of strings in one block: <${TAG}>["…", "…", "…"]</${TAG}>`,
].join("\n");

/**
 * What the grilling PM of the Order is asked for on top of grilling. A
 * multi-repo Order's PM also names the repos each scenario needs running.
 */
export function holdoutRequest(order: Pick<OrderView, "targetRepos">): string {
  if (order.targetRepos.length < 2) return HOLDOUT_REQUEST;
  return [
    HOLDOUT_REQUEST,
    `This Order changes several repos (${order.targetRepos.join(", ")}). Name the repos a scenario needs running by writing it as an object, like {"text": "…", "repos": ["${order.targetRepos[0]}"]}; a plain string needs all of them.`,
  ].join("\n");
}

/**
 * Takes the Holdout Scenarios out of the grilling PM's last words. The rest is
 * what the owner sees. Whatever was in the block never reaches `rest`, even
 * when it isn't usable or one of its tags is missing (`takeTaggedBlock`). Of a
 * multi-repo Order (`targetRepos`), each scenario names the repos it needs
 * running, all of them unless the PM named some.
 */
export function takeHoldoutScenarios(
  text: string,
  targetRepos: readonly string[] = [],
): {
  readonly rest: string;
  readonly scenarios?: readonly WrittenScenario[];
  readonly problem?: string;
} {
  const { rest, block } = takeTaggedBlock(text, TAG);
  if (block === undefined) return { rest };
  // A block that lost its beginning could have started anywhere, so everything before its end is gone.
  if (block.missing === "beginning") return { rest, problem: "their block had no beginning." };
  const multiRepo = targetRepos.length > 1;
  const notArray = { rest, problem: multiRepo ? 'they weren\'t a JSON array of strings or {"text", "repos"} objects.' : "they weren't a JSON array of strings." };
  let parsed: unknown;
  try {
    parsed = JSON.parse(block.body);
  } catch {
    return notArray;
  }
  if (!Array.isArray(parsed)) return notArray;
  const scenarios: WrittenScenario[] = [];
  for (const [index, item] of parsed.entries()) {
    const written = writtenScenario(item);
    if (written === undefined) return notArray;
    const outside = written.repos?.find((repo) => !targetRepos.includes(repo));
    if (outside !== undefined) {
      return { rest, problem: `scenario ${index + 1} names ${outside}, which isn't one of the Order's Target Repos.` };
    }
    // Every repo of the Order unless the PM named some; in the Order's order. A one-repo Order's scenarios name none.
    const repos = targetRepos.filter((repo) => written.repos === undefined || written.repos.includes(repo));
    scenarios.push({ text: written.text, ...(multiRepo && { repos }) });
  }
  if (scenarios.length < MIN_SCENARIOS || scenarios.length > MAX_SCENARIOS) {
    return { rest, problem: `there were ${scenarios.length}, and an Order needs ${MIN_SCENARIOS} to ${MAX_SCENARIOS}.` };
  }
  return { rest, scenarios };
}

/** One entry of the PM's block: a string, or {"text", "repos"} with at least one repo. Undefined if it is neither. */
function writtenScenario(item: unknown): { readonly text: string; readonly repos?: readonly string[] } | undefined {
  if (typeof item === "string") return item.trim() === "" ? undefined : { text: item.trim() };
  if (typeof item !== "object" || item === null) return undefined;
  const { text, repos } = item as Record<string, unknown>;
  if (typeof text !== "string" || text.trim() === "") return undefined;
  if (repos === undefined) return { text: text.trim() };
  if (!Array.isArray(repos) || repos.length === 0 || !repos.every((repo) => typeof repo === "string" && repo.trim() !== "")) return undefined;
  return { text: text.trim(), repos: repos.map((repo: string) => repo.trim()) };
}

/** The line under a scenario's heading that names the repos it needs running (#212). */
const REPOS_LINE = /^Repos: (.+)$/;

/** A scenario section's body: its `Repos:` line, if any, then its text. */
export function scenarioBody(scenario: Pick<WrittenScenario, "text" | "repos">): string {
  return scenario.repos === undefined ? scenario.text.trim() : `Repos: ${scenario.repos.join(", ")}\n\n${scenario.text.trim()}`;
}

/** Reads the `## <id>` sections of a scenario page whose headings match `heading` (capturing the id), with any `Repos:` line taken out of their text. */
export function readScenarioSections(content: string, heading: RegExp): readonly HoldoutScenario[] {
  // split() with a capture group alternates: text before the first heading, then id, text, id, text, …
  const parts = content.split(heading);
  const scenarios: HoldoutScenario[] = [];
  for (let index = 1; index + 1 < parts.length; index += 2) {
    const body = parts[index + 1]!.trim();
    const [first, ...others] = body.split("\n");
    const named = REPOS_LINE.exec(first ?? "");
    const repos = named?.[1]!.split(",").map((repo) => repo.trim()).filter((repo) => repo !== "");
    scenarios.push({
      id: parts[index]!,
      text: named ? others.join("\n").trim() : body,
      ...(repos !== undefined && repos.length > 0 && { repos }),
    });
  }
  return scenarios;
}

/** The ids of the Order's own scenarios the owner set aside by keeping the spec they contradict: no later round checks them. */
export function setAsideScenarios(holdout: Pick<HoldoutView, "rounds"> | undefined): ReadonlySet<string> {
  const results = (holdout?.rounds ?? []).flatMap((round) => round.results ?? []);
  return new Set(results.filter((result) => result.specDecision === "kept").map((result) => result.scenarioId));
}

/** The points of the Order's spec the owner changed after a scenario contradicted them, as the Verifier quoted them. */
export function changedSpecPoints(holdout: Pick<HoldoutView, "rounds"> | undefined): readonly string[] {
  const results = (holdout?.rounds ?? []).flatMap((round) => round.results ?? []);
  return [...new Set(results.flatMap((result) => (result.specDecision === "changed" && result.contradictsSpec !== undefined ? [result.contradictsSpec] : [])))];
}

/** The Order's approved spec as an agent that judges work against it reads it, with the points the owner has changed since. */
export function specAsAgreed(order: Pick<OrderView, "spec" | "holdout">): readonly string[] {
  if (order.spec === undefined) return [];
  const changed = changedSpecPoints(order.holdout);
  return [
    "<approved-spec>",
    order.spec.body.trim(),
    "</approved-spec>",
    ...(changed.length === 0 ? [] : ["The owner has since changed these points of it, so they no longer hold:", ...changed.map((point) => `- ${point}`)]),
  ];
}

/** The Brain page that holds an Order's Holdout Scenarios, one section each. */
export function holdoutPage(order: OrderView, scenarios: readonly WrittenScenario[]): BrainPage {
  return {
    path: holdoutPath(order),
    content: [
      `# Holdout Scenarios: ${order.request}`,
      "",
      `- Order: ${order.id}`,
      order.targetRepos.length > 1 ? `- Target Repos: ${order.targetRepos.join(", ")}` : `- Target Repo: ${order.targetRepo}`,
      "",
      "Written during grilling and hidden from Implementers and Reviewers (ADR-0006). Only the Verifier reads them.",
      "",
      ...scenarios.flatMap((scenario, index) => [`## H${index + 1}`, "", scenarioBody(scenario), ""]),
    ].join("\n"),
  };
}

/** The environment variable that names the Verifier Run's evidence folder inside its sandbox. */
export const EVIDENCE_DIR_VAR = "EVIDENCE_DIR";

/** The verdict entry in which the Verifier says whether the app booted, beside one per scenario. */
export const BOOT_ENTRY = "boot";

/**
 * Where the Verifier works and what else it is told about the apps running
 * together (#212). By default: the Order's first repo, from its Integration
 * Branch, as for a one-repo Order.
 */
export interface VerifierPlace {
  /** The repo whose checkout the Verifier works in and whose app it boots itself. */
  readonly repo: string;
  /** False when the Order doesn't change that repo (only a scenario needs it): its checkout is its default branch. */
  readonly fromIntegrationBranch: boolean;
  /** The port other apps reach its app on, when another repo's Run Recipe names it as a Companion repo. */
  readonly port?: number;
  /** Repos the round needs that aren't running: no Run Recipe names them under Companions with a port. */
  readonly notRunning?: readonly string[];
  /** A multi-repo Order's Target Repos: each fix names the one whose code must change. */
  readonly fixRepos?: readonly string[];
  /** The Docs sections of the other repos the Order changes, whose docs the Verifier reads in their read-only copies (`readOnlyRepoPath`). */
  readonly otherDocs?: readonly RepoDocs[];
}

/** A repo's Docs section, for the Verifier's docs check of a repo other than its checkout's. */
export interface RepoDocs {
  readonly repo: string;
  readonly docs: DocsSection;
}

/**
 * The Verifier's prompt: the only prompt that ever carries Holdout Scenarios.
 * It works on a throwaway branch cut from the Order's Integration Branch (or,
 * in a repo the Order doesn't change, its default branch; `place`): it boots
 * the app from that repo's Run Recipe, waits for its health check, then
 * exercises each scenario with throwaway scripts, saving what it saw as
 * evidence files.
 */
export function verifierPrompt(
  order: Pick<OrderView, "request" | "targetRepo" | "integrationBranch" | "spec" | "holdout">,
  scenarios: readonly HoldoutScenario[],
  round: number,
  recipe: BootSteps,
  docs?: DocsSection,
  companions: readonly Pick<CompanionApp, "repo" | "port" | "ref">[] = [],
  place: VerifierPlace = { repo: order.targetRepo, fromIntegrationBranch: true },
): string {
  const { fixRepos } = place;
  return [
    `You are the Verifier for the Order "${order.request}" on ${place.repo}, Verifying round ${round}.`,
    place.fromIntegrationBranch
      ? `Your checkout holds the Order's finished work from its Integration Branch${order.integrationBranch ? ` (${order.integrationBranch})` : ""}.`
      : `Your checkout holds ${place.repo} from its default branch: the Order doesn't change it, but its Holdout Scenarios need its app running. The Order's work runs beside you, below.`,
    "You judge the work; you don't fix it. Don't change the app's code, and don't commit or push anything.",
    "",
    `1. Boot the app inside this sandbox as ${place.fromIntegrationBranch ? "the Target Repo's" : "its"} Run Recipe says: start Boot in the background, run Seed, then wait until the health check passes, no longer than the recipe allows.`,
    ...(place.fromIntegrationBranch ? [`   If the checkout's ${ONBOARDING_FILES.runRecipe} differs from the recipe below, the Order changed it on purpose: follow the checkout's.`] : []),
    ...(place.port === undefined ? [] : [`   The other apps reach yours on localhost:${place.port}, as their Run Recipes say: make sure it listens there.`]),
    "",
    "## Boot",
    "",
    recipe.boot,
    "",
    "## Seed",
    "",
    recipe.seed ?? "None.",
    "",
    "## Health check",
    "",
    recipe.healthCheck,
    "",
    ...companionsRunning(companions),
    ...notRunning(place.notRunning ?? []),
    "2. Exercise every Holdout Scenario below against the running app, as a person would, with throwaway Playwright or API scripts (Playwright with Chromium is installed: a CommonJS script can require(\"playwright\") from any folder). Judge what you observe, not what the code says.",
    "",
    "Holdout Scenarios:",
    ...scenarios.map((scenario) => `${scenario.id}: ${scenario.text}`),
    "",
    `3. Keep real evidence as files in the folder named by the ${EVIDENCE_DIR_VAR} environment variable, never in the checkout:`,
    `   ${BOOT_ENTRY}/ for the Boot, Seed and health-check output and the app's log;`,
    `   one folder per scenario, named by its id (${scenarios[0]?.id ?? "H1"}/, …), with the script you ran, its output, and the screenshots (.png) or HTTP responses (.json, .txt) it captured.`,
    ...docsCheck(docs, place.otherDocs ?? []),
    "",
    "End with your verdict as your final message: a JSON array in a ```json block. First an entry for booting,",
    `{"scenario": "${BOOT_ENTRY}", "passed": true, "evidence": "how you booted it and when the health check passed"},`,
    "then one entry per scenario, like",
    '{"scenario": "H1", "passed": true, "evidence": "what you did and what you saw, naming the evidence files"}.',
    `If the health check never passes, give the ${BOOT_ENTRY} entry "passed": false with a "fix", and don't check the scenarios.`,
    fixRepos === undefined || fixRepos.length < 2
      ? `For a failed entry add "fix": {"title": "…", "body": "markdown: the behaviour that is wrong and what it should do instead", "roles": ["${TICKET_ROLES[0]}"]}, with Roles from ${TICKET_ROLES.join(", ")}.`
      : `For a failed entry add "fix": {"title": "…", "body": "markdown: the behaviour that is wrong and what it should do instead", "roles": ["${TICKET_ROLES[0]}"], "repo": "${fixRepos[0]}"}, with Roles from ${TICKET_ROLES.join(", ")}, and "repo" the Target Repo whose code must change: one of ${fixRepos.join(", ")}.`,
    ...(scenarios.some((scenario) => fromSuite(scenario.id))
      ? [
          'The S scenarios come from earlier Orders. If one fails only because what it checks was removed or moved on purpose, by this Order\'s request or by an earlier change the repo records (a commit, an ADR, the docs), nothing is broken: give it "passed": false and "outdated": true instead of a "fix", with "evidence" naming what removed it. The owner decides on it. Anything else that fails is a failure with a fix, also when you can\'t tell.',
        ]
      : []),
    ...contradictions(order),
    "The fix becomes a Ticket for Implementers, who must never see the scenarios: describe the failed behaviour in your own words and never quote a scenario.",
  ].join("\n");
}

/**
 * How the Verifier tells a scenario that disagrees with what the owner agreed
 * from a real failure (#354): it is given the approved spec, and names the
 * point. Only the Order's own scenarios can, as they were written before the spec.
 */
function contradictions(order: Pick<OrderView, "spec" | "holdout">): readonly string[] {
  const spec = specAsAgreed(order);
  if (spec.length === 0) return [];
  return [
    "",
    "The owner approved the spec below. The H scenarios were written before it, so one of them can expect something the spec rules out:",
    "",
    ...spec,
    "",
    'If an H scenario fails only because the app does what a point of this spec states outright, the app may be right: give it "passed": false and "contradicts_spec": "that point, word for word from the spec", with "evidence" saying what you saw, and still add the "fix" that would satisfy the scenario instead. The owner decides which of the two holds. When the spec is silent, unclear, or the app doesn\'t do what the spec says either, it is an ordinary failure with a fix.',
    "",
  ];
}

/** What the Verifier is told of repos the round needs that the factory couldn't start (#212). */
function notRunning(repos: readonly string[]): string[] {
  if (repos.length === 0) return [];
  return [
    ...repos.map(
      (repo) =>
        `- ${repo} isn't running: no Run Recipe of the repos here names it under ## Companions with a port, so the factory couldn't start it. Judge what you can through the apps that are running, and say in your evidence what you couldn't check.`,
    ),
    "",
  ];
}

/**
 * What the Verifier is told of the apps running beside it: its Companion repos
 * (#203) and the Order's other Target Repos (#212). The factory has started
 * each one beside its sandbox and waited for its health check, so the
 * Verifier mustn't start them itself.
 */
function companionsRunning(companions: readonly Pick<CompanionApp, "repo" | "port" | "ref">[]): string[] {
  if (companions.length === 0) return [];
  return [
    "The apps below are already running beside you, each from the branch it names: the factory started each one and waited for its health check. Don't start them, and don't change them.",
    ...companions.map(
      (companion) =>
        `- ${companion.repo} is already running beside you, on localhost:${companion.port} (from ${companion.ref === undefined ? "its default branch" : `its branch ${companion.ref}`}).`,
    ),
    "",
  ];
}

/**
 * The Verifier's standing docs check, for a repo whose Run Recipe has a Docs
 * section (#196): the user docs and the Order's changelog entry must describe
 * what the Order built. A gap fails the scenario whose behaviour it leaves
 * out or gets wrong, with a fix that says what the docs must say, so it goes
 * through the same fix Tickets as any other failure. A multi-repo Order's
 * check covers each repo it changes (#212): the checkout's, and each other
 * repo's in its read-only copy of the Order's Integration Branch.
 */
function docsCheck(docs: DocsSection | undefined, others: readonly RepoDocs[]): string[] {
  const judge =
    'judge whether they describe what this Order built, as you observed it: every user-visible change explained, accurately, where a reader would look. If they leave out or get wrong a behaviour a scenario exercises, fail that scenario even though the app behaves, with "evidence" saying what the docs get wrong and a "fix" whose body says what they must say instead.';
  const own = docs === undefined ? [] : docsIn(docs, "the Order's");
  const elsewhere = others.map((other) => ({ ...other, where: docsIn(other.docs, "its") })).filter(({ where }) => where.length > 0);
  if (elsewhere.length === 0) return own.length === 0 ? [] : ["", `4. One standing check: read ${own.join(" and ")} and ${judge}`];
  return [
    "",
    `4. One standing check, for each repo the Order changes: read its docs below and ${judge} Name the repo whose docs must change as the fix's "repo".`,
    ...(own.length === 0 ? [] : [`   - In your checkout: ${own.join(" and ")}.`]),
    ...elsewhere.map(({ repo, where }) => `   - ${repo}, read-only at ${readOnlyRepoPath(repo)} (its Integration Branch): ${where.join(" and ")}.`),
  ];
}

/** Where a Docs section's user docs and changelog entry are, in words: "the user docs (docs/**) and <whose> changelog entry in CHANGELOG.md". */
function docsIn(docs: DocsSection, whose: string): string[] {
  return [
    ...(docs.docs.length === 0 ? [] : [`the user docs (${docs.docs.join(", ")})`]),
    ...(docs.changelog === undefined ? [] : [`${whose} changelog entry in ${docs.changelog.path}`]),
  ];
}

/** Reads the scenarios back from their Brain page, in order. */
export function readHoldoutPage(content: string): readonly HoldoutScenario[] {
  return readScenarioSections(content, /^## (H\d+)[ \t]*$/m);
}

/** The Verifier's verdict on one scenario, as the Foreman reads it from the Verifier Run. */
export interface ScenarioVerdict {
  readonly scenarioId: string;
  readonly passed: boolean;
  readonly evidence: string;
  /** Set for a Holdout Suite scenario that didn't pass because what it checks was removed on purpose: nothing to fix (see `ScenarioResult.outdated`). */
  readonly outdated?: true;
  /** Set for one of the Order's own scenarios that fails because the app does what this point of the approved spec says (see `ScenarioResult.contradictsSpec`). */
  readonly contradictsSpec?: string;
  /** The Verifier's description of the failed behaviour, for a fix Ticket. */
  readonly fix?: { readonly title?: string; readonly body?: string; readonly roles: readonly TicketRole[]; readonly repo?: string };
}

/** Whether the id is a Holdout Suite scenario's (S1, S2, …), from an earlier Order, rather than one of the Order's own. */
function fromSuite(scenarioId: string): boolean {
  return /^S\d+$/.test(scenarioId);
}

/** Whether the id is one of the Order's own scenarios' (H1, H2, …). */
function fromOrder(scenarioId: string): boolean {
  return /^H\d+$/.test(scenarioId);
}

/** Evidence for a scenario the Verifier skipped. */
export const NO_VERDICT = "The Verifier gave no verdict on this scenario.";

/** Evidence for every scenario of a round whose app never passed its health check. */
export const NOT_CHECKED = "Not checked: the app didn't pass its health check.";

/**
 * Reads the verdict a Verifier Run ended with: a JSON array, in a ```json
 * block or on its own, with an entry per scenario and maybe one for booting
 * (BOOT_ENTRY). Every scenario gets a verdict, in scenario order; one the
 * Verifier skipped fails. Only a Holdout Suite scenario can be outdated, and
 * only with evidence saying what removed it: the Order's own were written for
 * this work, so only they can contradict its spec, and only by naming the point. When booting failed, every scenario fails as not checked,
 * whatever the Verifier said about it.
 */
export function parseVerdict(
  text: string,
  scenarios: readonly HoldoutScenario[],
): { readonly verdicts: readonly ScenarioVerdict[]; readonly boot?: ScenarioVerdict } | { readonly error: string } {
  const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)```/g)].map((match) => match[1]!);
  let parsed: unknown;
  try {
    parsed = JSON.parse(blocks.at(-1) ?? text);
  } catch {
    return { error: "it didn't end with a JSON array of verdicts." };
  }
  if (!Array.isArray(parsed)) return { error: "it didn't end with a JSON array of verdicts." };
  const given = new Map<string, ScenarioVerdict>();
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue;
    const { scenario, passed, evidence, fix, outdated, contradicts_spec: point } = entry as Record<string, unknown>;
    if (typeof scenario !== "string" || typeof passed !== "boolean" || given.has(scenario)) continue;
    const said = typeof evidence === "string" ? evidence.trim() : "";
    given.set(scenario, {
      scenarioId: scenario,
      passed,
      evidence: said !== "" ? said : "The Verifier gave no evidence.",
      ...(!passed && outdated === true && fromSuite(scenario) && said !== "" && { outdated: true as const }),
      ...(!passed && typeof point === "string" && point.trim() !== "" && fromOrder(scenario) && { contradictsSpec: point.trim() }),
      ...(!passed && typeof fix === "object" && fix !== null && { fix: readFix(fix as Record<string, unknown>) }),
    });
  }
  const boot = given.get(BOOT_ENTRY);
  if (boot !== undefined && !boot.passed) {
    return { boot, verdicts: scenarios.map((scenario) => ({ scenarioId: scenario.id, passed: false, evidence: NOT_CHECKED })) };
  }
  return {
    verdicts: scenarios.map(
      (scenario) => given.get(scenario.id) ?? { scenarioId: scenario.id, passed: false, evidence: NO_VERDICT },
    ),
    ...(boot !== undefined && { boot }),
  };
}

function readFix({ title, body, roles, repo }: Record<string, unknown>): NonNullable<ScenarioVerdict["fix"]> {
  return {
    ...(typeof title === "string" && title.trim() !== "" && { title: title.trim() }),
    ...(typeof body === "string" && body.trim() !== "" && { body: body.trim() }),
    ...(typeof repo === "string" && repo.trim() !== "" && { repo: repo.trim() }),
    roles: Array.isArray(roles) ? [...new Set(roles.filter(isTicketRole))] : [],
  };
}

/**
 * How many consecutive words of a scenario make a quote. Any run this long
 * that also appears in a scenario is withheld from what Implementers read.
 */
const QUOTE_WORDS = 5;

function wordsOf(text: string): { word: string; start: number; end: number }[] {
  return [...text.matchAll(/[\p{L}\p{N}']+/gu)].map((match) => ({
    word: match[0].toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

/**
 * The text with every quote of a Holdout Scenario replaced by "[withheld]":
 * any run of QUOTE_WORDS words (or a whole shorter scenario) that the
 * scenario also has, ignoring case and punctuation.
 */
export function withholdScenarioText(text: string, scenarios: readonly HoldoutScenario[]): string {
  const words = wordsOf(text);
  const hidden = words.map(() => false);
  for (const scenario of scenarios) {
    const own = wordsOf(scenario.text).map(({ word }) => word);
    const size = Math.min(QUOTE_WORDS, own.length);
    if (size === 0) continue;
    const quotes = new Set<string>();
    for (let index = 0; index + size <= own.length; index++) quotes.add(own.slice(index, index + size).join(" "));
    for (let index = 0; index + size <= words.length; index++) {
      const run = words.slice(index, index + size).map(({ word }) => word).join(" ");
      if (quotes.has(run)) hidden.fill(true, index, index + size);
    }
  }
  let result = "";
  let cursor = 0;
  for (let index = 0; index < words.length; index++) {
    if (!hidden[index]) continue;
    let last = index;
    while (last + 1 < words.length && hidden[last + 1]) last++;
    result += `${text.slice(cursor, words[index]!.start)}[withheld]`;
    cursor = words[last]!.end;
    index = last;
  }
  return result + text.slice(cursor);
}

/** The label on every fix Ticket, so the tracker shows which Tickets Verifying filed. */
export const HOLDOUT_FIX = "holdout-fix";

/** A fix Ticket not yet filed: what it says, and the repo it goes to. */
export interface FixTicket {
  readonly title: string;
  readonly body: string;
  readonly roles: readonly string[];
  readonly targetRepo: string;
}

/**
 * A fix Ticket for a failed scenario: the Verifier's description of the failed
 * behaviour, with any quote of a scenario withheld, so the scenarios stay hidden.
 */
export function fixTicket(
  verdict: ScenarioVerdict,
  round: number,
  scenarios: readonly HoldoutScenario[],
): { readonly title: string; readonly body: string; readonly roles: readonly TicketRole[] } {
  const title = withholdScenarioText(verdict.fix?.title ?? `Fix behaviour that failed Verifying round ${round}`, scenarios);
  const description = verdict.fix?.body ?? verdict.evidence;
  return {
    title,
    body: [
      withholdScenarioText(description, scenarios),
      "",
      "---",
      `Filed by the Verifier in Verifying round ${round}. The check that found this is hidden on purpose: fix the behaviour described above.`,
    ].join("\n"),
    roles: verdict.fix?.roles.length ? verdict.fix.roles : [TICKET_ROLES[0]],
  };
}
