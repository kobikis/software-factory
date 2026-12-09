import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { GhExec } from "./gh.ts";
import { GitHubSkillSource } from "./index.ts";

interface FakeFile {
  readonly text: string;
  readonly mode?: string;
}

/**
 * A GitHub that answers the REST endpoints the Skill source reads, for one
 * repo (`acme/skills`): the repo, a commit by branch or sha, the recursive
 * tree at a commit and each blob. Branches may hold `/`.
 */
function gitHub(commits: Record<string, Record<string, string | FakeFile>>, branches: Record<string, string>, options: { truncated?: boolean } = {}) {
  const calls: string[] = [];
  const blobs = new Map<string, string>();
  const reply = (body: unknown) => ({ code: 0, stdout: JSON.stringify(body), stderr: "" });
  const notFound = { code: 1, stdout: '{"message":"Not Found","status":"404"}', stderr: "gh: Not Found (HTTP 404)" };
  const gh: GhExec = async (args) => {
    const endpoint = args[1] ?? "";
    calls.push(endpoint);
    if (args[0] !== "api") return { code: 1, stdout: "", stderr: `unexpected: gh ${args.join(" ")}` };
    if (endpoint === "repos/acme/skills") return reply({ full_name: "acme/skills", default_branch: "main" });
    const commit = /^repos\/acme\/skills\/commits\/(.+)$/.exec(endpoint)?.[1];
    if (commit !== undefined) {
      const sha = branches[decodeURIComponent(commit)] ?? (commit in commits ? commit : undefined);
      return sha === undefined ? { code: 1, stdout: '{"message":"No commit found for SHA: x","status":"422"}', stderr: "gh: No commit found (HTTP 422)" } : reply({ sha });
    }
    const tree = /^repos\/acme\/skills\/git\/trees\/([0-9a-f]+)\?recursive=1$/.exec(endpoint)?.[1];
    if (tree !== undefined) {
      const files = commits[tree];
      if (files === undefined) return notFound;
      const entries = Object.entries(files).flatMap(([path, file]) => {
        const text = typeof file === "string" ? file : file.text;
        const sha = createHash("sha1").update(`${tree}:${path}`).digest("hex");
        blobs.set(sha, text);
        const folders = path.split("/").slice(0, -1).map((_, index, parts) => ({ path: parts.slice(0, index + 1).join("/"), type: "tree", mode: "040000", sha: "t" }));
        return [...folders, { path, type: "blob", mode: typeof file === "string" ? "100644" : (file.mode ?? "100644"), size: Buffer.byteLength(text), sha }];
      });
      return reply({ sha: tree, tree: entries, truncated: options.truncated === true });
    }
    const blob = /^repos\/acme\/skills\/git\/blobs\/([0-9a-f]+)$/.exec(endpoint)?.[1];
    if (blob !== undefined && blobs.has(blob)) return reply({ sha: blob, encoding: "base64", content: Buffer.from(blobs.get(blob)!).toString("base64") });
    return notFound;
  };
  return { gh, calls };
}

const MAIN = "a".repeat(40);
const OLD = "b".repeat(40);
const SKILL = "---\nname: trip-planner\ndescription: Plans trips.\n---\n";

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

describe("GitHubSkillSource fetches a Skill with the factory's own gh", () => {
  it("resolves a folder link on a branch to its SKILL.md, pinned to the branch's commit, with every file and its executable bit", async () => {
    const { gh } = gitHub(
      { [MAIN]: { "trip-planner/SKILL.md": SKILL, "trip-planner/run.sh": { text: "echo\n", mode: "100755" }, "other/README.md": "x" } },
      { main: MAIN },
    );

    const result = await new GitHubSkillSource({ gh }).fetch("https://github.com/acme/skills/tree/main/trip-planner");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skill.origin).toEqual({
      kind: "github",
      repo: "acme/skills",
      path: "trip-planner",
      commit: MAIN,
      url: `https://github.com/acme/skills/tree/${MAIN}/trip-planner`,
    });
    expect(result.skill.files.map((file) => [file.path, text(file.bytes), file.executable === true])).toEqual([
      ["SKILL.md", SKILL, false],
      ["run.sh", "echo\n", true],
    ]);
  });

  it("finds the one SKILL.md in a whole repo, at its default branch", async () => {
    const { gh } = gitHub({ [MAIN]: { "README.md": "# Skills\n", "skills/trip-planner/SKILL.md": SKILL, "skills/trip-planner/ref.md": "r" } }, { main: MAIN });

    for (const link of ["https://github.com/acme/skills", "https://github.com/acme/skills.git", "github.com/acme/skills/"]) {
      const result = await new GitHubSkillSource({ gh }).fetch(link);

      expect(result.ok && result.skill.origin.path, link).toBe("skills/trip-planner");
      expect(result.ok && result.skill.files.map((file) => file.path), link).toEqual(["SKILL.md", "ref.md"]);
    }
  });

  it("reads the commit asked for, not the branch's newest", async () => {
    const { gh } = gitHub({ [MAIN]: { "SKILL.md": "new" }, [OLD]: { "SKILL.md": SKILL } }, { main: MAIN });

    const result = await new GitHubSkillSource({ gh }).fetch("https://github.com/acme/skills/tree/main", OLD);

    expect(result.ok && result.skill.origin.commit).toBe(OLD);
    expect(result.ok && text(result.skill.files[0]!.bytes)).toBe(SKILL);
  });

  it("takes a pinned folder link as a fetch returned it, and a branch with a slash in it", async () => {
    const { gh } = gitHub({ [MAIN]: { "a/SKILL.md": SKILL } }, { "feat/skills": MAIN });

    const pinned = await new GitHubSkillSource({ gh }).fetch(`https://github.com/acme/skills/tree/${MAIN}/a`, MAIN);
    const slashed = await new GitHubSkillSource({ gh }).fetch("https://github.com/acme/skills/tree/feat/skills/a");

    expect(pinned.ok && pinned.skill.origin.url).toBe(`https://github.com/acme/skills/tree/${MAIN}/a`);
    expect(slashed.ok && slashed.skill.origin.path).toBe("a");
  });

  it("takes a link to the SKILL.md itself", async () => {
    const { gh } = gitHub({ [MAIN]: { "a/SKILL.md": SKILL } }, { main: MAIN });

    const result = await new GitHubSkillSource({ gh }).fetch("https://github.com/acme/skills/blob/main/a/SKILL.md");

    expect(result.ok && result.skill.origin.path).toBe("a");
  });

  it("refuses a link with no SKILL.md or several, listing what it found", async () => {
    const { gh } = gitHub({ [MAIN]: { "a/SKILL.md": SKILL, "b/SKILL.md": SKILL, "docs/x.md": "x" } }, { main: MAIN });
    const source = new GitHubSkillSource({ gh });

    const several = await source.fetch("https://github.com/acme/skills");
    const none = await source.fetch("https://github.com/acme/skills/tree/main/docs");

    expect(several).toEqual({ ok: false, error: expect.stringMatching(/several SKILL\.md.*a\/SKILL\.md, b\/SKILL\.md/) });
    expect(none).toEqual({ ok: false, error: expect.stringMatching(/No SKILL\.md in https:\/\/github\.com\/acme\/skills\/tree\/main\/docs\. Found x\.md/) });
  });

  it("refuses a Skill over the limits before downloading any file", async () => {
    const { gh, calls } = gitHub({ [MAIN]: { "SKILL.md": SKILL, "big.md": "x".repeat(1024 * 1024) } }, { main: MAIN });

    const result = await new GitHubSkillSource({ gh }).fetch("https://github.com/acme/skills");

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/at most 1 MB/) });
    expect(calls.some((call) => call.includes("/git/blobs/"))).toBe(false);
  });

  it("refuses a Skill with a link (symlink) in it, and skips dot-files without downloading them", async () => {
    const { gh, calls } = gitHub({ [MAIN]: { "SKILL.md": SKILL, ".github/workflows/ci.yml": "on: push", "ln": { text: "/etc/passwd", mode: "120000" } } }, { main: MAIN });
    const { gh: clean, calls: cleanCalls } = gitHub({ [MAIN]: { "SKILL.md": SKILL, ".gitignore": "x" } }, { main: MAIN });

    const linked = await new GitHubSkillSource({ gh }).fetch("https://github.com/acme/skills");
    const dotted = await new GitHubSkillSource({ gh: clean }).fetch("https://github.com/acme/skills");

    expect(linked).toEqual({ ok: false, error: expect.stringMatching(/ln is a link/) });
    expect(calls.some((call) => call.includes("/git/blobs/"))).toBe(false);
    expect(dotted.ok && dotted.skill.files.map((file) => file.path)).toEqual(["SKILL.md"]);
    expect(cleanCalls.filter((call) => call.includes("/git/blobs/"))).toHaveLength(1);
  });

  it("refuses links that aren't GitHub repos, and says so when GitHub has nothing there", async () => {
    const { gh } = gitHub({ [MAIN]: { "SKILL.md": SKILL } }, { main: MAIN });
    const source = new GitHubSkillSource({ gh });

    for (const link of ["https://gitlab.com/acme/skills", "acme", "https://github.com/acme/../etc", "https://github.com/acme/skills/pulls/3"]) {
      expect(await source.fetch(link), link).toEqual({ ok: false, error: expect.stringMatching(/GitHub link/) });
    }
    expect(await source.fetch("https://github.com/acme/skills/tree/nope/x")).toEqual({ ok: false, error: expect.stringMatching(/GitHub has no branch or commit/) });
    expect(await source.fetch("https://github.com/acme/missing")).toEqual({ ok: false, error: expect.stringMatching(/can't read acme\/missing/) });
  });

  it("refuses a tree GitHub cut short, rather than miss files", async () => {
    const { gh } = gitHub({ [MAIN]: { "SKILL.md": SKILL } }, { main: MAIN }, { truncated: true });

    expect(await new GitHubSkillSource({ gh }).fetch("https://github.com/acme/skills")).toEqual({ ok: false, error: expect.stringMatching(/too big/) });
  });
});
