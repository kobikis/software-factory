import type { RepoDoc, RepoDocs } from "@software-factory/foreman";
import { GhError, runGh, type GhExec } from "./gh.ts";

export interface GitHubRepoDocsOptions {
  /** Runs `gh`; tests stand in a fake GitHub. */
  readonly gh?: GhExec;
}

const TARGET_REPO = /^[\w-][\w.-]*\/[\w-][\w.-]*$/;
const GLOSSARY = "GLOSSARY.md";
const ADR_FOLDER = "docs/adr";

interface ContentsEntry {
  readonly type: string;
  readonly path: string;
  readonly html_url: string;
  readonly content?: string;
}

/**
 * A Target Repo's `GLOSSARY.md` and `docs/adr/*.md` at its default branch,
 * read through GitHub's contents API with `gh`. It only ever reads.
 */
export class GitHubRepoDocs implements RepoDocs {
  readonly #gh: GhExec;

  constructor(options: GitHubRepoDocsOptions = {}) {
    this.#gh = options.gh ?? runGh;
  }

  async read(targetRepo: string): Promise<readonly RepoDoc[]> {
    if (!TARGET_REPO.test(targetRepo) || targetRepo.split("/").some((part) => part === "." || part === "..")) {
      throw new Error(`A Target Repo must look like owner/name, not ${JSON.stringify(targetRepo)}`);
    }
    const docs: RepoDoc[] = [];
    const glossary = await this.#contents(targetRepo, GLOSSARY);
    if (glossary && !isListing(glossary)) docs.push(toDoc(glossary));
    const adrs = await this.#contents(targetRepo, ADR_FOLDER);
    if (adrs && isListing(adrs)) {
      const files = adrs.filter((entry) => entry.type === "file" && entry.path.endsWith(".md"));
      for (const file of files.sort((a, b) => a.path.localeCompare(b.path))) {
        const adr = await this.#contents(targetRepo, file.path);
        if (adr && !isListing(adr)) docs.push(toDoc(adr));
      }
    }
    return docs;
  }

  /** A file or a folder listing, or undefined if there is nothing at the path. */
  async #contents(targetRepo: string, path: string): Promise<ContentsEntry | readonly ContentsEntry[] | undefined> {
    const args = ["api", `repos/${targetRepo}/contents/${path}`];
    const result = await this.#gh(args);
    if (result.code !== 0) {
      if (/\b404\b|Not Found/.test(`${result.stderr}\n${result.stdout}`)) return undefined;
      throw new GhError(args, result);
    }
    return JSON.parse(result.stdout) as ContentsEntry | ContentsEntry[];
  }
}

function isListing(entry: ContentsEntry | readonly ContentsEntry[]): entry is readonly ContentsEntry[] {
  return Array.isArray(entry);
}

function toDoc(entry: ContentsEntry): RepoDoc {
  return {
    path: entry.path,
    content: Buffer.from(entry.content ?? "", "base64").toString("utf8"),
    url: entry.html_url,
  };
}
