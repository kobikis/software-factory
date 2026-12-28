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
      await expect(brain.commit({ message: "Nothing", pages: [], files: [] })).rejects.toThrow();
    });

    it("keeps the Skill Library's files as bytes under skills/, any kind of file, with pages in the same commit", { timeout }, async () => {
      const brain = await makeStore();
      const script = new TextEncoder().encode("#!/bin/sh\necho hi\n");
      const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);

      await brain.commit({
        message: "Add Skill trip-planner",
        pages: [],
        files: [
          { path: "skills/trip-planner/SKILL.md", bytes: new TextEncoder().encode("---\nname: trip-planner\n---\n") },
          { path: "skills/trip-planner/scripts/run.sh", bytes: script },
          { path: "skills/trip-planner/assets/__logo.png", bytes: image },
          { path: "skills/trip-planner.json", bytes: new TextEncoder().encode("{}\n") },
        ],
      });

      expect(await brain.listFiles("skills")).toEqual([
        "skills/trip-planner.json",
        "skills/trip-planner/SKILL.md",
        "skills/trip-planner/assets/__logo.png",
        "skills/trip-planner/scripts/run.sh",
      ]);
      expect(await brain.listFiles("skills/trip-planner/scripts")).toEqual(["skills/trip-planner/scripts/run.sh"]);
      expect(await brain.listFiles("skills/nothing-here")).toEqual([]);
      expect(await brain.readFile("skills/trip-planner/scripts/run.sh")).toEqual(script);
      expect(await brain.readFile("skills/trip-planner/assets/__logo.png")).toEqual(image);
      expect(await brain.readFile("skills/missing.json")).toBeUndefined();
      // A markdown file in the library is a page too, which the Brain browser shows.
      expect(await brain.read("skills/trip-planner/SKILL.md")).toBe("---\nname: trip-planner\n---\n");
    });

    it("keeps each Skill Library file's executable bit, which a later write of the file sets again", { timeout }, async () => {
      const brain = await makeStore();
      const bytes = (text: string) => new TextEncoder().encode(text);
      await brain.commit({
        message: "Add Skill trip-planner",
        pages: [],
        files: [
          { path: "skills/trip-planner/SKILL.md", bytes: bytes("---\nname: trip-planner\n---\n") },
          { path: "skills/trip-planner/tools/fetch", bytes: bytes("echo hi\n"), executable: true },
          { path: "skills/trip-planner/tools/plain", bytes: bytes("echo hi\n"), executable: false },
        ],
      });

      expect(await brain.executableFiles("skills")).toEqual(["skills/trip-planner/tools/fetch"]);
      expect(await brain.executableFiles("skills/trip-planner/tools")).toEqual(["skills/trip-planner/tools/fetch"]);
      expect(await brain.executableFiles("skills/other")).toEqual([]);

      await brain.commit({
        message: "Update Skill trip-planner",
        pages: [],
        files: [
          { path: "skills/trip-planner/tools/fetch", bytes: bytes("echo hi\n") },
          { path: "skills/trip-planner/tools/plain", bytes: bytes("echo hi\n"), executable: true },
        ],
      });

      expect(await brain.executableFiles("skills")).toEqual(["skills/trip-planner/tools/plain"]);

      await brain.commit({ message: "Remove a tool", pages: [], remove: ["skills/trip-planner/tools/plain"] });

      expect(await brain.executableFiles("skills")).toEqual([]);
    });

    it.each(["preferences.md", "notes.txt", "skills", "skills/../outside.sh", "skills/.git/config", "skills/a//b.sh", "/skills/a.sh", "skills/.hidden"])(
      "refuses the file path %j: the Brain keeps files only inside skills/",
      { timeout },
      async (path) => {
        const brain = await makeStore();

        await expect(brain.commit({ message: "Escape", pages: [], files: [{ path, bytes: new Uint8Array([1]) }] })).rejects.toThrow();
        await expect(brain.readFile(path)).rejects.toThrow();
      },
    );

    it("deletes Skill Library files in a commit, writing others in the same one", { timeout }, async () => {
      const brain = await makeStore();
      const bytes = (text: string) => new TextEncoder().encode(text);
      await brain.commit({
        message: "Add Skill trip-planner",
        pages: [],
        files: [
          { path: "skills/trip-planner/SKILL.md", bytes: bytes("v1\n") },
          { path: "skills/trip-planner/reference/cities.md", bytes: bytes("# Cities\n") },
          { path: "skills/trip-planner/scripts/run.sh", bytes: bytes("echo\n") },
          { path: "skills/trip-planner.json", bytes: bytes("{}\n") },
        ],
      });

      await brain.commit({
        message: "Update Skill trip-planner",
        pages: [],
        files: [{ path: "skills/trip-planner/SKILL.md", bytes: bytes("v2\n") }],
        remove: ["skills/trip-planner/reference/cities.md", "skills/trip-planner/scripts/run.sh"],
      });

      expect(await brain.listFiles("skills")).toEqual(["skills/trip-planner.json", "skills/trip-planner/SKILL.md"]);
      expect(await brain.readFile("skills/trip-planner/reference/cities.md")).toBeUndefined();
      expect(await brain.read("skills/trip-planner/reference/cities.md")).toBeUndefined();
      expect(await brain.list("skills")).toEqual(["skills/trip-planner/SKILL.md"]);
      expect(new TextDecoder().decode(await brain.readFile("skills/trip-planner/SKILL.md"))).toBe("v2\n");

      await brain.commit({ message: "Remove Skill trip-planner", pages: [], remove: ["skills/trip-planner.json", "skills/trip-planner/SKILL.md"] });

      expect(await brain.listFiles("skills")).toEqual([]);
    });

    it("deletes a lesson's page, writing the lessons index in the same commit", { timeout }, async () => {
      const brain = await makeStore();
      const index = (await brain.read("lessons/index.md"))!;
      await brain.commit({ message: "Learn", pages: [{ path: "lessons/2026-12-04-old.md", content: "# Old\n" }, { path: "lessons/2026-12-04-kept.md", content: "# Kept\n" }] });

      await brain.commit({ message: "Retire", pages: [{ path: "lessons/index.md", content: `${index}\nChanged.\n` }], remove: ["lessons/2026-12-04-old.md"] });

      expect(await brain.read("lessons/2026-12-04-old.md")).toBeUndefined();
      expect(await brain.list("lessons")).toEqual(["lessons/2026-12-04-kept.md", "lessons/index.md"]);
      expect(await brain.read("lessons/index.md")).toBe(`${index}\nChanged.\n`);
    });

    it.each([
      "preferences.md",
      "skills",
      "skills/../outside.sh",
      "/skills/a.sh",
      "lessons/index.md",
      "lessons/Index.md",
      "lessons",
      "lessons/../preferences.md",
      "lessons/2026/old.md",
      "lessons/old.txt",
      "dossiers/2026-12-04-old.md",
      "decisions/0001-old.md",
    ])("refuses to delete %j: the Brain deletes only Skill Library files and lessons", { timeout }, async (path) => {
      const brain = await makeStore();
      const before = await brain.read("preferences.md");

      await expect(brain.commit({ message: "Delete", pages: [], remove: [path] })).rejects.toThrow();
      expect(await brain.read("preferences.md")).toBe(before);
    });

    it("refuses a change that both writes and deletes a path", { timeout }, async () => {
      const brain = await makeStore();
      const file = { path: "skills/a.json", bytes: new TextEncoder().encode("{}\n") };

      await expect(brain.commit({ message: "Both", pages: [], files: [file], remove: [file.path] })).rejects.toThrow();
      expect(await brain.listFiles("skills")).toEqual([]);
    });

    it("refuses to list files outside skills/", { timeout }, async () => {
      const brain = await makeStore();

      await expect(brain.listFiles("")).rejects.toThrow();
      await expect(brain.listFiles("repos")).rejects.toThrow();
      await expect(brain.listFiles("skills/..")).rejects.toThrow();
    });
  });
}
