import { describe, expect, it } from "vitest";
import { InMemoryRepoDocs, InMemoryRepoHost } from "@software-factory/foreman/fakes";
import { localOrGitHubRepoDocs, localOrGitHubRepoHost } from "./local-repos";

describe("localOrGitHubRepoHost", () => {
  it("sends a Local repo to the local host, and every other repo to the GitHub one", async () => {
    const github = new InMemoryRepoHost();
    const local = new InMemoryRepoHost();
    local.setFiles("local/notes", ["only-local.md"]);
    github.setFiles("kobikis/app", ["only-github.md"]);
    const host = localOrGitHubRepoHost(github, local);

    expect(await host.hasFiles("local/notes", ["only-local.md"])).toBe(true);
    expect(await host.hasFiles("kobikis/app", ["only-github.md"])).toBe(true);
    await host.proposeBranch({ targetRepo: "local/notes", branch: "factory/x", title: "T", body: "B" });
    await host.proposeBranch({ targetRepo: "kobikis/app", branch: "factory/y", title: "T", body: "B" });
    expect(local.pullRequests.map((pr) => pr.targetRepo)).toEqual(["local/notes"]);
    expect(github.pullRequests.map((pr) => pr.targetRepo)).toEqual(["kobikis/app"]);
    local.ownerMerges("local/notes", "factory/x");
    expect(await host.isMerged("local/notes", "factory/x")).toBe(true);
    expect(await host.canCreateRepoIn("local")).toBe(false);
  });
});

describe("localOrGitHubRepoDocs", () => {
  it("reads a Local repo's docs locally, and every other repo's from GitHub", async () => {
    const github = new InMemoryRepoDocs();
    const local = new InMemoryRepoDocs();
    const docs = localOrGitHubRepoDocs(github, local);

    await docs.read("local/notes");
    await docs.read("kobikis/app");

    expect(local.reads).toEqual(["local/notes"]);
    expect(github.reads).toEqual(["kobikis/app"]);
  });
});
