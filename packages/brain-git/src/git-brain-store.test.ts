import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { brainContract } from "@software-factory/foreman/testing";
import { GitBrainStore } from "./index.ts";

const run = promisify(execFile);
const roots: string[] = [];

/** A fresh temp folder; the Brain goes in a not-yet-existing folder inside it. */
async function tempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "sf-brain-test-"));
  roots.push(root);
  return root;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await run("git", args, { cwd })).stdout;
}

afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

brainContract("GitBrainStore", async () => new GitBrainStore({ path: join(await tempDir(), "brain") }));

describe("GitBrainStore", () => {
  it("makes a new Brain a git repo whose first commit is the skeleton, authored by the Foreman", async () => {
    const path = join(await tempDir(), "brain");
    const brain = new GitBrainStore({ path });

    await brain.list("");

    expect(await git(path, "log", "--format=%an|%s")).toBe("Software Factory Foreman|Start the Brain\n");
    expect((await git(path, "ls-files")).split("\n").filter(Boolean)).toEqual([
      "decisions/index.md",
      "dossiers/index.md",
      "index.md",
      "lessons/index.md",
      "preferences.md",
      "repos/index.md",
    ]);
    expect(await git(path, "status", "--porcelain")).toBe("");
  });

  it("records each change as one commit with its message", async () => {
    const path = join(await tempDir(), "brain");
    const brain = new GitBrainStore({ path });

    await brain.commit({
      message: "Write the Dossier for Add a dark mode toggle",
      pages: [
        { path: "dossiers/2026-12-04-dark-mode.md", content: "# Dark mode\n" },
        { path: "repos/kobikis/example-app.md", content: "# kobikis/example-app\n" },
      ],
    });

    expect(await git(path, "log", "--format=%s")).toBe("Write the Dossier for Add a dark mode toggle\nStart the Brain\n");
    expect((await git(path, "show", "--name-only", "--format=", "HEAD")).split("\n").filter(Boolean)).toEqual([
      "dossiers/2026-12-04-dark-mode.md",
      "repos/kobikis/example-app.md",
    ]);
    expect(await readFile(join(path, "dossiers/2026-12-04-dark-mode.md"), "utf8")).toBe("# Dark mode\n");
    expect(await git(path, "status", "--porcelain")).toBe("");
  });

  it("makes no commit when a change writes what is already there", async () => {
    const path = join(await tempDir(), "brain");
    const brain = new GitBrainStore({ path });
    const preferences = (await brain.read("preferences.md"))!;

    await brain.commit({ message: "Same again", pages: [{ path: "preferences.md", content: preferences }] });

    expect(await git(path, "log", "--format=%s")).toBe("Start the Brain\n");
  });

  it("opens an existing Brain with its pages and history, without seeding it again", async () => {
    const path = join(await tempDir(), "brain");
    await new GitBrainStore({ path }).commit({
      message: "Prefer small PRs",
      pages: [{ path: "preferences.md", content: "# Preferences\n\n- Small PRs.\n" }],
    });

    const reopened = new GitBrainStore({ path });

    expect(await reopened.read("preferences.md")).toBe("# Preferences\n\n- Small PRs.\n");
    expect(await git(path, "log", "--format=%s")).toBe("Prefer small PRs\nStart the Brain\n");
  });

  it("starts a Brain in an existing empty folder", async () => {
    const path = join(await tempDir(), "brain");
    await mkdir(path);

    expect(await new GitBrainStore({ path }).read("index.md")).toMatch(/^# Brain/);
  });

  it("refuses a folder that has files but isn't a git repo, and leaves it alone", async () => {
    const path = join(await tempDir(), "not-a-brain");
    await mkdir(path);
    await writeFile(join(path, "notes.md"), "mine\n");

    await expect(new GitBrainStore({ path }).read("index.md")).rejects.toThrow(/not a git repo/);
    await expect(readFile(join(path, ".git/HEAD"))).rejects.toThrow();
  });

  it("refuses to read a page that links outside the Brain", async () => {
    const root = await tempDir();
    const path = join(root, "brain");
    const brain = new GitBrainStore({ path });
    await brain.list("");
    await writeFile(join(root, "secret.md"), "secret\n");
    await symlink(join(root, "secret.md"), join(path, "decisions/leak.md"));

    await expect(brain.read("decisions/leak.md")).rejects.toThrow();
  });
});
