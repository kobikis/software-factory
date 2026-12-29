import type { CitedTestsRequest, CitedTestsResult } from "@software-factory/foreman";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { citedTestsResult, citedTestsScript } from "./cited-tests.ts";
import { SandcastleAgentRunner } from "./index.ts";
import { ScriptedSandbox } from "./scripted-sandbox.ts";

// The script runs for real on a throwaway git repo. Its "test runner" is a
// shell script that writes the JUnit reports vitest and pytest write.

const exec = promisify(execFile);
let folder: string;
let repo: string;
const git = (...args: string[]) => exec("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { cwd: repo });

async function write(path: string, content: string) {
  await mkdir(dirname(join(repo, path)), { recursive: true });
  await writeFile(join(repo, path), content);
}
async function commit(message: string) {
  await git("add", "-A");
  await git("commit", "-qm", message);
}

const INTEGRATION = "factory/order-1/integration";

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "factory-cited-"));
  repo = join(folder, "repo");
  await mkdir(repo);
  await git("init", "-q", "-b", "main");
  await write("src/theme.txt", "light\n");
  await write("src/gone.txt", "still here\n");
  await commit("Before");
  await git("checkout", "-qb", INTEGRATION);
  await git("checkout", "-qb", "ticket");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

/** A "test file" is a shell condition; the runner reports it as vitest does. */
const RUNNER = [
  "echo set up >> set-up.txt",
  `if grep -q LOAD {file}; then printf '<testsuites><testsuite><testcase classname="%s" name="%s"><failure message="no module"></failure></testcase></testsuite></testsuites>' {file} {file} > {report}`,
  `elif grep -q PROJECT {file}; then printf '<testsuites><testsuite><testcase classname="a.test" name="a.test"><failure message="no module"></failure></testcase></testsuite></testsuites>' > {report}`,
  `elif grep -q JEST {file}; then printf '<testsuites><testsuite><testcase classname="theme turns dark" name="theme turns dark"><failure>light</failure></testcase><testcase classname="theme b" name="theme b"/></testsuite></testsuites>' > {report}`,
  `elif grep -q ERROR {file}; then printf '<testsuites><testsuite errors="1"><testcase classname="" name="x"><error message="collection failure">boom</error></testcase></testsuite></testsuites>' > {report}`,
  `elif grep -q NONE {file}; then printf '<testsuites><testsuite tests="0"/></testsuites>' > {report}`,
  `elif grep -q SKIP {file}; then printf '<testsuites><testsuite><testcase classname="a" name="b"><skipped/></testcase></testsuite></testsuites>' > {report}`,
  `elif grep -q CRASH {file}; then exit 9`,
  `elif sh {file}; then printf '<testsuites><testsuite>\\n<testcase classname="a"\\n name="prints &lt;failure&gt;" time="0"/><testcase classname="a" name="c"><system-out>&lt;failure x&gt;</system-out></testcase></testsuite></testsuites>' > {report}`,
  `else printf '<testsuites><testsuite><testcase classname="a" name="b"/><testcase classname="a" name="c"><failure message="light">\\nAssertionError</failure></testcase></testsuite></testsuites>' > {report}; exit 1; fi`,
].join("\n");

async function check(files: readonly string[], keep: readonly string[] = files): Promise<CitedTestsResult["files"]> {
  const script = citedTestsScript({ integrationBranch: INTEGRATION, files, keep, test: { command: RUNNER, timeoutSeconds: 60 } }, join(folder, "out"));
  return citedTestsResult((await exec("sh", ["-c", script], { cwd: repo })).stdout, files);
}

describe("running cited tests on the code from before a Ticket", () => {
  it("tells a test that failed there from one that already passed", async () => {
    await write("src/theme.txt", "dark\n");
    await write("tests/dark.test", "grep -q dark src/theme.txt\n");
    await write("tests/exists test.test", "test -f src/theme.txt\n");
    await commit("Dark");

    expect(await check(["tests/dark.test", "tests/exists test.test"])).toEqual({ "tests/dark.test": "failed", "tests/exists test.test": "passed" });
  });

  it("puts back what the Ticket changed, deleted or added, but its own tests and fixtures", async () => {
    await write("src/theme.txt", "dark\n");
    await write("src/new.txt", "new\n");
    await rm(join(repo, "src/gone.txt"));
    await write("tests/fixture.txt", "fixture\n");
    await write("tests/old.test", 'test "$(cat src/theme.txt)" = light && test ! -e src/new.txt && test -e src/gone.txt && test -e tests/fixture.txt\n');
    await commit("Everything");

    expect(await check(["tests/old.test"], ["tests/old.test", "tests/fixture.txt"])).toEqual({ "tests/old.test": "passed" });
    // The lines before the first that names the file run once.
    expect(await readFile(join(repo, "set-up.txt"), "utf8")).toBe("set up\n");
    // Nothing is committed anywhere.
    expect((await git("log", "--oneline", "ticket")).stdout.trim().split("\n")).toHaveLength(2);
  });

  it("takes the old code from where the branch left the Integration Branch, with what landed there since merged in", async () => {
    await write("src/theme.txt", "dark\n");
    await commit("Ticket");
    await git("checkout", "-q", INTEGRATION);
    await write("src/other.txt", "another Ticket's\n");
    await commit("Another Ticket");
    await git("checkout", "-q", "ticket");
    await git("merge", "-q", "--no-edit", INTEGRATION);
    await write("tests/a.test", "test -e src/other.txt && grep -q light src/theme.txt\n");
    await commit("Its test");

    expect(await check(["tests/a.test"])).toEqual({ "tests/a.test": "passed" });
  });

  it("tells a failure in a report whose tests are named as their class is, as jest-junit does by default", async () => {
    await write("tests/a.test", "# JEST\n");
    await commit("Its test");

    expect(await check(["tests/a.test"])).toEqual({ "tests/a.test": "failed" });
  });

  it.each(["LOAD", "PROJECT", "ERROR", "NONE", "SKIP", "CRASH"])("can't tell from a file that ends in %s", async (how) => {
    await write("tests/a.test", `# ${how}\n`);
    await commit("Its test");

    expect(await check(["tests/a.test"])).toEqual({ "tests/a.test": "unknown" });
  });
});

const REQUEST: CitedTestsRequest = {
  orderId: "0c9e4f7a-1111-2222-3333-444455556666",
  targetRepo: "kobikis/example-app",
  branch: "factory/order-0c9e4f7a/ticket-7",
  testBranch: "factory/order-0c9e4f7a/cited-tests-5e6f7a8b",
  integrationBranch: "factory/order-0c9e4f7a/integration",
  files: ["a.test.ts", "b.test.ts"],
  keep: ["a.test.ts", "b.test.ts"],
  test: { command: "npx vitest run {file} --reporter=junit --outputFile={report}", timeoutSeconds: 240 },
  image: "software-factory-sandbox:0123456789ab",
  sync: { command: "npm ci", timeoutSeconds: 60, inputs: ["package-lock.json"] },
};

describe("the runner's cited test runs", () => {
  async function started() {
    const sandbox = new ScriptedSandbox();
    const results: CitedTestsResult[] = [];
    await new SandcastleAgentRunner({ sandbox }).runCitedTests(REQUEST, async (result) => void results.push(result));
    const run = await sandbox.nextCommand();
    const ended = () => vi.waitFor(() => (expect(results).toHaveLength(1), results[0]!));
    return { sandbox, run, ended };
  }

  it("work on a throwaway branch cut from the Ticket's, with no agent, within the tests' and Sync's time limits together", async () => {
    const { sandbox, run, ended } = await started();

    expect(run.command).toMatchObject({ targetRepo: REQUEST.targetRepo, image: REQUEST.image, branch: REQUEST.testBranch, baseBranch: REQUEST.branch, timeoutSeconds: 300 });
    expect(run.command.command).toContain("npm ci");
    expect(sandbox.invocations).toEqual([]);
    run.exit({ exitCode: 0, output: "factory-cited-test 0 failed\nfactory-cited-test 1 passed\n" });
    expect(await ended()).toEqual({ files: { "a.test.ts": "failed", "b.test.ts": "passed" } });
  });

  it("keep what was found before the time ran out", async () => {
    const { run, ended } = await started();
    run.exit({ exitCode: 124, output: "factory-cited-test 0 failed\n", timedOut: true });
    expect(await ended()).toEqual({ files: { "a.test.ts": "failed" }, timedOut: true });
  });

  it("say why when the old code couldn't be laid out, its set-up failed or the sandbox broke", async () => {
    const setUp = await started();
    setUp.run.exit({ exitCode: 4, output: "" });
    expect(await setUp.ended()).toEqual({ files: {}, error: "The commands before the first cited test failed on the old code." });
    const base = await started();
    base.run.exit({ exitCode: 3, output: "" });
    expect(await base.ended()).toEqual({ files: {}, error: "Git couldn't tell where the Ticket's branch left the Integration Branch." });
    const broken = await started();
    broken.run.crash(new Error("docker: no such image"));
    expect(await broken.ended()).toEqual({ files: {}, error: "docker: no such image" });
  });
});
