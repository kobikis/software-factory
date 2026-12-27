import { describe, expect, it } from "vitest";
import { DEFAULT_AREA_GLOBS, lensAreaGlobs, lensVerdicts, routeLenses, ticketRating, type Lens, type RoutedLens } from "./lenses.ts";
import type { RunView, TicketView } from "./orders.ts";
import { TICKET_AREAS, type TicketArea, type TicketRisk } from "./tickets.ts";

const route = (risk: TicketRisk, areas: readonly TicketArea[], changedPaths: readonly string[] = [], areaGlobs = DEFAULT_AREA_GLOBS) =>
  routeLenses({ risk, areas, changedPaths, areaGlobs });

const HIGH = "high risk";

describe("routing a Ticket to its Lenses", () => {
  it.each<[string, TicketRisk, readonly TicketArea[], readonly RoutedLens[]]>([
    ["low risk gets none", "low", [], []],
    ["medium risk gets none", "medium", [], []],
    ["low risk gets none in any area the PM named", "low", TICKET_AREAS, []],
    ["medium risk gets none in any area the PM named, auth and data among them", "medium", TICKET_AREAS, []],
    [
      "high risk gets security and doubt",
      "high",
      [],
      [
        { lens: "security", reason: HIGH },
        { lens: "doubt", reason: HIGH },
      ],
    ],
    [
      "high risk in the data area gets privacy too",
      "high",
      ["data"],
      [
        { lens: "security", reason: HIGH },
        { lens: "privacy", reason: "high risk; areas: data" },
        { lens: "doubt", reason: HIGH },
      ],
    ],
    [
      "high risk in every other area gets no privacy",
      "high",
      ["auth", "api", "infra", "deps", "ui"],
      [
        { lens: "security", reason: HIGH },
        { lens: "doubt", reason: HIGH },
      ],
    ],
  ])("%s", (_, risk, areas, lenses) => {
    expect(route(risk, areas)).toEqual(lenses);
  });
});

describe("routing from the changed files", () => {
  it.each<TicketRisk>(["low", "medium"])("in the auth area brings security at %s risk, naming the files", (risk) => {
    expect(route(risk, [], ["src/auth/session.ts", "src/app/page.tsx", "config/secrets.yml"])).toEqual([
      { lens: "security", reason: "src/auth/session.ts, config/secrets.yml changed (auth)", fromChanges: true },
    ]);
  });

  it("in the auth area names the files at high risk too, where the risk alone brings security", () => {
    expect(route("high", [], ["src/auth/session.ts"])).toEqual([
      { lens: "security", reason: "high risk; src/auth/session.ts changed (auth)" },
      { lens: "doubt", reason: HIGH },
    ]);
  });

  it("names up to three auth files", () => {
    expect(route("low", ["auth"], ["auth/a.ts", "auth/b.ts", "auth/c.ts", "auth/d.ts", "auth/e.ts"])).toEqual([
      { lens: "security", reason: "auth/a.ts, auth/b.ts, auth/c.ts and 2 more changed (auth)", fromChanges: true },
    ]);
  });

  it.each<[string, string]>([
    ["the data area", "db/migrations/0002_add_email.sql"],
    ["the api area", "src/api/users.ts"],
    ["the infra area", ".github/workflows/ci.yml"],
    ["the deps area", "package.json"],
    ["the ui area", "src/app/page.tsx"],
    ["no area", "src/author.ts"],
  ])("in %s brings none below high risk", (_, path) => {
    expect(route("low", [], [path])).toEqual([]);
    expect(route("medium", ["auth"], [path])).toEqual([]);
  });

  it("in the data area brings privacy at high risk, even when the PM didn't name that area", () => {
    expect(route("high", ["api"], ["db/schema.sql"])).toEqual([
      { lens: "security", reason: HIGH },
      { lens: "privacy", reason: "high risk; db/schema.sql changed (data)", fromChanges: true },
      { lens: "doubt", reason: HIGH },
    ]);
  });

  it.each([
    // The names of story 18 of #301: sign-in, session, permission and secret files.
    ...["src/permissions.ts", "src/permission/check.ts", "src/signin/page.tsx", "src/sign-in.ts", "src/app/(auth)/page.tsx"],
    ...["src/authorization.ts", "src/session-store.ts", "src/authMiddleware.ts"],
    // The same names in other casings and with other separators.
    ...["src/Permissions.ts", "src/user-permissions.ts", "src/user_permission.py", "src/userPermissions.ts", "src/permissionCheck/index.ts"],
    ...["src/SignIn.tsx", "src/signIn.ts", "src/sign_in.py", "src/sign-in/page.tsx", "src/(sign-in)/page.tsx", "src/signin.go", "src/SignInForm.tsx"],
    ...["src/(login)/page.tsx", "src/LoginForm.tsx", "src/login-form.tsx", "src/loginForm.tsx", "src/user_login.rb", "src/LogIn.tsx"],
    ...["src/Authorization.java", "src/user-authorization.ts", "src/authenticate.ts", "src/requireAuthentication.ts", "src/oauth2/callback.ts", "src/OAuthClient.ts"],
    ...["src/SessionStore.ts", "src/sessionStore.ts", "src/session_store.py", "src/useSession.ts", "src/user-session/index.ts"],
    ...["src/AuthMiddleware.ts", "src/auth-middleware.ts", "src/auth_middleware.py", "src/useAuthToken.ts", "src/authHelpers/index.ts", "src/user.auth.ts", "bin/auth"],
    ...["config/secrets/prod.yml", "src/SecretStore.ts", "src/credentials/load.ts", "src/PasswordField.tsx", ".env.production"],
  ])("count %s as auth", (path) => {
    expect(route("low", [], [path])).toEqual([{ lens: "security", reason: `${path} changed (auth)`, fromChanges: true }]);
  });

  it.each([
    ...["src/author.ts", "src/authors/list.ts", "src/Author.tsx", "src/coAuthors.ts", "src/co-author.ts", "src/authoring/index.ts", "src/authority.ts"],
    ...["src/design-in.ts", "src/designIn.ts", "src/signing.ts", "src/signing/keys.ts", "src/obsession.ts", "src/Obsession.tsx", "src/loginfo.ts", "src/logInfo.ts", "src/submission.ts"],
  ])("don't count %s as auth", (path) => {
    expect(route("low", [], [path])).toEqual([]);
  });

  it.each([
    ...["tests/unit/test_authorization.py", "src/auth/session.test.ts", "src/permissions.spec.ts", "pkg/auth/login_test.go"],
    ...["src/auth/__tests__/session.ts", "test/auth/helpers.rb", "e2e/sign-in.ts"],
  ])("don't count the test file %s as auth", (path) => {
    expect(route("low", [], [path])).toEqual([]);
  });

  it("names only the auth files that aren't tests when both changed", () => {
    expect(route("low", [], ["src/auth/session.test.ts", "src/auth/session.ts"])).toEqual([
      { lens: "security", reason: "src/auth/session.ts changed (auth)", fromChanges: true },
    ]);
  });

  it("counts a test file that the auth paths it is given name", () => {
    expect(route("low", [], ["tests/guard/keys.ts"], { ...DEFAULT_AREA_GLOBS, auth: ["tests/guard/**"] })).toEqual([
      { lens: "security", reason: "tests/guard/keys.ts changed (auth)", fromChanges: true },
    ]);
  });

  it("uses the area paths it is given in place of the defaults", () => {
    const areaGlobs = { ...DEFAULT_AREA_GLOBS, auth: ["server/guard/**"] };

    expect(route("low", [], ["src/auth/login.ts"], areaGlobs)).toEqual([]);
    expect(route("low", [], ["server/guard/keys.ts"], areaGlobs)).toEqual([
      { lens: "security", reason: "server/guard/keys.ts changed (auth)", fromChanges: true },
    ]);
  });
});

describe("routing when the changed files can't be read", () => {
  const unread = (risk: TicketRisk, areas: readonly TicketArea[] = []) => routeLenses({ risk, areas, changedPaths: undefined, areaGlobs: DEFAULT_AREA_GLOBS });

  it.each<TicketRisk>(["low", "medium"])("brings security at %s risk, since they may be auth files", (risk) => {
    expect(unread(risk, ["data"])).toEqual([{ lens: "security", reason: "the changed files couldn't be read, so they may be auth files", fromChanges: true }]);
  });

  it("changes nothing at high risk", () => {
    expect(unread("high", ["data"])).toEqual(route("high", ["data"]));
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
