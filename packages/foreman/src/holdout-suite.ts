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

/** A suite scenario as its page has it. A retired one keeps its place there, so a round under way counts on, but no later round checks it. */
type SuiteScenario = HoldoutScenario & { readonly retired: boolean };

/** The line that retires a suite scenario, first in its section (after any `Repos:` line). */
const RETIRED_LINE = /^Retired: .+$/;

/** Reads a suite page's scenarios back, in order, with the repos each needs if it names them. Where each came from stays out of its text. */
export function readHoldoutSuite(content: string | undefined): readonly SuiteScenario[] {
  if (content === undefined) return [];
  return readScenarioSections(content, /^## ([SC]\d+)\b.*$/m).map((scenario) => {
    const [first, ...rest] = scenario.text.split("\n");
    const retired = RETIRED_LINE.test(first!);
    return { ...scenario, ...(retired && { text: rest.join("\n").trim() }), retired };
  });
}

/**
 * The suite page with each scenario whose text is among `texts` retired by the
 * Order: what it checks was removed on purpose, and the owner merged knowing
 * so. It stays on the page, saying which Order retired it.
 */
export function withScenariosRetired(content: string, order: Pick<OrderView, "id">, texts: ReadonlySet<string>): { readonly content: string; readonly retired: number } {
  let retired = 0;
  // split() with a capture group alternates: text before the first heading, then heading, body, heading, body, …
  const parts = content.split(/^(## [SC]\d+\b.*)$/m);
  for (let index = 1; index + 1 < parts.length; index += 2) {
    const [scenario] = readHoldoutSuite(`${parts[index]!}${parts[index + 1]!}`);
    if (scenario === undefined || scenario.retired || !texts.has(scenario.text)) continue;
    const { repos, text } = scenario;
    const by = `Retired: by Order ${order.id.slice(0, 8)}, as what it checks was removed on purpose.`;
    parts[index + 1] = `\n\n${scenarioBody({ text: `${by}\n\n${text}`, ...(repos !== undefined && { repos }) })}\n\n`;
    retired++;
  }
  return { content: `${parts.join("").trimEnd()}\n`, retired };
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
 * without it, all of them, and `taken` says how many that was. A retired
 * scenario is left out, but counted and numbered, so the others keep their
 * numbers when one is retired during a round. A page that can't be read gives
 * none.
 */
export async function readOrderSuite(
  read: (path: string) => Promise<string | undefined>,
  targetRepos: readonly string[],
  taken?: SuiteTaken,
): Promise<{ readonly scenarios: readonly HoldoutScenario[]; readonly taken: SuiteTaken }> {
  const scenarios: SuiteScenario[] = [];
  const counts: Record<string, number> = {};
  for (const path of [...targetRepos.map(holdoutSuitePath), CROSS_REPO_SUITE_PATH]) {
    let page: readonly SuiteScenario[];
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
  const numbered = scenarios.map(({ retired, ...scenario }, index) => ({ retired, scenario: { ...scenario, id: `S${index + 1}` } }));
  return { scenarios: numbered.filter(({ retired }) => !retired).map(({ scenario }) => scenario), taken: counts };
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
  const held = new Set(suite.filter((scenario) => !scenario.retired).map((scenario) => scenario.text));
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
