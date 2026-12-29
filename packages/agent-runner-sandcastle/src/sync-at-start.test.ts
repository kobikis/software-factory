import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { syncCommand } from "./sync-at-start.ts";

// The command runs for real, in a throwaway worktree beside a folder standing
// in for what the image was warmed from.

const run = promisify(execFile);
let folder: string;
let worktree: string;
let warm: string;
let log: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "factory-sync-"));
  [worktree, warm, log] = [join(folder, "worktree"), join(folder, "warm"), join(folder, "sync.log")];
  await mkdir(worktree);
  await mkdir(warm);
  await run("git", ["init", "-q"], { cwd: worktree });
  for (const at of [worktree, warm]) {
    await write(at, "uv.lock", "pipecat 1.18\n");
    await write(at, "migrations/0001 init.sql", "CREATE TABLE calls ();\n");
  }
  await run("git", ["add", "."], { cwd: worktree });
});
afterEach(() => rm(folder, { recursive: true, force: true }));

async function write(at: string, path: string, content: string) {
  await mkdir(dirname(join(at, path)), { recursive: true });
  await writeFile(join(at, path), content);
}

/** Runs the step as a sandbox would at the start of a turn, and gives its log; undefined if it never synced. */
async function sync(command = "cp uv.lock synced.txt", timeoutSeconds = 20) {
  // macOS has neither command: stand-ins that run what they are given.
  const step = syncCommand({ command, timeoutSeconds, inputs: ["uv.lock", "migrations"] }, { warm, log, bounded: () => "sh -c" });
  await run("sh", ["-c", step], { cwd: worktree });
  return readFile(log, "utf8").catch(() => undefined);
}

describe("syncing a sandbox's dependencies before the agent starts", () => {
  it("does nothing while the branch's Warm inputs are the ones the image was built from", async () => {
    expect(await sync()).toBeUndefined();
  });

  it("runs the Sync command from the repo's root when one differs, and says which", async () => {
    await write(worktree, "uv.lock", "pipecat 1.19\n");

    expect(await sync()).toMatch(/uv\.lock differs[^]*Sync passed/);
    expect(await readFile(join(worktree, "synced.txt"), "utf8")).toBe("pipecat 1.19\n");
  });

  it("sees a file added to a Warm input folder, and one of its files changed", async () => {
    await write(worktree, "migrations/0002 more.sql", "ALTER TABLE calls;\n");
    await run("git", ["add", "."], { cwd: worktree });
    expect(await sync()).toContain("migrations/0002 more.sql differs");

    await rm(log);
    await write(warm, "migrations/0002 more.sql", "ALTER TABLE calls;\n");
    expect(await sync()).toBeUndefined();
  });

  it("sees a Warm input the branch deleted", async () => {
    await rm(join(worktree, "uv.lock"));

    expect(await sync("true")).toContain("uv.lock differs");
  });

  it("lets the agent start all the same when Sync fails, and says so in the log", async () => {
    await write(worktree, "uv.lock", "broken\n");

    expect(await sync("echo no such version; exit 3")).toMatch(/no such version\nSync failed \(exit 3\)/);
  });

  it("does nothing in an image that wasn't built warm", async () => {
    await rm(warm, { recursive: true });
    await write(worktree, "uv.lock", "pipecat 1.19\n");

    expect(await sync()).toBeUndefined();
  });

  it("is bounded by its time limit and gains no privileges in a real sandbox", () => {
    const step = syncCommand({ command: "uv sync", timeoutSeconds: 240, inputs: ["uv.lock"] });
    expect(step).toContain("setpriv --no-new-privs -- timeout --kill-after=10 240 sh -c 'uv sync'");
    expect(step).toContain("/home/agent/warm");
  });
});
