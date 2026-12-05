import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { checkDiff, DEFAULT_DIFF_CHECK_RULES } from "@software-factory/foreman";
import { gitChangedFiles, sandcastleSandbox } from "./sandcastle-sandbox.ts";

// Real git, in a temp folder only: the Diff check must read what git itself prints.

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function clone() {
  const dir = await mkdtemp(join(tmpdir(), "sf-pass-diff-"));
  folders.push(dir);
  const git = async (...args: string[]) => (await promisify(execFile)("git", args, { cwd: dir })).stdout;
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  };
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "factory@example.com");
  await git("config", "user.name", "Factory");
  await git("config", "commit.gpgsign", "false");
  return { dir, git, write };
}

describe("a pass's diff, as the real sandbox reads it", () => {
  it("shows only the branch's commits since it left its base, in a form the Diff check reads", async () => {
    const { dir, git, write } = await clone();
    const keep = Array.from({ length: 30 }, (_, index) => `it("case ${index}", () => {});`).join("\n");
    await write("src/cart.test.ts", `${keep}\n`);
    await write("src/old.test.ts", `${keep}\n`);
    await write("src/app.ts", "export const a = 1;\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "base");
    await git("branch", "integration");
    await git("checkout", "-q", "-b", "factory/ticket-1");
    await git("mv", "src/cart.test.ts", "src/basket.test.ts");
    await git("rm", "-q", "src/old.test.ts");
    await write("src/app.ts", "export const a = 1;\n// @ts-ignore\nexport const b: number = 'b';\n");
    await write("src/new spaced.test.ts", 'it.only("x", () => {});\n');
    await git("add", ".");
    await git("commit", "-q", "-m", "pass");
    // The base moves on after the branch left it: none of that is the pass's.
    await git("checkout", "-q", "integration");
    await write("src/elsewhere.ts", "// @ts-ignore\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "another Ticket landed");

    const sandbox = sandcastleSandbox({ repoDir: async () => dir });
    const { diff, history } = await sandbox.passDiff!({ targetRepo: "kobikis/example-app", branch: "factory/ticket-1", baseBranch: "integration" });

    expect(await checkDiff(diff, DEFAULT_DIFF_CHECK_RULES, history)).toEqual({
      files: 4,
      findings: [
        { rule: "suppression", severity: "fail", path: "src/app.ts", line: 2, detail: "@ts-ignore" },
        { rule: "skipped-test", severity: "fail", path: "src/new spaced.test.ts", line: 1, detail: ".only(" },
        { rule: "deleted-test", severity: "fail", path: "src/old.test.ts" },
      ],
    });
  });

  it("carries every commit of the pass, so a credential a later commit took out is still found", async () => {
    const { dir, git, write } = await clone();
    // A planted fake, assembled at run time.
    const token = ["ghp", "Pl4nt3dV4lu3".repeat(3)].join("_");
    await write("src/app.ts", "export const a = 1;\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "base");
    await git("branch", "integration");
    await git("checkout", "-q", "-b", "factory/ticket-2");
    await write("src/config.ts", `export const token = "${token}";\n`);
    await git("add", ".");
    await git("commit", "-q", "-m", "add the token");
    const added = (await git("rev-parse", "--short=7", "HEAD")).trim();
    await write("src/config.ts", "export const token = process.env.TOKEN;\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "read it from the environment");

    const sandbox = sandcastleSandbox({ repoDir: async () => dir });
    const { diff, history } = await sandbox.passDiff!({ targetRepo: "kobikis/example-app", branch: "factory/ticket-2", baseBranch: "integration" });

    expect(await checkDiff(diff, DEFAULT_DIFF_CHECK_RULES)).toEqual({ files: 1, findings: [] });
    const result = await checkDiff(diff, DEFAULT_DIFF_CHECK_RULES, history);
    expect(result.findings).toEqual([
      { rule: "credential", severity: "fail", path: "src/config.ts", line: 1, detail: `a GitHub token, added in commit ${added}` },
    ]);
    expect(JSON.stringify(result)).not.toContain(token);
  });
});

describe("the files a Run's commits changed, as the permission check reads them", () => {
  it("names both sides of a rename, as the Foreman's GitRepo.changedFiles does", async () => {
    const { dir, git, write } = await clone();
    await write("src/cart.ts", "export const cart = 1;\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "base");
    await git("config", "diff.renames", "true");
    await mkdir(join(dir, "lib"));
    await git("mv", "src/cart.ts", "lib/cart.ts");
    await git("commit", "-q", "-m", "move");
    const sha = (await git("rev-parse", "HEAD")).trim();

    expect([...(await gitChangedFiles(dir, [sha]))].sort()).toEqual(["lib/cart.ts", "src/cart.ts"]);
  });
});
