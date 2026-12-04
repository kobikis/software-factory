import { BRAIN_PATHS } from "./brain.ts";
import type { HoldoutScenario } from "./holdout.ts";
import type { OrderView } from "./orders.ts";
import type { BrainPage } from "./ports/index.ts";

/**
 * A Target Repo's Holdout Suite (ADR-0006): the Holdout Scenarios of every
 * Order closed on the repo, which later Orders on it are verified against too,
 * so new work can't quietly break what earlier Orders delivered. It lives
 * under `holdout/`, like each Order's own scenarios, so only the Verifier
 * reads it. Suite scenarios are numbered S1, S2, … in the order they joined.
 */
export const HOLDOUT_SUITE_FOLDER = `${BRAIN_PATHS.holdout}/repos`;

/** Where a Target Repo's Holdout Suite lives in the Brain: `holdout/repos/<owner>/<name>.md`. */
export function holdoutSuitePath(targetRepo: string): string {
  // A Brain path segment can't start with a dot, and repos such as `.github` do.
  const [owner, name] = targetRepo.split("/").map((part) => part.replace(/^\./, "_"));
  return `${HOLDOUT_SUITE_FOLDER}/${owner}/${name}.md`;
}

/** Reads the suite's scenarios back from its Brain page, in order. Where each came from stays out of its text. */
export function readHoldoutSuite(content: string | undefined): readonly HoldoutScenario[] {
  if (content === undefined) return [];
  // split() with a capture group alternates: text before the first heading, then id, text, id, text, …
  const parts = content.split(/^## (S\d+)\b.*$/m);
  const scenarios: HoldoutScenario[] = [];
  for (let index = 1; index + 1 < parts.length; index += 2) {
    scenarios.push({ id: parts[index]!, text: parts[index + 1]!.trim() });
  }
  return scenarios;
}

/**
 * The suite page with the Order's passing scenarios added at its end, each
 * under the next S number and saying which Order and scenario it came from.
 * A scenario the suite already holds word for word isn't added twice.
 */
export function withScenariosInSuite(
  existing: string | undefined,
  order: OrderView,
  scenarios: readonly HoldoutScenario[],
): { readonly page: BrainPage; readonly added: number } {
  const path = holdoutSuitePath(order.targetRepo);
  const suite = readHoldoutSuite(existing);
  const held = new Set(suite.map((scenario) => scenario.text));
  const joining = scenarios.filter((scenario) => !held.has(scenario.text.trim()));
  const page =
    existing ??
    [
      `# Holdout Suite: ${order.targetRepo}`,
      "",
      "The Holdout Scenarios of every Order closed on this repo. Every later Order on it is verified against them too.",
      "Hidden from Implementers and Reviewers like every Holdout Scenario (ADR-0006). Only the Verifier reads them.",
      "",
    ].join("\n");
  const sections = joining.flatMap((scenario, index) => [
    `## S${suite.length + index + 1} (from Order ${order.id.slice(0, 8)}, ${scenario.id})`,
    "",
    scenario.text.trim(),
    "",
  ]);
  return { page: { path, content: `${page.trimEnd()}\n\n${sections.join("\n")}` }, added: joining.length };
}
