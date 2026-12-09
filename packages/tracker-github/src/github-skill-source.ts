import { findSkillFolder, isSkippedSkillPath, skillSizeProblem, type SkillFetch, type SkillFile, type SkillSource } from "@software-factory/foreman";
import { runGh, type GhExec, type GhResult } from "./gh.ts";

export interface GitHubSkillSourceOptions {
  /** Runs `gh`; tests stand in a fake GitHub. */
  readonly gh?: GhExec;
}

const NAME = /^[\w-][\w.-]*$/;

interface TreeEntry {
  readonly path: string;
  readonly type: string;
  readonly mode: string;
  readonly size?: number;
  readonly sha: string;
}

/** A link the owner pasted, taken apart: the repo, and the branch-or-commit and folder after `tree/` (or `blob/`), if any. */
interface GitHubLink {
  readonly repo: string;
  /** The segments after `tree/`: a ref (which may hold `/`) and then a folder. Undefined for the repo itself. */
  readonly refAndPath?: readonly string[];
}

/**
 * Fetches a Skill from GitHub through the factory's own `gh`, so private repos
 * work with the access the factory already has. It reads the repo's tree at
 * one commit, resolves the link to exactly one `SKILL.md`, checks the limits
 * from the tree's sizes, and only then downloads the Skill's files. It never
 * writes to GitHub.
 */
export class GitHubSkillSource implements SkillSource {
  readonly #gh: GhExec;

  constructor(options: GitHubSkillSourceOptions = {}) {
    this.#gh = options.gh ?? runGh;
  }

  async fetch(link: string, commit?: string): Promise<SkillFetch> {
    const parsed = parseLink(link);
    if (parsed === undefined) {
      return { ok: false, error: `${JSON.stringify(link)} isn't a GitHub link to a repo or a folder, like https://github.com/owner/repo/tree/main/skills/name.` };
    }
    const { repo } = parsed;
    const resolved = await this.#resolve(parsed);
    if (!resolved.ok) return resolved;
    let sha = resolved.sha;
    if (commit !== undefined) {
      const asked = await this.#commit(repo, commit);
      if (asked === undefined) return { ok: false, error: `GitHub has no commit ${commit} in ${repo}.` };
      sha = asked;
    }

    const tree = await this.#api(`repos/${repo}/git/trees/${sha}?recursive=1`);
    if (!tree.ok) return { ok: false, error: `The factory can't read ${repo} at ${sha.slice(0, 7)} on GitHub: ${tree.error}` };
    const { tree: entries, truncated } = tree.body as { tree: TreeEntry[]; truncated?: boolean };
    if (truncated) return { ok: false, error: `${repo} is too big for GitHub to list at once, so the factory can't be sure it saw every file.` };

    const base = resolved.path === "" ? "" : `${resolved.path}/`;
    const under = entries
      .filter((entry) => entry.type !== "tree" && entry.path.startsWith(base))
      .map((entry) => ({ ...entry, path: entry.path.slice(base.length) }));
    const where = `https://github.com/${repo}${resolved.path === "" ? "" : `/tree/${resolved.ref}/${resolved.path}`}`;
    const folder = findSkillFolder(under.map((entry) => entry.path), where);
    if (!folder.ok) return folder;
    const prefix = folder.folder === "" ? "" : `${folder.folder}/`;
    const files = under
      .filter((entry) => entry.path.startsWith(prefix))
      .map((entry) => ({ ...entry, path: entry.path.slice(prefix.length) }))
      .filter((entry) => !isSkippedSkillPath(entry.path));
    const linked = files.find((entry) => entry.mode === "120000" || entry.type === "commit");
    if (linked !== undefined) return { ok: false, error: `${linked.path} is a link; a Skill can't hold links or submodules.` };
    const size = skillSizeProblem(files.map((entry) => ({ size: entry.size ?? 0 })));
    if (size !== undefined) return { ok: false, error: size };

    const fetched: SkillFile[] = [];
    for (const entry of files) {
      const blob = await this.#api(`repos/${repo}/git/blobs/${entry.sha}`);
      if (!blob.ok) return { ok: false, error: `The factory can't read ${entry.path} from ${repo}: ${blob.error}` };
      const { content = "", encoding } = blob.body as { content?: string; encoding?: string };
      const bytes = encoding === "base64" ? Buffer.from(content, "base64") : Buffer.from(content, "utf8");
      fetched.push({ path: entry.path, bytes: new Uint8Array(bytes), ...(entry.mode === "100755" && { executable: true }) });
    }
    const path = [resolved.path, folder.folder].filter(Boolean).join("/");
    return {
      ok: true,
      skill: {
        origin: { kind: "github", repo, path, commit: sha, url: `https://github.com/${repo}/tree/${sha}${path === "" ? "" : `/${path}`}` },
        files: fetched,
      },
    };
  }

  /** The link's commit and folder: the default branch's newest commit for a repo link, else the longest-matching ref after `tree/`. */
  async #resolve(link: GitHubLink): Promise<{ ok: true; sha: string; ref: string; path: string } | { ok: false; error: string }> {
    if (link.refAndPath === undefined) {
      const repo = await this.#api(`repos/${link.repo}`);
      if (!repo.ok) return { ok: false, error: `The factory can't read ${link.repo} on GitHub (is it there, and can the factory's gh see it?): ${repo.error}` };
      const branch = String((repo.body as { default_branch?: unknown }).default_branch ?? "");
      const sha = branch === "" ? undefined : await this.#commit(link.repo, branch);
      if (sha === undefined) return { ok: false, error: `${link.repo} has no commits on its default branch.` };
      return { ok: true, sha, ref: branch, path: "" };
    }
    // A branch may hold `/`, so try the shortest ref first: main, then feat/x, …
    for (let length = 1; length <= link.refAndPath.length; length++) {
      const ref = link.refAndPath.slice(0, length).join("/");
      const sha = await this.#commit(link.repo, ref);
      if (sha !== undefined) return { ok: true, sha, ref, path: link.refAndPath.slice(length).join("/") };
    }
    return { ok: false, error: `GitHub has no branch or commit ${link.refAndPath[0]} in ${link.repo}.` };
  }

  /** The full sha of a branch, tag or commit, or undefined if GitHub has none by that name. */
  async #commit(repo: string, ref: string): Promise<string | undefined> {
    const result = await this.#api(`repos/${repo}/commits/${encodeURIComponent(ref)}`);
    const sha = result.ok ? (result.body as { sha?: unknown }).sha : undefined;
    return typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
  }

  async #api(endpoint: string): Promise<{ ok: true; body: unknown } | { ok: false; error: string }> {
    const result: GhResult = await this.#gh(["api", endpoint]);
    if (result.code !== 0) return { ok: false, error: (result.stderr.trim() || result.stdout.trim()).split("\n")[0] ?? `gh exited ${result.code}` };
    try {
      return { ok: true, body: JSON.parse(result.stdout) as unknown };
    } catch {
      return { ok: false, error: "GitHub's answer wasn't JSON." };
    }
  }
}

/** A GitHub link to a repo, a folder (`tree/<ref>/<path>`) or a SKILL.md (`blob/<ref>/<path>/SKILL.md`), or undefined. */
function parseLink(link: string): GitHubLink | undefined {
  const bare = link.trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
  if (!bare.startsWith("github.com/")) return undefined;
  const segments = bare.slice("github.com/".length).split("/").map((segment) => decodeURIComponent(segment));
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return undefined;
  const [owner, rawName, kind, ...rest] = segments;
  const name = rawName?.replace(/\.git$/, "");
  if (owner === undefined || name === undefined || !NAME.test(owner) || !NAME.test(name)) return undefined;
  const repo = `${owner}/${name}`;
  if (kind === undefined) return { repo };
  if (kind === "tree" && rest.length > 0) return { repo, refAndPath: rest };
  if (kind === "blob" && rest.length > 1 && rest.at(-1) === "SKILL.md") return { repo, refAndPath: rest.slice(0, -1) };
  return undefined;
}
