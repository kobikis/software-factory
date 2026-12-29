import { describe, expect, it, vi } from "vitest";
import { createForeman, DEFAULT_RECONCILE_EVERY_MS, DEFAULT_SETTINGS, repoPagePath, SANDBOX_DOCKERFILE, type ForemanEvent, type ForemanOptions } from "./index.ts";
import {
  CANNED_OLD_FORM_DOCKERFILE,
  CANNED_REPO_BUILD_LOG,
  CANNED_REPO_DOCKERFILE,
  CANNED_RUN_RECIPE,
  cannedCost,
  createFakePorts,
  FAKE_BASE_IMAGE,
  FakeClock,
  InMemoryEventLog,
} from "./fakes/index.ts";
import { CHECKS_POLL_MS, CHECKS_SETTLE_MS } from "./merge-gate.ts";

const NEW_REPO = "kobikis/new-app";

/** A Foreman whose fake world has one repo that was never onboarded. */
function factory(options: ForemanOptions = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  ports.repoHost.setFiles(NEW_REPO, []);
  const foreman = createForeman(ports, options);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  async function start(request = "Add a dark mode toggle", targetRepo = NEW_REPO) {
    const started = await foreman.execute({ type: "StartOrder", request, targetRepo });
    if (!started.ok) throw new Error(started.error);
    return started.orderId;
  }
  const order = (id: string) => foreman.orders().find((candidate) => candidate.id === id)!;
  return { ports, foreman, events, start, order };
}

describe("Onboarding a Target Repo", () => {
  it("starts an Onboarding Run before grilling when the Order's Target Repo isn't onboarded", async () => {
    const { ports, events, start, order } = factory();

    const orderId = await start();

    expect(ports.agentRunner.runs).toEqual([
      {
        runId: "run-1",
        request: {
          role: "devops",
          orderId,
          targetRepo: NEW_REPO,
          image: FAKE_BASE_IMAGE,
          prompt: expect.stringMatching(/^\/mattpocock-skills:setup-matt-pocock-skills /),
          // Onboarding builds, so it runs on the implementer model, within the per-Run budget.
          model: DEFAULT_SETTINGS.models.implementer,
          budgetUsd: DEFAULT_SETTINGS.runBudgetUsd,
        },
      },
    ]);
    expect(order(orderId)).toMatchObject({
      phase: "Onboarding",
      runs: [{ id: "run-1", role: "devops", status: "Running" }],
    });
    expect(events.map((event) => event.type)).toEqual(["OrderCreated", "OrderPhaseChanged", "RunStarted"]);
  });

  it("goes straight to grilling when the repo already has the skills config, sandbox image, agent map and Run Recipe", async () => {
    const { ports, start, order } = factory();
    ports.repoHost.setFiles("kobikis/old-app", [
      "docs/agents/issue-tracker.md",
      ".sandcastle/Dockerfile",
      "docs/agents/agent-map.md",
      "docs/agents/run-recipe.md",
    ]);

    const orderId = await start("Add a dark mode toggle", "kobikis/old-app");

    expect(order(orderId)).toMatchObject({ phase: "Grilling", runs: [{ role: "pm" }] });
  });

  it("goes straight to grilling when the repo has the skills config, agent map and Run Recipe but no sandbox Dockerfile: it runs on the base image", async () => {
    const { ports, start, order } = factory();
    ports.repoHost.setFiles("kobikis/plain-app", ["docs/agents/issue-tracker.md", "docs/agents/agent-map.md", "docs/agents/run-recipe.md"]);

    const orderId = await start("Add a dark mode toggle", "kobikis/plain-app");

    expect(order(orderId)).toMatchObject({ phase: "Grilling", runs: [{ role: "pm" }] });
  });

  it("onboards a repo that has the skills config but no Run Recipe", async () => {
    const { ports, start, order } = factory();
    ports.repoHost.setFiles("kobikis/half-app", ["docs/agents/issue-tracker.md", "docs/agents/domain.md"]);

    const orderId = await start("Add a dark mode toggle", "kobikis/half-app");

    expect(order(orderId).phase).toBe("Onboarding");
  });

  it("goes straight to grilling when the repo's Brain page records its Onboarding", async () => {
    const { ports, start, order } = factory();
    await ports.brainStore.commit({
      message: "Onboarded earlier",
      pages: [{ path: repoPagePath(NEW_REPO), content: `# ${NEW_REPO}\n\n## Onboarding\n\nOnboarded 2026-11-01.\n` }],
    });

    const orderId = await start();

    expect(order(orderId).phase).toBe("Grilling");
  });

  it("tells the Onboarding Run what to write: skills config, agent map and Run Recipe, and a sandbox Dockerfile only when the repo needs one", async () => {
    const { ports, start } = factory();
    await start();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toContain("GitHub");
    expect(prompt).toContain("single-context");
    expect(prompt).toContain("docs/agents/agent-map.md");
    expect(prompt).toMatch(/docs\/agents\/run-recipe\.md.*## Boot.*## Seed.*## Health check.*## Required secrets/s);
    expect(prompt).toMatch(/`\.sandcastle\/Dockerfile`, only if this repo needs something .* the factory's sandbox base image doesn't have/);
    expect(prompt).toContain("If the base image has everything the repo needs, write no `.sandcastle/Dockerfile`");
  });

  it("gives the Onboarding Run the short form as its template, with none of the factory's machinery to keep", async () => {
    const { ports, start } = factory();
    await start();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toContain(`\`\`\`dockerfile\n${SANDBOX_DOCKERFILE.trimEnd()}\n\`\`\``);
    expect(prompt).toContain("ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}");
    expect(prompt).not.toContain("claude plugin install");
    expect(prompt).not.toContain("Keep the finish-check steps");
    expect(prompt).toContain("No `|| true`");
  });

  it("asks the Onboarding Run's summary to say whether it wrote a sandbox Dockerfile, and why", async () => {
    const { ports, start } = factory();
    await start();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toMatch(/summary.*say whether you wrote `\.sandcastle\/Dockerfile` and why/s);
  });

  it("tells the Onboarding Run the factory builds its image and runs its Test command before opening the pull request", async () => {
    const { ports, start } = factory();
    await start();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toContain("Before it opens the pull request, the factory builds");
  });

  it("tells the Onboarding Run never to create .sandcastle/.env, since secrets go in the Run Recipe (ADR-0007)", async () => {
    const { ports, start } = factory();
    await start();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toMatch(/Never create `\.sandcastle\/\.env`/);
    expect(prompt).not.toMatch(/ignoring `\.env`/);
  });

  it("asks for the Run Recipe's Test section, which the finish check runs before an Implementer may finish", async () => {
    const { ports, start } = factory();
    await start();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toMatch(/## Test` \(the one command that runs the repo's tests[^)]*code block[^)]*Time limit: <n> minutes/);
  });

  it("asks for an optional, check-only Lint section the agent ran on the current code, or <no-lint/> without one", async () => {
    const { ports, start } = factory();
    await start();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toContain("`## Lint` (optional:");
    expect(prompt).toMatch(/`lint` or `typecheck` scripts.*`tsc --noEmit`.*ruff, flake8 or mypy.*formatter check only if the repo has a script for it/);
    expect(prompt).toMatch(/joined with `&&`.*never `--fix`.*never a new tool or config/);
    expect(prompt).toMatch(/"Time limit: <n> minutes" only if it needs more than 2, at most 3/);
    expect(prompt).toMatch(/Run it yourself: if it fails on the current code, leave `## Lint` out and say why in your summary; don't change the code to make it pass/);
    expect(prompt).toContain("end your final message with `<no-lint/>` on a line of its own");
  });

  it("tells the Onboarding Run how the Run Recipe installs packages without running their install scripts", async () => {
    const { ports, start } = factory();
    await start();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toContain("npm rebuild --ignore-scripts=false <package>");
    expect(prompt).toContain("pip install --only-binary :all:");
  });

  it("turns the Onboarding Run's branch into one PR that waits in the Inbox", async () => {
    const { ports, foreman, events, start, order } = factory();
    const orderId = await start();
    const sha = await ports.repo.commit(NEW_REPO, "factory/order-1/devops-1", "Onboard", { "docs/agents/run-recipe.md": `${CANNED_RUN_RECIPE.trimEnd()}\n\n## Lint\n\n\`npm run lint\`\n` });

    await ports.agentRunner.finish("run-1", "Configured the skills and drafted a Run Recipe.", {
      branch: "factory/order-1/devops-1",
      commits: [sha],
    });
    // Its Run Recipe has a Test section, which runs in the base image before the PR opens.
    await vi.waitFor(() => expect(ports.agentRunner.testRuns).toHaveLength(1));
    await ports.agentRunner.finishTests({ outcome: "passed" });

    expect(ports.repoHost.pullRequests).toEqual([
      expect.objectContaining({
        targetRepo: NEW_REPO,
        branch: "factory/order-1/devops-1",
        state: "open",
        body: expect.stringContaining("Configured the skills and drafted a Run Recipe."),
      }),
    ]);
    expect(foreman.inbox()).toEqual([
      expect.objectContaining({
        kind: "Onboarding",
        orderId,
        targetRepo: NEW_REPO,
        pullRequest: { number: "1", url: `memory://${NEW_REPO}/pull/1` },
        summary: "Configured the skills and drafted a Run Recipe.",
      }),
    ]);
    expect(order(orderId)).toMatchObject({ phase: "Onboarding", runs: [{ status: "Finished" }] });
    expect(order(orderId).conversation.at(-1)?.text).toContain(`memory://${NEW_REPO}/pull/1`);
    expect(events.at(-1)?.type).toBe("InboxItemOpened");
  });

  it("asks the Onboarding Run to leave the Test section out of a repo with no tests yet, and to say so", async () => {
    const { ports, start } = factory();
    await start();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toContain("leave `## Test` out");
    expect(prompt).toContain("<no-tests/>");
  });

  it("says in the Inbox item and the PR that a repo with no tests got no Test section, and why", async () => {
    const { ports, foreman, start } = factory();
    await start();

    await ports.agentRunner.finish("run-1", "Drafted a Run Recipe. The repo has only a README.\n\n<no-tests/>", {
      branch: "factory/order-1/devops-1",
      commits: ["abc123"],
    });

    const note = "No tests yet, so there's no Test section; the factory will propose one once there are tests.";
    const lintNote = "No lint command set up, so there's no Lint section; the factory will propose one once the repo has a lint command.";
    const [item] = foreman.inbox();
    expect(item).toMatchObject({ kind: "Onboarding", summary: `Drafted a Run Recipe. The repo has only a README.\n\n${note}\n\n${lintNote}` });
    expect(ports.repoHost.pullRequests[0]!.body).toContain(note);
    expect(ports.repoHost.pullRequests[0]!.body).not.toContain("<no-tests/>");
  });

  /** The Onboarding Run commits a Run Recipe on its branch, then finishes saying `summary`; its tests, if it has any, pass. */
  async function onboardWithRecipe({ ports, foreman }: ReturnType<typeof factory>, recipe: string, summary: string) {
    const branch = "factory/order-1/devops-1";
    const sha = await ports.repo.commit(NEW_REPO, branch, "Onboard", { "docs/agents/run-recipe.md": recipe });
    await ports.agentRunner.finish("run-1", summary, { branch, commits: [sha] });
    await vi.waitFor(() => expect(foreman.inbox().length + ports.agentRunner.testRuns.length).toBeGreaterThan(0));
    if (ports.agentRunner.testRuns.length > 0) await ports.agentRunner.finishTests({ outcome: "passed" });
  }

  const LINTED = "\n## Lint\n\n```sh\nnpm run lint\n```\n";
  const WITH_TESTS = `# Run Recipe\n\n## Boot\n\n\`\`\`sh\nnpm start\n\`\`\`\n\n## Test\n\n\`\`\`sh\nnpm test\n\`\`\`\n${LINTED}`;
  const WITHOUT_TESTS = `# Run Recipe\n\n## Boot\n\n\`\`\`sh\nnpm start\n\`\`\`\n\n## Test\n\nNone\n${LINTED}`;
  const NOTE = "No tests yet, so there's no Test section; the factory will propose one once there are tests.";
  const LINT_NOTE = "No lint command set up, so there's no Lint section; the factory will propose one once the repo has a lint command.";

  it("says in the Inbox item and the PR that a Run Recipe without a Lint command got no Lint section, without the mark", async () => {
    const context = factory();
    await context.start();

    await onboardWithRecipe(context, WITH_TESTS.replace(LINTED, ""), "Drafted a Run Recipe. `npm run lint` fails on main.\n\n<no-lint/>");

    expect(context.foreman.inbox()[0]).toMatchObject({ summary: `Drafted a Run Recipe. \`npm run lint\` fails on main.\n\n${LINT_NOTE}` });
    expect(context.ports.repoHost.pullRequests[0]!.body).toContain(LINT_NOTE);
    expect(context.ports.repoHost.pullRequests[0]!.body).not.toContain("<no-lint/>");
  });

  it("reads the Lint section from the Run Recipe itself: a Lint command means no note, mark or no mark; None gets it", async () => {
    const context = factory();
    await context.start();
    await onboardWithRecipe(context, WITH_TESTS, "Drafted a Run Recipe.\n\n<no-lint/>");
    expect(context.foreman.inbox()[0]).toMatchObject({ summary: "Drafted a Run Recipe." });

    const other = factory();
    await other.start();
    await onboardWithRecipe(other, WITH_TESTS.replace(LINTED, "\n## Lint\n\nNone.\n"), "Drafted a Run Recipe.");
    expect(other.foreman.inbox()[0]).toMatchObject({ summary: `Drafted a Run Recipe.\n\n${LINT_NOTE}` });
  });

  it("gives both notes, the Test one first, to a Run Recipe with neither", async () => {
    const context = factory();
    await context.start();

    await onboardWithRecipe(context, WITHOUT_TESTS.replace(LINTED, ""), "Drafted a Run Recipe.\n\n<no-tests/>\n<no-lint/>");

    expect(context.foreman.inbox()[0]).toMatchObject({ summary: `Drafted a Run Recipe.\n\n${NOTE}\n\n${LINT_NOTE}` });
  });

  it("says nothing about tests when the Onboarding Run wrote a Test section", async () => {
    const context = factory();
    await context.start();

    await onboardWithRecipe(context, WITH_TESTS, "Drafted a Run Recipe with its tests.");

    expect(context.foreman.inbox()[0]).toMatchObject({ summary: "Drafted a Run Recipe with its tests." });
  });

  it("reads the Run Recipe on the Onboarding branch itself: one with no runnable Test section gets the note, mark or no mark", async () => {
    const context = factory();
    await context.start();

    await onboardWithRecipe(context, WITHOUT_TESTS, "Drafted a Run Recipe.");

    expect(context.foreman.inbox()[0]).toMatchObject({ summary: `Drafted a Run Recipe.\n\n${NOTE}` });
    expect(context.ports.repoHost.pullRequests[0]!.body).toContain(NOTE);
  });

  it("takes the no-tests mark as a hint only: a Run Recipe with a runnable Test section gets no note", async () => {
    const context = factory();
    await context.start();

    await onboardWithRecipe(context, WITH_TESTS, "Drafted a Run Recipe.\n\n<no-tests/>");

    expect(context.foreman.inbox()[0]).toMatchObject({ summary: "Drafted a Run Recipe." });
    expect(context.ports.repoHost.pullRequests[0]!.body).not.toContain(NOTE);
  });
});

/** A new repo's Order whose Onboarding PR waits in the Inbox. */
async function onboardingAwaitingApproval() {
  const context = factory();
  const orderId = await context.start();
  await context.ports.agentRunner.finish("run-1", "Onboarded.", { branch: "factory/order-1/devops-1", commits: ["abc123"] });
  return { ...context, orderId, item: context.foreman.inbox()[0]! };
}

describe("approving an Onboarding", () => {
  it("merges the PR, records the repo on the Brain and sends the Order on to grilling", async () => {
    const { ports, foreman, item, orderId, order } = await onboardingAwaitingApproval();

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });

    expect(result).toEqual({ ok: true, orderId });
    expect(ports.repoHost.pullRequests[0]!.state).toBe("merged");
    expect(foreman.inbox()).toEqual([]);
    expect(order(orderId)).toMatchObject({ phase: "Grilling", runs: [{ role: "devops" }, { role: "pm", status: "Running" }] });
    expect(ports.agentRunner.runs[1]!.request.prompt).toMatch(/^\/mattpocock-skills:grill-with-docs /);

    const page = await ports.brainStore.read("repos/kobikis/new-app.md");
    expect(page).toContain("## Onboarding");
    expect(page).toContain(`[PR #1](memory://${NEW_REPO}/pull/1)`);
    expect(page).toContain("approved via Slack");
    expect(page).toContain("docs/agents/run-recipe.md");
  });

  it("records the repo as running on the base image when its default branch has no sandbox Dockerfile", async () => {
    const { ports, foreman, item } = await onboardingAwaitingApproval();

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    const page = await ports.brainStore.read("repos/kobikis/new-app.md");
    expect(page).toContain("- Sandbox image: the base image (no `.sandcastle/Dockerfile`)");
    expect(page).not.toContain("Sandbox image definition");
  });

  it("links the sandbox Dockerfile from the Brain page when the default branch has one", async () => {
    const { ports, foreman, item } = await onboardingAwaitingApproval();
    ports.repoHost.writeFile(NEW_REPO, ".sandcastle/Dockerfile", CANNED_REPO_DOCKERFILE);

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    expect(await ports.brainStore.read("repos/kobikis/new-app.md")).toContain(
      `- Sandbox image definition: [.sandcastle/Dockerfile](https://github.com/${NEW_REPO}/blob/HEAD/.sandcastle/Dockerfile)`,
    );
  });

  it("counts the repo as onboarded for its next Order", async () => {
    const { foreman, item, start, order, ports } = await onboardingAwaitingApproval();
    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    const next = await start("Add a settings page");

    expect(order(next).phase).toBe("Grilling");
    expect(ports.repoHost.pullRequests).toHaveLength(1);
  });

  it("keeps the item open and says why when the PR can't be merged", async () => {
    const { ports, foreman, item, orderId, order } = await onboardingAwaitingApproval();
    ports.repoHost.refuseMerge("1", "Pull request is not mergeable: conflicts");

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    expect(result).toEqual({ ok: false, error: expect.stringContaining("conflicts") });
    expect(foreman.inbox()).toHaveLength(1);
    expect(order(orderId).phase).toBe("Onboarding");
  });

  it("goes ahead when the owner already merged the PR on GitHub", async () => {
    const { ports, foreman, item, orderId, order } = await onboardingAwaitingApproval();
    await ports.repoHost.mergePullRequest(NEW_REPO, "1");

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    expect(order(orderId).phase).toBe("Grilling");
  });

  it("asks the owner to confirm without a PR when the Onboarding Run found nothing to change", async () => {
    const { ports, foreman, start, order } = factory();
    const orderId = await start();
    await ports.agentRunner.finish("run-1", "Everything was already here.", { branch: "factory/order-1/devops-1", commits: [] });

    const item = foreman.inbox()[0]!;
    expect(item).toMatchObject({ kind: "Onboarding", targetRepo: NEW_REPO });
    expect(item).not.toHaveProperty("pullRequest");
    expect(ports.repoHost.pullRequests).toEqual([]);

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });
    expect(order(orderId).phase).toBe("Grilling");
    expect(await ports.brainStore.read("repos/kobikis/new-app.md")).toContain("## Onboarding");
  });
});

describe("approving an Onboarding whose PR fell behind main", () => {
  it("brings the PR up to date with main, waits for its Checks on the new head, then merges it and goes on to grilling", async () => {
    const { ports, foreman, item, orderId, order } = await onboardingAwaitingApproval();
    ports.repoHost.reportHeads(NEW_REPO);
    ports.repoHost.setCi(NEW_REPO, [{ name: "test", state: "pending" }]);
    ports.repoHost.fallBehind(NEW_REPO, "1");

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });

    expect(result).toEqual({ ok: true, orderId });
    expect(ports.repoHost.branchUpdates).toEqual(["1"]);
    expect(ports.repoHost.pullRequests[0]!.state).toBe("open");
    expect(foreman.inbox().map((open) => open.id)).toEqual([item.id]);
    expect(order(orderId).conversation.at(-1)).toMatchObject({
      author: "Factory",
      text: "PR #1 was behind main, so the factory brought it up to date with main; it merges once its Checks pass.",
    });

    ports.repoHost.setChecks(NEW_REPO, "1", [{ name: "test", state: "passed" }]);
    // The new head's Checks pass at once, but a host that registers CI late gets its settle window first.
    await ports.clock.advance(CHECKS_POLL_MS);
    expect(ports.repoHost.pullRequests[0]!.state).toBe("open");
    await ports.clock.advance(CHECKS_SETTLE_MS);

    expect(ports.repoHost.pullRequests[0]!.state).toBe("merged");
    expect(foreman.inbox()).toEqual([]);
    expect(foreman.resolvedInbox().find((resolved) => resolved.id === item.id)?.resolution).toMatchObject({ outcome: "Approved", from: "slack" });
    expect(order(orderId).phase).toBe("Grilling");
    expect(await ports.brainStore.read("repos/kobikis/new-app.md")).toContain("## Onboarding");
  });

  it("doesn't trust Checks read on the head from before the update", async () => {
    const { ports, foreman, item, order, orderId } = await onboardingAwaitingApproval();
    ports.repoHost.reportHeads(NEW_REPO);
    ports.repoHost.setChecks(NEW_REPO, "1", [{ name: "test", state: "passed" }], "head-before-the-update");
    ports.repoHost.fallBehind(NEW_REPO, "1");
    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    // The host hasn't caught up with the update: it still reads passing Checks on the old head.
    ports.repoHost.setChecks(NEW_REPO, "1", [{ name: "test", state: "passed" }], "head-before-the-update");
    await ports.clock.advance(CHECKS_SETTLE_MS + CHECKS_POLL_MS);
    expect(order(orderId).phase).toBe("Onboarding");

    ports.repoHost.setChecks(NEW_REPO, "1", [{ name: "test", state: "passed" }]);
    await ports.clock.advance(CHECKS_POLL_MS);
    expect(order(orderId).phase).toBe("Grilling");
  });

  it("returns the approval error, keeping the item open, when the PR can't be brought up to date", async () => {
    const { ports, foreman, item, orderId, order } = await onboardingAwaitingApproval();
    ports.repoHost.fallBehind(NEW_REPO, "1");
    ports.repoHost.refuseUpdate(NEW_REPO, "1", "merge conflict between base and head");

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    expect(result).toEqual({
      ok: false,
      error: "Couldn't merge the Onboarding PR #1: it is behind main and couldn't be brought up to date with it: merge conflict between base and head",
    });
    expect(foreman.inbox().map((open) => open.id)).toEqual([item.id]);
    expect(order(orderId).phase).toBe("Onboarding");
  });

  it("says a PR that needs a review can't be merged from here, and goes on once the owner merged it on the host", async () => {
    const { ports, foreman, item, orderId, order } = await onboardingAwaitingApproval();
    ports.repoHost.requireReviews(NEW_REPO);

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/^Couldn't merge the Onboarding PR #1: It needs an approving review/) });
    expect(foreman.inbox().map((open) => open.id)).toEqual([item.id]);

    ports.repoHost.ownerMerges(NEW_REPO, "1");
    await ports.clock.advance(DEFAULT_RECONCILE_EVERY_MS);
    expect(foreman.inbox()).toEqual([]);
    expect(order(orderId).phase).toBe("Grilling");
  });

  it("refuses Approve while it waits for the Checks; Reject still rejects and stops the wait", async () => {
    const { ports, foreman, item, orderId, order } = await onboardingAwaitingApproval();
    ports.repoHost.setCi(NEW_REPO, [{ name: "test", state: "pending" }]);
    ports.repoHost.fallBehind(NEW_REPO, "1");
    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    const again = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });
    expect(again).toEqual({ ok: false, error: "PR #1 was brought up to date with main and merges once its Checks pass; Reject to stop it." });
    expect(ports.repoHost.branchUpdates).toEqual(["1"]);

    const rejected = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", comment: "Not like this.", from: "ui" });
    expect(rejected).toEqual({ ok: true, orderId });
    ports.repoHost.setChecks(NEW_REPO, "1", [{ name: "test", state: "passed" }]);
    await ports.clock.advance(CHECKS_POLL_MS * 2);

    expect(ports.repoHost.pullRequests[0]!.state).toBe("closed");
    expect(order(orderId).phase).toBe("Onboarding");
  });
});

describe("rejecting an Onboarding", () => {
  it("closes the PR and starts a new Onboarding Run with the owner's comment", async () => {
    const { ports, foreman, item, orderId, order } = await onboardingAwaitingApproval();

    const result = await foreman.execute({
      type: "ResolveInboxItem",
      itemId: item.id,
      decision: "reject",
      comment: "The app boots with docker compose, not npm start.",
      from: "ui",
    });

    expect(result).toEqual({ ok: true, orderId });
    expect(ports.repoHost.pullRequests[0]).toMatchObject({
      state: "closed",
      closingComment: expect.stringContaining("docker compose"),
    });
    expect(ports.agentRunner.runs[1]!.request).toMatchObject({
      role: "devops",
      prompt: expect.stringContaining("The app boots with docker compose, not npm start."),
    });
    expect(order(orderId)).toMatchObject({ phase: "Onboarding", runs: [{ status: "Finished" }, { status: "Running" }] });
    expect(foreman.inbox()).toEqual([]);
  });

  it("needs a comment", async () => {
    const { foreman, item } = await onboardingAwaitingApproval();

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "ui" });

    expect(result).toEqual({ ok: false, error: expect.stringContaining("comment") });
  });
});

describe("Orders waiting on one Onboarding", () => {
  it("holds a second Order on the same repo without starting another Onboarding, and releases both on approval", async () => {
    const { ports, foreman, start, order } = factory();
    const first = await start();
    const second = await start("Add a settings page");

    expect(ports.agentRunner.runs).toHaveLength(1);
    expect(order(second)).toMatchObject({ phase: "Onboarding", runs: [] });

    await ports.agentRunner.finish("run-1", "Onboarded.", { branch: "b", commits: ["abc"] });
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    expect(order(first).phase).toBe("Grilling");
    expect(order(second).phase).toBe("Grilling");
  });

  it("hands the Onboarding to a waiting Order when the Order that started it is abandoned", async () => {
    const { ports, foreman, start, order } = factory();
    const first = await start();
    const second = await start("Add a settings page");
    await ports.agentRunner.finish("run-1", "Onboarded.", { branch: "b", commits: ["abc"] });

    await foreman.execute({ type: "AbandonOrder", orderId: first, from: "ui" });

    expect(ports.repoHost.pullRequests[0]!.state).toBe("closed");
    expect(ports.agentRunner.runs[1]!.request).toMatchObject({ role: "devops", orderId: second });
    expect(order(second)).toMatchObject({ phase: "Onboarding", runs: [{ status: "Running" }] });
  });

  it("starts a fresh Onboarding for a new Order when the last Onboarding Run failed", async () => {
    const { ports, start, order } = factory();
    await start();
    await ports.agentRunner.fail("run-1", "Docker is not running");

    const next = await start("Add a settings page");

    expect(ports.agentRunner.runs[1]!.request).toMatchObject({ role: "devops", orderId: next });
    expect(order(next).phase).toBe("Onboarding");
  });
});

describe("Onboarding and the budget", () => {
  it("holds a new Order's Onboarding Run while new Runs are paused at the monthly ceiling, and starts it on Continue", async () => {
    const { ports, foreman, start, order } = factory({ settings: { monthlyCeilingUsd: 1 } });
    await start();
    await ports.agentRunner.reportCost("run-1", cannedCost(1));
    const other = "kobikis/other-app";
    ports.repoHost.setFiles(other, []);

    const held = await start("Add a settings page", other);

    expect(ports.agentRunner.runs).toHaveLength(1);
    expect(order(held)).toMatchObject({ phase: "Onboarding", runs: [] });
    expect(order(held).conversation.at(-1)?.text).toBe(
      "New Runs are paused at the $1.00 monthly ceiling, so the Order's next Run waits.",
    );

    const ceiling = foreman.inbox().find((item) => item.kind === "MonthlyCeiling")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: ceiling.id, decision: "approve", from: "ui" });

    expect(ports.agentRunner.runs[1]!.request).toMatchObject({ role: "devops", orderId: held, targetRepo: other });
    expect(order(held)).toMatchObject({ phase: "Onboarding", runs: [{ role: "devops", status: "Running" }] });
  });
});

describe("proving the Onboarding's sandbox image before its PR", () => {
  const BRANCH = "factory/order-1/devops-1";
  const RECIPE = "# Run Recipe\n\n## Boot\n\n```sh\nnpm start\n```\n\n## Test\n\n```sh\nnpm test\n```\n";

  /** The Onboarding Run commits `files` on its branch, then finishes. */
  async function onboard(context: ReturnType<typeof factory>, files: Record<string, string>, summary = "Onboarded.") {
    const sha = await context.ports.repo.commit(NEW_REPO, BRANCH, "Onboard", files);
    await context.ports.agentRunner.finish("run-1", summary, { branch: BRANCH, commits: [sha] });
  }

  /** Waits for the Onboarding's test run number `index` (from 0) to start. */
  async function testRun(context: ReturnType<typeof factory>, index = 0) {
    await vi.waitFor(() => expect(context.ports.agentRunner.testRuns.length).toBeGreaterThan(index));
    return context.ports.agentRunner.testRuns[index]!;
  }

  it("runs the Test command in the base image when the Onboarding wrote no Dockerfile, and opens the PR only once it passes, saying so", async () => {
    const context = factory();
    const orderId = await context.start();

    await onboard(context, { "docs/agents/run-recipe.md": RECIPE }, "The base image has Node, which is all it needs.");

    const run = await testRun(context);
    expect(run.request).toEqual({
      orderId,
      targetRepo: NEW_REPO,
      branch: BRANCH,
      testBranch: expect.stringMatching(new RegExp(`^factory/order-${orderId.slice(0, 8)}/onboarding-tests-`)),
      test: { command: "npm test", timeoutSeconds: 600 },
      image: FAKE_BASE_IMAGE,
    });
    expect(context.ports.sandboxImages.repoBuilds).toEqual([]);
    expect(context.ports.repoHost.pullRequests).toEqual([]);
    expect(context.foreman.inbox()).toEqual([]);
    expect(context.order(orderId).conversation.at(-1)?.text).toBe(
      `Checking the Onboarding of ${NEW_REPO} before its PR: running its Test command (\`npm test\`) in the base image.`,
    );

    await context.ports.agentRunner.finishTests({ outcome: "passed", output: "12 passing" });

    const body = context.ports.repoHost.pullRequests[0]!.body;
    expect(body).toContain("- Sandbox image: the base image (no `.sandcastle/Dockerfile`)");
    expect(body).toContain("- Tests: `npm test` passed in it.");
    expect(body).not.toContain("Sandbox image definition");
    expect(context.foreman.inbox()).toEqual([expect.objectContaining({ kind: "Onboarding", orderId })]);
  });

  it("builds the Onboarding branch's short Dockerfile on the base image, runs the tests in that image, and says so in the PR", async () => {
    const context = factory();
    await context.start();

    await onboard(context, { "docs/agents/run-recipe.md": RECIPE, ".sandcastle/Dockerfile": CANNED_REPO_DOCKERFILE });

    const run = await testRun(context);
    const [build] = context.ports.sandboxImages.repoBuilds;
    // Its own image, under a tag and a log of its own: never the repo's.
    expect(build).toEqual({
      targetRepo: NEW_REPO,
      dockerfile: CANNED_REPO_DOCKERFILE,
      baseImage: FAKE_BASE_IMAGE,
      image: expect.stringMatching(/^sandcastle-onboarding:kobikis-new-app-[0-9a-f]+$/),
      onboarding: true,
    });
    expect(run.request.image).toBe(build!.image);
    expect(await context.ports.sandboxImages.buildLog(NEW_REPO)).toBeUndefined();

    await context.ports.agentRunner.finishTests({ outcome: "passed" });

    const body = context.ports.repoHost.pullRequests[0]!.body;
    expect(body).toContain("- Sandbox image definition: `.sandcastle/Dockerfile`");
    expect(body).toContain(`- Sandbox image: built \`${build!.image}\` from \`.sandcastle/Dockerfile\` on the base image`);
    expect(body).toContain("- Tests: `npm test` passed in it.");
    // Removed once checked.
    expect(context.ports.sandboxImages.removed).toEqual([build!.image]);
  });

  it("leaves the repo's own image to its first Run after the merge, which builds it as the repo's", async () => {
    const context = factory();
    const orderId = await context.start();
    await onboard(context, { "docs/agents/run-recipe.md": RECIPE, ".sandcastle/Dockerfile": CANNED_REPO_DOCKERFILE });
    await testRun(context);
    await context.ports.agentRunner.finishTests({ outcome: "passed" });

    context.ports.repoHost.writeFile(NEW_REPO, ".sandcastle/Dockerfile", CANNED_REPO_DOCKERFILE);
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: context.foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    const image = context.ports.sandboxImages.repoImage({ targetRepo: NEW_REPO, dockerfile: CANNED_REPO_DOCKERFILE, baseImage: FAKE_BASE_IMAGE });
    await vi.waitFor(() => expect(context.order(orderId).runs.at(-1)).toMatchObject({ role: "pm", image }));
    expect(context.ports.sandboxImages.repoBuilds.map((build) => build.image)).toEqual([expect.stringMatching(/^sandcastle-onboarding:/), image]);
    expect(await context.ports.sandboxImages.buildLog(NEW_REPO)).toContain(image);
  });

  it("removes its image when its tests fail too", async () => {
    const context = factory();
    await context.start();
    await onboard(context, { "docs/agents/run-recipe.md": RECIPE, ".sandcastle/Dockerfile": CANNED_REPO_DOCKERFILE });
    await testRun(context);

    await context.ports.agentRunner.finishTests({ outcome: "failed", output: "1 failing" });

    expect(context.ports.sandboxImages.removed).toEqual([context.ports.sandboxImages.repoBuilds[0]!.image]);
  });

  it("opens the PR at once when the Run Recipe has no Test section and the base image will do, and says no tests ran", async () => {
    const context = factory();
    await context.start();

    await onboard(context, { "docs/agents/run-recipe.md": "# Run Recipe\n\n## Boot\n\n```sh\nnpm start\n```\n" }, "Drafted it.\n\n<no-tests/>");

    expect(context.ports.agentRunner.testRuns).toEqual([]);
    expect(context.ports.repoHost.pullRequests[0]!.body).toContain("- Tests: none ran, as the Run Recipe has no Test section.");
  });

  it("resumes the Onboarding Run with the end of the build log when its image fails to build, and checks again when it finishes", async () => {
    const context = factory();
    const orderId = await context.start();
    context.ports.sandboxImages.failNextRepo();

    await onboard(context, { "docs/agents/run-recipe.md": RECIPE, ".sandcastle/Dockerfile": CANNED_REPO_DOCKERFILE });

    await vi.waitFor(() => expect(context.ports.agentRunner.continued).toHaveLength(1));
    const [continued] = context.ports.agentRunner.continued;
    expect(continued!.runId).toBe("run-1");
    expect(continued!.prompt).toContain("`.sandcastle/Dockerfile` didn't build on the base image");
    expect(continued!.prompt).toContain("docker build exited with code 1.");
    expect(continued!.prompt).toContain(CANNED_REPO_BUILD_LOG);
    expect(continued!.prompt).toContain("(1 of 2)");
    expect(context.ports.agentRunner.testRuns).toEqual([]);
    expect(context.ports.repoHost.pullRequests).toEqual([]);
    expect(context.order(orderId).runs).toEqual([expect.objectContaining({ id: "run-1", status: "Running" })]);

    const fixed = CANNED_REPO_DOCKERFILE.replace("postgresql-15-pgvector", "postgresql-15");
    await onboard(context, { ".sandcastle/Dockerfile": fixed });
    await testRun(context);
    await context.ports.agentRunner.finishTests({ outcome: "passed" });

    expect(context.ports.sandboxImages.repoBuilds.map((build) => build.dockerfile)).toEqual([CANNED_REPO_DOCKERFILE, fixed]);
    expect(context.ports.repoHost.pullRequests).toHaveLength(1);
  });

  it("tries a build that couldn't start (Docker down) again after 30 seconds, without the agent's tries", async () => {
    const context = factory();
    const orderId = await context.start();
    context.ports.sandboxImages.failNextRepo({ notStarted: true });

    await onboard(context, { "docs/agents/run-recipe.md": RECIPE, ".sandcastle/Dockerfile": CANNED_REPO_DOCKERFILE });

    await vi.waitFor(() =>
      expect(context.order(orderId).conversation.at(-1)?.text).toBe(
        "The Onboarding's check before its PR couldn't run, which isn't the Onboarding's doing: its image's build couldn't start: The build couldn't start: Cannot connect to the Docker daemon. It is tried again in 30 seconds (1 of 3).",
      ),
    );
    expect(context.ports.agentRunner.continued).toEqual([]);
    expect(context.ports.sandboxImages.repoBuilds).toHaveLength(1);

    await context.ports.clock.advance(30_000);

    await testRun(context);
    expect(context.ports.sandboxImages.repoBuilds).toHaveLength(2);
    await context.ports.agentRunner.finishTests({ outcome: "passed" });
    expect(context.ports.repoHost.pullRequests).toHaveLength(1);
    expect(context.ports.agentRunner.continued).toEqual([]);
  });

  it("waits for the base image when there is none yet (a restart rebuilding it), and checks once it is built", async () => {
    const context = factory();
    const orderId = await context.start();
    await context.ports.agentRunner.ask("run-1", [{ question: "Is there a staging database?" }]);
    // The factory restarts after an update: a new Base image builds while the Onboarding Run waits on the owner.
    context.ports.sandboxImages.built = false;
    const build = context.ports.sandboxImages.holdNext();
    const ports = { ...context.ports, clock: new FakeClock(context.ports.clock.now()), eventLog: new InMemoryEventLog() };
    const foreman = createForeman(ports);
    await foreman.ready();
    await foreman.execute({ type: "Answer", orderId, text: "No.", from: "ui" });

    const sha = await ports.repo.commit(NEW_REPO, BRANCH, "Onboard", { "docs/agents/run-recipe.md": RECIPE });
    await ports.agentRunner.finish("run-1", "Onboarded.", { branch: BRANCH, commits: [sha] });

    const conversation = () => foreman.orders().find((order) => order.id === orderId)!.conversation;
    await vi.waitFor(() => expect(conversation().at(-1)?.text).toContain("couldn't run, which isn't the Onboarding's doing: the sandbox base image isn't built yet. It is tried again in 30 seconds (1 of 3)."));
    expect(ports.agentRunner.testRuns).toEqual([]);

    build.finish();
    await vi.waitFor(async () => expect((await foreman.sandboxImage(NEW_REPO)).state).not.toBe("building"));
    await ports.clock.advance(30_000);

    await vi.waitFor(() => expect(ports.agentRunner.testRuns).toHaveLength(1));
    expect(ports.agentRunner.continued).toEqual([]);
  });

  it("fails the Onboarding Run with the reason when its test sandbox can't start three times in a row, never resuming the agent", async () => {
    const context = factory();
    const orderId = await context.start();
    await onboard(context, { "docs/agents/run-recipe.md": RECIPE });

    for (const index of [0, 1, 2]) {
      await testRun(context, index);
      await context.ports.agentRunner.finishTests({ outcome: "failed", error: "docker: Cannot connect to the Docker daemon", sandbox: true });
      if (index < 2) await context.ports.clock.advance(30_000);
    }

    expect(context.ports.agentRunner.continued).toEqual([]);
    expect(context.ports.agentRunner.testRuns).toHaveLength(3);
    const [run] = context.order(orderId).runs;
    expect(run).toMatchObject({ id: "run-1", status: "Failed" });
    expect(run!.failure).toBe(
      "The Onboarding's check before its PR couldn't run 3 times in a row, which isn't the Onboarding's doing: its Test command's sandbox couldn't start: docker: Cannot connect to the Docker daemon",
    );
    expect(context.foreman.inbox()).toEqual([expect.objectContaining({ kind: "RunFailed", step: "onboarding" })]);
  });

  it("only resumes the agent for tests that ran and failed, after a sandbox that couldn't start", async () => {
    const context = factory();
    await context.start();
    await onboard(context, { "docs/agents/run-recipe.md": RECIPE });
    await testRun(context);
    await context.ports.agentRunner.finishTests({ outcome: "failed", error: "docker: Cannot connect to the Docker daemon", sandbox: true });
    await context.ports.clock.advance(30_000);
    await testRun(context, 1);

    await context.ports.agentRunner.finishTests({ outcome: "failed", output: "1 failing" });

    expect(context.ports.agentRunner.continued).toEqual([{ runId: "run-1", prompt: expect.stringContaining("(1 of 2)") }]);
  });

  it("resumes the Onboarding Run with the end of the failing tests' output at most twice, then fails it with the output", async () => {
    const context = factory();
    const orderId = await context.start();
    await onboard(context, { "docs/agents/run-recipe.md": RECIPE });

    for (const attempt of [0, 1]) {
      await testRun(context, attempt);
      await context.ports.agentRunner.finishTests({ outcome: "failed", output: `uv: not found (${attempt})` });
      expect(context.ports.agentRunner.continued).toHaveLength(attempt + 1);
      expect(context.ports.agentRunner.continued[attempt]!.prompt).toContain("Test command (`npm test`) failed in the base image");
      expect(context.ports.agentRunner.continued[attempt]!.prompt).toContain(`uv: not found (${attempt})`);
      await context.ports.agentRunner.finish("run-1", "Fixed it.", { branch: BRANCH, commits: [] });
    }
    await testRun(context, 2);
    await context.ports.agentRunner.finishTests({ outcome: "failed", output: "uv: not found (2)" });

    expect(context.ports.agentRunner.continued).toHaveLength(2);
    expect(context.ports.repoHost.pullRequests).toEqual([]);
    const [run] = context.order(orderId).runs;
    expect(run).toMatchObject({ id: "run-1", status: "Failed" });
    expect(run!.failure).toContain("still failed after 2 tries");
    expect(run!.failure).toContain("uv: not found (2)");
    expect(context.foreman.inbox()).toEqual([expect.objectContaining({ kind: "RunFailed", step: "onboarding" })]);
  });

  it("runs the Run Recipe's Lint before the tests, and names Lint when it fails, saying the tests didn't run", async () => {
    const context = factory();
    await context.start();
    await onboard(context, { "docs/agents/run-recipe.md": `${RECIPE}\n## Lint\n\n\`npm run lint\`\n` });

    const run = await testRun(context);
    expect(run.request.lint).toEqual({ command: "npm run lint", timeoutSeconds: 120 });
    await context.ports.agentRunner.finishTests({
      outcome: "failed",
      output: "",
      lint: { outcome: "failed", command: "npm run lint", output: "src/a.ts: 1 problem" },
    });

    const { prompt } = context.ports.agentRunner.continued[0]!;
    expect(prompt).toContain("Its Lint command (`npm run lint`) failed in the base image, so its Test command (`npm test`) didn't run.");
    expect(prompt).toContain("src/a.ts: 1 problem");
    expect(prompt).not.toContain("Its Test command (`npm test`) failed");
  });

  it("names Lint's time limit when Lint ran past it", async () => {
    const context = factory();
    await context.start();
    await onboard(context, { "docs/agents/run-recipe.md": `${RECIPE}\n## Lint\n\n\`npm run lint\`\n` });

    await testRun(context);
    await context.ports.agentRunner.finishTests({ outcome: "failed", lint: { outcome: "failed", command: "npm run lint", timedOut: true, timeLimitSeconds: 120 } });

    expect(context.ports.agentRunner.continued[0]!.prompt).toContain(
      "Its Lint command (`npm run lint`) ran past its time limit of 2 minutes in the base image, which counts as failing, so its Test command (`npm test`) didn't run.",
    );
  });

  it("refuses an Onboarding Dockerfile in the old full-template form without building it, and resumes the Run to convert it", async () => {
    const context = factory();
    await context.start();

    await onboard(context, { "docs/agents/run-recipe.md": RECIPE, ".sandcastle/Dockerfile": CANNED_OLD_FORM_DOCKERFILE });

    expect(context.ports.sandboxImages.repoBuilds).toEqual([]);
    expect(context.ports.agentRunner.continued).toEqual([
      { runId: "run-1", prompt: expect.stringContaining("Its `.sandcastle/Dockerfile` isn't in the short form: its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE.") },
    ]);
  });

  it("uses the Onboarding branch's image for nothing else: a fresh Onboarding Run after a reject starts in the base image", async () => {
    const context = factory();
    await context.start();
    await onboard(context, { "docs/agents/run-recipe.md": RECIPE, ".sandcastle/Dockerfile": CANNED_REPO_DOCKERFILE });
    await testRun(context);
    await context.ports.agentRunner.finishTests({ outcome: "passed" });

    await context.foreman.execute({ type: "ResolveInboxItem", itemId: context.foreman.inbox()[0]!.id, decision: "reject", comment: "Use Postgres 16.", from: "ui" });

    expect(context.ports.agentRunner.runs.map((run) => run.request.image)).toEqual([FAKE_BASE_IMAGE, FAKE_BASE_IMAGE]);
  });

  it("drops the check of an abandoned Order's Onboarding: no PR opens when its tests pass", async () => {
    const context = factory();
    const orderId = await context.start();
    await onboard(context, { "docs/agents/run-recipe.md": RECIPE });
    await testRun(context);

    await context.foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });
    await context.ports.agentRunner.finishTests({ outcome: "passed" });

    expect(context.ports.repoHost.pullRequests).toEqual([]);
  });

  it("holds a second Order on the repo while the Onboarding is being checked", async () => {
    const context = factory();
    await context.start();
    await onboard(context, { "docs/agents/run-recipe.md": RECIPE });
    await testRun(context);

    const second = await context.start("Add a settings page");

    expect(context.ports.agentRunner.runs).toHaveLength(1);
    expect(context.order(second).conversation.at(-1)?.text).toContain("Waiting for");
  });

  it("with FACTORY_SANDBOX_IMAGE, builds nothing and runs the tests in that image", async () => {
    const context = factory({ sandboxImage: "my-debug-image:1" });
    await context.start();

    await onboard(context, { "docs/agents/run-recipe.md": RECIPE, ".sandcastle/Dockerfile": CANNED_REPO_DOCKERFILE });

    const run = await testRun(context);
    expect(context.ports.sandboxImages.repoBuilds).toEqual([]);
    expect(run.request.image).toBe("my-debug-image:1");
    await context.ports.agentRunner.finishTests({ outcome: "passed" });
    expect(context.ports.repoHost.pullRequests[0]!.body).toContain("- Sandbox image: `my-debug-image:1` (FACTORY_SANDBOX_IMAGE is set, so nothing was built)");
  });
});
