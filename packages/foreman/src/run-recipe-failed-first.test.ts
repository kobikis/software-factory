import { describe, expect, it } from "vitest";
import { testCommand } from "./run-recipe.ts";

const RECIPE = [
  "# Run Recipe",
  "",
  "## Test",
  "",
  "```sh",
  "uv run pytest -q",
  "```",
  "",
  "Time limit: 12 minutes",
  "",
  "## Test (failed first)",
  "",
  "```sh",
  "uv run pytest -q --last-failed",
  "```",
  "",
  "## Boot",
  "",
  "`uv run app`",
].join("\n");

describe("a Run Recipe's failed-first test command", () => {
  it("comes from the `## Test (failed first)` section, beside the full command and its time limit", () => {
    expect(testCommand(RECIPE)).toEqual({
      command: "uv run pytest -q",
      timeoutSeconds: 720,
      failedFirstCommand: "uv run pytest -q --last-failed",
    });
  });

  it("is read as the Test section reads its command: inline code, or the first line", () => {
    expect(testCommand("## Test\n\n`npm test`\n\n## Test (failed first)\n\n`npm test -- --only-failures`")?.failedFirstCommand).toBe("npm test -- --only-failures");
    expect(testCommand("## Test\n\n`make test`\n\n## Test (Failed First)\n\nmake test-failed")?.failedFirstCommand).toBe("make test-failed");
  });

  it("is absent without the section, or when it says None, or without a Test section to fall back on", () => {
    expect(testCommand("## Test\n\n`npm test`")).toEqual({ command: "npm test", timeoutSeconds: 600 });
    expect(testCommand("## Test\n\n`npm test`\n\n## Test (failed first)\n\nNone.")).toEqual({ command: "npm test", timeoutSeconds: 600 });
    expect(testCommand("## Test (failed first)\n\n`npm test -- --only-failures`")).toBeUndefined();
  });
});
