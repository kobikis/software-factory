import { describe, expect, it } from "vitest";
import { connectionDetailRows, connectionSummary, createForeman, GITHUB_ASSISTANT_PERMISSIONS, githubTokenMessage, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

// GitHub for the Assistant as a connection (README "GitHub for the Assistant"):
// its card's state, its details and the words for them, never its token.

async function factory() {
  const foreman = createForeman(createFakePorts({ now: new Date("2026-12-05T10:00:00Z") }), { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { foreman, events };
}

const CONNECTED = {
  name: "github-assistant",
  state: "connected",
  details: {
    login: "octo-owner",
    repos: ["octo-org/widgets", "octo-org/gadgets"],
    repoCount: 2,
    permissions: ["metadata", "issues", "pulls", "contents", "actions", "statuses"],
    checkedOn: "octo-org/widgets",
  },
} as const;

describe("GitHub for the Assistant, as a connection", () => {
  it("is a card of its own, after Google for the Assistant", async () => {
    const { foreman } = await factory();

    expect(foreman.connections().map((connection) => connection.name)).toEqual(["factory-claude", "slack", "telegram", "google-assistant", "github-assistant", "assistant-model"]);
  });

  it("keeps whose token it is, which repos it reaches and what it can read, as a ConnectionChanged event", async () => {
    const { foreman, events } = await factory();

    expect(await foreman.setConnectionState(CONNECTED, "connected")).toEqual({ ok: true });

    expect(events).toEqual([{ type: "ConnectionChanged", at: "2026-12-05T10:00:00.000Z", reason: "connected", connection: { ...CONNECTED, changedAt: "2026-12-05T10:00:00.000Z" } }]);
  });

  it("refuses details that aren't a GitHub login, repo names or the permissions it knows", async () => {
    const { foreman } = await factory();
    const set = (details: object) => foreman.setConnectionState({ name: "github-assistant", state: "connected", details } as never, "changed");

    expect(await set({ login: "has spaces" })).toEqual({ ok: false, error: "GitHub for the Assistant's login is a GitHub login." });
    expect(await set({ repos: ["not a repo"] })).toEqual({ ok: false, error: "GitHub for the Assistant's repos must be a list of owner/name repos." });
    expect(await set({ permissions: ["administration"] })).toEqual({
      ok: false,
      error: "GitHub for the Assistant's permissions must list metadata, issues, pulls, contents, actions or statuses.",
    });
    expect(await set({ checkedOn: "not a repo" })).toEqual({ ok: false, error: "GitHub for the Assistant's checkedOn is an owner/name repo." });
    expect(await set({ repos: ["-bad/name"] })).toEqual({ ok: false, error: "GitHub for the Assistant's repos must be a list of owner/name repos." });
    expect(await set({ repoCount: -1 })).toEqual({ ok: false, error: "GitHub for the Assistant's repoCount is a count." });
  });

  it("refuses a GitHub token anywhere in its state, and never repeats it", async () => {
    const { foreman, events } = await factory();

    for (const token of [["github_pat_", "11PLANTED0123456789"].join(""), ["ghp_", "PLANTED0123456789abcdef"].join(""), ["gho_", "PLANTED0123"].join("")]) {
      const result = await foreman.setConnectionState({ name: "github-assistant", state: "needs-attention", problem: `GitHub refused ${token}` }, "refused");
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(token);
    }
    expect(events).toEqual([]);
  });

  it("lists the token's account, repos and permissions on the card, and sums it up in one line", () => {
    expect(connectionDetailRows(CONNECTED)).toEqual([
      { label: "Account", value: "@octo-owner" },
      { label: "Repos", value: "octo-org/widgets, octo-org/gadgets" },
      { label: "Permissions", value: "Read Metadata, Issues, Pull requests, Contents, Actions and Commit statuses" },
      { label: "Checked on", value: "octo-org/widgets" },
    ]);
    expect(connectionSummary(CONNECTED)).toBe("GitHub for the Assistant: Connected as @octo-owner, reaching 2 repos");
    expect(
      connectionDetailRows({ name: "github-assistant", state: "connected", details: { login: "octo-owner", repos: ["octo-org/widgets"], repoCount: 25, permissions: ["metadata", "issues"], missing: ["actions"] } }),
    ).toEqual([
      { label: "Account", value: "@octo-owner" },
      { label: "Repos", value: "octo-org/widgets and 24 more (all 25 repos it can reach)" },
      { label: "Permissions", value: "Read Metadata and Issues" },
      { label: "Can't read", value: "Actions" },
    ]);
    // GitHub lists at most 100 repos at once: past that the count is only a floor.
    expect(
      connectionDetailRows({ name: "github-assistant", state: "connected", details: { repos: ["octo-org/widgets"], repoCount: 100, moreRepos: true } }),
    ).toEqual([{ label: "Repos", value: "octo-org/widgets and at least 99 more" }]);
    // Checked on a public repo, its reads of issues and pull requests prove nothing; on an empty one, Contents has nothing to read.
    expect(
      connectionDetailRows({
        name: "github-assistant",
        state: "connected",
        details: { permissions: ["metadata", "issues", "pulls", "contents"], checkedOn: "octo-org/widgets", checkedOnPublic: true, emptyRepo: true },
      }),
    ).toEqual([
      { label: "Permissions", value: "Read Metadata, Issues, Pull requests and Contents (the repo is empty)" },
      {
        label: "Checked on",
        value: "octo-org/widgets, a public repo: anyone can read its issues and pull requests, so that doesn't show the token can read them on your private repos",
      },
    ]);
    expect(connectionDetailRows({ name: "github-assistant", state: "from-env", details: { demo: true } })).toEqual([{ label: "Data", value: "Made-up issues and pull requests (demo)" }]);
    expect(connectionSummary({ name: "github-assistant", state: "not-connected", details: {} })).toBe("GitHub for the Assistant: Not connected");
  });

  it("asks for exactly the permissions the spec names, in words", () => {
    expect(GITHUB_ASSISTANT_PERMISSIONS).toEqual([
      { name: "Issues", access: "Read and write" },
      { name: "Pull requests", access: "Read and write" },
      { name: "Contents", access: "Read-only" },
      { name: "Actions", access: "Read-only" },
      { name: "Commit statuses", access: "Read-only" },
      { name: "Metadata", access: "Read-only" },
    ]);
  });

  it("explains each refused token in plain words", () => {
    expect(githubTokenMessage({ problem: "refused" })).toBe("GitHub refused this token: it's wrong, expired or revoked. Make a new one and paste it.");
    expect(githubTokenMessage({ problem: "classic" })).toBe(
      "That's a classic token, which reaches every repo you can. Make a fine-grained token instead, for only the repos the Assistant should read.",
    );
    expect(githubTokenMessage({ problem: "not-a-token" })).toBe("That isn't a GitHub personal access token: a fine-grained one starts with github_pat_.");
    expect(githubTokenMessage({ problem: "no-repos" })).toBe("This token reaches no repos. Edit it on GitHub and pick the repos the Assistant should read.");
    expect(githubTokenMessage({ problem: "unreachable" })).toBe("GitHub didn't answer, so nothing was saved. Try again in a moment.");
  });
});
