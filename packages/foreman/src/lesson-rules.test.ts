import { describe, expect, it } from "vitest";
import { diffCheckSettings } from "./diff-check-settings.ts";
import { takeDiffCheckRules, withDiffCheckRule } from "./lesson-rules.ts";

const BOOT = "# Run Recipe\n\n## Boot\n\n`npm run dev`\n";
const WITH_SECTION = `${BOOT}\n## Diff check\n\n- change lines: 1200\n- pattern no-todo: /TODO/ in src/**\n\n## Health check\n\n\`curl -f http://localhost:3000/\`\n`;

describe("withDiffCheckRule: a lesson's rule in the Run Recipe's Diff check section", () => {
  it("adds a pattern as the section's last bullet, before the next section", () => {
    const changed = withDiffCheckRule(WITH_SECTION, "pattern no-console: /console\\.log/ in src/**, lib/**");

    expect(changed).toEqual({
      ok: true,
      line: "- pattern no-console: /console\\.log/ in src/**, lib/**",
      recipe: WITH_SECTION.replace("in src/**\n\n## Health", "in src/**\n- pattern no-console: /console\\.log/ in src/**, lib/**\n\n## Health"),
    });
    expect(diffCheckSettings(changed.ok ? changed.recipe : "").rules.patterns.map((pattern) => pattern.name)).toEqual(["no-todo", "no-console"]);
  });

  it("adds the section when the recipe has none", () => {
    expect(withDiffCheckRule(BOOT, "- new file lines: 300")).toEqual({ ok: true, line: "- new file lines: 300", recipe: `${BOOT}\n## Diff check\n\n- new file lines: 300\n` });
  });

  it("lowers a limit in place of the line that set it", () => {
    const changed = withDiffCheckRule(WITH_SECTION, "change lines: 600");

    expect(changed.ok && changed.recipe).toBe(WITH_SECTION.replace("- change lines: 1200", "- change lines: 600"));
  });

  for (const [rule, error] of [
    ["change lines: 1500", "a rule may only lower the change lines limit, which is 1200 today"],
    ["new file lines: 500", "a rule may only lower the new file lines limit, which is 500 today"],
    ["ignored: src/**", "a rule is a pattern or a lower limit (new file lines, change lines), not “ignored”"],
    ["pattern no-todo: /FIXME/", "pattern no-todo is given twice"],
    ["pattern no-eval: /eval(/", "pattern no-eval's regex doesn't compile"],
    ["pattern no-eval: /eval/g", "pattern no-eval may only use the flags i, m, s and u"],
    [
      "pattern slow: /(a+)+$/",
      "pattern slow repeats a group that itself repeats or has alternatives, which can take forever on some lines; rewrite it without the nesting",
    ],
    ["pattern no-eval: /eval/\n- pattern no-exec: /exec/", "a rule is one line"],
    ["", "it names no rule"],
  ] as const) {
    it(`refuses “${rule.split("\n")[0]}”: ${error}`, () => {
      expect(withDiffCheckRule(WITH_SECTION, rule)).toEqual({ ok: false, error });
    });
  }

  it("refuses to add to a section the Diff check can't read today", () => {
    expect(withDiffCheckRule(`${BOOT}\n## Diff check\n\n- mode: strict\n`, "pattern no-eval: /eval/")).toEqual({
      ok: false,
      error: "the Run Recipe's Diff check section can't be read today, so no rule can join it",
    });
  });
});

describe("takeDiffCheckRules", () => {
  it("takes each rule block, with the lesson it names, out of the retro", () => {
    expect(takeDiffCheckRules('Retro.\n<diff-check-rule lesson="a-1">pattern x: /x/</diff-check-rule>\n<diff-check-rule>change lines: 5</diff-check-rule>')).toEqual({
      retro: "Retro.",
      rules: [
        { lesson: "a-1", line: "pattern x: /x/" },
        { lesson: "", line: "change lines: 5" },
      ],
    });
  });
});
