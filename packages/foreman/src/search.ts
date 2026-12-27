import { BRAIN_PATHS, isHiddenFromAgents } from "./brain.ts";
import type { BrainStore, RepoDoc, RepoDocs } from "./ports/index.ts";

/**
 * Full-text search over the Brain and every Target Repo's glossary and ADRs.
 * No embeddings and no index to keep in step (ADR-0003: any search index is
 * disposable): each search reads the pages and matches words. A Target Repo's
 * docs are kept for a few minutes, so a burst of searches reads them once.
 */

/** One page that matches a search. */
export interface SearchHit {
  /** "brain" for a Brain page, "repo" for a Target Repo's glossary or ADR. */
  readonly source: "brain" | "repo";
  /** The Target Repo, as `owner/name`, for a repo hit. */
  readonly repo?: string;
  /** The Brain path, or the path in the Target Repo. */
  readonly path: string;
  /** The page's first heading, or its path. */
  readonly title: string;
  /** Where the owner can open a repo hit. */
  readonly url?: string;
  /** Higher is better: how often the words occur, with a bonus for each word in the title. */
  readonly score: number;
  /** The first few lines that match, numbered from 1. */
  readonly lines: readonly { readonly number: number; readonly text: string }[];
}

export interface SearchOptions {
  /** The most hits to return, best first. Defaults to 10. */
  readonly limit?: number;
}

export const DEFAULT_SEARCH_LIMIT = 10;
const MAX_SEARCH_LIMIT = 50;
const REPO_DOCS_TTL_MS = 5 * 60_000;
const TITLE_BONUS = 10;
const LINES_PER_HIT = 3;
const LINE_LIMIT = 200;

export interface KnowledgeSearchDeps {
  readonly brain: BrainStore;
  readonly repoDocs: RepoDocs;
  /** Every Target Repo the factory knows of now, besides those with a Brain page. */
  readonly targetRepos: () => Iterable<string>;
  /** Milliseconds, from the Foreman's clock. */
  readonly now: () => number;
  /** Brain pages search leaves out besides those hidden from agents, e.g. a deleted Order's Dossier. */
  readonly hidden?: (path: string) => boolean;
}

export function createKnowledgeSearch(deps: KnowledgeSearchDeps): (query: string, options?: SearchOptions) => Promise<readonly SearchHit[]> {
  const cache = new Map<string, { readonly at: number; readonly docs: Promise<readonly RepoDoc[]> }>();

  function repoDocs(targetRepo: string): Promise<readonly RepoDoc[]> {
    const cached = cache.get(targetRepo);
    if (cached && deps.now() - cached.at <= REPO_DOCS_TTL_MS) return cached.docs;
    const docs = deps.repoDocs.read(targetRepo).catch((error: unknown) => {
      // One unreadable repo mustn't stop the search; try it again next time.
      console.error(`Search could not read the glossary and ADRs of ${targetRepo}`, error);
      cache.delete(targetRepo);
      return [];
    });
    cache.set(targetRepo, { at: deps.now(), docs });
    return docs;
  }

  /** Target Repos with a Brain page (it starts with `# owner/name`, or `# local/<path>`) or a live Order. */
  async function knownRepos(): Promise<string[]> {
    const repos = new Set(deps.targetRepos());
    for (const path of await deps.brain.list(BRAIN_PATHS.repos)) {
      if (path === `${BRAIN_PATHS.repos}/index.md`) continue;
      const name = /^#\s+([\w.-]+(?:\/[\w.-]+)+)\s*$/m.exec((await deps.brain.read(path)) ?? "")?.[1];
      if (name) repos.add(name);
    }
    return [...repos].sort();
  }

  return async function search(query, options = {}) {
    const terms = parseQuery(typeof query === "string" ? query : "");
    if (terms.length === 0) return [];
    const limit = Math.min(Math.max(1, Math.floor(options.limit ?? DEFAULT_SEARCH_LIMIT)), MAX_SEARCH_LIMIT);

    const hits: SearchHit[] = [];
    for (const path of await deps.brain.list("")) {
      // Agents search through this, so Holdout Scenarios and the Benchmark's pages are never in it.
      if (isHiddenFromAgents(path) || deps.hidden?.(path) === true) continue;
      const hit = match(terms, (await deps.brain.read(path)) ?? "", path);
      if (hit) hits.push({ source: "brain", path, ...hit });
    }
    const repos = await knownRepos();
    const docs = await Promise.all(repos.map((repo) => repoDocs(repo)));
    repos.forEach((repo, index) => {
      for (const doc of docs[index]!) {
        const hit = match(terms, doc.content, doc.path);
        if (hit) hits.push({ source: "repo", repo, path: doc.path, url: doc.url, ...hit });
      }
    });

    return hits
      .sort((a, b) => b.score - a.score || (a.repo ?? "").localeCompare(b.repo ?? "") || a.path.localeCompare(b.path))
      .slice(0, limit)
      .map(ordered);
  };
}

/** Lower-cased words, with a "quoted phrase" kept as one term. */
function parseQuery(query: string): string[] {
  const terms: string[] = [];
  for (const [, phrase, word] of query.toLowerCase().matchAll(/"([^"]*)"|(\S+)/g)) {
    const term = (phrase ?? word ?? "").replace(/\s+/g, " ").trim();
    if (term !== "" && !terms.includes(term)) terms.push(term);
  }
  return terms;
}

/** The page's score and matching lines if every term occurs in it, else undefined. */
function match(terms: readonly string[], content: string, path: string) {
  const text = content.toLowerCase();
  const title = /^#\s+(.+?)\s*$/m.exec(content)?.[1] ?? path;
  let score = 0;
  for (const term of terms) {
    const count = occurrences(text, term);
    if (count === 0) return undefined;
    score += count + (title.toLowerCase().includes(term) ? TITLE_BONUS : 0);
  }
  const lines = content
    .split("\n")
    .map((line, index) => ({ number: index + 1, text: line.trim() }))
    .filter((line) => terms.some((term) => line.text.toLowerCase().includes(term)))
    .slice(0, LINES_PER_HIT)
    .map((line) => ({ ...line, text: line.text.length > LINE_LIMIT ? `${line.text.slice(0, LINE_LIMIT - 1)}…` : line.text }));
  return { title, score, lines };
}

function occurrences(text: string, term: string): number {
  let count = 0;
  for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + term.length)) count++;
  return count;
}

/** The hit with its fields in one order, so it reads the same however it was built. */
function ordered(hit: SearchHit): SearchHit {
  return {
    source: hit.source,
    ...(hit.repo !== undefined && { repo: hit.repo }),
    path: hit.path,
    title: hit.title,
    ...(hit.url !== undefined && { url: hit.url }),
    score: hit.score,
    lines: hit.lines,
  };
}
