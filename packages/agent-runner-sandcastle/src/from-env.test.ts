import { describe, expect, it } from "vitest";
import {
  claudeCredentialFromEnv,
  claudeCredentialNotice,
  DEFAULT_EGRESS_ALLOW,
  GATEWAY_URL,
  localClones,
  sandboxEgressFromEnv,
  sandboxLimitsFromEnv,
  sandboxNetworkFromEnv,
  sandcastleAgentRunnerFromEnv,
  sandcastleConfigFromEnv,
} from "./index.ts";

/** Built at runtime so no key-shaped literal sits in the source. */
const API_KEY = ["sk-ant-api03-", "PLANTED-REAL-API-KEY"].join("");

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
      skillsDir: "/home/owner/.local/share/software-factory/run-skills",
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

  it("reads the repos directory, evidence directory, Runs' Skills directory, model per Role and the subscription token, and no image: the Foreman picks one per Run", () => {
    expect(
      sandcastleConfigFromEnv(
        {
          FACTORY_REPOS_DIR: "/srv/repos",
          FACTORY_EVIDENCE_DIR: "/srv/evidence",
          FACTORY_RUN_SKILLS_DIR: "/srv/run-skills",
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
      skillsDir: "/srv/run-skills",
      models: { pm: "claude-opus-5-5", backend: "claude-sonnet-5-5" },
      agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-test" },
      brainMcpUrl: "http://host.docker.internal:3000/api/mcp",
    });
  });

  it("gives agents the API key alone when ANTHROPIC_API_KEY is set, even beside the subscription token", () => {
    expect(sandcastleConfigFromEnv({ ANTHROPIC_API_KEY: API_KEY }).agentEnv).toEqual({ ANTHROPIC_API_KEY: API_KEY });
    expect(sandcastleConfigFromEnv({ ANTHROPIC_API_KEY: API_KEY, CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-PLANTED" }).agentEnv).toEqual({ ANTHROPIC_API_KEY: API_KEY });
  });
});

describe("claudeCredentialFromEnv", () => {
  it("prefers ANTHROPIC_API_KEY, falls back to CLAUDE_CODE_OAUTH_TOKEN, and ignores blank values", () => {
    expect(claudeCredentialFromEnv({ ANTHROPIC_API_KEY: API_KEY, CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-PLANTED" })).toEqual({ name: "ANTHROPIC_API_KEY", value: API_KEY });
    expect(claudeCredentialFromEnv({ ANTHROPIC_API_KEY: "  ", CLAUDE_CODE_OAUTH_TOKEN: " sk-ant-oat01-PLANTED\n" })).toEqual({
      name: "CLAUDE_CODE_OAUTH_TOKEN",
      value: "sk-ant-oat01-PLANTED",
    });
    expect(claudeCredentialFromEnv({})).toBeUndefined();
  });

  it("has a start notice for a setup on the subscription token (an API key is the recommended method), and for none at all", () => {
    expect(claudeCredentialNotice({ ANTHROPIC_API_KEY: API_KEY, CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-PLANTED" })).toBeUndefined();
    expect(claudeCredentialNotice({})).toBe(
      "Claude: the coding agents and the Supervisor have no Claude credential yet, so real Runs are refused. Paste an Anthropic API key on Factory settings → Claude for the factory, " +
        "or set ANTHROPIC_API_KEY in the env file; Runs started after that use it, without a restart.",
    );
    const notice = claudeCredentialNotice({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-PLANTED" })!;
    expect(notice).toMatch(/CLAUDE_CODE_OAUTH_TOKEN/);
    expect(notice).toMatch(/ANTHROPIC_API_KEY/);
    expect(notice).toMatch(/recommended/);
    expect(notice).toMatch(/personal use only/i);
    expect(notice).not.toContain("PLANTED");
  });
});

describe("sandboxEgressFromEnv", () => {
  it("locks sandboxes to the gateway by default, with the documented allowlist", () => {
    expect(sandboxEgressFromEnv({})).toEqual({ mode: "locked", allow: DEFAULT_EGRESS_ALLOW });
    expect(DEFAULT_EGRESS_ALLOW).toEqual([
      "api.anthropic.com",
      "github.com",
      "api.github.com",
      "codeload.github.com",
      "objects.githubusercontent.com",
      "registry.npmjs.org",
      "registry.yarnpkg.com",
      "pypi.org",
      "files.pythonhosted.org",
    ]);
  });

  it("takes FACTORY_SANDBOX_EGRESS_ALLOW as the whole allowlist: comma- or space-separated host names and wildcards", () => {
    expect(sandboxEgressFromEnv({ FACTORY_SANDBOX_EGRESS_ALLOW: "api.anthropic.com, github.com,Crates.io *.pkg.dev" })).toEqual({
      mode: "locked",
      allow: ["api.anthropic.com", "github.com", "crates.io", "*.pkg.dev"],
    });
  });

  it("opens sandboxes with FACTORY_SANDBOX_EGRESS=open", () => {
    expect(sandboxEgressFromEnv({ FACTORY_SANDBOX_EGRESS: "open" })).toEqual({ mode: "open" });
    expect(sandboxEgressFromEnv({ FACTORY_SANDBOX_EGRESS: "locked" })).toEqual({ mode: "locked", allow: DEFAULT_EGRESS_ALLOW });
  });

  it.each([
    ["FACTORY_SANDBOX_EGRESS", "closed"],
    ["FACTORY_SANDBOX_EGRESS", "OPEN "],
    ["FACTORY_SANDBOX_EGRESS_ALLOW", "https://example.com"],
    ["FACTORY_SANDBOX_EGRESS_ALLOW", "example.com/path"],
    ["FACTORY_SANDBOX_EGRESS_ALLOW", "*"],
    ["FACTORY_SANDBOX_EGRESS_ALLOW", "10.0.0.1"],
    ["FACTORY_SANDBOX_EGRESS_ALLOW", "example.com:8080"],
  ])("refuses %s=%s, so the real runner never starts with a network it doesn't mean", (name, value) => {
    expect(() => sandboxEgressFromEnv({ [name]: value })).toThrow(name);
    expect(() => sandcastleAgentRunnerFromEnv({ [name]: value })).toThrow(name);
  });
});

describe("sandboxNetworkFromEnv", () => {
  const ENV = { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-PLANTED", GH_TOKEN: "ghp_PLANTED", FACTORY_PORT: "3100", FACTORY_SANDBOX_IMAGE: "software-factory-sandbox" };

  it("gives the factory's tokens to the gateway alone: the agent gets no token, and reaches the Brain through the gateway", () => {
    const { network, agentEnv, brainMcpUrl, brainMcpUpstream } = sandboxNetworkFromEnv(ENV, { uid: 501, gid: 20 });

    expect(network).toBeDefined();
    expect(agentEnv).toEqual({});
    expect([network!.holdsCredential("sk-ant-oat01-PLANTED"), network!.holdsCredential("ghp_PLANTED")]).toEqual([true, true]);
    expect(JSON.stringify([network!.env, network!.agentEnv])).not.toContain("PLANTED");
    expect(brainMcpUrl).toBe("http://sf-gateway:8080/brain-mcp");
    expect(brainMcpUpstream).toBe("http://127.0.0.1:3100/api/mcp");
  });

  it("gives ANTHROPIC_API_KEY to the gateway alone, which wins over the subscription token: the agent holds only an API-key placeholder", () => {
    const { network, agentEnv } = sandboxNetworkFromEnv({ ...ENV, ANTHROPIC_API_KEY: API_KEY }, { uid: 501, gid: 20 });

    expect(agentEnv).toEqual({});
    expect(network!.holdsCredential(API_KEY)).toBe(true);
    expect(Object.keys(network!.agentEnv)).toContain("ANTHROPIC_API_KEY");
    expect(Object.keys(network!.agentEnv)).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(JSON.stringify([network!.env, network!.agentEnv])).not.toContain("PLANTED");
  });

  it("gives an open sandbox the API key alone when both are set", () => {
    const { agentEnv } = sandboxNetworkFromEnv({ ...ENV, ANTHROPIC_API_KEY: API_KEY, FACTORY_SANDBOX_EGRESS: "open" }, { uid: 501, gid: 20 });

    expect(agentEnv).toEqual({ ANTHROPIC_API_KEY: API_KEY });
  });

  it("runs the gateway's relay on plain node:22-bookworm, whatever image the Runs use, so a new image never needs a restart", () => {
    expect(sandboxNetworkFromEnv(ENV, { uid: 501, gid: 20 }).relayImage).toBe("node:22-bookworm");
    expect(sandboxNetworkFromEnv({ GH_TOKEN: "ghp_PLANTED" }, { uid: 501, gid: 20 }).relayImage).toBe("node:22-bookworm");
  });

  it("takes GITHUB_TOKEN when GH_TOKEN isn't set", () => {
    const { network } = sandboxNetworkFromEnv({ GITHUB_TOKEN: "ghp_OTHER" }, { uid: 501, gid: 20 });

    expect(network!.holdsCredential("ghp_OTHER")).toBe(true);
  });

  it("keeps today's behaviour when open: no network, the token in the agent's env, the Brain at host.docker.internal", () => {
    const { network, agentEnv, brainMcpUrl } = sandboxNetworkFromEnv({ ...ENV, FACTORY_SANDBOX_EGRESS: "open" }, { uid: 501, gid: 20 });

    expect(network).toBeUndefined();
    expect(agentEnv).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-PLANTED" });
    expect(brainMcpUrl).toBe("http://host.docker.internal:3100/api/mcp");
  });
});

describe("Runs' MCP connections from the env (ADR-0023)", () => {
  const ENV = { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-PLANTED", GH_TOKEN: "ghp_PLANTED", FACTORY_PORT: "3100" };
  const mcp = { runs: () => undefined, transport: { resolve: async () => [], request: async () => Promise.reject(new Error("no network in tests")) } };

  it("locked: they go through the network's gateway; open: through a gateway of their own; never without the factory wiring the Foreman to them", () => {
    const locked = sandboxNetworkFromEnv(ENV, { uid: 501, gid: 20 }, mcp);
    const open = sandboxNetworkFromEnv({ ...ENV, FACTORY_SANDBOX_EGRESS: "open" }, { uid: 501, gid: 20 }, mcp);
    const without = sandboxNetworkFromEnv({ ...ENV, FACTORY_SANDBOX_EGRESS: "open" }, { uid: 501, gid: 20 });

    expect(locked.network!.mcpUrl("notes")).toBe(`${GATEWAY_URL}/mcp/notes`);
    expect(locked.mcpGateway).toBeUndefined();
    expect(open.network).toBeUndefined();
    expect(open.mcpGateway).toBeDefined();
    expect(without.mcpGateway).toBeUndefined();
    // FACTORY_SANDBOX_EGRESS_ALLOW is the owner's: no connection adds a host to it.
    expect(sandboxEgressFromEnv(ENV)).toEqual({ mode: "locked", allow: DEFAULT_EGRESS_ALLOW });
  });

  it("the real runner says its Runs reach connections only when given them", () => {
    expect(sandcastleAgentRunnerFromEnv(ENV).reachesMcpConnections).toBe(false);
    expect(sandcastleAgentRunnerFromEnv(ENV, undefined, undefined, undefined, undefined, undefined, mcp).reachesMcpConnections).toBe(true);
  });
});

describe("sandboxLimitsFromEnv", () => {
  it("defaults to 2048 processes and 6g of memory per sandbox, and leaves the CPUs to what Docker has", () => {
    expect(sandboxLimitsFromEnv({})).toEqual({ pidsLimit: 2048, memory: "6g" });
  });

  it("reads each sandbox's process, memory and CPU limits", () => {
    expect(sandboxLimitsFromEnv({ FACTORY_SANDBOX_PIDS_LIMIT: "4096", FACTORY_SANDBOX_MEMORY: "12G", FACTORY_SANDBOX_CPUS: "3.5" })).toEqual({
      pidsLimit: 4096,
      memory: "12g",
      cpus: 3.5,
    });
    expect(sandboxLimitsFromEnv({ FACTORY_SANDBOX_MEMORY: "512m" })).toEqual({ pidsLimit: 2048, memory: "512m" });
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
