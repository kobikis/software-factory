import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ONBOARDING_FILES } from "@software-factory/foreman";
import { git, GitLocalRepos, LocalRepoDocs, LocalRepoHost } from "./index.ts";

// Real git in temp folders: the owner's Local repo `local/notes` under the
// root, with its onboarding files, glossary and ADRs committed on main, and
// the factory's clone of it in a repos folder beside it.

const IDENTITY = ["-c", "user.name=Owner", "-c", "user.email=owner@example.com"];
const REPO = "local/notes";

let base: string;
let folder: string;
let localRepos: GitLocalRepos;

async function commitAll(dir: string, files: Readonly<Record<string, string>>, message: string): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  await git(dir, ["add", "-A"]);
  await git(dir, [...IDENTITY, "commit", "--quiet", "-m", message]);
}

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "sf-local-repo-host-"));
  const root = join(base, "code");
  folder = join(root, "notes");
  await mkdir(folder, { recursive: true });
  await git(folder, ["init", "--quiet", "--initial-branch=main"]);
  await commitAll(
    folder,
    {
      ...Object.fromEntries(Object.values(ONBOARDING_FILES).map((path) => [path, `# ${path}\n`])),
      "GLOSSARY.md": "# Glossary\n\n**Note**: a thing written down.\n",
      "docs/adr/0002-search.md": "# Search\n",
      "docs/adr/0001-storage.md": "# Storage\n",
      "docs/adr/README.txt": "not an ADR\n",
    },
    "Onboard by hand",
  );
  // Uncommitted: the factory never sees it.
  await writeFile(join(folder, "GLOSSARY.md"), "# Glossary, half edited\n");
  localRepos = new GitLocalRepos({ root, home: base, reposDir: join(base, "repos") });
  await localRepos.refresh(REPO);
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

function host(): LocalRepoHost {
  return new LocalRepoHost({ repoDir: (targetRepo) => localRepos.clone(targetRepo), localRepos });
}

describe("LocalRepoHost", () => {
  it("reads files from the default branch of the factory's clone, as committed in the owner's folder", async () => {
    expect(await host().hasFiles(REPO, Object.values(ONBOARDING_FILES))).toBe(true);
    expect(await host().hasFiles(REPO, [ONBOARDING_FILES.runRecipe, "missing.md"])).toBe(false);
    expect(await host().readFile(REPO, "GLOSSARY.md")).toBe("# Glossary\n\n**Note**: a thing written down.\n");
    expect(await host().readFile(REPO, "missing.md")).toBeUndefined();
  });

  it("says a Local repo exists while its folder does, and never offers to create one", async () => {
    expect(await host().repoExists(REPO)).toBe(true);
    expect(await host().repoExists("local/gone")).toBe(false);
    expect(await host().canCreateRepoIn("local")).toBe(false);
    await expect(host().createRepo({ targetRepo: "local/new", description: "New" })).rejects.toThrow(/local repos/);
  });

  it("refuses to deliver anything yet: no pull requests, merges or Checks for local repos", async () => {
    await expect(host().proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "T", body: "B" })).rejects.toThrow(
      /not yet supported for local repos/,
    );
    await expect(host().mergePullRequest(REPO, "1")).rejects.toThrow(/not yet supported for local repos/);
    await expect(host().checks(REPO, "1")).rejects.toThrow(/not yet supported for local repos/);
    await expect(host().closePullRequest(REPO, "1", "no")).rejects.toThrow(/not yet supported for local repos/);
  });
});

describe("LocalRepoDocs", () => {
  it("reads the glossary and the ADRs from the default branch, ADRs in order, linking to the owner's folder", async () => {
    const docs = await new LocalRepoDocs({ repoDir: (targetRepo) => localRepos.clone(targetRepo), localRepos }).read(REPO);

    expect(docs.map((doc) => doc.path)).toEqual(["GLOSSARY.md", "docs/adr/0001-storage.md", "docs/adr/0002-search.md"]);
    expect(docs[0]!.content).toBe("# Glossary\n\n**Note**: a thing written down.\n");
    expect(docs[1]).toMatchObject({ content: "# Storage\n", url: expect.stringMatching(/^file:\/\/.*\/notes\/docs\/adr\/0001-storage\.md$/) });
  });
});
