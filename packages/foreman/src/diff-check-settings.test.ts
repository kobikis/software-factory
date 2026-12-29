import { describe, expect, it } from "vitest";
import { DEFAULT_DIFF_CHECK_RULES } from "./diff-check.ts";
import { checkDiff } from "./diff-check-patterns.ts";
import { diffCheckSettings, diffCheckSettingsView } from "./diff-check-settings.ts";

const recipe = (diffCheck: string) => ["# Run Recipe", "", "## Test", "", "`npm test`", "", "## Diff check", "", diffCheck, "", "## Seed", "", "None."].join("\n");

/** A one-file diff adding these lines to `path`. */
const added = (path: string, lines: readonly string[]) =>
  [`diff --git a/${path} b/${path}`, "new file mode 100644", "--- /dev/null", `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`), ""].join(
    "\n",
  );

describe("a Run Recipe's Diff check settings", () => {
  it("are the defaults when the recipe has no Diff check section, or no recipe at all", () => {
    expect(diffCheckSettings(undefined)).toEqual({ rules: DEFAULT_DIFF_CHECK_RULES, fromRecipe: false });
    expect(diffCheckSettings("# Run Recipe\n\n## Test\n\n`npm test`")).toEqual({ rules: DEFAULT_DIFF_CHECK_RULES, fromRecipe: false });
  });

  it("read every field of a valid section, adding path classes to the defaults", () => {
    const settings = diffCheckSettings(
      recipe(
        [
          "Tuned for this repo.",
          "",
          "- new file lines: 400",
          "- change lines: 1200",
          "- mode: warn",
          "- ignored: vendor/**, third_party/**",
          "- generated: src/gen/**, `**/*.pb.go`",
          "- test files: **/*.check.ts",
          "- prose files: docs/**/*.html",
          "- pattern no-console: `/console\\.log\\(/` in src/**, lib/**",
          "- pattern todo-needs-ticket: /TODO(?!\\(#\\d+\\))/i",
          "- area deps: package.json",
        ].join("\n"),
      ),
    );

    expect(settings).toEqual({
      fromRecipe: true,
      rules: {
        ...DEFAULT_DIFF_CHECK_RULES,
        maxNewFileLines: 400,
        maxChangeLines: 1200,
        sizeMode: "warn",
        changeMode: "warn",
        patternMode: "warn",
        ignoredFiles: ["vendor/**", "third_party/**"],
        generatedFiles: [...DEFAULT_DIFF_CHECK_RULES.generatedFiles, "src/gen/**", "**/*.pb.go"],
        testFiles: [...DEFAULT_DIFF_CHECK_RULES.testFiles, "**/*.check.ts"],
        proseFiles: [...DEFAULT_DIFF_CHECK_RULES.proseFiles, "docs/**/*.html"],
        patterns: [
          { name: "no-console", regex: "console\\.log\\(", paths: ["src/**", "lib/**"] },
          { name: "todo-needs-ticket", regex: "TODO(?!\\(#\\d+\\))", flags: "i", paths: ["**"] },
        ],
      },
    });
  });

  it("take patterns with groups, classes and quantifiers that don't nest", () => {
    const regexes = [String.raw`/(foo|bar)baz/`, String.raw`/(ab)+c/`, String.raw`/[(+*]+\(x\)*/`, String.raw`/(a+)?b/`, String.raw`/\(\w+\)+/`, String.raw`/a{2,3}(b|c)/`];
    const settings = diffCheckSettings(recipe(regexes.map((regex, index) => `- pattern p${index}: ${regex}`).join("\n")));

    expect(settings.problem).toBeUndefined();
    expect(settings.rules.patterns.map((pattern) => `/${pattern.regex}/`)).toEqual(regexes);
  });

  it("take keys in any case, with or without a bullet or bold", () => {
    expect(diffCheckSettings(recipe(["* **New file lines**: 300", "Mode: fail", "+ `ignore`: build/**"].join("\n"))).rules).toEqual({
      ...DEFAULT_DIFF_CHECK_RULES,
      changeMode: "fail",
      maxNewFileLines: 300,
      ignoredFiles: ["build/**"],
    });
  });

  it("leave area lines to the Lenses", () => {
    expect(diffCheckSettings(recipe(["- area deps: package.json", "- area ui: none"].join("\n")))).toEqual({
      rules: DEFAULT_DIFF_CHECK_RULES,
      fromRecipe: true,
    });
  });

  it.each([
    ["a limit that isn't a whole number", "- new file lines: lots", "line 1: new file lines must be a whole number of at least 1, not “lots”"],
    ["a limit under 1", "- change lines: 0", "line 1: change lines must be a whole number of at least 1, not “0”"],
    ["an unknown mode", "- mode: strict", "line 1: mode must be fail or warn, not “strict”"],
    ["a path class with no globs", "- ignored:", "line 1: ignored names no paths"],
    ["an unknown setting", "- max lines: 10", "line 1: max lines isn't a Diff check setting"],
    ["a setting given twice", "- mode: warn\n- mode: fail", "line 2: mode is given twice"],
    ["a regex that doesn't compile", "- pattern broken: /(unclosed/", "line 1: pattern broken's regex doesn't compile"],
    ["a regex not written as /regex/flags", "- pattern bare: console", "line 1: pattern bare needs its regex as /regex/flags"],
    ["a flag that isn't allowed", "- pattern sticky: /x/g", "line 1: pattern sticky may only use the flags i, m, s and u"],
    ["two patterns with one name", "- pattern p: /a/\n- pattern p: /b/", "line 2: pattern p is given twice"],
    ["a pattern without a name", "- pattern: /a/", "line 1: a pattern needs a name: pattern <name>: /regex/flags in <paths>"],
    ["a regex too long", `- pattern long: /${"a".repeat(301)}/`, "line 1: pattern long's regex is longer than 300 characters"],
    ["a bullet that isn't a setting", "- no skips please", "line 1: “no skips please” isn't a Diff check setting"],
    ...[String.raw`/(a+)+$/`, String.raw`/(a*)*/`, String.raw`/(a|aa)+/`, String.raw`/(?:\w+\s?)*;/`, String.raw`/((ab)*c)+/`, String.raw`/(a+){2,}/`].map(
      (regex) =>
        [
          `a nested quantifier, ${regex}`,
          `- pattern slow: ${regex}`,
          "line 1: pattern slow repeats a group that itself repeats or has alternatives, which can take forever on some lines; rewrite it without the nesting",
        ] as [string, string, string],
    ),
    ...[String.raw`/(a)\1/`, String.raw`/(?<q>["'])x\k<q>/`].map(
      (regex) => [`a backreference, ${regex}`, `- pattern back: ${regex}`, "line 1: pattern back uses a backreference, which isn't allowed"] as [string, string, string],
    ),
  ])("fall back to the defaults, and say why, for %s", (_, section, problem) => {
    const [, line, why] = /^line (\d+): (.*)$/.exec(problem)!;
    expect(diffCheckSettings(recipe(section))).toEqual({
      rules: DEFAULT_DIFF_CHECK_RULES,
      fromRecipe: true,
      problem: `The Run Recipe's Diff check section couldn't be read, so the default Diff check applies: ${problem}.`,
      problems: [{ line: Number(line), why }],
    });
  });

  it("fall back as a whole: one bad line drops the good ones too, and every bad line is named", () => {
    const settings = diffCheckSettings(recipe(["- new file lines: 100", "- mode: loose", "- change lines: -3"].join("\n")));

    expect(settings.rules).toEqual(DEFAULT_DIFF_CHECK_RULES);
    expect(settings.problem).toBe(
      "The Run Recipe's Diff check section couldn't be read, so the default Diff check applies: line 2: mode must be fail or warn, not “loose”; line 3: change lines must be a whole number of at least 1, not “-3”.",
    );
  });

  it("can't weaken the credential rule: warn mode and ignored paths still fail a credential", async () => {
    // A planted fake, assembled at run time so this file holds no credential-shaped literal.
    const github = `ghp_${"A1b2C3d4E5".repeat(4)}`;
    const { rules } = diffCheckSettings(recipe(["- mode: warn", "- ignored: **", "- prose files: **", "- generated: **"].join("\n")));

    expect((await checkDiff(added("src/config.ts", [`const token = "${github}";`]), rules)).findings).toEqual([
      { rule: "credential", severity: "fail", path: "src/config.ts", line: 1, detail: expect.any(String) },
    ]);
  });

  it("in warn mode, warn on size and pattern findings and still fail the built-in markers", async () => {
    const { rules } = diffCheckSettings(recipe(["- mode: warn", "- new file lines: 2", "- pattern no-console: /console\\.log/ in src/**"].join("\n")));

    expect((await checkDiff(added("src/a.ts", ["console.log(1);", "// @ts-ignore", "x;"]), rules)).findings).toEqual([
      { rule: "suppression", severity: "fail", path: "src/a.ts", line: 2, detail: "@ts-ignore" },
      { rule: "pattern", severity: "warn", path: "src/a.ts", line: 1, detail: "no-console" },
      { rule: "file-too-long", severity: "warn", path: "src/a.ts", detail: "3 lines; the limit is 2" },
    ]);
  });
});

describe("a Target Repo's Diff check settings, as Settings shows them", () => {
  it("say it in one line when the recipe makes every size finding fail", () => {
    const settings = diffCheckSettings(recipe("- mode: fail"));

    expect(settings.rules).toMatchObject({ sizeMode: "fail", changeMode: "fail", patternMode: "fail" });
    expect(diffCheckSettingsView(settings).rows).toContainEqual({ label: "Size and pattern findings", value: "Fail" });
  });

  it("say where they come from, and list what the recipe changed beside the defaults", () => {
    const view = diffCheckSettingsView(
      diffCheckSettings(
        recipe(["- new file lines: 400", "- mode: warn", "- ignored: vendor/**", "- pattern no-console: /console\\.log\\(/ in src/**, lib/**", "- pattern todo: /todo/i"].join("\n")),
      ),
    );

    expect(view).toEqual({
      source: "From the Run Recipe's Diff check section on the default branch.",
      problem: false,
      rows: [
        { label: "Limits", value: "New files up to 400 lines; a pass up to 800 changed lines" },
        { label: "Size and pattern findings", value: "Warn" },
        { label: "Credentials", value: "Always fail" },
        { label: "Forbidden patterns", value: "2", items: ["no-console: /console\\.log\\(/ in src/**, lib/**", "todo: /todo/i in every file"] },
        { label: "Ignored files", value: "vendor/**" },
        { label: "Generated files", value: "The defaults" },
        { label: "Test files", value: "The defaults" },
        { label: "Prose files", value: "The defaults" },
      ],
    });
  });

  it("show the defaults, and why, when the recipe has no section or a malformed one", () => {
    expect(diffCheckSettingsView(diffCheckSettings(undefined))).toMatchObject({
      source: "The defaults: the Run Recipe has no Diff check section.",
      problem: false,
      rows: expect.arrayContaining([
        { label: "Long new files and pattern findings", value: "Fail" },
        { label: "Large changes", value: "Warn" },
        { label: "Forbidden patterns", value: "None" },
        { label: "Ignored files", value: "None" },
        { label: "Generated files", value: "The defaults" },
      ]),
    });
    const malformed = diffCheckSettingsView(diffCheckSettings(recipe("- mode: strict")));
    expect(malformed.source).toBe("The Run Recipe's Diff check section couldn't be read, so the default Diff check applies: line 1: mode must be fail or warn, not “strict”.");
    expect(malformed.problem).toBe(true);
  });

  it("add extra globs to the defaults", () => {
    const { rows } = diffCheckSettingsView(diffCheckSettings(recipe(["- generated: src/gen/**", "- test files: **/*.check.ts, checks/**"].join("\n"))));

    expect(rows).toContainEqual({ label: "Generated files", value: "The defaults, plus src/gen/**" });
    expect(rows).toContainEqual({ label: "Test files", value: "The defaults, plus **/*.check.ts, checks/**" });
  });
});
