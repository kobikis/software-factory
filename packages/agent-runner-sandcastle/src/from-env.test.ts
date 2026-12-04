import { describe, expect, it } from "vitest";
import { localClones, sandcastleConfigFromEnv } from "./index.ts";

describe("localClones", () => {
  function clones(existing: string[] = []) {
    const commands: string[][] = [];
    const repoDir = localClones("/repos", {
      exists: async (path) => existing.includes(path),
      exec: async (command, args) => {
        commands.push([command, ...args]);
      },
    });
    return { repoDir, commands };
  }

  it("clones a Target Repo it hasn't seen into the repos directory", async () => {
    const { repoDir, commands } = clones();

    expect(await repoDir("kobikis/example-app")).toBe("/repos/kobikis/example-app");
    expect(commands).toEqual([["gh", "repo", "clone", "kobikis/example-app", "/repos/kobikis/example-app"]]);
  });

  it("reuses a clone that is already there", async () => {
    const { repoDir, commands } = clones(["/repos/kobikis/example-app/.git"]);

    expect(await repoDir("kobikis/example-app")).toBe("/repos/kobikis/example-app");
    expect(commands).toEqual([]);
  });

  it.each(["../etc", "kobikis/..", "kobikis", "a/b/c"])("refuses %s as a Target Repo", async (repo) => {
    const { repoDir, commands } = clones();

    await expect(repoDir(repo)).rejects.toThrow(/owner\/name/);
    expect(commands).toEqual([]);
  });
});

describe("sandcastleConfigFromEnv", () => {
  it("defaults to clones under the factory's data directory and Sandcastle's per-repo image", () => {
    expect(sandcastleConfigFromEnv({}, "/home/owner")).toEqual({
      reposDir: "/home/owner/.local/share/software-factory/repos",
      models: {},
    });
  });

  it("reads the repos directory, image, model per Role and the subscription token", () => {
    expect(
      sandcastleConfigFromEnv(
        {
          FACTORY_REPOS_DIR: "/srv/repos",
          FACTORY_SANDBOX_IMAGE: "sandcastle:factory",
          FACTORY_MODEL_PM: "claude-opus-5-5",
          FACTORY_MODEL_BACKEND: "claude-sonnet-5-5",
          CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-test",
          UNRELATED: "x",
        },
        "/home/owner",
      ),
    ).toEqual({
      reposDir: "/srv/repos",
      imageName: "sandcastle:factory",
      models: { pm: "claude-opus-5-5", backend: "claude-sonnet-5-5" },
      agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-test" },
    });
  });
});
