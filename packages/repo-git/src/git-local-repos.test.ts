import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { git, GitLocalRepos } from "./index.ts";

// Real git in temp folders: a made-up home folder holds the allowed root
// (`code`) with the owner's repos in it, and a `.ssh` folder beside it that
// must stay out of reach.

let base: string;
let home: string;
let root: string;

async function repoAt(path: string, origin?: string): Promise<string> {
  await mkdir(path, { recursive: true });
  await git(path, ["init", "--quiet", "--initial-branch=main"]);
  if (origin) await git(path, ["remote", "add", "origin", origin]);
  return path;
}

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "sf-local-repos-"));
  home = join(base, "home");
  root = join(home, "code");
  await repoAt(join(root, "turncall"), "git@github.com:kobikis/turncall.git");
  await repoAt(join(root, "https-app"), "https://github.com/kobikis/https-app");
  await repoAt(join(root, "https-dot-git"), "https://github.com/kobikis/https-dot-git.git");
  await repoAt(join(root, "offline"));
  await repoAt(join(root, "clients", "acme"));
  await repoAt(join(root, "on-gitlab"), "git@gitlab.com:kobikis/on-gitlab.git");
  await mkdir(join(root, "plain-folder"), { recursive: true });
  await repoAt(join(home, ".ssh"), "git@github.com:kobikis/secret.git");
  await symlink(join(home, ".ssh"), join(root, "sneaky"));
  await symlink(join(root, "turncall"), join(root, "turncall-link"));
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

function resolver(): GitLocalRepos {
  return new GitLocalRepos({ root, home });
}

describe("GitLocalRepos", () => {
  it("resolves a folder whose origin is GitHub over SSH to owner/name", async () => {
    expect(await resolver().resolve(join(root, "turncall"))).toEqual({
      ok: true,
      kind: "github",
      targetRepo: "kobikis/turncall",
      folder: await realpath(join(root, "turncall")),
    });
  });

  it("resolves a GitHub origin over HTTPS, with or without .git", async () => {
    expect(await resolver().resolve(join(root, "https-app"))).toMatchObject({ ok: true, kind: "github", targetRepo: "kobikis/https-app" });
    expect(await resolver().resolve(join(root, "https-dot-git"))).toMatchObject({
      ok: true,
      kind: "github",
      targetRepo: "kobikis/https-dot-git",
    });
  });

  it("names a folder with no origin local/<path under the root>", async () => {
    expect(await resolver().resolve(join(root, "offline"))).toMatchObject({ ok: true, kind: "local", targetRepo: "local/offline" });
    expect(await resolver().resolve(join(root, "clients", "acme"))).toMatchObject({
      ok: true,
      kind: "local",
      targetRepo: "local/clients/acme",
    });
  });

  it("treats an origin that isn't on GitHub as a local repo", async () => {
    expect(await resolver().resolve(join(root, "on-gitlab"))).toMatchObject({ ok: true, kind: "local", targetRepo: "local/on-gitlab" });
  });

  it("expands ~ to the home folder and ignores trailing slashes", async () => {
    expect(await resolver().resolve("~/code/turncall")).toMatchObject({ ok: true, targetRepo: "kobikis/turncall" });
    expect(await resolver().resolve("~/code/turncall/")).toMatchObject({ ok: true, targetRepo: "kobikis/turncall" });
    expect(await resolver().resolve(`${join(root, "turncall")}//`)).toMatchObject({ ok: true, targetRepo: "kobikis/turncall" });
  });

  it("follows a symlink that stays inside the root", async () => {
    expect(await resolver().resolve(join(root, "turncall-link"))).toMatchObject({
      ok: true,
      targetRepo: "kobikis/turncall",
      folder: await realpath(join(root, "turncall")),
    });
  });

  it("refuses every path, naming the setting, while no root is set", async () => {
    const result = await new GitLocalRepos({ root: undefined, home }).resolve(join(root, "turncall"));
    expect(result).toEqual({ ok: false, error: expect.stringContaining("FACTORY_LOCAL_REPOS_ROOT") });
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/isn't set/) });
  });

  it("refuses a path outside the root", async () => {
    expect(await resolver().resolve("~/.ssh")).toEqual({ ok: false, error: expect.stringMatching(/outside FACTORY_LOCAL_REPOS_ROOT/) });
  });

  it("refuses a path that escapes the root through ..", async () => {
    expect(await resolver().resolve("~/code/../.ssh")).toEqual({ ok: false, error: expect.stringMatching(/escapes .* through `\.\.`/) });
  });

  it("refuses a path that escapes the root through a symlink", async () => {
    expect(await resolver().resolve("~/code/sneaky")).toEqual({ ok: false, error: expect.stringMatching(/escapes .* through a symlink/) });
  });

  it("refuses a folder that isn't a git repo", async () => {
    expect(await resolver().resolve("~/code/plain-folder")).toEqual({ ok: false, error: expect.stringMatching(/isn't a git repo/) });
  });

  it("refuses a folder inside a git repo that isn't the repo's own top folder", async () => {
    await mkdir(join(root, "turncall", "src"), { recursive: true });
    expect(await resolver().resolve("~/code/turncall/src")).toEqual({ ok: false, error: expect.stringMatching(/isn't a git repo/) });
  });

  it("refuses a path with no folder", async () => {
    expect(await resolver().resolve("~/code/nowhere")).toEqual({ ok: false, error: expect.stringMatching(/no folder/) });
  });

  it("refuses the root itself", async () => {
    expect(await resolver().resolve("~/code")).toEqual({ ok: false, error: expect.stringMatching(/is FACTORY_LOCAL_REPOS_ROOT itself/) });
  });

  it("refuses a relative path", async () => {
    expect(await resolver().resolve("code/turncall")).toEqual({ ok: false, error: expect.stringMatching(/starts with \/ or ~/) });
  });
});
