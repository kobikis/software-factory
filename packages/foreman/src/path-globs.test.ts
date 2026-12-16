import { describe, expect, it } from "vitest";
import { pathMatchesAny } from "./path-globs.ts";
import { globsIntersect } from "./touches.ts";

// One glob rule for the factory: the permission profiles and the Diff check
// (pathMatchesAny) read a glob exactly as touches do (globsIntersect).

describe("a repo-relative path glob", () => {
  it.each([
    ["src/?.py", "src/a.py", true],
    ["src/?.py", "src/ab.py", false],
    ["src/?.py", "src/?.py", true],
    ["src/?/b.py", "src/a/b.py", true],
    ["./src/a.py", "src/a.py", true],
    ["docs/", "docs/guide/intro.md", true],
    ["src/*", "src/a/b.py", false],
    ["src/**/b.py", "src/b.py", true],
    ["src/**/b.py", "src/x/y/b.py", true],
    ["**", "any/path.txt", true],
    ["a**b", "a/x/b", false],
    ["a**b", "axyb", true],
  ])("%s matching %s: %s, the same for a file and for touches", (glob, path, matches) => {
    expect(pathMatchesAny(path, [glob])).toBe(matches);
    expect(globsIntersect(glob, path)).toBe(matches);
  });
});
