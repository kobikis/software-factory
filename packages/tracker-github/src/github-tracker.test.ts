import { describe, expect, it } from "vitest";
import { trackerContract } from "@software-factory/foreman/testing";
import { GitHubTracker } from "./index.ts";
import { FakeGitHub } from "./fake-github.ts";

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
