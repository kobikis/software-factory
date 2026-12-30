import { describe, expect, it } from "vitest";
import type { Repo } from "../ports/index.ts";

export interface RepoContractSubject {
  readonly repo: Repo;
  /** The Target Repo every test works in, as `owner/name`. */
  readonly targetRepo: string;
  /** The Target Repo's default branch, e.g. "main". */
  readonly defaultBranch: string;
  /**
   * Stands in for a Run's work: commits `files` (path to whole content) on
   * `branch`, first creating it from `base` if it doesn't exist. Returns the sha.
   */
  commit(branch: string, subject: string, files: Readonly<Record<string, string>>, base: string): Promise<string>;
}

export interface RepoContractOptions {
  readonly timeout?: number;
}

/**
 * The behaviour every Repo must have. Run it against the in-memory fake and
 * against the git adapter so the fake stays honest.
 */
export function repoContract(
  name: string,
  makeSubject: () => Promise<RepoContractSubject> | RepoContractSubject,
  options: RepoContractOptions = {},
): void {
  const timeout = options.timeout ?? 5_000;
  const integration = "factory/order-1/integration";
  const merge = (repo: Repo, targetRepo: string, from: string) =>
    repo.merge(targetRepo, { from, into: integration, message: `Merge ${from}` });

  describe(`${name} honours the Repo contract`, () => {
    it("creates a branch at the default branch's tip, with nothing of its own yet", { timeout }, async () => {
      const { repo, targetRepo, defaultBranch, commit } = await makeSubject();
      await commit(defaultBranch, "Already on main", { "README.md": "hello\n" }, defaultBranch);

      await repo.createBranch(targetRepo, integration);

      expect(await repo.log(targetRepo, integration)).toEqual([]);
      expect(await repo.log(targetRepo, "factory/no-such-branch")).toEqual([]);
      // A branch cut from main's tip brings nothing of main's along when it lands.
      const work = await commit("factory/order-1/ticket-1", "Work", { "a.ts": "1\n" }, defaultBranch);
      expect(await merge(repo, targetRepo, "factory/order-1/ticket-1")).toMatchObject({
        commits: [{ sha: work, subject: "Work" }],
      });
    });

    it("gives the default branch's latest commit, with what its host gained since", { timeout }, async () => {
      const { repo, targetRepo, defaultBranch, commit } = await makeSubject();
      const first = await commit(defaultBranch, "On main", { "README.md": "hello\n" }, defaultBranch);
      expect(await repo.defaultBranchTip(targetRepo)).toBe(first);

      const second = await commit(defaultBranch, "Pushed later", { "README.md": "hello again\n" }, defaultBranch);

      expect(await repo.defaultBranchTip(targetRepo)).toBe(second);
    });

    it("lands a branch's commits on another with a merge commit, oldest first", { timeout }, async () => {
      const { repo, targetRepo, commit } = await makeSubject();
      await repo.createBranch(targetRepo, integration);
      const first = await commit("factory/order-1/ticket-1", "Add theme tokens", { "src/theme.ts": "dark\n" }, integration);
      const second = await commit("factory/order-1/ticket-1", "Use the tokens", { "src/app.ts": "theme\n" }, integration);

      const outcome = await merge(repo, targetRepo, "factory/order-1/ticket-1");

      const landed = [
        { sha: first, subject: "Add theme tokens" },
        { sha: second, subject: "Use the tokens" },
      ];
      expect(outcome).toEqual({ merged: true, commit: expect.stringMatching(/^[0-9a-f]{7,40}$/), commits: landed });
      expect(await repo.log(targetRepo, integration)).toEqual(landed);
    });

    it("lists only the commits the branch didn't have yet", { timeout }, async () => {
      const { repo, targetRepo, commit } = await makeSubject();
      await repo.createBranch(targetRepo, integration);
      await commit("factory/order-1/ticket-1", "First pass", { "a.ts": "1\n" }, integration);
      await merge(repo, targetRepo, "factory/order-1/ticket-1");
      const retry = await commit("factory/order-1/ticket-1", "Second pass", { "a.ts": "2\n" }, integration);

      const outcome = await merge(repo, targetRepo, "factory/order-1/ticket-1");

      expect(outcome).toMatchObject({ merged: true, commits: [{ sha: retry, subject: "Second pass" }] });
    });

    it("logs a branch's commits that a base branch doesn't have yet, merges and the base's own commits left out", { timeout }, async () => {
      const { repo, targetRepo, commit } = await makeSubject();
      const ticket = "factory/order-1/ticket-1";
      await repo.createBranch(targetRepo, integration);
      await commit(ticket, "First pass", { "a.ts": "1\n" }, integration);
      await merge(repo, targetRepo, ticket);
      const second = await commit(ticket, "Second pass", { "a.ts": "2\n" }, integration);
      const third = await commit(ticket, "Third pass", { "c.ts": "3\n" }, integration);
      await commit("factory/order-1/ticket-2", "Another Ticket", { "b.ts": "1\n" }, integration);
      await merge(repo, targetRepo, "factory/order-1/ticket-2");
      // The Ticket's branch takes the Integration Branch in, as an agent may to resolve a conflict.
      await repo.merge(targetRepo, { from: integration, into: ticket, message: "Take the Integration Branch in" });

      expect(await repo.log(targetRepo, ticket, integration)).toEqual([
        { sha: second, subject: "Second pass" },
        { sha: third, subject: "Third pass" },
      ]);
      expect(await repo.log(targetRepo, "factory/no-such-branch", integration)).toEqual([]);
      await expect(repo.log(targetRepo, ticket, "factory/no-such-base")).rejects.toThrow(/factory\/no-such-base/);
    });

    it("lands nothing, and makes no commit, for a branch with nothing new", { timeout }, async () => {
      const { repo, targetRepo, commit } = await makeSubject();
      await repo.createBranch(targetRepo, integration);
      await commit("factory/order-1/ticket-1", "Only pass", { "a.ts": "1\n" }, integration);
      const first = await merge(repo, targetRepo, "factory/order-1/ticket-1");

      const again = await merge(repo, targetRepo, "factory/order-1/ticket-1");

      expect(first).toMatchObject({ merged: true });
      expect(again).toEqual({ merged: true, commit: first.merged ? first.commit : "", commits: [] });
    });

    it("lands branches that changed different files, each on top of the last", { timeout }, async () => {
      const { repo, targetRepo, commit } = await makeSubject();
      await repo.createBranch(targetRepo, integration);
      await commit("factory/order-1/ticket-1", "Header toggle", { "src/header.ts": "toggle\n" }, integration);
      await commit("factory/order-1/ticket-2", "Persist the choice", { "src/store.ts": "save\n" }, integration);

      expect(await merge(repo, targetRepo, "factory/order-1/ticket-1")).toMatchObject({ merged: true });
      expect(await merge(repo, targetRepo, "factory/order-1/ticket-2")).toMatchObject({ merged: true });

      expect((await repo.log(targetRepo, integration)).map((commit) => commit.subject)).toEqual([
        "Header toggle",
        "Persist the choice",
      ]);
    });

    it("refuses a merge that conflicts, names the files and changes nothing", { timeout }, async () => {
      const { repo, targetRepo, commit } = await makeSubject();
      await repo.createBranch(targetRepo, integration);
      await commit("factory/order-1/ticket-1", "Dark by default", { "src/theme.ts": "dark\n", "a.ts": "a\n" }, integration);
      await commit("factory/order-1/ticket-2", "Light by default", { "src/theme.ts": "light\n", "b.ts": "b\n" }, integration);
      await merge(repo, targetRepo, "factory/order-1/ticket-1");
      const before = await repo.log(targetRepo, integration);

      const outcome = await merge(repo, targetRepo, "factory/order-1/ticket-2");

      expect(outcome).toEqual({ merged: false, conflicts: ["src/theme.ts"] });
      expect(await repo.log(targetRepo, integration)).toEqual(before);
    });

    it("never writes the default branch", { timeout }, async () => {
      const { repo, targetRepo, defaultBranch, commit } = await makeSubject();
      await commit("factory/order-1/ticket-1", "Sneak onto main", { "a.ts": "1\n" }, defaultBranch);

      await expect(repo.createBranch(targetRepo, defaultBranch)).rejects.toThrow(/default branch/);
      await expect(
        repo.merge(targetRepo, { from: "factory/order-1/ticket-1", into: defaultBranch, message: "Merge" }),
      ).rejects.toThrow(/default branch/);

      // main never got the commit, so it still lands on a branch cut from main.
      await repo.createBranch(targetRepo, integration);
      expect(await merge(repo, targetRepo, "factory/order-1/ticket-1")).toMatchObject({
        commits: [{ subject: "Sneak onto main" }],
      });
    });

    it("brings what main gained since the branch was cut onto it, and nothing when main has nothing new", { timeout }, async () => {
      const { repo, targetRepo, defaultBranch, commit } = await makeSubject();
      await repo.createBranch(targetRepo, integration);
      await commit("factory/order-1/ticket-1", "Header toggle", { "src/header.ts": "toggle\n" }, integration);
      await merge(repo, targetRepo, "factory/order-1/ticket-1");
      const nothingNew = await repo.mergeDefaultBranch(targetRepo, integration, "Merge main");
      expect(nothingNew).toMatchObject({ merged: true, commits: [] });
      const merged = await commit(defaultBranch, "Another Order's work", { "src/footer.ts": "footer\n" }, defaultBranch);

      const outcome = await repo.mergeDefaultBranch(targetRepo, integration, "Merge main into the Integration Branch");

      expect(outcome).toEqual({
        merged: true,
        commit: expect.stringMatching(/^[0-9a-f]{7,40}$/),
        commits: [{ sha: merged, subject: "Another Order's work" }],
      });
      // Main's commits are main's: the branch still has only its own work beyond main.
      expect((await repo.log(targetRepo, integration)).map((summary) => summary.subject)).toEqual(["Header toggle"]);
    });

    it("refuses to bring in main when it conflicts with the branch, names the files and changes nothing", { timeout }, async () => {
      const { repo, targetRepo, defaultBranch, commit } = await makeSubject();
      await repo.createBranch(targetRepo, integration);
      await commit("factory/order-1/ticket-1", "Dark by default", { "src/theme.ts": "dark\n" }, integration);
      await merge(repo, targetRepo, "factory/order-1/ticket-1");
      await commit(defaultBranch, "Light by default", { "src/theme.ts": "light\n" }, defaultBranch);
      const before = await repo.log(targetRepo, integration);

      const outcome = await repo.mergeDefaultBranch(targetRepo, integration, "Merge main");

      expect(outcome).toEqual({ merged: false, conflicts: ["src/theme.ts"] });
      expect(await repo.log(targetRepo, integration)).toEqual(before);
      await expect(repo.mergeDefaultBranch(targetRepo, defaultBranch, "Merge main")).rejects.toThrow(/default branch/);
    });

    it("refreshes a Ticket's branch on the Integration Branch with one merge commit, its own work still all it has beyond it", { timeout }, async () => {
      const { repo, targetRepo, commit } = await makeSubject();
      const ticket = "factory/order-1/ticket-2";
      await repo.createBranch(targetRepo, integration);
      const own = await commit(ticket, "Persist the choice", { "src/store.ts": "save\n" }, integration);
      await commit("factory/order-1/ticket-1", "Header toggle", { "src/header.ts": "toggle\n" }, integration);
      await merge(repo, targetRepo, "factory/order-1/ticket-1");

      const outcome = await repo.refreshBranch(targetRepo, ticket, integration, "Merge the Integration Branch");

      expect(outcome).toEqual({
        merged: true,
        commit: expect.stringMatching(/^[0-9a-f]{7,40}$/),
        commits: [expect.objectContaining({ subject: "Header toggle" })],
      });
      expect(await repo.readFile(targetRepo, ticket, "src/header.ts")).toBe("toggle\n");
      expect(await repo.log(targetRepo, ticket, integration)).toEqual([{ sha: own, subject: "Persist the choice" }]);
      // Refreshed, it lands without a conflict, and only its own work is new on the Integration Branch.
      expect(await merge(repo, targetRepo, ticket)).toMatchObject({ merged: true, commits: [{ sha: own, subject: "Persist the choice" }] });
    });

    it("refreshes and lands a branch only from the commit asked for, and changes nothing otherwise", { timeout }, async () => {
      const { repo, targetRepo, commit } = await makeSubject();
      const ticket = "factory/order-1/ticket-1";
      await repo.createBranch(targetRepo, integration);
      const reviewed = await commit(ticket, "Reviewed", { "a.ts": "1\n" }, integration);
      const later = await commit(ticket, "Added later", { "a.ts": "2\n" }, integration);

      await expect(repo.refreshBranch(targetRepo, ticket, integration, "Merge", reviewed)).rejects.toThrow(/as when it was reviewed/);
      await expect(repo.merge(targetRepo, { from: ticket, into: integration, message: "Merge", at: reviewed })).rejects.toThrow(/as when it was reviewed/);
      expect(await repo.log(targetRepo, integration)).toEqual([]);

      expect(await repo.refreshBranch(targetRepo, ticket, integration, "Merge", later)).toMatchObject({ merged: true, commit: later });
      expect(await repo.merge(targetRepo, { from: ticket, into: integration, message: "Merge", at: later })).toMatchObject({ merged: true });
    });

    it("makes no commit refreshing a branch that already has everything of the Integration Branch", { timeout }, async () => {
      const { repo, targetRepo, commit } = await makeSubject();
      const ticket = "factory/order-1/ticket-1";
      await repo.createBranch(targetRepo, integration);
      const own = await commit(ticket, "Only pass", { "a.ts": "1\n" }, integration);

      expect(await repo.refreshBranch(targetRepo, ticket, integration, "Merge")).toEqual({ merged: true, commit: own, commits: [] });
      expect(await repo.log(targetRepo, ticket, integration)).toEqual([{ sha: own, subject: "Only pass" }]);
    });

    it("refuses a refresh that conflicts, names the files and leaves the branch as it was", { timeout }, async () => {
      const { repo, targetRepo, defaultBranch, commit } = await makeSubject();
      const ticket = "factory/order-1/ticket-2";
      await repo.createBranch(targetRepo, integration);
      const own = await commit(ticket, "Light by default", { "src/theme.ts": "light\n", "b.ts": "b\n" }, integration);
      await commit("factory/order-1/ticket-1", "Dark by default", { "src/theme.ts": "dark\n", "a.ts": "a\n" }, integration);
      await merge(repo, targetRepo, "factory/order-1/ticket-1");

      const outcome = await repo.refreshBranch(targetRepo, ticket, integration, "Merge");

      expect(outcome).toEqual({ merged: false, conflicts: ["src/theme.ts"] });
      expect(await repo.log(targetRepo, ticket, integration)).toEqual([{ sha: own, subject: "Light by default" }]);
      expect(await repo.readFile(targetRepo, ticket, "src/theme.ts")).toBe("light\n");
      await expect(repo.refreshBranch(targetRepo, defaultBranch, integration, "Merge")).rejects.toThrow(/default branch/);
      await expect(repo.refreshBranch(targetRepo, "factory/order-1/ticket-9", integration, "Merge")).rejects.toThrow(/ticket-9/);
      await expect(repo.refreshBranch(targetRepo, ticket, "factory/order-1/no-such-integration", "Merge")).rejects.toThrow(/no-such-integration/);
    });

    it("refuses to merge a branch that doesn't exist", { timeout }, async () => {
      const { repo, targetRepo } = await makeSubject();
      await repo.createBranch(targetRepo, integration);

      await expect(merge(repo, targetRepo, "factory/order-1/ticket-9")).rejects.toThrow(/ticket-9/);
    });

    it("commits the Foreman's own files on a branch cut from main, and on top of it the next time", { timeout }, async () => {
      const { repo, targetRepo, defaultBranch, commit } = await makeSubject();
      await commit(defaultBranch, "Agent instructions", { "CLAUDE.md": "# App\n" }, defaultBranch);
      const branch = "factory/order-1/lesson-1";

      const first = await repo.commitFiles(targetRepo, { branch, message: "Add a lesson: one", files: { "CLAUDE.md": "# App\n\n## One\n" } });
      const second = await repo.commitFiles(targetRepo, { branch, message: "Add a lesson: two", files: { "docs/two.md": "two\n" } });

      expect(first.subject).toBe("Add a lesson: one");
      expect(await repo.log(targetRepo, branch)).toEqual([first, second]);
      // The branch's CLAUDE.md is the committed content: another branch that changed it differently conflicts.
      await repo.createBranch(targetRepo, integration);
      await commit("factory/order-1/ticket-1", "Other instructions", { "CLAUDE.md": "# Other\n" }, integration);
      await merge(repo, targetRepo, "factory/order-1/ticket-1");
      expect(await merge(repo, targetRepo, branch)).toEqual({ merged: false, conflicts: ["CLAUDE.md"] });
      await expect(repo.commitFiles(targetRepo, { branch: defaultBranch, message: "Sneak", files: { "a.md": "a\n" } })).rejects.toThrow(
        /default branch/,
      );
    });

    it("reads a file as it is at a branch's tip, and nothing for a file or branch it doesn't have", { timeout }, async () => {
      const { repo, targetRepo, defaultBranch, commit } = await makeSubject();
      await commit(defaultBranch, "Recipe", { "docs/recipe.md": "# Old\n" }, defaultBranch);
      await commit("factory/order-1/devops-1", "Onboard", { "docs/recipe.md": "# New\n" }, defaultBranch);
      await commit("factory/order-1/devops-1", "More", { "other.md": "other\n" }, defaultBranch);

      expect(await repo.readFile(targetRepo, "factory/order-1/devops-1", "docs/recipe.md")).toBe("# New\n");
      expect(await repo.readFile(targetRepo, defaultBranch, "docs/recipe.md")).toBe("# Old\n");
      expect(await repo.readFile(targetRepo, "factory/order-1/devops-1", "missing.md")).toBeUndefined();
      expect(await repo.readFile(targetRepo, "factory/no-such-branch", "docs/recipe.md")).toBeUndefined();
    });

    it("names a branch's tip commit, the merge commit a landing made included, and nothing for a branch it doesn't have", { timeout }, async () => {
      const { repo, targetRepo, commit } = await makeSubject();
      await repo.createBranch(targetRepo, integration);
      const work = await commit("factory/order-1/ticket-1", "Work", { "a.ts": "1\n" }, integration);

      expect(await repo.tip(targetRepo, "factory/order-1/ticket-1")).toBe(work);
      const landed = await merge(repo, targetRepo, "factory/order-1/ticket-1");
      if (!landed.merged) throw new Error("expected the work to land");
      expect(await repo.tip(targetRepo, integration)).toBe(landed.commit);
      expect(await repo.tip(targetRepo, "factory/no-such-branch")).toBeUndefined();
    });

    it("names the files the given commits changed, each once, and nothing for no commits", { timeout }, async () => {
      const { repo, targetRepo, commit } = await makeSubject();
      await repo.createBranch(targetRepo, integration);
      await commit(integration, "Someone else's work", { "src/other.ts": "other\n" }, integration);
      const first = await commit("factory/order-1/ticket-1", "Toggle", { "src/toggle.ts": "1\n", "src/toggle.test.ts": "t\n" }, integration);
      const second = await commit("factory/order-1/ticket-1", "Fix toggle", { "src/toggle.ts": "2\n" }, integration);

      expect([...(await repo.changedFiles(targetRepo, [first, second]))].sort()).toEqual(["src/toggle.test.ts", "src/toggle.ts"]);
      expect(await repo.changedFiles(targetRepo, [second])).toEqual(["src/toggle.ts"]);
      expect(await repo.changedFiles(targetRepo, [])).toEqual([]);
    });

    it("deletes every branch under a prefix, and nothing else", { timeout }, async () => {
      const { repo, targetRepo, defaultBranch, commit } = await makeSubject();
      await repo.createBranch(targetRepo, integration);
      await commit("factory/order-1/ticket-1", "Work", { "a.ts": "1\n" }, integration);
      await commit("factory/order-10/ticket-1", "Another Order's work", { "b.ts": "1\n" }, defaultBranch);
      await commit("factory/order-2/ticket-1", "Another Order's work", { "c.ts": "1\n" }, defaultBranch);

      const outcome = await repo.deleteBranches(targetRepo, "factory/order-1");

      expect([...outcome.deleted].sort()).toEqual([integration, "factory/order-1/ticket-1"]);
      expect(outcome.failed).toEqual([]);
      expect(await repo.readFile(targetRepo, "factory/order-1/ticket-1", "a.ts")).toBeUndefined();
      expect(await repo.log(targetRepo, "factory/order-1/ticket-1")).toEqual([]);
      expect(await repo.readFile(targetRepo, "factory/order-10/ticket-1", "b.ts")).toBe("1\n");
      expect(await repo.readFile(targetRepo, "factory/order-2/ticket-1", "c.ts")).toBe("1\n");
      expect(await repo.deleteBranches(targetRepo, "factory/order-1")).toEqual({ deleted: [], failed: [] });
    });

    it("refuses a prefix that would reach the default branch or every branch", { timeout }, async () => {
      const { repo, targetRepo, defaultBranch } = await makeSubject();
      for (const prefix of ["", defaultBranch, "factory", "factory/"]) {
        await expect(repo.deleteBranches(targetRepo, prefix), prefix).rejects.toThrow();
      }
    });
  });
}
