import { describe, expect, it } from "vitest";
import { trackerContract } from "@software-factory/foreman/testing";
import { GitHubTracker } from "./index.ts";
import { FakeGitHub, type FakeGitHubOptions } from "./fake-github.ts";

const REPO = "octo/target-app";

trackerContract("GitHubTracker on a GitHub with native issue dependencies", () => {
  const github = new FakeGitHub(REPO);
  return {
    tracker: new GitHubTracker({ repo: REPO, gh: github.gh }),
    prepareBranch: async (name) => ({ head: name, base: "main" }),
  };
});

trackerContract("GitHubTracker on a GitHub without issue dependencies", () => {
  const github = new FakeGitHub(REPO, { dependencies: "unavailable" });
  return {
    tracker: new GitHubTracker({ repo: REPO, gh: github.gh }),
    prepareBranch: async (name) => ({ head: name, base: "main" }),
  };
});

const OTHER = "octo/other-app";

/** A FakeGitHub per repo that know each other, as one GitHub does: an issue in one can be blocked by an issue in the other. */
function twoRepos(options: FakeGitHubOptions = {}) {
  const fakes = new Map<string, FakeGitHub>();
  const others = (repo: string) => fakes.get(repo);
  fakes.set(REPO, new FakeGitHub(REPO, { ...options, others }));
  fakes.set(OTHER, new FakeGitHub(OTHER, { ...options, others }));
  const github = fakes.get(REPO)!;
  const other = fakes.get(OTHER)!;
  return {
    github,
    other,
    tracker: new GitHubTracker({ repo: REPO, gh: github.gh }),
    otherTracker: new GitHubTracker({ repo: OTHER, gh: other.gh }),
  };
}

trackerContract("GitHubTracker beside another repo, with native issue dependencies", () => {
  const { tracker, otherTracker } = twoRepos();
  return { tracker, prepareBranch: async (name) => ({ head: name, base: "main" }), otherRepo: { repo: OTHER, tracker: otherTracker } };
});

trackerContract("GitHubTracker beside another repo, without issue dependencies", () => {
  const { tracker, otherTracker } = twoRepos({ dependencies: "unavailable" });
  return { tracker, prepareBranch: async (name) => ({ head: name, base: "main" }), otherRepo: { repo: OTHER, tracker: otherTracker } };
});

describe("GitHubTracker on a repo named with other casing than GitHub's", () => {
  it("reads a native blocker in its own repo as a bare number, however GitHub cases the repo in its URL", async () => {
    const github = new FakeGitHub(REPO);
    const tracker = new GitHubTracker({ repo: "Octo/Target-App", gh: github.gh });
    const schema = await tracker.createTicket({ title: "Schema", body: "s" });

    const table = await tracker.createTicket({ title: "Table", body: "t", blockedBy: [schema.id] });

    expect((await tracker.getTicket(table.id))?.blockedBy).toEqual([schema.id]);
    expect(await tracker.frontier()).toEqual([expect.objectContaining({ id: schema.id })]);
  });
});

describe("GitHubTracker's blockers in another repo", () => {
  it("are native issue dependencies where GitHub takes them, read back as owner/name#n", async () => {
    const { github, tracker, otherTracker } = twoRepos();
    const endpoint = await otherTracker.createTicket({ title: "Export endpoint", body: "e" });

    const button = await tracker.createTicket({ title: "Export button", body: "b", blockedBy: [`${OTHER}#${endpoint.id}`] });

    expect(github.issue(Number(button.id))).toMatchObject({ body: "b", crossRepoBlockedBy: [`${OTHER}#${endpoint.id}`] });
    expect(button.blockedBy).toEqual([`${OTHER}#${endpoint.id}`]);
  });

  it("fall back to owner/name#n in the Blocked by line when dependencies are unavailable", async () => {
    const { github, tracker, otherTracker } = twoRepos({ dependencies: "unavailable" });
    const schema = await tracker.createTicket({ title: "Schema", body: "s" });
    const endpoint = await otherTracker.createTicket({ title: "Export endpoint", body: "e" });

    const button = await tracker.createTicket({ title: "Export button", body: "Add the button.", blockedBy: [schema.id, `${OTHER}#${endpoint.id}`] });

    expect(github.issue(Number(button.id))?.body).toBe(`Blocked by: #${schema.id}, ${OTHER}#${endpoint.id}\n\nAdd the button.`);
    expect((await tracker.getTicket(button.id))?.blockedBy).toEqual([schema.id, `${OTHER}#${endpoint.id}`]);
  });

  it("are read from a body written by hand, and gate the Frontier on the other repo's issue", async () => {
    const { tracker, otherTracker } = twoRepos();
    const schema = await tracker.createTicket({ title: "Schema", body: "s" });
    const endpoint = await otherTracker.createTicket({ title: "Export endpoint", body: "e" });
    const button = await tracker.createTicket({
      title: "Export button",
      body: `## Blocked by\n\n- ${OTHER}#${endpoint.id}\n- ${REPO}#${schema.id} (this repo's, written in full)\n`,
    });
    await tracker.closeTicket(schema.id);

    expect((await tracker.getTicket(button.id))?.blockedBy).toEqual([`${OTHER}#${endpoint.id}`, schema.id]);
    expect(await tracker.frontier()).toEqual([]);
    await otherTracker.closeTicket(endpoint.id);
    expect((await tracker.frontier()).map((ticket) => ticket.id)).toEqual([button.id]);
  });

  it("put a Ticket on the Frontier once the other repo's body-line blocker is closed", async () => {
    const { tracker, otherTracker } = twoRepos({ dependencies: "unavailable" });
    const endpoint = await otherTracker.createTicket({ title: "Export endpoint", body: "e" });
    const button = await tracker.createTicket({ title: "Export button", body: "b", blockedBy: [`${OTHER}#${endpoint.id}`] });

    expect(await tracker.frontier()).toEqual([]);
    await otherTracker.closeTicket(endpoint.id);
    expect((await tracker.frontier()).map((ticket) => ticket.id)).toEqual([button.id]);
  });
});

describe("GitHubTracker", () => {
  it("uses native issue dependencies when GitHub has them", async () => {
    const github = new FakeGitHub(REPO);
    const tracker = new GitHubTracker({ repo: REPO, gh: github.gh });
    const blocker = await tracker.createTicket({ title: "Schema", body: "s" });

    const blocked = await tracker.createTicket({ title: "API", body: "a", blockedBy: [blocker.id] });

    expect(github.issue(Number(blocked.id))).toMatchObject({ body: "a", blockedBy: [Number(blocker.id)] });
  });

  it("falls back to a Blocked by line in the body when dependencies are unavailable", async () => {
    const github = new FakeGitHub(REPO, { dependencies: "unavailable" });
    const tracker = new GitHubTracker({ repo: REPO, gh: github.gh });
    const schema = await tracker.createTicket({ title: "Schema", body: "s" });
    const auth = await tracker.createTicket({ title: "Auth", body: "s" });

    const api = await tracker.createTicket({ title: "API", body: "Build the API.", blockedBy: [schema.id] });
    await tracker.addBlocker(api.id, auth.id);

    expect(github.issue(Number(api.id))?.body).toBe(`Blocked by: #${schema.id}, #${auth.id}\n\nBuild the API.`);
  });

  it("reads blockers written by hand in the body, as to-tickets writes them", async () => {
    const github = new FakeGitHub(REPO);
    const tracker = new GitHubTracker({ repo: REPO, gh: github.gh });
    const schema = await tracker.createTicket({ title: "Schema", body: "s" });
    const auth = await tracker.createTicket({ title: "Auth", body: "s" });
    const api = await tracker.createTicket({
      title: "API",
      body: `## What to build\n\nThe API.\n\n**Blocked by:** #${schema.id}, #${auth.id}\n`,
    });
    await tracker.closeTicket(schema.id);

    expect((await tracker.getTicket(api.id))?.blockedBy).toEqual([schema.id, auth.id]);
    expect((await tracker.frontier()).map((ticket) => ticket.id)).toEqual([auth.id]);
  });

  it("reads blockers from a Blocked by section of the to-tickets issue template", async () => {
    const github = new FakeGitHub(REPO);
    const tracker = new GitHubTracker({ repo: REPO, gh: github.gh });
    const schema = await tracker.createTicket({ title: "Schema", body: "s" });
    const auth = await tracker.createTicket({ title: "Auth", body: "s" });
    const api = await tracker.createTicket({
      title: "API",
      body: `## What to build\n\nSee #99 for context.\n\n## Blocked by\n\n- #${schema.id}\n- #${auth.id}\n\n## Notes\n\nNot #98.`,
    });

    expect((await tracker.getTicket(api.id))?.blockedBy).toEqual([schema.id, auth.id]);
  });

  it("follows every native blocker even when gh truncates the list", async () => {
    const github = new FakeGitHub(REPO, { blockedByPageSize: 1 });
    const tracker = new GitHubTracker({ repo: REPO, gh: github.gh });
    const schema = await tracker.createTicket({ title: "Schema", body: "s" });
    const auth = await tracker.createTicket({ title: "Auth", body: "s" });
    const api = await tracker.createTicket({ title: "API", body: "a", blockedBy: [schema.id, auth.id] });
    await tracker.closeTicket(schema.id);

    expect((await tracker.getTicket(api.id))?.blockedBy).toEqual([schema.id, auth.id]);
    expect((await tracker.frontier()).map((ticket) => ticket.id)).toEqual([auth.id]);
  });

  it("never reports a pull request as a Ticket", async () => {
    const github = new FakeGitHub(REPO);
    const tracker = new GitHubTracker({ repo: REPO, gh: github.gh });
    await tracker.createTicket({ title: "Schema", body: "s" });
    const pr = await tracker.openPullRequest({ head: "order-1", base: "main", title: "Order 1", body: "b" });

    expect((await tracker.listTickets()).map((ticket) => ticket.title)).toEqual(["Schema"]);
    expect(await tracker.getTicket(pr.id)).toBeUndefined();
  });

  it("reports a failing gh command with its stderr", async () => {
    const tracker = new GitHubTracker({
      repo: REPO,
      gh: async () => ({ code: 4, stdout: "", stderr: "gh: To get started with GitHub CLI, please run:  gh auth login" }),
    });

    await expect(tracker.listTickets()).rejects.toThrow(/gh auth login/);
  });
});
