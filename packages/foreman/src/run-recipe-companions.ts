import type { CompanionBoot } from "./ports/index.ts";
import { section, sectionCommand } from "./run-recipe.ts";

/**
 * The Companion repos a Target Repo's app needs running to be verified
 * (#203), from its Run Recipe's optional `## Companions` section, read on the
 * default branch like the rest of the recipe:
 *
 * ```md
 * ## Companions
 *
 * - kobikis/turncall-builder-api: port 8000
 * ```
 *
 * Only the Verifier starts them, each in its own Repo image, booted with its
 * own Run Recipe, listening on its port where the Verifier's sandbox reaches
 * it as `localhost:<port>`. Finish checks never start them.
 */
export interface CompanionDeclaration {
  /** As `owner/name`. */
  readonly repo: string;
  /** The port its app must listen on. */
  readonly port: number;
}

/** The section's Companion repos, if it names any, and why any line of it was left out. */
export interface CompanionsSectionRead {
  readonly companions?: readonly CompanionDeclaration[];
  /** Every line that couldn't be read, by its number in the section, in one sentence. */
  readonly problem?: string;
}

const BULLET = /^\s*[-*+]\s+/;
/** A bullet's first word, maybe in backticks or bold, then the rest of the line. */
const FIRST_WORD = /^[`*]*([^\s`*:,]+)[`*]*:?\s*(.*)$/;
const OWNER_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]*)\/[A-Za-z0-9._-]+$/;
/** "port 8000", "port: 8000", ":8000" or a bare "8000". */
const PORT = /(?:\bport\b\s*:?\s*|^:?\s*)(\d+)\b/i;

/**
 * The Run Recipe's Companions section (`targetRepo` is the recipe's own
 * repo). One bullet per Companion repo, `owner/name` then its port; prose is
 * skipped. A bullet without a repo or a valid port, naming the repo itself, a
 * Local repo, a repo twice, or a port another Companion already has, is left
 * out, and `problem` says why, line by line, as the Docs section does; the
 * rest still counts. Nothing to report and no Companions: `{}`. Pure.
 */
export function companionsSection(recipe: string | undefined, targetRepo: string): CompanionsSectionRead {
  const text = recipe === undefined ? undefined : section(recipe, "Companions");
  if (text === undefined) return {};
  const companions: CompanionDeclaration[] = [];
  const problems: string[] = [];
  let fenced = false;
  text.split("\n").forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced || /^\s*(```|~~~)/.test(line) || !BULLET.test(line)) return;
    const problem = (why: string) => problems.push(`line ${index + 1}: ${why}`);
    const item = line.replace(BULLET, "").trim();
    const [, repo, rest] = FIRST_WORD.exec(item) ?? [];
    if (repo?.startsWith("local/")) return void problem(`${repo} is a Local repo, which can't be a Companion repo`);
    if (repo === undefined || !OWNER_NAME.test(repo)) return void problem(`${item} doesn't name a repo as owner/name`);
    const port = PORT.exec(rest!.trim())?.[1];
    if (port === undefined) return void problem(`${repo} names no port`);
    const number = Number(port);
    if (number < 1 || number > 65535) return void problem(`${port} isn't a port (1 to 65535)`);
    if (repo.toLowerCase() === targetRepo.toLowerCase()) return void problem(`${repo} is this repo itself`);
    if (companions.some((companion) => companion.repo.toLowerCase() === repo.toLowerCase())) return void problem(`${repo} is named twice`);
    const taken = companions.find((companion) => companion.port === number);
    if (taken !== undefined) return void problem(`port ${number} is ${taken.repo}'s already`);
    companions.push({ repo, port: number });
  });
  return {
    ...((companions.length > 0 || problems.length > 0) && { companions }),
    ...(problems.length > 0 && { problem: `The Run Recipe's Companions section has lines that couldn't be read, which are left out: ${problems.join("; ")}.` }),
  };
}

/** How long a Companion's app may take to pass its health check when its Run Recipe says nothing. */
export const DEFAULT_COMPANION_HEALTH_SECONDS = 2 * 60;
/** The longest a Companion's app may take to come up: the Verifier waits for it. */
export const MAX_COMPANION_HEALTH_SECONDS = 10 * 60;

const WITHIN = /within\W*(\d+)\s*(minutes?|mins?|m|seconds?|secs?|s)\b/i;

/**
 * How a Companion repo's app is started, with no agent, from its own Run
 * Recipe: the command of its Boot, Seed and Health check sections (each
 * section's first code block, else its first inline code, else its first
 * line; a health check that is only a URL is fetched), and how long the health check may take ("within 60 seconds" in the
 * section; 2 minutes by default, 10 at most). Undefined when the recipe has
 * no Boot or Health check command.
 */
export function companionBoot(recipe: string): CompanionBoot | undefined {
  const bootText = section(recipe, "Boot");
  const healthText = section(recipe, "Health check");
  const boot = bootText === undefined ? undefined : sectionCommand(bootText);
  const health = healthText === undefined ? undefined : sectionCommand(healthText);
  // Onboarding lets the section name a URL that succeeds, instead of a command.
  const healthCheck = health !== undefined && /^https?:\/\/[^\s']+$/.test(health) ? `curl -fsS '${health}'` : health;
  if (boot === undefined || healthCheck === undefined) return undefined;
  const seedText = section(recipe, "Seed");
  const seed = seedText === undefined ? undefined : sectionCommand(seedText);
  const within = WITHIN.exec(healthText!);
  const seconds = within ? Number(within[1]) * (within[2]!.toLowerCase().startsWith("m") ? 60 : 1) : DEFAULT_COMPANION_HEALTH_SECONDS;
  return { boot, ...(seed !== undefined && { seed }), healthCheck, healthCheckSeconds: Math.min(Math.max(seconds, 1), MAX_COMPANION_HEALTH_SECONDS) };
}
