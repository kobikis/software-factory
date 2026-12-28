import { describe, expect, it } from "vitest";
import { docsSection, finishCheckCommand } from "./run-recipe-docs.ts";

const TURNCALL_RECIPE = [
  "# Run Recipe",
  "",
  "## Test",
  "",
  "```sh",
  "make test",
  "```",
  "",
  "## Docs",
  "",
  '- changelog: docs/changelog.mdx (under "Unreleased")',
  "- docs: docs/**/*.mdx, README.md",
  "- surface: src/turncall/api/**, src/turncall/domain/models.py, src/turncall/orchestrator/**",
  "- generated: make check-openapi check-docs-nav",
].join("\n");

describe("a Run Recipe's Docs section", () => {
  it("names the changelog and where entries go, the user docs, the user-visible surface and the generated-doc checks", () => {
    expect(docsSection(TURNCALL_RECIPE)).toEqual({
      docs: {
        changelog: { path: "docs/changelog.mdx", placement: 'under "Unreleased"' },
        docs: ["docs/**/*.mdx", "README.md"],
        surface: ["src/turncall/api/**", "src/turncall/domain/models.py", "src/turncall/orchestrator/**"],
        generated: ["make check-openapi check-docs-nav"],
      },
    });
  });

  it("is absent, with nothing to report, when the recipe has no Docs section or no recipe at all", () => {
    expect(docsSection("## Test\n\n```sh\nnpm test\n```\n")).toEqual({});
    expect(docsSection(undefined)).toEqual({});
  });

  it("reads keys in bold or backticks, paths in backticks, a changelog without a placement and several generated lines", () => {
    const recipe = [
      "## Docs",
      "",
      "What the docs Lens and the changelog step read:",
      "",
      "- **changelog**: `CHANGELOG.md`",
      "- `docs`: `docs/`, `README.md`",
      "- generated: `npm run docs:check`",
      "- generated: make check-openapi",
    ].join("\n");
    expect(docsSection(recipe)).toEqual({
      docs: { changelog: { path: "CHANGELOG.md" }, docs: ["docs/", "README.md"], surface: [], generated: ["npm run docs:check", "make check-openapi"] },
    });
  });

  it("leaves out each line it can't read and says why, line by line, keeping the rest", () => {
    const recipe = [
      "## Docs",
      "",
      "- changelog: docs/**/*.md",
      "- docs: ../outside/README.md, docs/**",
      "- api docs: docs/api/**",
      "- surface:",
      "- generated: ``",
      "- changelog: CHANGELOG.md",
      "- changelog: HISTORY.md",
    ].join("\n");
    const read = docsSection(recipe);
    expect(read.docs).toEqual({ changelog: { path: "CHANGELOG.md" }, docs: ["docs/**"], surface: [], generated: [] });
    expect(read.problem).toBe(
      "The Run Recipe's Docs section has lines that couldn't be read, which are left out: " +
        "line 1: the changelog must be one file in the repo, not docs/**/*.md; " +
        "line 2: ../outside/README.md isn't a path in the repo; " +
        "line 3: api docs isn't a Docs setting (changelog, docs, surface, generated); " +
        "line 4: surface names no paths; " +
        "line 5: generated names no command; " +
        "line 7: changelog is given twice.",
    );
  });
});

describe("the finish check's command", () => {
  it("is the Test command alone without a Docs section's generated commands", () => {
    expect(finishCheckCommand("## Test\n\n```sh\nnpm test\n```\n")).toEqual({ command: "npm test", timeoutSeconds: 600 });
  });

  it("runs the generated commands after the tests, each only if everything before it passed", () => {
    expect(finishCheckCommand(TURNCALL_RECIPE)).toEqual({ command: "make test && make check-openapi check-docs-nav", timeoutSeconds: 600 });
  });

  it("keeps a test script or command with its own control flow in a subshell of its own", () => {
    const recipe = ["## Test", "", "```sh", "npm ci", "npm test # all of it", "```", "", "## Docs", "", "- generated: npm run gen; git diff --exit-code"].join("\n");
    expect(finishCheckCommand(recipe)?.command).toBe("(\nnpm ci\nnpm test # all of it\n) && (\nnpm run gen; git diff --exit-code\n)");
  });

  it("is the generated commands alone when the recipe has no Test section, and undefined with neither", () => {
    expect(finishCheckCommand("## Docs\n\n- generated: make check-openapi\n")).toEqual({ command: "make check-openapi", timeoutSeconds: 600 });
    expect(finishCheckCommand("## Docs\n\n- docs: README.md\n")).toBeUndefined();
  });
});

describe("the finish check's Lint, beside the Docs section's generated checks", () => {
  it("is kept apart from the &&-joined Test and generated-doc command", () => {
    const recipe = "## Test\n\n`npm test`\n\n## Lint\n\n`npm run lint`\n\n## Docs\n\n- generated: make check-docs\n";

    expect(finishCheckCommand(recipe)).toEqual({ command: "npm test && make check-docs", timeoutSeconds: 600, lint: { command: "npm run lint", timeoutSeconds: 120 } });
  });

  it("is kept when only generated-doc checks run, without a Test section", () => {
    expect(finishCheckCommand("## Lint\n\n`npm run lint`\n\n## Docs\n\n- generated: make check-docs\n")).toEqual({
      command: "make check-docs",
      timeoutSeconds: 600,
      lint: { command: "npm run lint", timeoutSeconds: 120 },
    });
  });
});
