import { describe, expect, it } from "vitest";
import { GitHubRepoHost, type GhExec, type GhResult } from "./index.ts";

/**
 * A fake `gh` for the account-level calls behind creating a missing Target
 * Repo: who the login is, which organisations it belongs to, and which repos
 * exist. Shaped like gh 2.x output; anything else fails loudly.
 */
class FakeGitHubAccount {
  readonly login = "factory-bot";
  /** The login's organisations: its role there, and whether plain members may create private repos. */
  readonly orgs = new Map<string, { role: "admin" | "member"; state?: "active" | "pending"; membersCanCreatePrivate?: boolean }>();
  readonly repos = new Map<string, { private: boolean; description: string; defaultBranch: string; files: string[] }>();
  /** The branch a repo created with a README gets, from the account's settings. */
  newRepoBranch = "main";
  readonly calls: { args: readonly string[]; stdin?: string }[] = [];

  readonly gh: GhExec = async (args, options = {}) => {
    this.calls.push({ args, ...(options.stdin !== undefined && { stdin: options.stdin }) });
    const [group, verb] = args;
    if (group === "repo" && verb === "create") return this.#create(args);
    if (group !== "api") return fail(`FakeGitHubAccount does not understand: gh ${args.join(" ")}`);
    const method = flag(args, "--method") ?? "GET";
    const path = args.find((arg, index) => index > 0 && !arg.startsWith("-") && args[index - 1] !== "--method" && args[index - 1] !== "--input") ?? "";
    if (method === "GET" && path === "user") return ok({ login: this.login });
    const membership = /^user\/memberships\/orgs\/([^/]+)$/.exec(path);
    if (method === "GET" && membership) {
      const org = this.orgs.get(membership[1]!);
      return org ? ok({ state: org.state ?? "active", role: org.role }) : fail("gh: Not Found (HTTP 404)");
    }
    const orgPath = /^orgs\/([^/]+)$/.exec(path);
    if (method === "GET" && orgPath) {
      const org = this.orgs.get(orgPath[1]!);
      if (!org) return fail("gh: Not Found (HTTP 404)");
      return ok({
        login: orgPath[1],
        ...(org.membersCanCreatePrivate !== undefined && { members_can_create_private_repositories: org.membersCanCreatePrivate }),
      });
    }
    const repoPath = /^repos\/([^/]+\/[^/]+)$/.exec(path);
    if (method === "GET" && repoPath) {
      const repo = this.repos.get(repoPath[1]!);
      return repo ? ok({ full_name: repoPath[1], private: repo.private, default_branch: repo.defaultBranch }) : fail("gh: Not Found (HTTP 404)");
    }
    const rename = /^repos\/([^/]+\/[^/]+)\/branches\/([^/]+)\/rename$/.exec(path);
    if (method === "POST" && rename) {
      const repo = this.repos.get(rename[1]!);
      if (!repo || repo.defaultBranch !== rename[2]) return fail("gh: Not Found (HTTP 404)");
      repo.defaultBranch = (JSON.parse(options.stdin ?? "{}") as { new_name: string }).new_name;
      return ok({ name: repo.defaultBranch });
    }
    return fail(`FakeGitHubAccount does not understand: gh ${args.join(" ")}`);
  };

  #create(args: readonly string[]): GhResult {
    const name = args[2] ?? "";
    if (!args.includes("--private") || !args.includes("--add-readme")) return fail("expected --private and --add-readme");
    if (this.repos.has(name)) return fail("GraphQL: Name already exists on this account (createRepository)");
    this.repos.set(name, { private: true, description: flag(args, "--description") ?? "", defaultBranch: this.newRepoBranch, files: ["README.md"] });
    return { code: 0, stdout: `https://github.com/${name}\n`, stderr: "" };
  }
}

function flag(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function ok(value: unknown): GhResult {
  return { code: 0, stdout: JSON.stringify(value), stderr: "" };
}

function fail(stderr: string): GhResult {
  return { code: 1, stdout: "", stderr: `${stderr}\n` };
}

function setup() {
  const github = new FakeGitHubAccount();
  const host = new GitHubRepoHost({ gh: github.gh, repoDir: async (targetRepo) => `/factory/repos/${targetRepo}` });
  return { github, host };
}

describe("GitHubRepoHost: repos that may not exist yet", () => {
  it("says whether a repo exists", async () => {
    const { github, host } = setup();
    github.repos.set("kobikis/app", { private: true, description: "", defaultBranch: "main", files: [] });

    expect(await host.repoExists("kobikis/app")).toBe(true);
    expect(await host.repoExists("kobikis/demo-factory")).toBe(false);
  });

  it("reports a GitHub failure rather than calling a repo missing", async () => {
    const host = new GitHubRepoHost({
      gh: async () => ({ code: 4, stdout: "", stderr: "gh: To get started with GitHub CLI, please run:  gh auth login" }),
      repoDir: async () => "/factory/repos/x",
    });

    await expect(host.repoExists("kobikis/app")).rejects.toThrow(/gh auth login/);
  });

  it("may create repos under its own login, whatever its case", async () => {
    const { host } = setup();

    expect(await host.canCreateRepoIn("factory-bot")).toBe(true);
    expect(await host.canCreateRepoIn("Factory-Bot")).toBe(true);
  });

  it("may create repos in an organisation it administers, or one that lets members create private repos", async () => {
    const { github, host } = setup();
    github.orgs.set("owned-org", { role: "admin" });
    github.orgs.set("open-org", { role: "member", membersCanCreatePrivate: true });

    expect(await host.canCreateRepoIn("owned-org")).toBe(true);
    expect(await host.canCreateRepoIn("open-org")).toBe(true);
  });

  it("may not create repos in someone else's account, an organisation it isn't in, or one that forbids members", async () => {
    const { github, host } = setup();
    github.orgs.set("closed-org", { role: "member", membersCanCreatePrivate: false });
    github.orgs.set("invited-org", { role: "admin", state: "pending" });

    expect(await host.canCreateRepoIn("someone-else")).toBe(false);
    expect(await host.canCreateRepoIn("closed-org")).toBe(false);
    expect(await host.canCreateRepoIn("invited-org")).toBe(false);
  });

  it("creates a private repo with a README and the description, on main", async () => {
    const { github, host } = setup();

    await host.createRepo({ targetRepo: "kobikis/demo-factory", description: "Build a demo factory landing page" });

    expect(github.repos.get("kobikis/demo-factory")).toEqual({
      private: true,
      description: "Build a demo factory landing page",
      defaultBranch: "main",
      files: ["README.md"],
    });
    expect(github.calls[0]!.args).toEqual([
      "repo",
      "create",
      "kobikis/demo-factory",
      "--private",
      "--add-readme",
      "--description",
      "Build a demo factory landing page",
    ]);
  });

  it("renames the first branch to main when the account names new branches otherwise", async () => {
    const { github, host } = setup();
    github.newRepoBranch = "master";

    await host.createRepo({ targetRepo: "kobikis/demo-factory", description: "Demo" });

    expect(github.repos.get("kobikis/demo-factory")?.defaultBranch).toBe("main");
  });

  it("says why GitHub refused to create the repo", async () => {
    const { github, host } = setup();
    github.repos.set("kobikis/demo-factory", { private: false, description: "", defaultBranch: "main", files: [] });

    await expect(host.createRepo({ targetRepo: "kobikis/demo-factory", description: "Demo" })).rejects.toThrow(
      /Name already exists on this account/,
    );
  });

  it("refuses names that aren't owner/name, without calling gh", async () => {
    const { github, host } = setup();

    await expect(host.createRepo({ targetRepo: "--help/x", description: "Demo" })).rejects.toThrow(/Not an owner\/name repo/);
    await expect(host.canCreateRepoIn("a/b")).rejects.toThrow(/Not a GitHub owner/);
    expect(github.calls).toEqual([]);
  });
});
