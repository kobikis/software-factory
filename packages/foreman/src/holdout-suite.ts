import { BRAIN_PATHS } from "./brain.ts";
import { brainSegments } from "./dossier.ts";
import { readScenarioSections, scenarioBody, type HoldoutScenario } from "./holdout.ts";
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

/**
 * Where a scenario that needs several repos running together is kept, once
 * (#212): it belongs to the Holdout Suite of every repo it names. Numbered C1,
 * C2, … in the order they joined, each with the repos it needs.
 */
export const CROSS_REPO_SUITE_PATH = `${BRAIN_PATHS.holdout}/cross-repo.md`;

/** Where a Target Repo's Holdout Suite lives in the Brain: `holdout/repos/<owner>/<name>.md` (`holdout/repos/local/<path>.md` for a Local repo). */
export function holdoutSuitePath(targetRepo: string): string {
  return `${HOLDOUT_SUITE_FOLDER}/${brainSegments(targetRepo)}.md`;
}

/** Reads a suite page's scenarios back, in order, with the repos each needs if it names them. Where each came from stays out of its text. */
export function readHoldoutSuite(content: string | undefined): readonly HoldoutScenario[] {
  if (content === undefined) return [];
  return readScenarioSections(content, /^## ([SC]\d+)\b.*$/m);
}

/**
 * How many scenarios a Verifying round took from each suite page, as the
 * suite stood when the round started: Brain path → count. A page it doesn't
 * name gave none.
 */
export type SuiteTaken = Readonly<Record<string, number>>;

/**
 * The Holdout Suite an Order is verified against: each of its Target Repos'
 * suite, then the cross-repo scenarios that name any of its repos (#212),
 * numbered S1, S2, … in that order. With `taken`, each page gives only its
 * first scenarios as the round started (the suite may have grown since);
 * without it, all of them, and `taken` says how many that was. A page that
 * can't be read gives none.
 */
export async function readOrderSuite(
  read: (path: string) => Promise<string | undefined>,
  targetRepos: readonly string[],
  taken?: SuiteTaken,
): Promise<{ readonly scenarios: readonly HoldoutScenario[]; readonly taken: SuiteTaken }> {
  const scenarios: HoldoutScenario[] = [];
  const counts: Record<string, number> = {};
  for (const path of [...targetRepos.map(holdoutSuitePath), CROSS_REPO_SUITE_PATH]) {
    let page: readonly HoldoutScenario[];
    try {
      page = readHoldoutSuite(await read(path)).slice(0, taken === undefined ? undefined : (taken[path] ?? 0));
    } catch (error) {
      console.error(`Foreman could not read the Holdout Suite page ${path}`, error);
      page = [];
    }
    if (page.length > 0) counts[path] = page.length;
    const ours = path === CROSS_REPO_SUITE_PATH ? page.filter((scenario) => scenario.repos?.some((repo) => targetRepos.includes(repo))) : page;
    scenarios.push(...ours);
  }
  return { scenarios: scenarios.map((scenario, index) => ({ ...scenario, id: `S${index + 1}` })), taken: counts };
}

/**
 * The repo's suite page with the Order's passing scenarios added at its end,
 * each under the next S number and saying which Order and scenario it came
 * from. A scenario the suite already holds word for word isn't added twice.
 */
export function withScenariosInSuite(
  existing: string | undefined,
  targetRepo: string,
  order: Pick<OrderView, "id">,
  scenarios: readonly HoldoutScenario[],
): { readonly page: BrainPage; readonly added: number } {
  return withScenariosOn(
    existing,
    holdoutSuitePath(targetRepo),
    [
      `# Holdout Suite: ${targetRepo}`,
      "",
      "The Holdout Scenarios of every Order closed on this repo. Every later Order on it is verified against them too.",
      "Hidden from Implementers and Reviewers like every Holdout Scenario (ADR-0006). Only the Verifier reads them.",
    ],
    "S",
    order,
    scenarios.map(({ repos: _, ...scenario }) => scenario),
  );
}

/** The cross-repo suite page with the Order's passing scenarios that need several repos added at its end, each with the repos it needs. */
export function withScenariosInCrossSuite(
  existing: string | undefined,
  order: Pick<OrderView, "id">,
  scenarios: readonly HoldoutScenario[],
): { readonly page: BrainPage; readonly added: number } {
  return withScenariosOn(
    existing,
    CROSS_REPO_SUITE_PATH,
    [
      "# Cross-repo Holdout Suite",
      "",
      "The Holdout Scenarios of closed Orders that need several repos running together, each kept here once.",
      "Each belongs to the Holdout Suite of every repo it names: every later Order on any of them is verified against it, with the other repos running from their default branch.",
      "Hidden from Implementers and Reviewers like every Holdout Scenario (ADR-0006). Only the Verifier reads them.",
    ],
    "C",
    order,
    scenarios,
  );
}

function withScenariosOn(
  existing: string | undefined,
  path: string,
  header: readonly string[],
  prefix: string,
  order: Pick<OrderView, "id">,
  scenarios: readonly HoldoutScenario[],
): { readonly page: BrainPage; readonly added: number } {
  const suite = readHoldoutSuite(existing);
  const held = new Set(suite.map((scenario) => scenario.text));
  const joining = scenarios.filter((scenario) => !held.has(scenario.text.trim()));
  const page = existing ?? [...header, ""].join("\n");
  const sections = joining.flatMap((scenario, index) => [
    `## ${prefix}${suite.length + index + 1} (from Order ${order.id.slice(0, 8)}, ${scenario.id})`,
    "",
    scenarioBody(scenario),
    "",
  ]);
  return { page: { path, content: `${page.trimEnd()}\n\n${sections.join("\n")}` }, added: joining.length };
}
