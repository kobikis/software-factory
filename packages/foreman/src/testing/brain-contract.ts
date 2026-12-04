import { describe, expect, it } from "vitest";
import type { BrainStore } from "../ports/index.ts";

export interface BrainContractOptions {
  readonly timeout?: number;
}

/**
 * The behaviour every BrainStore must have. Run it against the in-memory fake
 * and against each real adapter so the fake stays honest. `makeStore` must
 * return a new, empty Brain each time.
 */
export function brainContract(
  name: string,
  makeStore: () => Promise<BrainStore> | BrainStore,
  options: BrainContractOptions = {},
): void {
  const timeout = options.timeout ?? 10_000;

  describe(`${name} honours the BrainStore contract`, () => {
    it("starts with an index, decisions, per-repo pages, Dossiers, lessons and preferences", { timeout }, async () => {
      const brain = await makeStore();

      expect(await brain.list("")).toEqual([
        "decisions/index.md",
        "dossiers/index.md",
        "index.md",
        "lessons/index.md",
        "preferences.md",
        "repos/index.md",
      ]);
      const index = await brain.read("index.md");
      expect(index).toMatch(/^# Brain/);
      for (const link of ["decisions/index.md", "repos/index.md", "dossiers/index.md", "lessons/index.md", "preferences.md"]) {
        expect(index).toContain(`](${link})`);
      }
    });

    it("reads back the pages a commit wrote, and nothing for a page that isn't there", { timeout }, async () => {
      const brain = await makeStore();

      await brain.commit({
        message: "Write a Dossier",
        pages: [
          { path: "dossiers/2026-12-04-dark-mode.md", content: "# Dark mode\n" },
          { path: "repos/kobikis/example-app.md", content: "# kobikis/example-app\n" },
        ],
      });

      expect(await brain.read("dossiers/2026-12-04-dark-mode.md")).toBe("# Dark mode\n");
      expect(await brain.read("repos/kobikis/example-app.md")).toBe("# kobikis/example-app\n");
      expect(await brain.read("dossiers/missing.md")).toBeUndefined();
    });

    it("replaces a page when a later commit writes it again", { timeout }, async () => {
      const brain = await makeStore();
      await brain.commit({ message: "First", pages: [{ path: "preferences.md", content: "one\n" }] });

      await brain.commit({ message: "Second", pages: [{ path: "preferences.md", content: "two\n" }] });

      expect(await brain.read("preferences.md")).toBe("two\n");
    });

    it("lists every page under a folder, nested ones too, sorted by path", { timeout }, async () => {
      const brain = await makeStore();
      await brain.commit({
        message: "Repo pages",
        pages: [
          { path: "repos/kobikis/zeta.md", content: "# zeta\n" },
          { path: "repos/acme/app.md", content: "# app\n" },
        ],
      });

      expect(await brain.list("repos")).toEqual(["repos/acme/app.md", "repos/index.md", "repos/kobikis/zeta.md"]);
      expect(await brain.list("repos/")).toEqual(await brain.list("repos"));
      expect(await brain.list("nothing-here")).toEqual([]);
    });

    it.each(["../outside.md", "/etc/passwd.md", "dossiers/../../outside.md", ".git/config.md", "notes.txt", "", "a//b.md"])(
      "refuses the path %j, so nothing is read or written outside the Brain's pages",
      { timeout },
      async (path) => {
        const brain = await makeStore();

        await expect(brain.commit({ message: "Escape", pages: [{ path, content: "x" }] })).rejects.toThrow();
        await expect(brain.read(path)).rejects.toThrow();
      },
    );

    it("refuses to list outside the Brain", { timeout }, async () => {
      const brain = await makeStore();

      await expect(brain.list("..")).rejects.toThrow();
      await expect(brain.list(".git")).rejects.toThrow();
    });

    it("writes nothing when one page of a commit is refused", { timeout }, async () => {
      const brain = await makeStore();

      await expect(
        brain.commit({
          message: "Half bad",
          pages: [
            { path: "decisions/0001-ok.md", content: "# ok\n" },
            { path: "../bad.md", content: "x" },
          ],
        }),
      ).rejects.toThrow();

      expect(await brain.read("decisions/0001-ok.md")).toBeUndefined();
    });

    it("refuses a commit without a message or without pages", { timeout }, async () => {
      const brain = await makeStore();

      await expect(brain.commit({ message: " ", pages: [{ path: "preferences.md", content: "x" }] })).rejects.toThrow();
      await expect(brain.commit({ message: "Nothing", pages: [] })).rejects.toThrow();
    });
  });
}
