import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AppStartRequest, AppStartResult } from "@software-factory/foreman";
import { fakeDocker, LOCKED } from "./fake-docker.ts";
import { SandcastleAgentRunner, sandcastleSandbox } from "./index.ts";
import { SandboxGatewayDown, SandboxRefused, SandboxStartFailed, type SandboxApp, type SandboxAppResult } from "./sandbox.ts";
import { MAX_COMMAND_OUTPUT } from "./sandcastle-sandbox.ts";
import { ScriptedSandbox } from "./scripted-sandbox.ts";

const APP: SandboxApp = {
  targetRepo: "acme/example-app",
  image: "software-factory-repo:example-app-0123456789ab",
  branch: "factory/readiness/0c9e4f7a-1",
  boot: { boot: "npm start", seed: "npm run seed", healthCheck: "curl -fsS localhost:3000", healthCheckSeconds: 90 },
};

describe("a Target Repo's app started on its own", () => {
  it("is booted, seeded and health-checked in a sandbox of its image, on a throwaway branch of its default branch, and then stopped", async () => {
    const fake = fakeDocker();

    const result = await sandcastleSandbox(fake.options).startApp!(APP);

    expect(result).toEqual({ healthy: true });
    expect(fake.log).toEqual([`start sandcastle-1 (${APP.image})`, "stop sandcastle-1"]);
    // From the default branch as the host has it now.
    expect(fake.gitCalls.map(([cwd, args]) => [cwd, args[0], args.at(-1)])).toEqual([
      ["/repos/acme/example-app", "symbolic-ref", "refs/remotes/origin/HEAD"],
      ["/repos/acme/example-app", "fetch", "+refs/heads/main:refs/remotes/origin/main"],
    ]);
    expect(fake.created).toEqual([expect.objectContaining({ cwd: "/repos/acme/example-app", branch: APP.branch, baseBranch: "refs/remotes/origin/main" })]);
    expect(fake.discarded).toEqual([["/repos/acme/example-app", APP.branch, undefined]]);
    // No port is known for it: passing the health check is enough. No agent runs.
    expect(fake.execs.map((exec) => exec.command)).toEqual([
      expect.stringContaining("nohup sh -c '\\''npm start'\\''"),
      "setpriv --no-new-privs -- timeout --kill-after=10 600 sh -c 'npm run seed' 2>&1",
      "setpriv --no-new-privs -- timeout --kill-after=10 90 sh -c 'until (curl -fsS localhost:3000) >/dev/null 2>&1; do sleep 2; done' 2>&1",
    ]);
    expect(fake.runs).toEqual([]);
  });

  it("says what went wrong, with the end of the app's output, when it isn't healthy in time, and stops it", async () => {
    const fake = fakeDocker((command) =>
      command.includes("curl") ? { exitCode: 124 } : command.startsWith("tail") ? { exitCode: 0, stdout: "listening...\nError: Cannot find module 'express'\n" } : { exitCode: 0 },
    );

    expect(await sandcastleSandbox(fake.options).startApp!(APP)).toEqual({
      healthy: false,
      reason: "app didn't pass its health check within 90 seconds",
      output: "listening...\nError: Cannot find module 'express'",
    });
    expect(fake.log).toEqual([`start sandcastle-1 (${APP.image})`, "stop sandcastle-1"]);
    expect(fake.discarded).toHaveLength(1);
  });

  it("gives far more of a long output than the Foreman keeps, so no secret in it is cut in two before it is removed", async () => {
    const fake = fakeDocker((command) => (command.includes("npm run seed") ? { exitCode: 1, stdout: `${"x".repeat(100_000)}end` } : { exitCode: 0 }));

    const result = await sandcastleSandbox(fake.options).startApp!(APP);

    expect(result).toMatchObject({ healthy: false, output: expect.stringMatching(/xend$/) });
    expect((result as { output: string }).output).toHaveLength(MAX_COMMAND_OUTPUT);
  });

  it("says that its Boot or its Seed failed, with the end of what that printed, and stops it", async () => {
    const seedless = fakeDocker((command) => (command.includes("npm run seed") ? { exitCode: 1, stdout: "relation users does not exist\n" } : { exitCode: 0 }));
    expect(await sandcastleSandbox(seedless.options).startApp!(APP)).toEqual({ healthy: false, reason: "Seed failed (exit 1)", output: "relation users does not exist" });
    expect(seedless.log.at(-1)).toBe("stop sandcastle-1");
    expect(seedless.discarded).toHaveLength(1);

    const bootless = fakeDocker((command) => (command.includes("npm start") ? { exitCode: 2 } : { exitCode: 0 }));
    expect(await sandcastleSandbox(bootless.options).startApp!(APP)).toEqual({ healthy: false, reason: "Boot couldn't start (exit 2)" });
    expect(bootless.log.at(-1)).toBe("stop sandcastle-1");
  });

  it("starts at the commit it is asked for, with the default branch brought up to date first, so the clone has it", async () => {
    const fake = fakeDocker();
    const commit = "3f1c".padEnd(40, "0");

    await sandcastleSandbox(fake.options).startApp!({ ...APP, commit });

    expect(fake.gitCalls.map(([, args]) => args[0])).toEqual(["symbolic-ref", "fetch"]);
    expect(fake.created[0]).toMatchObject({ baseBranch: commit });
  });

  it("gets its dev secrets, and nothing else, through a private file that is gone afterwards", async () => {
    const secretsDir = mkdtempSync(join(tmpdir(), "sf-app-start-test-"));
    const value = ["dev", randomUUID()].join("-");
    let whileUp = "";
    const fake = fakeDocker((command) => {
      if (command.includes("npm start")) whileUp = readFileSync(join(fake.dockers[0]!.mounts![0]!.hostPath, "env"), "utf8");
      return { exitCode: 0 };
    });
    const sandbox = sandcastleSandbox({ ...fake.options, secretsDir, agentEnv: { ANTHROPIC_BASE_URL: "http://127.0.0.1:1" } });

    expect(await sandbox.startApp!({ ...APP, secrets: { APP_DATABASE_PASSWORD: value } })).toEqual({ healthy: true });

    expect(whileUp.trim().split("\n").filter((exported) => exported.startsWith("export "))).toEqual([`export APP_DATABASE_PASSWORD='${value}'`]);
    expect(fake.dockers[0]!.mounts).toEqual([expect.objectContaining({ sandboxPath: "/run/factory-env", readonly: true })]);
    // Never on a command line, where `docker inspect` or `ps` would show it.
    expect(JSON.stringify([fake.dockers, fake.execs, fake.created])).not.toContain(value);
    expect(readdirSync(secretsDir)).toEqual([]);
  });

  it("runs on the locked sandbox network, and doesn't start while its gateway is down", async () => {
    const fake = fakeDocker();
    await sandcastleSandbox({ ...fake.options, network: LOCKED }).startApp!(APP);
    expect(fake.dockers[0]!.network).toBe("sf-sandbox");

    const down = fakeDocker();
    const network = { ...LOCKED, ready: () => Promise.reject(new SandboxGatewayDown("The sandbox gateway isn't running.")) };
    await expect(sandcastleSandbox({ ...down.options, network }).startApp!(APP)).rejects.toThrow(SandboxGatewayDown);
    expect(down.created).toEqual([]);
  });

  it("rejects, naming the repo, when its sandbox doesn't start or its default branch can't be fetched", async () => {
    const noSandbox = fakeDocker();
    const createSandbox = () => Promise.reject(new Error("Cannot connect to the Docker daemon"));
    const failed = sandcastleSandbox({ ...noSandbox.options, createSandbox }).startApp!(APP);
    await expect(failed).rejects.toThrow(SandboxStartFailed);
    await expect(failed).rejects.toThrow("acme/example-app's sandbox failed to start: Cannot connect to the Docker daemon");
    expect(noSandbox.discarded).toHaveLength(1);

    const offline = fakeDocker();
    const git = async (cwd: string, args: readonly string[]) => {
      if (args[0] === "fetch") throw new Error("Could not resolve host");
      return offline.options.git(cwd, args);
    };
    await expect(sandcastleSandbox({ ...offline.options, git }).startApp!(APP)).rejects.toThrow(SandboxStartFailed);
    expect(offline.created).toEqual([]);
  });

  it("is healthy even when stopping it fails, which the factory's log tells", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fakeDocker();
    const discardBranch = () => Promise.reject(new Error("the branch is locked"));

    expect(await sandcastleSandbox({ ...fake.options, discardBranch }).startApp!(APP)).toEqual({ healthy: true });

    expect(fake.log.at(-1)).toBe("stop sandcastle-1");
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("acme/example-app"), expect.any(Error));
    logged.mockRestore();
  });
});

describe("the runner's app starts", () => {
  const { branch: appBranch, ...app } = APP;
  const REQUEST: AppStartRequest = { ...app, orderId: "0c9e4f7a-1111-2222-3333-444455556666", appBranch };

  /** What the runner reports when starting the app goes as `play` says. */
  async function reported(play: () => Promise<SandboxAppResult>, request = REQUEST) {
    const sandbox = new ScriptedSandbox();
    sandbox.playApp = play;
    const runner = new SandcastleAgentRunner({ sandbox });
    const result = await new Promise<AppStartResult>((resolve, reject) => {
      runner.startApp(request, async (ended) => resolve(ended)).catch(reject);
    });
    return { result, sandbox };
  }

  it("reports an app that got healthy, started with what the Foreman asked for and no agent", async () => {
    const asked = { commit: "3f1c".padEnd(40, "0"), secrets: { APP_MODE: "dev" } };

    const { result, sandbox } = await reported(async () => ({ healthy: true }), { ...REQUEST, ...asked });

    expect(result).toEqual({ outcome: "healthy" });
    expect(sandbox.apps).toEqual([{ ...APP, ...asked }]);
    expect(sandbox.invocations).toEqual([]);
  });

  it("reports an app that didn't come up as failed, with why and the end of its output", async () => {
    const { result } = await reported(async () => ({ healthy: false, reason: "Seed failed (exit 1)", output: "relation users does not exist" }));

    expect(result).toEqual({ outcome: "failed", reason: "Seed failed (exit 1)", output: "relation users does not exist" });
  });

  it("tells a sandbox that couldn't start apart from an app that didn't come up", async () => {
    const notStarted = await reported(() => Promise.reject(new SandboxStartFailed("The sandbox failed to start: no space left on device")));
    expect(notStarted.result).toEqual({ outcome: "failed", error: "The sandbox failed to start: no space left on device", sandbox: true });

    const gatewayDown = await reported(() => Promise.reject(new SandboxGatewayDown("The sandbox gateway isn't running.")));
    expect(gatewayDown.result).toEqual({ outcome: "failed", error: "The sandbox gateway isn't running.", sandbox: true });

    // Another try wouldn't help, and it still isn't the app's doing.
    const refused = await reported(() => Promise.reject(new SandboxRefused("The clone has .sandcastle/.env.")));
    expect(refused.result).toEqual({ outcome: "failed", error: "The clone has .sandcastle/.env." });
  });
});
