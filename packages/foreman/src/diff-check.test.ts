import { describe, expect, it } from "vitest";
import { DEFAULT_DIFF_CHECK_RULES, diffCheckFailed, diffCheckText, MAX_SCANNED_LINE, testsToRemove, type DiffCheckFinding } from "./diff-check.ts";
import { checkDiff } from "./diff-check-patterns.ts";

// Fixtures are unified diffs as `git diff -M -U0` prints them.

/** A new file with these lines. */
function added(path: string, lines: readonly string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "index 0000000..1111111",
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join("\n");
}

/** A changed file: `lines` added at line `at` (in the new file), `removed` lines taken out just before. */
function changed(path: string, at: number, lines: readonly string[], removed: readonly string[] = []): string {
  return [
    `diff --git a/${path} b/${path}`,
    "index 1111111..2222222 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${at},${removed.length} +${at},${lines.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...lines.map((line) => `+${line}`),
  ].join("\n");
}

/** A deleted file that had these lines. */
function deleted(path: string, lines: readonly string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    "deleted file mode 100644",
    "index 1111111..0000000",
    `--- a/${path}`,
    "+++ /dev/null",
    `@@ -1,${lines.length} +0,0 @@`,
    ...lines.map((line) => `-${line}`),
  ].join("\n");
}

/** A file renamed without changes. */
function renamed(from: string, to: string): string {
  return [`diff --git a/${from} b/${to}`, "similarity index 100%", `rename from ${from}`, `rename to ${to}`].join("\n");
}

const diff = (...files: readonly string[]) => `${files.join("\n")}\n`;
const check = async (text: string, rules = DEFAULT_DIFF_CHECK_RULES) => (await checkDiff(text, rules)).findings;
const rulesOf = (findings: readonly DiffCheckFinding[]) => findings.map((finding) => finding.rule);

describe("the Diff check's suppression rule", () => {
  it.each([
    ["src/app.ts", "  // @ts-ignore"],
    ["src/app.ts", "  // @ts-expect-error the types are wrong"],
    ["src/app.tsx", "/* eslint-disable react/no-danger */"],
    ["src/app.js", "foo(); // eslint-disable-line no-console"],
    ["tools/run.py", "import os  # noqa"],
    ["tools/run.py", "x = f()  # type: ignore"],
    ["cmd/main.go", "x := f() //nolint"],
  ])("fails a new suppression in a code file: %s %j", async (path, line) => {
    expect(await check(diff(changed(path, 10, ["const a = 1;", line])))).toEqual([
      { rule: "suppression", severity: "fail", path, line: 11, detail: expect.any(String) },
    ]);
  });

  it("lets prose files mention the markers", async () => {
    const text = diff(
      added("docs/testing.md", ["Never add `@ts-ignore` or `# noqa`; `eslint-disable` is banned too."]),
      added("docs/guide.rst", ["Avoid // @ts-expect-error."]),
      added("docs/guide.adoc", ["Avoid //nolint."]),
    );

    expect(await check(text)).toEqual([]);
  });

  it("ignores suppressions the pass removed", async () => {
    expect(await check(diff(changed("src/app.ts", 3, ["const a = f();"], ["// @ts-ignore", "const a = f();"])))).toEqual([]);
  });
});

describe("the Diff check's skipped-test rule", () => {
  it.each([
    ["src/cart.test.ts", '  it.skip("adds an item", () => {'],
    ["src/cart.spec.tsx", 'describe.only("cart", () => {'],
    ["test/cart.js", 'xit("adds an item", () => {'],
    ["src/__tests__/cart.ts", 'xdescribe("cart", () => {'],
    ["e2e/cart.ts", 'test.todo("removes an item");'],
  ])("fails a skipped or focused test in a test file: %s %j", async (path, line) => {
    expect(await check(diff(changed(path, 4, [line])))).toEqual([{ rule: "skipped-test", severity: "fail", path, line: 4, detail: expect.any(String) }]);
  });

  it("lets a helper named skip, and names that end in a marker, pass", async () => {
    const text = diff(
      changed("src/cart.test.ts", 7, ["const rest = skip(items, 2);", "process.exit(1);", "const box = maxdescribe(1);", 'it("adds", () => {});']),
    );

    expect(await check(text)).toEqual([]);
  });

  it("counts skip markers in test files only", async () => {
    expect(await check(diff(changed("src/query.ts", 1, ["return rows.skip(10).only(5);"])))).toEqual([]);
  });

  it("lets a test folder's prose mention them", async () => {
    expect(await check(diff(added("tests/README.md", ["Never commit `.only(` or `xit(`."])))).toEqual([]);
  });
});

describe("the Diff check's deleted-test rule", () => {
  it("fails a deleted test file", async () => {
    expect(await check(diff(deleted("src/cart.test.ts", ['it("adds", () => {});'])))).toEqual([
      { rule: "deleted-test", severity: "fail", path: "src/cart.test.ts" },
    ]);
  });

  it("lets a test file be renamed, or a file that isn't a test be deleted", async () => {
    expect(await check(diff(renamed("src/cart.test.ts", "src/basket.test.ts"), deleted("src/legacy.ts", ["export {};"])))).toEqual([]);
  });

  it("lets a test file the Ticket says to remove be deleted", async () => {
    const rules = { ...DEFAULT_DIFF_CHECK_RULES, removableTests: ["src/legacy/**"] };

    expect(await check(diff(deleted("src/legacy/old.test.ts", ['it("x", () => {});'])), rules)).toEqual([]);
  });
});

describe("the Diff check's credential rule", () => {
  // Planted fakes, assembled at run time so this file holds no credential-shaped literal.
  const SLACK = ["xoxb", "1234567890", "abcdefghijkl"].join("-");
  const GITHUB = `ghp_${"A1b2C3d4E5".repeat(4)}`;
  const AWS = ["AKIA", "ABCDEFGH12345678"].join("");
  const ANTHROPIC = ["sk", "ant", `api03${"x".repeat(30)}`].join("-");
  const KEY = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");

  it.each([
    ["src/config.ts", `const token = "${SLACK}";`],
    ["src/config.ts", `GITHUB_TOKEN=${GITHUB}`],
    ["infra/main.tf", `access_key = "${AWS}"`],
    ["src/claude.py", `KEY = '${ANTHROPIC}'`],
    ["deploy/id_rsa", KEY],
  ])("fails anything shaped like a credential: %s", async (path, line) => {
    expect(await check(diff(added(path, ["// config", line])))).toEqual([
      { rule: "credential", severity: "fail", path, line: 2, detail: expect.stringMatching(/^an? /) },
    ]);
  });

  it("never carries the value it matched", async () => {
    const result = await checkDiff(diff(added("src/config.ts", [`const token = "${SLACK}";`])), DEFAULT_DIFF_CHECK_RULES);

    expect(JSON.stringify(result)).not.toContain(SLACK);
    expect(JSON.stringify(result)).not.toContain("1234567890");
  });

  it("fails one in prose, in an ignored file, and in warn mode too", async () => {
    const rules = { ...DEFAULT_DIFF_CHECK_RULES, ignoredFiles: ["vendor/**"], sizeMode: "warn" as const };
    const text = diff(added("docs/setup.md", [`Use ${GITHUB}.`]), added("vendor/lib.js", [`k="${AWS}"`]));

    expect(await check(text, rules)).toEqual([
      expect.objectContaining({ rule: "credential", severity: "fail", path: "docs/setup.md" }),
      expect.objectContaining({ rule: "credential", severity: "fail", path: "vendor/lib.js" }),
    ]);
  });

  it("reads the pass's history, so a credential a later commit took out of the file still fails", async () => {
    const sha1 = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    const sha2 = "b1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    const history = [
      `commit ${sha1}`,
      "",
      added("src/config.ts", ["// config", `export const token = "${GITHUB}";`]),
      `commit ${sha2}`,
      "",
      changed("src/config.ts", 2, ["export const token = process.env.TOKEN;"], [`export const token = "${GITHUB}";`]),
      "",
    ].join("\n");
    const net = diff(added("src/config.ts", ["// config", "export const token = process.env.TOKEN;"]));

    expect((await checkDiff(net, DEFAULT_DIFF_CHECK_RULES, history)).findings).toEqual([
      { rule: "credential", severity: "fail", path: "src/config.ts", line: 2, detail: "a GitHub token, added in commit a1b2c3d" },
    ]);
    expect(JSON.stringify(await checkDiff(net, DEFAULT_DIFF_CHECK_RULES, history))).not.toContain(GITHUB);
  });

  it("reports a credential still in the file once, from the commit that added it", async () => {
    const sha = "c1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    const file = added("src/config.ts", [`k = "${AWS}"`]);

    expect((await checkDiff(diff(file), DEFAULT_DIFF_CHECK_RULES, `commit ${sha}\n\n${file}\n`)).findings).toEqual([
      { rule: "credential", severity: "fail", path: "src/config.ts", line: 1, detail: "an AWS access key, added in commit c1b2c3d" },
    ]);
  });

  it("lets code that only checks a token's prefix pass", async () => {
    const text = diff(
      changed("src/slack.ts", 3, ['if (!bot.startsWith("xoxb-")) return "A bot token starts with xoxb-.";', "const key = process.env.AWS_ACCESS_KEY_ID;"]),
    );

    expect(await check(text)).toEqual([]);
  });
});

describe("the Diff check's size rules", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, index) => `export const line${index} = ${index};`);

  it("fail a new file over 500 lines, and pass one of 500", async () => {
    expect(await check(diff(added("src/big.ts", lines(501))))).toEqual([
      { rule: "file-too-long", severity: "fail", path: "src/big.ts", detail: "501 lines; the limit is 500" },
    ]);
    expect(await check(diff(added("src/ok.ts", lines(500))))).toEqual([]);
  });

  it("warn about a change over 800 lines, added and removed, over all files: its Implementer can't split its Ticket", async () => {
    const text = diff(changed("src/a.ts", 1, lines(400), lines(1)), added("src/b.ts", lines(400)));
    const result = await checkDiff(text, DEFAULT_DIFF_CHECK_RULES);

    expect(result.findings).toEqual([{ rule: "change-too-large", severity: "warn", detail: "801 changed lines; the limit is 800" }]);
    expect(diffCheckFailed(result)).toBe(false);
  });

  it("fail such a change when the rules say so, or for a Run from before changes had a mode of their own", async () => {
    const text = diff(added("src/a.ts", lines(400)), added("src/b.ts", lines(401)));
    const { changeMode: _, ...before } = DEFAULT_DIFF_CHECK_RULES;

    for (const rules of [{ ...DEFAULT_DIFF_CHECK_RULES, changeMode: "fail" as const }, before]) {
      expect(await check(text, rules)).toEqual([expect.objectContaining({ rule: "change-too-large", severity: "fail" })]);
    }
  });

  it("don't count generated files, such as lockfiles and snapshots", async () => {
    const text = diff(added("package-lock.json", lines(900)), added("src/__snapshots__/view.test.ts.snap", lines(600)));

    expect(await check(text)).toEqual([]);
  });

  it("only warn in warn mode, with other limits", async () => {
    const rules = { ...DEFAULT_DIFF_CHECK_RULES, maxNewFileLines: 10, maxChangeLines: 20, sizeMode: "warn" as const };
    const findings = await check(diff(added("src/a.ts", lines(21))), rules);

    expect(rulesOf(findings)).toEqual(["file-too-long", "change-too-large"]);
    expect(findings.every((finding) => finding.severity === "warn")).toBe(true);
  });
});

describe("the Diff check's rules are data", () => {
  it("that can add markers and test-file classes", async () => {
    const rules = {
      ...DEFAULT_DIFF_CHECK_RULES,
      markers: [...DEFAULT_DIFF_CHECK_RULES.markers, { rule: "skipped-test" as const, text: "t.Skip(", files: "tests" as const }],
      testFiles: [...DEFAULT_DIFF_CHECK_RULES.testFiles, "checks/**"],
    };

    expect(await check(diff(changed("checks/cart.go", 9, ['\tt.Skip("later")'])), rules)).toEqual([
      { rule: "skipped-test", severity: "fail", path: "checks/cart.go", line: 9, detail: "t.Skip(" },
    ]);
  });

  it("that can ignore files for every rule but credentials", async () => {
    const rules = { ...DEFAULT_DIFF_CHECK_RULES, ignoredFiles: ["vendor/**"] };

    expect(await check(diff(added("vendor/lib.ts", ["// @ts-ignore", ...Array.from({ length: 900 }, () => "x;")])), rules)).toEqual([]);
  });
});

describe("the Diff check's pattern rule", () => {
  const noConsole = { name: "no-console", regex: "console\\.log\\(", paths: ["src/**"] };
  const withPattern = (pattern = noConsole, patternMode: "fail" | "warn" = "fail") => ({ ...DEFAULT_DIFF_CHECK_RULES, patterns: [pattern], patternMode });

  it("fails an added line matching a recipe's pattern in its paths, by name, never by what matched", async () => {
    expect(await check(diff(changed("src/cart.ts", 4, ["const total = 1;", 'console.log("total", total);'])), withPattern())).toEqual([
      { rule: "pattern", severity: "fail", path: "src/cart.ts", line: 5, detail: "no-console" },
    ]);
  });

  it("looks only in the pattern's paths, at added lines, and not in ignored files", async () => {
    const rules = { ...withPattern(), ignoredFiles: ["src/vendor/**"] };
    const text = diff(
      changed("scripts/dev.ts", 1, ['console.log("dev");']),
      changed("src/cart.ts", 2, ["x;"], ['console.log("old");']),
      added("src/vendor/lib.ts", ['console.log("vendored");']),
    );

    expect(await check(text, rules)).toEqual([]);
  });

  it("honours the pattern's flags", async () => {
    const shouting = { name: "no-todo", regex: "todo", flags: "i", paths: ["**"] };

    expect(rulesOf(await check(diff(changed("src/cart.ts", 1, ["// TODO later"])), withPattern(shouting)))).toEqual(["pattern"]);
  });

  it("only warns in warn mode", async () => {
    expect(await check(diff(changed("src/cart.ts", 1, ["console.log(1);"])), withPattern(noConsole, "warn"))).toEqual([
      { rule: "pattern", severity: "warn", path: "src/cart.ts", line: 1, detail: "no-console" },
    ]);
  });

  it("reads in words by its name", async () => {
    expect(diffCheckText(await checkDiff(diff(changed("src/cart.ts", 1, ["console.log(1);"])), withPattern()))).toBe(
      "Diff check: 1 finding.\n\n1. `src/cart.ts` line 1: a forbidden pattern (no-console).",
    );
  });

  it(`tests only a line's first ${MAX_SCANNED_LINE} characters`, async () => {
    const padding = "x".repeat(MAX_SCANNED_LINE);
    const text = diff(changed("src/cart.ts", 1, [`${padding}console.log(1);`, `console.log(2);${padding}`]));

    expect(await check(text, withPattern())).toEqual([{ rule: "pattern", severity: "fail", path: "src/cart.ts", line: 2, detail: "no-console" }]);
  });

  it("doesn't look in generated files", async () => {
    const everywhere = { ...noConsole, paths: ["**"] };

    expect(await check(diff(added("dist/app.min.js", ["console.log(1);"]), changed("src/__snapshots__/cart.snap", 1, ["console.log(2);"])), withPattern(everywhere))).toEqual(
      [],
    );
  });

  it("stops a pattern that takes too long, off the main thread, and says so instead of hanging", async () => {
    // A catastrophic regex the Run Recipe parser refuses, put straight into the rules as if it had slipped past.
    const slow = { name: "slow", regex: "^(a+)+$", paths: ["**"] };
    const rules = { ...DEFAULT_DIFF_CHECK_RULES, patterns: [noConsole, slow, { ...noConsole, name: "after" }] };
    const text = diff(changed("src/cart.ts", 1, ["console.log(1);", `${"a".repeat(40)}!`]));
    let ticks = 0;
    const ticking = setInterval(() => ticks++, 10);
    const started = Date.now();

    const result = await checkDiff(text, rules, undefined, { patternTimeoutMs: 300 });
    clearInterval(ticking);

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(ticks).toBeGreaterThan(5);
    expect(result.findings).toEqual([
      { rule: "pattern", severity: "fail", path: "src/cart.ts", line: 1, detail: "no-console" },
      { rule: "slow-pattern", severity: "fail", detail: "slow" },
    ]);
    expect(diffCheckFailed(result)).toBe(true);
    expect(diffCheckText(result)).toContain(
      "2. The whole change: pattern slow took too long, so the Diff check stopped there: it and any pattern after it weren't fully checked. Simplify it in the Run Recipe.",
    );
  });
});

describe("the Diff check's result", () => {
  it("lists every finding of a pass, by file and line, with how many files it changed", async () => {
    const result = await checkDiff(
      diff(changed("src/a.ts", 2, ["// @ts-ignore", "x;", "// eslint-disable-next-line"]), changed("src/a.test.ts", 5, ['it.only("x", () => {});'])),
      DEFAULT_DIFF_CHECK_RULES,
    );

    expect(result).toEqual({
      files: 2,
      findings: [
        { rule: "suppression", severity: "fail", path: "src/a.ts", line: 2, detail: "@ts-ignore" },
        { rule: "suppression", severity: "fail", path: "src/a.ts", line: 4, detail: "eslint-disable" },
        { rule: "skipped-test", severity: "fail", path: "src/a.test.ts", line: 5, detail: ".only(" },
      ],
    });
  });

  it("reads a diff whose removed lines look like file headers", async () => {
    const text = diff(changed("src/a.ts", 1, ["// @ts-ignore"], ["-- a/x", "++ b/y"]));

    expect(await check(text)).toEqual([{ rule: "suppression", severity: "fail", path: "src/a.ts", line: 1, detail: "@ts-ignore" }]);
  });

  it("is clean for an empty diff", async () => {
    expect(await checkDiff("", DEFAULT_DIFF_CHECK_RULES)).toEqual({ files: 0, findings: [] });
  });
});

describe("a Diff check result in words", () => {
  it("is one line when clean", async () => {
    expect(diffCheckText({ files: 3, findings: [] })).toBe("Diff check: clean (3 files).");
    expect(diffCheckFailed({ files: 3, findings: [] })).toBe(false);
    expect(diffCheckText({ files: 0, findings: [] })).toBe("Diff check: clean (no files changed).");
  });

  it("lists each finding by file and line, never more than the rule's own words", async () => {
    const result = {
      files: 4,
      findings: [
        { rule: "suppression", severity: "fail", path: "src/a.ts", line: 2, detail: "@ts-ignore" },
        { rule: "credential", severity: "fail", path: "src/config.ts", line: 7, detail: "a GitHub token" },
        { rule: "deleted-test", severity: "fail", path: "src/cart.test.ts" },
        { rule: "change-too-large", severity: "fail", detail: "912 changed lines; the limit is 800" },
      ],
    } as const;

    expect(diffCheckFailed(result)).toBe(true);
    expect(diffCheckText(result)).toBe(
      [
        "Diff check: 4 findings.",
        "",
        "1. `src/a.ts` line 2: a new suppression (`@ts-ignore`).",
        "2. `src/config.ts` line 7: something shaped like a credential (a GitHub token); its value is never shown. Remove it from the branch's history, not just the file.",
        "3. `src/cart.test.ts`: a deleted test file the Ticket doesn't say to remove.",
        "4. The whole change: too large (912 changed lines; the limit is 800).",
      ].join("\n"),
    );
  });

  it("is clean with warnings when only size findings warn", async () => {
    const result = { files: 1, findings: [{ rule: "file-too-long", severity: "warn", path: "src/big.ts", detail: "612 lines; the limit is 500" }] } as const;

    expect(diffCheckFailed(result)).toBe(false);
    expect(diffCheckText(result)).toBe("Diff check: clean, 1 warning (1 file).\n\n1. `src/big.ts`: a new file too long (612 lines; the limit is 500). A warning.");
  });
});

describe("the test files a Ticket says to remove", () => {
  it("are the paths in backticks on lines that say to remove or delete them", async () => {
    const body = [
      "Replace the old cart.",
      "",
      "- Remove `src/legacy/cart.test.ts` and the rest of `src/legacy/`.",
      "- Delete the `e2e/old-*.spec.ts` suites.",
      "- Keep `src/cart.test.ts` passing.",
      "- Drop the `--legacy` flag.",
    ].join("\n");

    expect(testsToRemove(body)).toEqual(["src/legacy/cart.test.ts", "src/legacy/**", "e2e/old-*.spec.ts"]);
  });

  it("are none when the Ticket says nothing of the kind", async () => {
    expect(testsToRemove("Add a dark mode toggle. Test it in `src/theme.test.ts`.")).toEqual([]);
  });
});
