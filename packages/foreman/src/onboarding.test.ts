import { describe, expect, it } from "vitest";
import { createForeman, DEFAULT_SETTINGS, repoPagePath, type ForemanEvent, type ForemanOptions } from "./index.ts";
import { CANNED_RUN_RECIPE, cannedCost, createFakePorts, FAKE_BASE_IMAGE } from "./fakes/index.ts";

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

  it("tells the Onboarding Run what to write: skills config, sandbox image with the skills plugin, agent map and Run Recipe", async () => {
    const { ports, start } = factory();
    await start();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toContain("GitHub");
    expect(prompt).toContain("single-context");
    expect(prompt).toContain(".sandcastle/Dockerfile");
    expect(prompt).toContain("claude plugin install mattpocock-skills@mattpocock");
    expect(prompt).toContain("docs/agents/agent-map.md");
    expect(prompt).toMatch(/docs\/agents\/run-recipe\.md.*## Boot.*## Seed.*## Health check.*## Required secrets/s);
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
    expect(prompt).toContain("Keep the finish-check steps");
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
    const sha = await ports.repo.commit(NEW_REPO, "factory/order-1/devops-1", "Onboard", { "docs/agents/run-recipe.md": CANNED_RUN_RECIPE });

    await ports.agentRunner.finish("run-1", "Configured the skills and drafted a Run Recipe.", {
      branch: "factory/order-1/devops-1",
      commits: [sha],
    });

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
    const [item] = foreman.inbox();
    expect(item).toMatchObject({ kind: "Onboarding", summary: `Drafted a Run Recipe. The repo has only a README.\n\n${note}` });
    expect(ports.repoHost.pullRequests[0]!.body).toContain(note);
    expect(ports.repoHost.pullRequests[0]!.body).not.toContain("<no-tests/>");
  });

  /** The Onboarding Run commits a Run Recipe on its branch, then finishes saying `summary`. */
  async function onboardWithRecipe({ ports }: ReturnType<typeof factory>, recipe: string, summary: string) {
    const branch = "factory/order-1/devops-1";
    const sha = await ports.repo.commit(NEW_REPO, branch, "Onboard", { "docs/agents/run-recipe.md": recipe });
    await ports.agentRunner.finish("run-1", summary, { branch, commits: [sha] });
  }

  const WITH_TESTS = "# Run Recipe\n\n## Boot\n\n```sh\nnpm start\n```\n\n## Test\n\n```sh\nnpm test\n```\n";
  const WITHOUT_TESTS = "# Run Recipe\n\n## Boot\n\n```sh\nnpm start\n```\n\n## Test\n\nNone\n";
  const NOTE = "No tests yet, so there's no Test section; the factory will propose one once there are tests.";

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
