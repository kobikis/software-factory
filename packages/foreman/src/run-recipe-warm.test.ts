import { describe, expect, it } from "vitest";
import { warmStep } from "./run-recipe.ts";

const PYTHON_RECIPE = [
  "# Run Recipe",
  "",
  "## Warm",
  "",
  "Installs the dependencies and a migrated template database into the image.",
  "",
  "```sh",
  "uv sync --frozen",
  "pg_ctl start -w && createdb app_template && alembic upgrade head && pg_ctl stop -w",
  "```",
  "",
  "## Warm inputs",
  "",
  "- `pyproject.toml`",
  "- `uv.lock`",
  "- migrations/",
  "",
  "## Test",
  "",
  "```sh",
  "createdb -T app_template app_test && uv run pytest",
  "```",
].join("\n");

describe("a Run Recipe's Warm step", () => {
  it("is its Warm section's script and the repo paths its Warm inputs section lists", () => {
    expect(warmStep(PYTHON_RECIPE)).toEqual({
      script: "uv sync --frozen\npg_ctl start -w && createdb app_template && alembic upgrade head && pg_ctl stop -w",
      inputs: ["pyproject.toml", "uv.lock", "migrations"],
    });
  });

  it("is undefined without a Warm section, or with one that says None", () => {
    expect(warmStep("## Test\n\n```sh\nnpm test\n```\n")).toBeUndefined();
    expect(warmStep("## Warm\n\nNone.\n\n## Warm inputs\n\n- package-lock.json\n")).toBeUndefined();
  });

  it("takes the whole section as the script when it has no code block, and no inputs without a Warm inputs section", () => {
    expect(warmStep("## Warm\n\nnpm ci\nnpx playwright install chromium\n")).toEqual({ script: "npm ci\nnpx playwright install chromium", inputs: [] });
  });

  it("keeps each input once, and only repo-relative paths inside the repo", () => {
    const recipe = ["## Warm", "", "`npm ci`", "", "## Warm inputs", "", "- package.json", "- `./package-lock.json`", "- package.json", "- /etc/passwd", "- ../other/lock", "- a/../../b", "* `db/migrations/`"].join("\n");
    expect(warmStep(recipe)?.inputs).toEqual(["package.json", "package-lock.json", "db/migrations"]);
  });
});
