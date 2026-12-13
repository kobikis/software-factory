import { BRAIN_PATHS } from "./brain.ts";
import { dossierPath } from "./dossier.ts";
import type { OrderView } from "./orders.ts";
import type { BrainPage, CompanionApp } from "./ports/index.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import type { BootSteps } from "./run-recipe.ts";
import type { DocsSection } from "./run-recipe-docs.ts";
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
}

/** Where an Order's Holdout Scenarios live in the Brain: beside its Dossier's name, in the Verifier-only folder. */
export function holdoutPath(order: OrderView): string {
  return `${HOLDOUT_FOLDER}/${dossierPath(order).split("/").at(-1)}`;
}

const OPEN_TAG = "<holdout-scenarios>";
const CLOSE_TAG = "</holdout-scenarios>";

/** What the grilling PM is asked for on top of grilling. */
export const HOLDOUT_REQUEST = [
  `When grilling is done, write ${MIN_SCENARIOS} to ${MAX_SCENARIOS} plain-language Holdout Scenarios: concrete things a person could try against the finished work to judge whether it does what the owner asked.`,
  "Implementers never see them, so don't mention them in your questions or anywhere else.",
  `End your final message with them as a JSON array of strings in one block: ${OPEN_TAG}["…", "…", "…"]${CLOSE_TAG}`,
].join("\n");

/**
 * Takes the Holdout Scenarios out of the grilling PM's last words. The rest is
 * what the owner sees. Whatever was in the block never reaches `rest`, even
 * when it isn't usable.
 */
export function takeHoldoutScenarios(text: string): {
  readonly rest: string;
  readonly scenarios?: readonly string[];
  readonly problem?: string;
} {
  const start = text.indexOf(OPEN_TAG);
  if (start === -1) return { rest: text };
  const end = text.indexOf(CLOSE_TAG, start);
  const body = text.slice(start + OPEN_TAG.length, end === -1 ? undefined : end);
  const after = end === -1 ? "" : text.slice(end + CLOSE_TAG.length);
  // Only the first block counts; any later one is dropped too.
  const rest = takeHoldoutScenarios(`${text.slice(0, start)}${after}`).rest.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.trim());
  } catch {
    return { rest, problem: "they weren't a JSON array of strings." };
  }
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string" && item.trim() !== "")) {
    return { rest, problem: "they weren't a JSON array of strings." };
  }
  const scenarios = parsed.map((item: string) => item.trim());
  if (scenarios.length < MIN_SCENARIOS || scenarios.length > MAX_SCENARIOS) {
    return { rest, problem: `there were ${scenarios.length}, and an Order needs ${MIN_SCENARIOS} to ${MAX_SCENARIOS}.` };
  }
  return { rest, scenarios };
}

/** The Brain page that holds an Order's Holdout Scenarios, one section each. */
export function holdoutPage(order: OrderView, scenarios: readonly string[]): BrainPage {
  return {
    path: holdoutPath(order),
    content: [
      `# Holdout Scenarios: ${order.request}`,
      "",
      `- Order: ${order.id}`,
      `- Target Repo: ${order.targetRepo}`,
      "",
      "Written during grilling and hidden from Implementers and Reviewers (ADR-0006). Only the Verifier reads them.",
      "",
      ...scenarios.flatMap((text, index) => [`## H${index + 1}`, "", text, ""]),
    ].join("\n"),
  };
}

/** The environment variable that names the Verifier Run's evidence folder inside its sandbox. */
export const EVIDENCE_DIR_VAR = "EVIDENCE_DIR";

/** The verdict entry in which the Verifier says whether the app booted, beside one per scenario. */
export const BOOT_ENTRY = "boot";

/**
 * The Verifier's prompt: the only prompt that ever carries Holdout Scenarios.
 * It works on a throwaway branch cut from the Order's Integration Branch: it
 * boots the app from the Target Repo's Run Recipe, waits for its health check,
 * then exercises each scenario with throwaway scripts, saving what it saw as
 * evidence files.
 */
export function verifierPrompt(
  order: Pick<OrderView, "request" | "targetRepo" | "integrationBranch">,
  scenarios: readonly HoldoutScenario[],
  round: number,
  recipe: BootSteps,
  docs?: DocsSection,
  companions: readonly Pick<CompanionApp, "repo" | "port" | "ref">[] = [],
): string {
  return [
    `You are the Verifier for the Order "${order.request}" on ${order.targetRepo}, Verifying round ${round}.`,
    `Your checkout holds the Order's finished work from its Integration Branch${order.integrationBranch ? ` (${order.integrationBranch})` : ""}.`,
    "You judge the work; you don't fix it. Don't change the app's code, and don't commit or push anything.",
    "",
    "1. Boot the app inside this sandbox as the Target Repo's Run Recipe says: start Boot in the background, run Seed, then wait until the health check passes, no longer than the recipe allows.",
    `   If the checkout's ${ONBOARDING_FILES.runRecipe} differs from the recipe below, the Order changed it on purpose: follow the checkout's.`,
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
    "2. Exercise every Holdout Scenario below against the running app, as a person would, with throwaway Playwright or API scripts (Playwright with Chromium is installed: a CommonJS script can require(\"playwright\") from any folder). Judge what you observe, not what the code says.",
    "",
    "Holdout Scenarios:",
    ...scenarios.map((scenario) => `${scenario.id}: ${scenario.text}`),
    "",
    `3. Keep real evidence as files in the folder named by the ${EVIDENCE_DIR_VAR} environment variable, never in the checkout:`,
    `   ${BOOT_ENTRY}/ for the Boot, Seed and health-check output and the app's log;`,
    `   one folder per scenario, named by its id (${scenarios[0]?.id ?? "H1"}/, …), with the script you ran, its output, and the screenshots (.png) or HTTP responses (.json, .txt) it captured.`,
    ...(docs === undefined ? [] : docsCheck(docs)),
    "",
    "End with your verdict as your final message: a JSON array in a ```json block. First an entry for booting,",
    `{"scenario": "${BOOT_ENTRY}", "passed": true, "evidence": "how you booted it and when the health check passed"},`,
    "then one entry per scenario, like",
    '{"scenario": "H1", "passed": true, "evidence": "what you did and what you saw, naming the evidence files"}.',
    `If the health check never passes, give the ${BOOT_ENTRY} entry "passed": false with a "fix", and don't check the scenarios.`,
    `For a failed entry add "fix": {"title": "…", "body": "markdown: the behaviour that is wrong and what it should do instead", "roles": ["${TICKET_ROLES[0]}"]}, with Roles from ${TICKET_ROLES.join(", ")}.`,
    "The fix becomes a Ticket for Implementers, who must never see the scenarios: describe the failed behaviour in your own words and never quote a scenario.",
  ].join("\n");
}

/**
 * What the Verifier is told of its Companion repos (#203): the factory has
 * started each one beside its sandbox and waited for its health check, so the
 * Verifier mustn't start them itself.
 */
function companionsRunning(companions: readonly Pick<CompanionApp, "repo" | "port" | "ref">[]): string[] {
  if (companions.length === 0) return [];
  return [
    "The app's Companion repos, which its Run Recipe names, are already running: the factory started each one and waited for its health check. Don't start them, and don't change them.",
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
 * through the same fix Tickets as any other failure.
 */
function docsCheck(docs: DocsSection): string[] {
  const where = [
    ...(docs.docs.length === 0 ? [] : [`the user docs (${docs.docs.join(", ")})`]),
    ...(docs.changelog === undefined ? [] : [`the Order's changelog entry in ${docs.changelog.path}`]),
  ];
  if (where.length === 0) return [];
  return [
    "",
    `4. One standing check: read ${where.join(" and ")} and judge whether they describe what this Order built, as you observed it: every user-visible change explained, accurately, where a reader would look. If they leave out or get wrong a behaviour a scenario exercises, fail that scenario even though the app behaves, with "evidence" saying what the docs get wrong and a "fix" whose body says what they must say instead.`,
  ];
}

/** Reads the scenarios back from their Brain page, in order. */
export function readHoldoutPage(content: string): readonly HoldoutScenario[] {
  // split() with a capture group alternates: text before the first heading, then id, text, id, text, …
  const parts = content.split(/^## (H\d+)[ \t]*$/m);
  const scenarios: HoldoutScenario[] = [];
  for (let index = 1; index + 1 < parts.length; index += 2) {
    scenarios.push({ id: parts[index]!, text: parts[index + 1]!.trim() });
  }
  return scenarios;
}

/** The Verifier's verdict on one scenario, as the Foreman reads it from the Verifier Run. */
export interface ScenarioVerdict {
  readonly scenarioId: string;
  readonly passed: boolean;
  readonly evidence: string;
  /** The Verifier's description of the failed behaviour, for a fix Ticket. */
  readonly fix?: { readonly title?: string; readonly body?: string; readonly roles: readonly TicketRole[] };
}

/** Evidence for a scenario the Verifier skipped. */
export const NO_VERDICT = "The Verifier gave no verdict on this scenario.";

/** Evidence for every scenario of a round whose app never passed its health check. */
export const NOT_CHECKED = "Not checked: the app didn't pass its health check.";

/**
 * Reads the verdict a Verifier Run ended with: a JSON array, in a ```json
 * block or on its own, with an entry per scenario and maybe one for booting
 * (BOOT_ENTRY). Every scenario gets a verdict, in scenario order; one the
 * Verifier skipped fails. When booting failed, every scenario fails as not
 * checked, whatever the Verifier said about it.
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
    const { scenario, passed, evidence, fix } = entry as Record<string, unknown>;
    if (typeof scenario !== "string" || typeof passed !== "boolean" || given.has(scenario)) continue;
    given.set(scenario, {
      scenarioId: scenario,
      passed,
      evidence: typeof evidence === "string" && evidence.trim() !== "" ? evidence.trim() : "The Verifier gave no evidence.",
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

function readFix({ title, body, roles }: Record<string, unknown>): NonNullable<ScenarioVerdict["fix"]> {
  return {
    ...(typeof title === "string" && title.trim() !== "" && { title: title.trim() }),
    ...(typeof body === "string" && body.trim() !== "" && { body: body.trim() }),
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
