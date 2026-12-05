import { describe, expect, it } from "vitest";
import { localClones, sandboxLimitsFromEnv, sandcastleAgentRunnerFromEnv, sandcastleConfigFromEnv } from "./index.ts";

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

  it("hands a Local repo to its own clones, made from the owner's folder, and never to gh", async () => {
    const commands: string[][] = [];
    const asked: string[] = [];
    const repoDir = localClones(
      "/repos",
      { exists: async () => false, exec: async (command, args) => void commands.push([command, ...args]) },
      async (targetRepo) => {
        asked.push(targetRepo);
        return `/repos/${targetRepo}`;
      },
    );

    expect(await repoDir("local/clients/acme")).toBe("/repos/local/clients/acme");
    expect(asked).toEqual(["local/clients/acme"]);
    expect(commands).toEqual([]);
  });

  it("refuses a Local repo when there are no local clones", async () => {
    const { repoDir, commands } = clones();

    await expect(repoDir("local/notes")).rejects.toThrow(/Local repo/);
    expect(commands).toEqual([]);
  });
});

describe("sandcastleConfigFromEnv", () => {
  it("defaults to clones under the factory's data directory and Sandcastle's per-repo image", () => {
    expect(sandcastleConfigFromEnv({}, "/home/owner")).toEqual({
      reposDir: "/home/owner/.local/share/software-factory/repos",
      evidenceDir: "/home/owner/.local/share/software-factory/evidence",
      models: {},
      brainMcpUrl: "http://host.docker.internal:3000/api/mcp",
    });
  });

  it("points agents at the Brain's MCP server on the factory's port, or at FACTORY_BRAIN_MCP_URL", () => {
    expect(sandcastleConfigFromEnv({ FACTORY_PORT: "3100" }, "/home/owner").brainMcpUrl).toBe(
      "http://host.docker.internal:3100/api/mcp",
    );
    expect(sandcastleConfigFromEnv({ FACTORY_BRAIN_MCP_URL: "http://brain.internal/api/mcp" }, "/home/owner").brainMcpUrl).toBe(
      "http://brain.internal/api/mcp",
    );
  });

  it("reads the repos directory, evidence directory, image, model per Role and the subscription token", () => {
    expect(
      sandcastleConfigFromEnv(
        {
          FACTORY_REPOS_DIR: "/srv/repos",
          FACTORY_EVIDENCE_DIR: "/srv/evidence",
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
      evidenceDir: "/srv/evidence",
      imageName: "sandcastle:factory",
      models: { pm: "claude-opus-5-5", backend: "claude-sonnet-5-5" },
      agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-test" },
      brainMcpUrl: "http://host.docker.internal:3000/api/mcp",
    });
  });
});

describe("sandboxLimitsFromEnv", () => {
  it("defaults to 2048 processes, 6g of memory and 2 CPUs per sandbox", () => {
    expect(sandboxLimitsFromEnv({})).toEqual({ pidsLimit: 2048, memory: "6g", cpus: 2 });
  });

  it("reads each sandbox's process, memory and CPU limits", () => {
    expect(sandboxLimitsFromEnv({ FACTORY_SANDBOX_PIDS_LIMIT: "4096", FACTORY_SANDBOX_MEMORY: "12G", FACTORY_SANDBOX_CPUS: "3.5" })).toEqual({
      pidsLimit: 4096,
      memory: "12g",
      cpus: 3.5,
    });
    expect(sandboxLimitsFromEnv({ FACTORY_SANDBOX_MEMORY: "512m" })).toEqual({ pidsLimit: 2048, memory: "512m", cpus: 2 });
  });

  it.each([
    ["FACTORY_SANDBOX_PIDS_LIMIT", "0"],
    ["FACTORY_SANDBOX_PIDS_LIMIT", "-1"],
    ["FACTORY_SANDBOX_PIDS_LIMIT", "12.5"],
    ["FACTORY_SANDBOX_PIDS_LIMIT", "lots"],
    ["FACTORY_SANDBOX_MEMORY", "6"],
    ["FACTORY_SANDBOX_MEMORY", "6gb"],
    ["FACTORY_SANDBOX_MEMORY", "0g"],
    ["FACTORY_SANDBOX_MEMORY", "unlimited"],
    ["FACTORY_SANDBOX_CPUS", "0"],
    ["FACTORY_SANDBOX_CPUS", "two"],
    ["FACTORY_SANDBOX_CPUS", "-2"],
  ])("refuses %s=%s, so the real runner never starts sandboxes without the limit", (name, value) => {
    expect(() => sandboxLimitsFromEnv({ [name]: value })).toThrow(name);
    expect(() => sandcastleAgentRunnerFromEnv({ [name]: value })).toThrow(name);
  });
});
