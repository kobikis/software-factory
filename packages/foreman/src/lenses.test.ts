import { describe, expect, it } from "vitest";
import { DEFAULT_AREA_GLOBS, lensAreaGlobs, lensVerdicts, routeLenses, ticketRating, type Lens, type RoutedLens } from "./lenses.ts";
import type { RunView, TicketView } from "./orders.ts";
import type { TicketArea, TicketRisk } from "./tickets.ts";

const route = (risk: TicketRisk, areas: readonly TicketArea[], changedPaths: readonly string[] = [], areaGlobs = DEFAULT_AREA_GLOBS) =>
  routeLenses({ risk, areas, changedPaths, areaGlobs });

describe("routing a Ticket to its Lenses", () => {
  it.each<[string, TicketRisk, readonly TicketArea[], readonly string[], readonly RoutedLens[]]>([
    ["a low-risk Ticket touching nothing gets none", "low", [], [], []],
    ["a low-risk UI Ticket gets none, even with its UI files changed", "low", ["ui"], ["src/app/page.tsx", "src/theme.css"], []],
    ["medium risk gets security", "medium", [], [], [{ lens: "security", reason: "medium risk" }]],
    [
      "high risk gets security and doubt",
      "high",
      [],
      [],
      [
        { lens: "security", reason: "high risk" },
        { lens: "doubt", reason: "high risk" },
      ],
    ],
    [
      "high risk touching data gets all three",
      "high",
      ["data"],
      [],
      [
        { lens: "security", reason: "high risk" },
        { lens: "privacy", reason: "areas: data" },
        { lens: "doubt", reason: "high risk" },
      ],
    ],
    ["auth gets security at low risk", "low", ["auth"], [], [{ lens: "security", reason: "areas: auth" }]],
    ["api and deps get security, naming both", "low", ["api", "deps", "ui"], [], [{ lens: "security", reason: "areas: api, deps" }]],
    ["infra gets security", "low", ["infra"], [], [{ lens: "security", reason: "areas: infra" }]],
    ["data gets privacy", "low", ["data"], [], [{ lens: "privacy", reason: "areas: data" }]],
    ["medium risk touching auth names both reasons", "medium", ["auth"], [], [{ lens: "security", reason: "medium risk; areas: auth" }]],
  ])("%s", (_, risk, areas, changedPaths, lenses) => {
    expect(route(risk, areas, changedPaths)).toEqual(lenses);
  });
});

describe("re-routing from the changed paths", () => {
  it.each<[string, TicketRisk, readonly TicketArea[], readonly string[], readonly RoutedLens[]]>([
    [
      "a changed dependency manifest adds security",
      "low",
      ["ui"],
      ["src/app/page.tsx", "package.json"],
      [{ lens: "security", reason: "package.json changed (deps)", fromChanges: true }],
    ],
    [
      "a changed migration adds privacy",
      "low",
      [],
      ["db/migrations/0002_add_email.sql"],
      [{ lens: "privacy", reason: "db/migrations/0002_add_email.sql changed (data)", fromChanges: true }],
    ],
    [
      "an auth module and a nested lockfile both say why",
      "low",
      [],
      ["src/auth/session.ts", "packages/web/package-lock.json"],
      [{ lens: "security", reason: "src/auth/session.ts changed (auth); packages/web/package-lock.json changed (deps)", fromChanges: true }],
    ],
    [
      "CI config adds security",
      "low",
      [],
      [".github/workflows/ci.yml"],
      [{ lens: "security", reason: ".github/workflows/ci.yml changed (infra)", fromChanges: true }],
    ],
    [
      "an API route adds security",
      "low",
      [],
      ["src/api/users.ts"],
      [{ lens: "security", reason: "src/api/users.ts changed (api)", fromChanges: true }],
    ],
    [
      "a Lens the PM predicted isn't added again",
      "medium",
      [],
      ["package.json"],
      [{ lens: "security", reason: "medium risk" }],
    ],
    [
      "many files in one area are named up to three",
      "low",
      [],
      ["package.json", "package-lock.json", "a/package.json", "b/package.json", "c/package.json"],
      [{ lens: "security", reason: "package.json, package-lock.json, a/package.json and 2 more changed (deps)", fromChanges: true }],
    ],
    ["a file whose name only looks like an area doesn't count", "low", [], ["src/author.ts", "docs/apiary.md"], []],
    ["changed paths never add doubt, which is about risk", "low", [], ["src/auth/login.ts", "db/schema.sql"], [
      { lens: "security", reason: "src/auth/login.ts changed (auth)", fromChanges: true },
      { lens: "privacy", reason: "db/schema.sql changed (data)", fromChanges: true },
    ]],
  ])("%s", (_, risk, areas, changedPaths, lenses) => {
    expect(route(risk, areas, changedPaths)).toEqual(lenses);
  });

  it("uses the area globs it is given in place of the defaults", () => {
    const areaGlobs = { ...DEFAULT_AREA_GLOBS, deps: ["vendor/manifest.txt"] };

    expect(route("low", [], ["package.json"], areaGlobs)).toEqual([]);
    expect(route("low", [], ["vendor/manifest.txt"], areaGlobs)).toEqual([
      { lens: "security", reason: "vendor/manifest.txt changed (deps)", fromChanges: true },
    ]);
  });
});

describe("the docs Lens, for a repo whose Run Recipe names its docs", () => {
  const docs = { docs: ["docs/**/*.mdx", "README.md"], surface: ["src/turncall/api/**", "src/turncall/domain/models.py"] };
  const routeDocs = (areas: readonly TicketArea[], changedPaths: readonly string[], given: typeof docs | null = docs) =>
    routeLenses({ risk: "low", areas, changedPaths, areaGlobs: { ...DEFAULT_AREA_GLOBS, api: [], ui: [] }, ...(given !== null && { docs: given }) }).filter(
      (routed) => routed.lens === "docs",
    );

  it("comes with the PM's api or ui areas", () => {
    expect(routeDocs(["ui"], [])).toEqual([{ lens: "docs", reason: "areas: ui" }]);
    expect(routeDocs(["api", "ui"], [])).toEqual([{ lens: "docs", reason: "areas: api, ui" }]);
  });

  it("is added when the changed files touch the repo's surface, saying which", () => {
    expect(routeDocs([], ["src/turncall/api/v1/schemas/agents.py", "tests/test_agents.py"])).toEqual([
      { lens: "docs", reason: "src/turncall/api/v1/schemas/agents.py changed (surface)", fromChanges: true },
    ]);
  });

  it("isn't added for changes off the surface", () => {
    expect(routeDocs([], ["src/turncall/internal/cache.py"])).toEqual([]);
  });

  it("never comes without a Docs section that names docs paths, whatever the areas or changes", () => {
    expect(routeDocs(["api", "ui"], ["src/turncall/api/v1/schemas/agents.py"], null)).toEqual([]);
    expect(routeDocs(["api"], ["src/turncall/api/v1/schemas/agents.py"], { docs: [], surface: docs.surface })).toEqual([]);
  });

  it("comes last, after the other Lenses", () => {
    expect(routeLenses({ risk: "high", areas: ["api"], changedPaths: [], areaGlobs: DEFAULT_AREA_GLOBS, docs }).map((lens) => lens.lens)).toEqual([
      "security",
      "doubt",
      "docs",
    ]);
  });
});

describe("the area globs, from the Run Recipe's Diff check section", () => {
  const recipe = (diffCheck: string) => ["# Run Recipe", "", "## Test", "", "`npm test`", "", "## Diff check", "", diffCheck, "", "## Seed", "", "- area data: ignored/**"].join("\n");

  it("are the defaults without a recipe or a Diff check section", () => {
    expect(lensAreaGlobs(undefined)).toEqual({ areaGlobs: DEFAULT_AREA_GLOBS, problems: [] });
    expect(lensAreaGlobs("# Run Recipe\n\n## Test\n\n`npm test`")).toEqual({ areaGlobs: DEFAULT_AREA_GLOBS, problems: [] });
  });

  it("override one area's globs at a time, and leave the rest of the section to the Diff check", () => {
    const { areaGlobs, problems } = lensAreaGlobs(
      recipe(["- new file lines: 400", "- area deps: vendor/manifest.txt, tools/*.lock", "- area `auth`: `src/security/**`", "- ignore: generated/**"].join("\n")),
    );

    expect(problems).toEqual([]);
    expect(areaGlobs).toEqual({ ...DEFAULT_AREA_GLOBS, deps: ["vendor/manifest.txt", "tools/*.lock"], auth: ["src/security/**"] });
  });

  it("map an area to nothing with none", () => {
    expect(lensAreaGlobs(recipe("- area ui: none")).areaGlobs).toEqual({ ...DEFAULT_AREA_GLOBS, ui: [] });
  });

  it("keep the defaults for an area line they can't read, and say why", () => {
    const { areaGlobs, problems } = lensAreaGlobs(recipe(["- area billing: billing/**", "- area auth:"].join("\n")));

    expect(areaGlobs).toEqual(DEFAULT_AREA_GLOBS);
    expect(problems).toEqual([
      "The Run Recipe's Diff check names an unknown area, billing (areas: auth, data, api, infra, deps, ui); its defaults stay.",
      "The Run Recipe's Diff check gives area auth no paths (say none to map it to nothing); its defaults stay.",
    ]);
  });
});

describe("a Ticket's Lenses, as its card shows them", () => {
  const ticket = (lenses?: readonly RoutedLens[]): TicketView => ({
    id: "7",
    targetRepo: "kobikis/example-app",
    title: "Sign-in form",
    roles: ["backend"],
    blockedBy: [],
    state: "InReview",
    ...(lenses !== undefined && { lenses }),
  });
  const run = (id: string, lens: Lens, status: RunView["status"], verdict?: RunView["verdict"]): RunView => ({
    id,
    ticketId: "7",
    role: lens,
    lens,
    reviewer: true,
    status,
    ...(verdict !== undefined && { verdict }),
  });

  it("say medium risk and no areas for a Ticket the PM didn't rate", () => {
    expect(ticketRating(ticket())).toEqual({ risk: "medium", areas: [] });
    expect(ticketRating({ ...ticket(), risk: "high", areas: ["auth", "ui"] })).toEqual({ risk: "high", areas: ["auth", "ui"] });
  });

  it("are none before the Ticket's first review", () => {
    expect(lensVerdicts({ runs: [] }, ticket())).toEqual([]);
  });

  it("give each Lens's reason and the verdict of its latest Run", () => {
    const lenses: RoutedLens[] = [
      { lens: "security", reason: "high risk" },
      { lens: "privacy", reason: "db/schema.sql changed (data)", fromChanges: true },
      { lens: "doubt", reason: "high risk" },
    ];
    const runs = [
      run("r1", "security", "Finished", "ChangesRequested"),
      run("r2", "privacy", "Finished", "Passed"),
      run("r3", "security", "Running"),
      { ...run("r4", "doubt", "Finished", "Passed"), ticketId: "8" },
    ];

    expect(lensVerdicts({ runs }, ticket(lenses))).toEqual([
      { lens: "security", reason: "high risk", fromChanges: false, verdict: "Reviewing" },
      { lens: "privacy", reason: "db/schema.sql changed (data)", fromChanges: true, verdict: "Passed" },
      { lens: "doubt", reason: "high risk", fromChanges: false, verdict: "Not run yet" },
    ]);
  });

  it.each<[RunView["status"], RunView["verdict"] | undefined, string]>([
    ["Finished", "ChangesRequested", "Changes requested"],
    // Its verdict contradicted its findings, so it is asked again, as the review round counts it.
    ["Finished", undefined, "Starting again"],
    ["Failed", undefined, "Failed"],
    ["SandboxFailed", undefined, "Starting again"],
    ["Stopped", undefined, "Stopped"],
    ["Interrupted", undefined, "Stopped"],
    ["WaitingOnOwner", undefined, "Reviewing"],
  ])("say %s %s as %s", (status, verdict, words) => {
    const view = lensVerdicts({ runs: [run("r1", "security", status, verdict)] }, ticket([{ lens: "security", reason: "medium risk" }]));
    expect(view[0]?.verdict).toBe(words);
  });
});
