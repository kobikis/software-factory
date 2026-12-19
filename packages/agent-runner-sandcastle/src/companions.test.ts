import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CreateSandboxOptions, RunOptions, RunResult, Sandbox as SandcastleSandboxHandle, SandboxProvider } from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import type { CompanionApp, RunEvent, RunRequest } from "@software-factory/foreman";
import { InMemoryStateStore } from "@software-factory/foreman/fakes";
import { SandcastleAgentRunner, sandcastleSandbox } from "./index.ts";
import type { LockedSandboxNetwork } from "./sandbox-network.ts";
import { CompanionDown, type SandboxInvocation } from "./sandbox.ts";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";

const API = "kobikis/turncall-builder-api";
const AUTH = "kobikis/turncall-auth";

const API_APP: CompanionApp = {
  repo: API,
  image: "software-factory-repo:turncall-builder-api-0123456789ab",
  port: 8000,
  boot: { boot: "uv run uvicorn app.main:app --port 8000", healthCheck: "curl -fsS http://127.0.0.1:8000/health", healthCheckSeconds: 90 },
};

const AUTH_APP: CompanionApp = {
  repo: AUTH,
  image: "software-factory-repo:turncall-auth-0123456789ab",
  port: 9000,
  boot: { boot: "npm start", seed: "npm run seed", healthCheck: "curl -fsS localhost:9000", healthCheckSeconds: 60 },
};

function verifierTurn(overrides: Partial<SandboxInvocation> = {}): SandboxInvocation {
  return {
    runId: "run-7",
    targetRepo: "kobikis/turncall-builder-web",
    image: "software-factory-repo:turncall-builder-web-0123456789ab",
    branch: "factory/order-1/verifier-7",
    baseBranch: "factory/order-1/integration",
    model: "claude-opus-5-5",
    prompt: "You are the Verifier.",
    appendSystemPrompt: "End with your verdict.",
    signal: new AbortController().signal,
    onStreamEvent: () => {},
    companions: [API_APP],
    ...overrides,
  };
}

/**
 * Docker without Docker: Sandcastle's provider, recorded, whose sandboxes
 * get container names as Sandcastle's do, and Sandcastle's `createSandbox()`
 * and `run()` starting them through it. A command a Companion's sandbox runs
 * answers from `answer` (exit 0 by default).
 */
function fakeDocker(answer: (command: string) => { exitCode: number; stdout?: string } = () => ({ exitCode: 0 })) {
  const log: string[] = [];
  const dockers: DockerOptions[] = [];
  const created: CreateSandboxOptions[] = [];
  const execs: { container: string; command: string }[] = [];
  const runs: RunOptions[] = [];
  const discarded: [string, string, string | undefined][] = [];
  const gitCalls: [string, string[]][] = [];
  let count = 0;
  const provider = (options: DockerOptions): SandboxProvider => {
    dockers.push(options);
    return {
      ...docker(options),
      create: async () => {
        const name = `sandcastle-${++count}`;
        log.push(`start ${name} (${options.imageName})`);
        return { worktreePath: "/home/agent/workspace", sandboxId: name, close: async () => void log.push(`stop ${name}`) };
      },
    } as unknown as SandboxProvider;
  };
  const createSandbox = async (options: CreateSandboxOptions): Promise<SandcastleSandboxHandle> => {
    created.push(options);
    const handle = await (options.sandbox as unknown as { create(o: unknown): Promise<{ sandboxId: string; close(): Promise<void> }> }).create({});
    return {
      branch: options.branch,
      worktreePath: `${options.cwd}/.sandcastle/worktrees/x`,
      exec: async (command: string) => {
        execs.push({ container: handle.sandboxId, command });
        return { stdout: "", stderr: "", ...answer(command) };
      },
      close: async () => (await handle.close(), { preservedWorktreePath: undefined }),
    } as unknown as SandcastleSandboxHandle;
  };
  const run = async (options: RunOptions): Promise<RunResult> => {
    runs.push(options);
    const handle = await (options.sandbox as unknown as { create(o: unknown): Promise<{ close(): Promise<void> }> }).create({});
    log.push("the Verifier's turn");
    await handle.close();
    return { iterations: [{ sessionId: "s" }], stdout: "", commits: [], branch: "b" };
  };
  const git = async (cwd: string, args: readonly string[]) => {
    gitCalls.push([cwd, [...args]]);
    return args[0] === "symbolic-ref" ? "refs/remotes/origin/main\n" : "";
  };
  const options = {
    repoDir: async (repo: string) => `/repos/${repo}`,
    docker: provider,
    createSandbox,
    run,
    git,
    discardBranch: async (cwd: string, branch: string, worktree: string | undefined) => void discarded.push([cwd, branch, worktree]),
  };
  return { options, log, dockers, created, execs, runs, discarded, gitCalls };
}

/** A locked network without the gateway: its name and env, always ready. */
const LOCKED: LockedSandboxNetwork = {
  name: "sf-sandbox",
  env: { HTTPS_PROXY: "http://sf-gateway:8080" },
  agentEnv: { FACTORY_GATEWAY_TOKEN: "sf-gateway-placeholder" },
  brainMcpUrl: "http://sf-gateway:8080/brain-mcp",
  mcpUrl: (name) => `http://sf-gateway:8080/mcp/${name}`,
  reservedNames: new Set(["HTTPS_PROXY", "FACTORY_GATEWAY_TOKEN"]),
  ready: async () => {},
  holdsCredential: () => false,
  admit: () => ({ agentEnv: {}, release: () => {} }),
};

describe("a Verifier turn with Companion repos", () => {
  it("starts each Companion in its own Repo image, from its default branch, before the Verifier, and stops it after", async () => {
    const fake = fakeDocker();
    const sandbox = sandcastleSandbox(fake.options);

    await sandbox.invoke(verifierTurn());

    expect(fake.log).toEqual([
      `start sandcastle-1 (${API_APP.image})`,
      "start sandcastle-2 (software-factory-repo:turncall-builder-web-0123456789ab)",
      "the Verifier's turn",
      "stop sandcastle-2",
      "stop sandcastle-1",
    ]);
    // From the default branch as the host has it now, on a throwaway branch of the Companion's own clone.
    expect(fake.gitCalls).toEqual([
      ["/repos/kobikis/turncall-builder-api", ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]],
      ["/repos/kobikis/turncall-builder-api", ["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]],
    ]);
    expect(fake.created[0]).toMatchObject({ cwd: "/repos/kobikis/turncall-builder-api", baseBranch: "refs/remotes/origin/main" });
    const branch = fake.created[0]!.branch;
    expect(branch).toMatch(/^sf-companion\/run-7-[0-9a-f]{8}$/);
    expect(fake.discarded).toEqual([["/repos/kobikis/turncall-builder-api", branch, undefined]]);
  });

  it("boots the Companion with its own Run Recipe and waits until it passes its health check and listens on its port", async () => {
    const fake = fakeDocker();
    const sandbox = sandcastleSandbox(fake.options);

    await sandbox.invoke(verifierTurn());

    const commands = fake.execs.map((exec) => exec.command);
    expect(commands).toHaveLength(2);
    // Boot keeps running in the background, under no_new_privs, its output kept for the reason it didn't come up.
    expect(commands[0]).toBe(
      "setpriv --no-new-privs -- sh -c 'nohup sh -c '\\''uv run uvicorn app.main:app --port 8000'\\'' > /tmp/companion-app.log 2>&1 < /dev/null &'",
    );
    expect(commands[1]).toMatch(
      /^setpriv --no-new-privs -- timeout --kill-after=10 90 sh -c 'until \(curl -fsS http:\/\/127\.0\.0\.1:8000\/health\) >\/dev\/null 2>&1 && node -e .*connect.* 8000 >\/dev\/null 2>&1; do sleep 2; done' 2>&1$/,
    );
  });

  it("puts the Verifier's sandbox in the Companion's network, so the Companion's app is on localhost:<port>", async () => {
    const fake = fakeDocker();
    const sandbox = sandcastleSandbox({ ...fake.options, network: LOCKED });

    await sandbox.invoke(verifierTurn({ companions: [API_APP, AUTH_APP] }));

    // The first Companion joins the locked network, with its way out; the others and the Verifier share its network.
    expect(fake.dockers.map((options) => [options.imageName, options.network])).toEqual([
      [API_APP.image, "sf-sandbox"],
      [AUTH_APP.image, "container:sandcastle-1"],
      ["software-factory-repo:turncall-builder-web-0123456789ab", "container:sandcastle-1"],
    ]);
    expect(fake.dockers[0]!.env).toMatchObject({ HTTPS_PROXY: "http://sf-gateway:8080" });
    // A Companion's Seed runs once its Boot has started.
    expect(fake.execs.filter((exec) => exec.container === "sandcastle-2").map((exec) => exec.command)).toEqual([
      expect.stringContaining("npm start"),
      "setpriv --no-new-privs -- timeout --kill-after=10 600 sh -c 'npm run seed' 2>&1",
      expect.stringContaining("curl -fsS localhost:9000"),
    ]);
  });

  it("runs a Companion from the branch it names, without fetching", async () => {
    const fake = fakeDocker();
    const sandbox = sandcastleSandbox(fake.options);

    await sandbox.invoke(verifierTurn({ companions: [{ ...API_APP, ref: "factory/order-1/integration" }] }));

    expect(fake.created[0]).toMatchObject({ baseBranch: "refs/heads/factory/order-1/integration" });
    expect(fake.gitCalls).toEqual([]);
  });

  it("fails the turn, naming the Companion repo, when its app doesn't come up, and never starts the Verifier", async () => {
    const fake = fakeDocker((command) =>
      command.includes("timeout") ? { exitCode: 124 } : command.startsWith("tail") ? { exitCode: 0, stdout: "ModuleNotFoundError: No module named 'app'\n" } : { exitCode: 0 },
    );
    const sandbox = sandcastleSandbox(fake.options);

    const failed = sandbox.invoke(verifierTurn());

    await expect(failed).rejects.toThrow(CompanionDown);
    await expect(failed).rejects.toThrow(
      `The Companion repo ${API}'s app didn't pass its health check and listen on port 8000 within 90 seconds, so the Verifier didn't start. The end of its output:\n\nModuleNotFoundError: No module named 'app'`,
    );
    expect(fake.runs).toEqual([]);
    expect(fake.log).toEqual([`start sandcastle-1 (${API_APP.image})`, "stop sandcastle-1"]);
    expect(fake.discarded).toHaveLength(1);
  });

  it("stops the Companions already up when a later one doesn't come up", async () => {
    const fake = fakeDocker((command) => (command.includes("npm run seed") ? { exitCode: 1, stdout: "relation users does not exist" } : { exitCode: 0 }));
    const sandbox = sandcastleSandbox(fake.options);

    await expect(sandbox.invoke(verifierTurn({ companions: [API_APP, AUTH_APP] }))).rejects.toThrow(
      `The Companion repo ${AUTH}'s Seed failed (exit 1), so the Verifier didn't start. The end of its output:\n\nrelation users does not exist`,
    );
    expect(fake.log).toEqual([`start sandcastle-1 (${API_APP.image})`, `start sandcastle-2 (${AUTH_APP.image})`, "stop sandcastle-2", "stop sandcastle-1"]);
  });

  it("gives a Companion its own dev secrets through a private file only its sandbox mounts, and removes it after", async () => {
    const secretsRoot = mkdtempSync(join(tmpdir(), "sf-companion-test-"));
    let duringTurn: string | undefined;
    const fake = fakeDocker();
    const sandbox = sandcastleSandbox({
      ...fake.options,
      secretsDir: secretsRoot,
      run: async (options) => {
        const mount = fake.dockers[0]!.mounts!.find((m) => m.sandboxPath === "/run/factory-env")!;
        duringTurn = readFileSync(join(mount.hostPath, "env"), "utf8");
        return fake.options.run(options);
      },
    });

    await sandbox.invoke(verifierTurn({ companions: [{ ...API_APP, secrets: { API_DATABASE_URL: "postgres://dev-api-SECRET@db" } }] }));

    expect(duringTurn).toContain("export API_DATABASE_URL='postgres://dev-api-SECRET@db'");
    expect(fake.dockers[0]!.mounts).toContainEqual(expect.objectContaining({ sandboxPath: "/run/factory-env", readonly: true }));
    // The Verifier's sandbox has no secrets file of its own here, and nothing secret is on any command line.
    expect(fake.dockers[1]!.mounts ?? []).toEqual([]);
    expect(JSON.stringify([fake.dockers, fake.execs, fake.created])).not.toContain("dev-api-SECRET");
    const [boot, health] = fake.execs.map((exec) => exec.command);
    expect(boot).toContain("sh -c '. /run/factory-env/env && nohup ");
    expect(health).toContain("until (. /run/factory-env/env && curl -fsS");
    expect(readdirSync(secretsRoot)).toEqual([]);
  });

  it("starts no Companion for a turn without any", async () => {
    const fake = fakeDocker();
    const sandbox = sandcastleSandbox(fake.options);

    const { companions: _, ...withoutCompanions } = verifierTurn();
    await sandbox.invoke(withoutCompanions);

    expect(fake.created).toEqual([]);
    expect(fake.dockers).toHaveLength(1);
    expect(fake.dockers[0]!.network).toBeUndefined();
  });
});

describe("SandcastleAgentRunner with a Verifier's Companion repos", () => {
  const VERIFIER: RunRequest = {
    role: "verifier",
    prompt: "You are the Verifier.",
    orderId: "0c9e4f7a-1111-2222-3333-444455556666",
    targetRepo: "kobikis/turncall-builder-web",
    image: "software-factory-repo:turncall-builder-web-0123456789ab",
    collectsEvidence: true,
    companions: [{ ...API_APP, secrets: { API_DATABASE_URL: "postgres://dev-api-SECRET@db" } }],
  };

  function recorder() {
    const events: RunEvent[] = [];
    const onEvent = async (event: RunEvent) => void events.push(event);
    const reported = <T extends RunEvent["type"]>(type: T) =>
      vi.waitFor(() => {
        const found = events.findLast((event) => event.type === type);
        if (!found) throw new Error(`no ${type} yet`);
        return found as Extract<RunEvent, { type: T }>;
      });
    return { onEvent, reported };
  }

  it("hands the sandbox the Run's Companions on every turn", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox });

    await runner.startRun(VERIFIER, recorder().onEvent);

    expect((await sandbox.next()).invocation.companions).toEqual(VERIFIER.companions);
  });

  it("fails the Run with the reason naming the Companion repo when its app doesn't come up", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox });
    const { onEvent, reported } = recorder();
    const { runId } = await runner.startRun(VERIFIER, onEvent);

    (await sandbox.next()).crash(new CompanionDown(`The Companion repo ${API}'s app didn't pass its health check.`));

    expect(await reported("RunFailed")).toEqual({ type: "RunFailed", runId, reason: `The Companion repo ${API}'s app didn't pass its health check.` });
  });

  it("never keeps a Companion's secrets with a waiting Run", async () => {
    const store = new InMemoryStateStore();
    const sandbox = new ScriptedSandbox();
    const { onEvent, reported } = recorder();
    await new SandcastleAgentRunner({ sandbox, store }).startRun(VERIFIER, onEvent);

    (await sandbox.next()).stream(line.init("session-7"), line.result({ text: "Which account should I sign in as?", sessionId: "session-7" })).exit();
    await reported("RunAsked");
    await vi.waitFor(() => expect(store.text).toContain("session-7"));

    expect(store.text).toContain(API);
    expect(store.text).not.toContain("dev-api-SECRET");
  });
});
