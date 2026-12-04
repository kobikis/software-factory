import { BRAIN_PATHS } from "./brain.ts";
import { dossierPath } from "./dossier.ts";
import type { OrderView } from "./orders.ts";
import type { BrainPage } from "./ports/index.ts";
import { TICKET_ROLES } from "./tickets.ts";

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

/**
 * The Verifier's prompt: the only prompt that ever carries Holdout Scenarios.
 * It works read-only on a branch cut from the Order's Integration Branch.
 */
export function verifierPrompt(order: OrderView, scenarios: readonly HoldoutScenario[], round: number): string {
  return [
    `You are the Verifier for the Order "${order.request}" on ${order.targetRepo}, Verifying round ${round}.`,
    `Your checkout holds the Order's finished work from its Integration Branch${order.integrationBranch ? ` (${order.integrationBranch})` : ""}.`,
    "You are read-only: don't change, commit or push anything.",
    "",
    "Check every Holdout Scenario below against the work, as a person would: run the app or its tests and judge what you observe.",
    "",
    "Holdout Scenarios:",
    ...scenarios.map((scenario) => `${scenario.id}: ${scenario.text}`),
    "",
    "End with your verdict as your final message: a JSON array in a ```json block with one entry per scenario, like",
    '{"scenario": "H1", "passed": true, "evidence": "what you did and what you saw"}.',
    `For a failed scenario add "fix": {"title": "…", "body": "markdown: the behaviour that is wrong and what it should do instead", "roles": ["${TICKET_ROLES[0]}"]}, with Roles from ${TICKET_ROLES.join(", ")}.`,
    "The fix becomes a Ticket for Implementers, who must never see the scenarios: describe the failed behaviour in your own words and never quote a scenario.",
  ].join("\n");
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
