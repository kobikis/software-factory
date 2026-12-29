import { describe, expect, it } from "vitest";
import { createForeman, ONBOARDING_FILES, oneFileTestCommand, PASS_VERDICT, type CitedTestsResult } from "./index.ts";
import { CANNED_RUN_RECIPE, createFakePorts, FAKE_BASE_IMAGE } from "./fakes/index.ts";
import { CHANGES_VERDICT } from "./reviews.ts";

// Before review, the tests an Implementer cites as proof run against the code
// from before the Ticket (#358). It warns, and never holds a pass back.

const REPO = "kobikis/example-app";
const ONE_FILE = "## Test (one file)\n\n```sh\nnpm ci\nnpx vitest run {file} --reporter=junit --outputFile={report}\n```\n\nTime limit: 4 minutes\n";
const BODY = "Remember the theme.\n\n## Acceptance criteria\n\n- [ ] It is saved\n- [ ] A reload shows it\n- [ ] The docs say so";
const TICKET = { key: "T1", title: "Persist the choice", body: BODY, roles: ["backend"], risk: "low", blockedBy: [] };
const FILES = { "src/save.test.ts": "t\n", "src/reload.test.ts": "t\n", "docs/theme.md": "d\n", "src/save.ts": "s\n", "tests/fixtures/theme.json": "{}\n" };

async function building(section: string = ONE_FILE) {
  const ports = createFakePorts({ now: new Date("2026-12-29T10:00:00Z") });
  ports.repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, `${CANNED_RUN_RECIPE}\n\n${section}`);
  const foreman = createForeman(ports);
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  const last = () => ports.agentRunner.runs.at(-1)!;
  await ports.agentRunner.finish(last().runId);
  await ports.agentRunner.finish(last().runId, "# Dark mode\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(last().runId, "```json\n" + JSON.stringify([TICKET]) + "\n```");
  const order = () => foreman.orders()[0]!;
  const ticket = () => order().tickets[0]!;
  const branch = `factory/order-${order().id.slice(0, 8)}/ticket-${ticket().id}`;
  async function implement(files: Readonly<Record<string, string>> = FILES) {
    const sha = await ports.repo.commit(REPO, branch, "Save the theme", files, order().integrationBranch);
    const map = ["1. src/save.test.ts", "2. src/reload.test.ts", "3. docs/theme.md"].map((line) => `${line} @ ${sha}`);
    await ports.agentRunner.finish(ticket().runId!, ["Saved it.", "", "```evidence-map", ...map, "```"].join("\n"), { branch, commits: [sha] });
  }
  const checks = () => ports.agentRunner.citedTestRuns;
  const ended = (result: CitedTestsResult) => ports.agentRunner.finishCitedTests(result);
  const reviewers = () => ports.agentRunner.runs.filter((run) => run.request.readOnly === true && ports.agentRunner.state(run.runId) === "Running");
  return { ports, foreman, order, ticket, branch, implement, checks, ended, reviewers };
}

describe("the Run Recipe's Test (one file) section", () => {
  it("gives the command and its time limit, when it says where the file and the report go", () => {
    expect(oneFileTestCommand(ONE_FILE)).toEqual({ command: "npm ci\nnpx vitest run {file} --reporter=junit --outputFile={report}", timeoutSeconds: 240 });
    expect(oneFileTestCommand("## Test (one file)\n\n`pytest {file}`\n")).toBeUndefined();
    expect(oneFileTestCommand("## Test (one file)\n\nNone.\n")).toBeUndefined();
    expect(oneFileTestCommand("## Test\n\n`pytest {file} --junitxml={report}`\n")).toBeUndefined();
  });
});

describe("the tests an Implementer cites", () => {
  it("run on the code from before the Ticket, in a sandbox of the factory's own, before any Reviewer starts", async () => {
    const { order, ticket, branch, implement, checks, reviewers } = await building();

    await implement();

    expect(checks().map(({ request }) => request)).toEqual([
      {
        orderId: order().id,
        targetRepo: REPO,
        branch,
        testBranch: expect.stringMatching(/^factory\/order-[0-9a-f]{8}\/cited-tests-[0-9a-f]{8}$/),
        integrationBranch: order().integrationBranch,
        // The document isn't a test, so it isn't run.
        files: ["src/save.test.ts", "src/reload.test.ts"],
        // The branch's own tests and their fixtures stay on top of the old code; its other files don't.
        keep: expect.arrayContaining(["src/save.test.ts", "src/reload.test.ts", "tests/fixtures/theme.json"]),
        test: { command: expect.stringContaining("{file}"), timeoutSeconds: 240 },
        image: FAKE_BASE_IMAGE,
      },
    ]);
    expect(checks()[0]!.request.keep).not.toContain("src/save.ts");
    expect(reviewers()).toEqual([]);
    expect(ticket().state).toBe("Running");
  });

  it("are marked by criterion, and the Reviewers are told which already passed", async () => {
    const { ports, ticket, implement, ended, reviewers } = await building();
    await implement();

    await ended({ files: { "src/save.test.ts": "failed", "src/reload.test.ts": "passed" } });

    expect(ticket().citedTests).toMatchObject({ files: { "src/save.test.ts": "failed before", "src/reload.test.ts": "passed before", "docs/theme.md": "not a test" } });
    expect(ticket().state).toBe("InReview");
    const { prompt } = reviewers()[0]!.request;
    expect(prompt).toContain("- failed before: criterion 1 (It is saved): src/save.test.ts");
    expect(prompt).toContain("- passed before: criterion 2 (A reload shows it): src/reload.test.ts");
    expect(prompt).toContain("- not a test: criterion 3 (The docs say so): docs/theme.md");
    expect(prompt).toContain("A test that passed before doesn't show that the change works.");

    await ports.agentRunner.passReviews();
    const comments = (await ports.tracker.listComments(ticket().id)).map(({ body }) => body).join("\n");
    expect(comments).toContain("2. A reload shows it (passed before the change): ");
    expect(comments).toContain("1. It is saved (failed before the change): ");
  });

  it.each<[string, CitedTestsResult]>([
    ["a file that couldn't be loaded or ran no test", { files: { "src/save.test.ts": "unknown", "src/reload.test.ts": "unknown" } }],
    ["a check that ran out of time", { files: {}, timedOut: true }],
    ["a check that broke", { files: {}, error: "docker is down" }],
  ])("are marked couldn't tell for %s, and the review goes on", async (_, result) => {
    const { ticket, implement, ended, reviewers } = await building();
    await implement();

    await ended(result);

    expect(ticket().citedTests!.files).toEqual({ "src/save.test.ts": "couldn't tell", "src/reload.test.ts": "couldn't tell", "docs/theme.md": "not a test" });
    expect(reviewers()).toHaveLength(1);
    expect(reviewers()[0]!.request.prompt).toContain("- couldn't tell: criterion 1 (It is saved): src/save.test.ts");
    expect(reviewers()[0]!.request.prompt).not.toContain("A test that passed before");
  });

  it("don't run in a repo whose Run Recipe doesn't say how, and the Ticket says so", async () => {
    const { ports, ticket, implement, checks, reviewers } = await building("");

    await implement();

    expect(checks()).toEqual([]);
    expect(reviewers()).toHaveLength(1);
    expect(reviewers()[0]!.request.prompt).toContain("- not checked: criterion 1 (It is saved): src/save.test.ts");
    expect(ticket().citedTests).toMatchObject({ files: { "docs/theme.md": "not a test" }, problem: expect.stringContaining("no Test (one file) section") });
    await ports.agentRunner.passReviews();
    expect((await ports.tracker.listComments(ticket().id)).map(({ body }) => body).join("\n")).toContain("no Test (one file) section");
  });

  it("are checked again after a review fix only where it changed them", async () => {
    const { ports, implement, checks, ended, ticket, reviewers } = await building();
    await implement();
    await ended({ files: { "src/save.test.ts": "failed", "src/reload.test.ts": "passed" } });
    await ports.agentRunner.finish(reviewers()[0]!.runId, `1. [blocking] The reload test proves nothing.\n\n${CHANGES_VERDICT}`);

    await implement({ "src/reload.test.ts": "better\n" });

    expect(checks()).toHaveLength(2);
    expect(checks()[1]!.request.files).toEqual(["src/reload.test.ts"]);
    await ended({ files: { "src/reload.test.ts": "failed" } });
    expect(ticket().citedTests!.files).toMatchObject({ "src/save.test.ts": "failed before", "src/reload.test.ts": "failed before" });
  });

  it("never hold a Ticket up when the runner doesn't report, and a late report changes nothing", async () => {
    const { ports, ticket, implement, ended, reviewers } = await building();
    await implement();

    await ports.clock.advance(4 * 60_000 + 5 * 60_000);

    expect(reviewers()).toHaveLength(1);
    expect(ticket().citedTests!.problem).toContain("never reported back");
    await ended({ files: { "src/save.test.ts": "passed" } });
    expect(reviewers()).toHaveLength(1);
    expect(ticket().citedTests!.files["src/save.test.ts"]).toBe("couldn't tell");
  });

  it("are checked afresh after a restart in the middle", async () => {
    const { ports, implement, checks } = await building();
    await implement();

    const again = createForeman(ports);
    await again.ready();

    expect(checks()).toHaveLength(2);
    await ports.agentRunner.finishCitedTests({ files: { "src/save.test.ts": "failed", "src/reload.test.ts": "failed" } });
    expect(again.orders()[0]!.tickets[0]!.state).toBe("InReview");
  });

  it("start no review once the Order is abandoned", async () => {
    const { foreman, order, implement, ended, reviewers } = await building();
    await implement();
    await foreman.execute({ type: "AbandonOrder", orderId: order().id, from: "ui" });

    await ended({ files: { "src/save.test.ts": "failed" } });

    expect(reviewers()).toEqual([]);
  });

  it("are among what to look at first at the merge Gate when they already passed", async () => {
    const { ports, foreman, order, ticket, implement, ended } = await building();
    await implement();
    await ended({ files: { "src/save.test.ts": "failed", "src/reload.test.ts": "passed" } });
    await ports.agentRunner.finish(ports.agentRunner.runs.at(-1)!.runId, PASS_VERDICT);
    expect(ticket().state).toBe("Done");
    expect(order().phase).toBe("Verifying");

    const { lookHereFirst } = await import("./look-here-first.ts");
    expect(foreman.orders()).toHaveLength(1);
    expect(lookHereFirst(order(), REPO, ["**/*.test.*"]).find(({ kind }) => kind === "passedBefore")!.lines).toEqual([
      `#${ticket().id} Persist the choice: criterion 2 (A reload shows it): src/reload.test.ts`,
    ]);
  });
});
