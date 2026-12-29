import { syncCommand } from "./sync-at-start.ts";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CompanionApp, RunEvent, RunRequest } from "@software-factory/foreman";
import { InMemoryStateStore } from "@software-factory/foreman/fakes";
import { fakeDocker, LOCKED } from "./fake-docker.ts";
import { SandcastleAgentRunner, sandcastleSandbox } from "./index.ts";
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

  it("syncs a Companion's packages before its Boot, when it has a Sync step", async () => {
    const fake = fakeDocker();
    const sync = { command: "uv sync --frozen", timeoutSeconds: 240, inputs: ["uv.lock"] };

    await sandcastleSandbox(fake.options).invoke(verifierTurn({ companions: [{ ...API_APP, ref: "factory/order-1/integration", sync }] }));

    const commands = fake.execs.map((exec) => exec.command);
    expect(commands[0]).toBe(syncCommand(sync));
    expect(commands[1]).toContain("uv run uvicorn");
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

  it("keeps only the end of a Companion's long output in why the Verifier didn't start", async () => {
    const fake = fakeDocker((command) => (command.includes("timeout") ? { exitCode: 124 } : command.startsWith("tail") ? { exitCode: 0, stdout: `${"x".repeat(10_000)}end` } : { exitCode: 0 }));

    const failure = await sandcastleSandbox(fake.options).invoke(verifierTurn()).then(() => undefined, (error: Error) => error);

    expect(failure!.message.split("The end of its output:\n\n")[1]).toBe(`${"x".repeat(3997)}end`);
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
