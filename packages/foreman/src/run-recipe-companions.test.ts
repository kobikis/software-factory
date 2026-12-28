import { describe, expect, it } from "vitest";
import { companionBoot, companionsSection } from "./run-recipe-companions.ts";

describe("a Run Recipe's Companions section", () => {
  it("names each Companion repo and the port its app must listen on", () => {
    const recipe = [
      "## Boot",
      "",
      "```sh",
      "npm run dev",
      "```",
      "",
      "## Companions",
      "",
      "The dev server proxies /api to the api:",
      "",
      "- kobikis/turncall-builder-api: port 8000",
      "- `kobikis/turncall-auth` on port 9000",
    ].join("\n");
    expect(companionsSection(recipe, "kobikis/turncall-builder-web")).toEqual({
      companions: [
        { repo: "kobikis/turncall-builder-api", port: 8000 },
        { repo: "kobikis/turncall-auth", port: 9000 },
      ],
    });
  });

  it("is absent, with nothing to report, without the section, without a recipe, or when it says None", () => {
    expect(companionsSection("## Test\n\n```sh\nnpm test\n```\n", "kobikis/web")).toEqual({});
    expect(companionsSection(undefined, "kobikis/web")).toEqual({});
    expect(companionsSection("## Companions\n\nNone.\n", "kobikis/web")).toEqual({});
  });

  it("leaves out each line it can't read and says why, line by line, keeping the rest", () => {
    const recipe = [
      "## Companions",
      "",
      "- kobikis/api: port 8000",
      "- kobikis/auth",
      "- kobikis/jobs: port 70000",
      "- the api, on port 8001",
      "- kobikis/web: port 3000",
      "- kobikis/api: port 8002",
      "- kobikis/search: port 8000",
      "- local/Users/me/thing: port 8100",
    ].join("\n");
    const read = companionsSection(recipe, "kobikis/web");
    expect(read.companions).toEqual([{ repo: "kobikis/api", port: 8000 }]);
    expect(read.problem).toBe(
      "The Run Recipe's Companions section has lines that couldn't be read, which are left out: " +
        "line 2: kobikis/auth names no port; " +
        "line 3: 70000 isn't a port (1 to 65535); " +
        "line 4: the api, on port 8001 doesn't name a repo as owner/name; " +
        "line 5: kobikis/web is this repo itself; " +
        "line 6: kobikis/api is named twice; " +
        "line 7: port 8000 is kobikis/api's already; " +
        "line 8: local/Users/me/thing is a Local repo, which can't be a Companion repo.",
    );
  });
});

describe("how a Companion repo's app is started", () => {
  it("runs its own Run Recipe's Boot, Seed and Health check commands, with the time its health check allows", () => {
    const recipe = [
      "## Boot",
      "",
      "```sh",
      "uv run uvicorn app.main:app --port 8000",
      "```",
      "",
      "## Seed",
      "",
      "`uv run python -m app.seed`",
      "",
      "## Health check",
      "",
      "`curl -fsS http://127.0.0.1:8000/health` succeeds within 3 minutes.",
    ].join("\n");
    expect(companionBoot(recipe)).toEqual({
      boot: "uv run uvicorn app.main:app --port 8000",
      seed: "uv run python -m app.seed",
      healthCheck: "curl -fsS http://127.0.0.1:8000/health",
      healthCheckSeconds: 180,
    });
  });

  it.each([
    "None. The UI starts empty; start Orders from the UI (press N, any request, a repo such as `you/demo`).",
    "None. Create a project with the platform key:\n`curl -X POST localhost:8090/v1/projects ...`",
    "- None: `make seed` is for production",
  ])("runs no code that a Seed section only mentions after None: %s", (seed) => {
    expect(companionBoot(`## Boot\n\n\`npm start\`\n\n## Seed\n\n${seed}\n\n## Health check\n\n\`curl localhost\`\n`)).not.toHaveProperty("seed");
  });

  it("still runs a Seed whose words only start like None, or that has a code block of its own", () => {
    const seedOf = (seed: string) => companionBoot(`## Boot\n\n\`npm start\`\n\n## Seed\n\n${seed}\n\n## Health check\n\n\`curl localhost\`\n`)!.seed;
    expect(seedOf("Nonetheless, run `make seed`.")).toBe("make seed");
    expect(seedOf("None needed for tests. For the app:\n\n```sh\nmake seed\n```")).toBe("make seed");
  });

  it("has no Seed when the recipe says None, and waits 2 minutes when the health check names no time", () => {
    expect(companionBoot("## Boot\n\n`npm start`\n\n## Seed\n\nNone.\n\n## Health check\n\n`curl -fsS localhost:8000`\n")).toEqual({
      boot: "npm start",
      healthCheck: "curl -fsS localhost:8000",
      healthCheckSeconds: 120,
    });
  });

  it("fetches a health check that is only a URL, as Onboarding lets a recipe give it", () => {
    expect(companionBoot("## Boot\n\n`npm start`\n\n## Health check\n\n`http://localhost:3000/health?deep=1&wait=1` answers within 30 seconds\n")).toEqual({
      boot: "npm start",
      healthCheck: "curl -fsS 'http://localhost:3000/health?deep=1&wait=1'",
      healthCheckSeconds: 30,
    });
  });

  it("is undefined without a Boot or a Health check command", () => {
    expect(companionBoot("## Boot\n\n`npm start`\n")).toBeUndefined();
    expect(companionBoot("## Health check\n\n`curl -fsS localhost:8000`\n")).toBeUndefined();
  });
});
