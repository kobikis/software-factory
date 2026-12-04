import { describe, expect, it } from "vitest";
import { requiredSecrets } from "./run-recipe.ts";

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
