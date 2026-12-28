import { describe, expect, it } from "vitest";
import { STALL_TIMEOUT_MS } from "./retries.ts";
import { hasSection, lintCommand, lintSection, requiredSecrets, testCommand, testSection, withLintSection, withTestSection } from "./run-recipe.ts";

const RECIPE = [
  "# Run Recipe",
  "",
  "## Boot",
  "",
  "- `npm run dev`, listening on port 3000. Needs `PORT` set.",
  "",
  "## Required secrets",
  "",
  "- `DATABASE_URL`: the Postgres connection string. Dev value: the local docker compose database.",
  "- **STRIPE_API_KEY** — Stripe test-mode key from the Stripe dashboard.",
  "* SENTRY_DSN - optional; leave empty in dev.",
  "- I don't know of any others.",
  "",
  "## Health check",
  "",
  "- `HEALTH_TOKEN`: not a secret, just a header.",
].join("\n");

describe("a Run Recipe's Required secrets", () => {
  it("are the environment variables listed in its Required secrets section, and nothing from other sections", () => {
    expect(requiredSecrets(RECIPE)).toEqual(["DATABASE_URL", "STRIPE_API_KEY", "SENTRY_DSN"]);
  });

  it("can be a table, with one variable per row", () => {
    const recipe = [
      "## Required secrets",
      "",
      "| Variable | What it is for | Dev or test value |",
      "| --- | --- | --- |",
      "| `DATABASE_URL` | Postgres | docker compose |",
      "| `REDIS_URL` | Cache | docker compose |",
      "| `DATABASE_URL` | listed twice | |",
    ].join("\n");

    expect(requiredSecrets(recipe)).toEqual(["DATABASE_URL", "REDIS_URL"]);
  });

  it("are none when the section says None, or when there is no such section", () => {
    expect(requiredSecrets("## Required secrets\n\nNone.\n")).toEqual([]);
    expect(requiredSecrets("# Run Recipe\n\n## Boot\n\n- `npm start`\n")).toEqual([]);
  });
});

describe("a Run Recipe's Test section", () => {
  it("is the command in its first code block, with a 10-minute time limit by default", () => {
    const recipe = ["## Boot", "", "`npm run dev`", "", "## Test", "", "Runs every unit test:", "", "```sh", "npm ci && npm test", "```", "", "## Health check", "", "`curl -f localhost:3000`"].join("\n");

    expect(testCommand(recipe)).toEqual({ command: "npm ci && npm test", timeoutSeconds: 600 });
  });

  it("can be an inline command, with its own time limit in minutes or seconds", () => {
    expect(testCommand("## Test\n\n- `make test`\n- Time limit: 12 minutes")).toEqual({ command: "make test", timeoutSeconds: 720 });
    expect(testCommand("## Test\n\n`pytest -q`\n\nTime limit: 90 seconds")).toEqual({ command: "pytest -q", timeoutSeconds: 90 });
  });

  it("keeps a time limit under the 20-minute stall, at 15 minutes at most", () => {
    expect(testCommand("## Test\n\n`npm test`\n\nTime limit: 45 minutes")?.timeoutSeconds).toBe(900);
  });

  it("is missing when the recipe has no Test section, or the section says None", () => {
    expect(testCommand("## Boot\n\n`npm start`")).toBeUndefined();
    expect(testCommand("## Test\n\nNone.\n\n## Boot\n\n`npm start`")).toBeUndefined();
  });

  it("can be added: at the end of a recipe without one, or in place of one that says None", () => {
    const section = testSection("make test");

    expect(withTestSection("## Boot\n\n`npm start`\n", section)).toBe("## Boot\n\n`npm start`\n\n## Test\n\n```sh\nmake test\n```\n");
    expect(withTestSection("## Boot\n\n`npm start`\n\n## Test\n\nNone.\n", section)).toBe("## Boot\n\n`npm start`\n\n## Test\n\n```sh\nmake test\n```\n");
    expect(testCommand(withTestSection("## Test\n\nNone.\n\n## Boot\n\n`npm start`\n", section))).toEqual({ command: "make test", timeoutSeconds: 600 });
  });
});

describe("a Run Recipe's Lint section", () => {
  const test = "## Test\n\n```sh\nnpm test\n```\n\n";

  it("gives the finish check a Lint command beside the tests, with a 2-minute time limit by default", () => {
    expect(testCommand(`${test}## Lint\n\n\`\`\`sh\nnpm run lint\n\`\`\`\n`)).toEqual({ command: "npm test", timeoutSeconds: 600, lint: { command: "npm run lint", timeoutSeconds: 120 } });
  });

  it("takes its own Time limit line, at most 3 minutes", () => {
    expect(testCommand(`${test}## Lint\n\n\`ruff check .\`\n\nTime limit: 1 minute\n`)?.lint).toEqual({ command: "ruff check .", timeoutSeconds: 60 });
    expect(testCommand(`${test}## Lint\n\n\`ruff check .\`\n\nTime limit: 20 minutes\n`)?.lint).toEqual({ command: "ruff check .", timeoutSeconds: 180 });
    expect(testCommand(`${test}## Lint\n\n\`ruff check .\`\n\nTime limit: 45 seconds\n`)?.lint?.timeoutSeconds).toBe(45);
  });

  it("ends before the 20-minute stall together with the tests, with both at their longest", () => {
    const longest = testCommand("## Test\n\n`npm test`\n\nTime limit: 60 minutes\n\n## Lint\n\n`npm run lint`\n\nTime limit: 60 minutes\n")!;

    // The hook reports only at its end, so the Run says nothing while they run.
    expect((longest.timeoutSeconds + longest.lint!.timeoutSeconds) * 1000).toBeLessThanOrEqual(STALL_TIMEOUT_MS - 2 * 60_000);
  });

  it("doesn't take the Test section's time limit, nor give the tests its own", () => {
    const recipe = "## Test\n\n`npm test`\n\nTime limit: 12 minutes\n\n## Lint\n\n`npm run lint`\n";

    expect(testCommand(recipe)).toEqual({ command: "npm test", timeoutSeconds: 720, lint: { command: "npm run lint", timeoutSeconds: 120 } });
  });

  it("means no Lint when missing, empty or None", () => {
    expect(testCommand(test)).toEqual({ command: "npm test", timeoutSeconds: 600 });
    expect(testCommand(`${test}## Lint\n\nNone.\n`)).toEqual({ command: "npm test", timeoutSeconds: 600 });
    expect(testCommand(`${test}## Lint\n\n`)).toEqual({ command: "npm test", timeoutSeconds: 600 });
  });
});

describe("adding a Lint section to a Run Recipe", () => {
  const section = lintSection("npm run lint && npx tsc --noEmit");

  it("puts it right after the Test section, which the finish check reads back", () => {
    const recipe = "## Boot\n\n`npm start`\n\n## Test\n\n```sh\nnpm test\n```\n\n## Health check\n\n`curl -f localhost:3000`\n";

    const added = withLintSection(recipe, section);

    expect(added).toBe(
      "## Boot\n\n`npm start`\n\n## Test\n\n```sh\nnpm test\n```\n\n## Lint\n\n```sh\nnpm run lint && npx tsc --noEmit\n```\n\n## Health check\n\n`curl -f localhost:3000`\n",
    );
    expect(lintCommand(added)).toEqual({ command: "npm run lint && npx tsc --noEmit", timeoutSeconds: 120 });
  });

  it("puts it at the end of a recipe whose Test section is its last, or that has none", () => {
    expect(withLintSection("## Test\n\n`npm test`\n", section)).toBe("## Test\n\n`npm test`\n\n## Lint\n\n```sh\nnpm run lint && npx tsc --noEmit\n```\n");
    expect(withLintSection("## Boot\n\n`npm start`\n", section)).toBe("## Boot\n\n`npm start`\n\n## Lint\n\n```sh\nnpm run lint && npx tsc --noEmit\n```\n");
  });

  it("tells a recipe with a Lint heading, even one that says None, from one with none", () => {
    expect(hasSection("## Test\n\n`npm test`\n\n## Lint\n\nNone.\n", "Lint")).toBe(true);
    expect(hasSection("## Test\n\n`npm test`\n", "Lint")).toBe(false);
  });
});
