import { BRAIN_PATHS } from "./brain.ts";
import { pullRequestName } from "./delivered-branches.ts";
import type { OwnerResolution } from "./inbox.ts";
import { ORIGIN_NAMES, type ConversationMessage, type DossierSection, type OrderView, type SpecView } from "./orders.ts";
import type { BrainPage } from "./ports/index.ts";
import { hasRepoGates, repoGateOf } from "./repo-gates.ts";
import { smallOrderText } from "./small-order-view.ts";
import { isLocalRepo } from "./target-repos.ts";

const SURFACE_NAMES = { slack: "Slack", ui: "UI" } as const;

/** Where an Order's Dossier lives in the Brain: `dossiers/<date>-<request>-<id prefix>.md`. */
export function dossierPath(order: OrderView): string {
  const slug = order.request
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 48)
    .replace(/^-+|-+$/g, "");
  return `${BRAIN_PATHS.dossiers}/${order.createdAt.slice(0, 10)}-${slug || "order"}-${order.id.slice(0, 8)}.md`;
}

/**
 * Where a Target Repo's page lives in the Brain: `repos/<owner>/<name>.md`,
 * or `repos/local/<path>.md` for a Local repo, whose path may have folders.
 */
export function repoPagePath(targetRepo: string): string {
  return `${BRAIN_PATHS.repos}/${brainSegments(targetRepo)}.md`;
}

/** The Target Repo whose Brain page is at `pagePath`, among `candidates` (the repos the factory knows, the page's title), or undefined. */
export function targetRepoOfPage(pagePath: string, candidates: Iterable<string | undefined>): string | undefined {
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate.includes("/") && repoPagePath(candidate) === pagePath) return candidate;
  }
  return undefined;
}

/** The Target Repo's name as Brain path segments: a segment can't start with a dot, and repos such as `.github` do. */
export function brainSegments(targetRepo: string): string {
  return targetRepo
    .split("/")
    .map((part) => part.replace(/^\./, "_"))
    .join("/");
}

/** Where the owner can open the Target Repo: its GitHub page, or nothing for a Local repo, which lives only in a folder. */
function repoUrl(targetRepo: string): string | undefined {
  return isLocalRepo(targetRepo) ? undefined : `https://github.com/${targetRepo}`;
}

/**
 * The start of an Order's Dossier, written when its spec is approved: what was
 * asked, a link to the approved spec, whether it was planned as a small Order,
 * the grilling transcript verbatim, and the sections Runs proposed before now.
 */
export function startDossier(order: OrderView, spec: SpecView, approval: OwnerResolution): BrainPage {
  const path = dossierPath(order);
  const small = smallOrderText(order);
  const page = [
    `# Dossier: ${order.request}`,
    "",
    `- Order: ${order.id}`,
    `- Target Repo${order.targetRepos.length > 1 ? "s" : ""}: ${order.targetRepos.map((repo) => `${linked(repo, repoUrl(repo))} (Brain page: [${repo}](${relative(path, repoPagePath(repo))}))`).join(", ")}`,
    `- Started: ${order.createdAt}`,
    `- Spec: [${spec.title}](${spec.url}) (Ticket #${spec.ticketId}), approved ${approval.at} via ${ORIGIN_NAMES[approval.from]}`,
    ...(small === undefined ? [] : [`- ${small}`]),
    "",
    "## Grilling transcript",
    "",
    ...order.conversation.flatMap(transcriptEntry),
  ].join("\n");
  return { path, content: (order.earlyDossierSections ?? []).reduce(withDossierSection, page) };
}

/** The Dossier page with one more section at its end. */
export function withDossierSection(page: string, { heading, text }: DossierSection): string {
  return `${page.trimEnd()}\n\n## ${heading}\n\n${text}\n`;
}

/** True until the Order's spec is approved, which is when its Dossier is written. */
export function isBeforeDossier(order: OrderView): boolean {
  return order.dossier === undefined && ["Onboarding", "Intake", "Grilling", "SpecGate"].includes(order.phase);
}

/** One message as the transcript records it: a heading with who and when, then the text exactly as said. */
function transcriptEntry(message: ConversationMessage): string[] {
  const via = message.author === "Owner" && message.from ? ` via ${ORIGIN_NAMES[message.from]}` : "";
  const lines = [`### ${message.id}. ${message.author}${via}, ${message.at}`, ""];
  if (message.text !== "") lines.push(message.text, "");
  if (message.round) {
    lines.push(`Grilling round ${message.round.number}:`, "");
    for (const question of message.round.questions) {
      lines.push(`${question.number}. ${question.question}`);
      if (question.recommendedAnswer !== undefined) lines.push(`   Recommended: ${question.recommendedAnswer}`);
    }
    lines.push("");
  }
  return lines;
}

/**
 * The Target Repo's Brain page (the Order's first repo unless `targetRepo`
 * names another of its repos) with the Order's Dossier listed on it. A new
 * page links to the repo's own glossary and ADRs, which the Brain never copies.
 */
export function listDossierOnRepoPage(existing: string | undefined, order: OrderView, targetRepo = order.targetRepo): BrainPage {
  const path = repoPagePath(targetRepo);
  const entry = `- [${order.createdAt.slice(0, 10)} ${order.request}](${relative(path, dossierPath(order))})`;
  const page = existing ?? `${repoPageHeader(targetRepo)}## Dossiers\n\n`;
  if (page.split("\n").includes(entry)) return { path, content: page };
  return { path, content: `${page.endsWith("\n") ? page : `${page}\n`}${entry}\n` };
}

/** The top of a new Target Repo page: its title and links to the repo's own glossary and ADRs. */
export function repoPageHeader(targetRepo: string): string {
  const url = repoUrl(targetRepo);
  return [
    `# ${targetRepo}`,
    "",
    url === undefined
      ? "Decisions about this codebase live in the repo itself, on its default branch: GLOSSARY.md and docs/adr. It is a Local repo, in a folder on the owner's Mac."
      : `Decisions about this codebase live in the repo itself: [GLOSSARY.md](${url}/blob/HEAD/GLOSSARY.md) and [docs/adr](${url}/tree/HEAD/docs/adr).`,
    "",
    "",
  ].join("\n");
}

function linked(text: string, url: string | undefined): string {
  return url === undefined ? text : `[${text}](${url})`;
}

/** A relative link from the page at `from` to the page at `to`, both Brain paths. */
function relative(from: string, to: string): string {
  const depth = from.split("/").length - 1;
  return `${"../".repeat(depth)}${to}`;
}

/**
 * How each of a multi-repo Order's Target Repos ended, one line each, for the
 * Dossier's Closed section: merged into main (from which PR), unchanged (the
 * Order cut no Tickets in it), or not merged (with its PR, if it had one). A
 * one-repo Order's outcome is its one sentence, so it has none.
 */
export function repoOutcomeLines(order: OrderView): string[] {
  if (!hasRepoGates(order)) return [];
  return order.targetRepos.map((targetRepo) => {
    const gate = repoGateOf(order, targetRepo);
    const pullRequest = gate?.mergeGate?.pullRequest;
    if (gate?.state === "merged") return `- ${targetRepo}: merged into main${pullRequest ? ` from ${pullRequestName(pullRequest)}` : ""}.`;
    if (gate?.state === "unchanged") return `- ${targetRepo}: unchanged, the Order cut no Tickets in it.`;
    return `- ${targetRepo}: not merged${pullRequest ? ` (${pullRequestName(pullRequest)})` : ""}.`;
  });
}
