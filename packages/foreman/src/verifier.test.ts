import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const MINUTE = 60_000;
const SECOND = 1000;

const SCENARIOS = [
  "A visitor who switches to dark mode on the settings page still sees dark mode after reloading the browser tab.",
  "A visitor whose operating system prefers dark colours sees the dark theme on their very first visit.",
  "Switching themes never moves the page content around or loses text typed into an open form.",
];

const TWO_TICKETS = [
  { key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: ["T1"] },
];

/** An Order whose two Tickets are built, so its first Verifier Run has just started. */
async function verifyingOrder({ recipe }: { recipe?: string } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  if (recipe !== undefined) ports.repoHost.writeFile("kobikis/example-app", "docs/agents/run-recipe.md", recipe);
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  await ports.agentRunner.finish(
    "run-1",
    ["That's everything.", "<holdout-scenarios>", JSON.stringify(SCENARIOS), "</holdout-scenarios>"].join("\n"),
  );
  await ports.agentRunner.finish("run-2", "# Dark mode toggle\n\nA toggle in the header.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(TWO_TICKETS) + "\n```");
  await ports.agentRunner.finishReviewed(order().tickets[0]!.runId!, "Added the tokens.");
  await ports.agentRunner.finishReviewed(order().tickets[1]!.runId!, "Added the toggle.");
  const verifierRun = () => order().holdout!.rounds.at(-1)!.runId!;
  const verifierRuns = () => ports.agentRunner.runs.filter((run) => run.request.role === "verifier");
  return { ports, foreman, events, orderId, order, verifierRun, verifierRuns };
}

/** What a Verifier Run ends with: its verdict on each scenario, as a JSON block. */
function verdict(entries: unknown[]): string {
  return ["I checked every scenario.", "", "```json", JSON.stringify(entries, null, 2), "```"].join("\n");
}

const PASSED = (scenario: string) => ({ scenario, passed: true, evidence: `Tried ${scenario} in a browser; it behaved.` });
const ALL_PASS = verdict([PASSED("H1"), PASSED("H2"), PASSED("H3")]);

describe("a Verifier Run that fails", () => {
  it("is retried after a backoff, on a new Verifier Run for the same round", async () => {
    const { ports, order, verifierRun, verifierRuns } = await verifyingOrder();
    const first = verifierRun();

    await ports.agentRunner.fail(first, "Docker went away.");

    expect(order().phase).toBe("Verifying");
    expect(order().runs.find((run) => run.id === first)).toMatchObject({ status: "Failed", failure: "Docker went away." });
    expect(order().conversation.at(-1)!.text).toBe(
      "The VERIFIER Run failed: Docker went away. Retrying Verifying round 1 in 1 minute (attempt 2 of 3).",
    );
    expect(order().holdout!.rounds).toEqual([
      { number: 1, runId: first, failures: 1, retryAt: "2026-12-04T10:01:00.000Z" },
    ]);

    await ports.clock.advance(MINUTE - SECOND);
    expect(verifierRuns()).toHaveLength(1);
    await ports.clock.advance(SECOND);

    expect(verifierRuns()).toHaveLength(2);
    const second = verifierRun();
    expect(second).not.toBe(first);
    expect(order().holdout!.rounds).toEqual([{ number: 1, runId: second, failures: 1 }]);
    expect(verifierRuns()[1]!.request.prompt).toBe(verifierRuns()[0]!.request.prompt);

    await ports.agentRunner.finish(second, ALL_PASS);
    expect(order().phase).toBe("MergeGate");
  });

  it("is retried when it stalls, like any other failure", async () => {
    const { ports, order, verifierRun, verifierRuns } = await verifyingOrder();
    const first = verifierRun();

    await ports.clock.advance(20 * MINUTE);

    expect(order().runs.find((run) => run.id === first)).toMatchObject({ status: "Failed" });
    expect(ports.agentRunner.state(first)).toBe("Stopped");
    expect(order().conversation.at(-1)!.text).toMatch(/^The VERIFIER Run failed: No activity for 20 minutes.*Retrying Verifying round 1 in 1 minute/);
    await ports.clock.advance(MINUTE);
    expect(verifierRuns()).toHaveLength(2);
  });

  it("is retried when its verdict can't be read, rather than leaving the Order in Verifying", async () => {
    const { ports, order, verifierRun, verifierRuns } = await verifyingOrder();

    await ports.agentRunner.finish(verifierRun(), "I looked around and it seemed fine.");

    expect(order().phase).toBe("Verifying");
    expect(order().conversation.at(-1)!.text).toBe(
      "Couldn't read the Verifier's verdict: it didn't end with a JSON array of verdicts. Retrying Verifying round 1 in 1 minute (attempt 2 of 3).",
    );
    await ports.clock.advance(MINUTE);
    expect(verifierRuns()).toHaveLength(2);
  });

  it("goes to the owner in the Inbox after its third failed attempt", async () => {
    const { ports, foreman, order, orderId, verifierRun, verifierRuns } = await verifyingOrder();

    await ports.agentRunner.fail(verifierRun(), "Docker went away.");
    await ports.clock.advance(MINUTE);
    await ports.agentRunner.fail(verifierRun(), "Docker went away.");
    await ports.clock.advance(2 * MINUTE);
    await ports.agentRunner.fail(verifierRun(), "The health check never passed.");
    await ports.clock.advance(60 * MINUTE);

    expect(verifierRuns()).toHaveLength(3);
    expect(order().phase).toBe("Verifying");
    expect(order().holdout!.rounds).toEqual([{ number: 1, runId: verifierRun(), failures: 3 }]);
    expect(foreman.inbox()).toEqual([
      {
        id: expect.any(String),
        openedAt: expect.any(String),
        kind: "VerifierFailed",
        orderId,
        title: "Retry or stop Verifying round 1: Add a dark mode toggle",
        round: 1,
        attempts: 3,
        reason: "The VERIFIER Run failed: The health check never passed.",
      },
    ]);
    expect(order().conversation.at(-1)!.text).toBe(
      "The VERIFIER Run failed: The health check never passed. Verifying round 1 failed 3 times, so the Order waits for you in the Inbox.",
    );
  });

  it("starts the round again with fresh attempts when the owner chooses Retry", async () => {
    const { ports, foreman, order, verifierRun, verifierRuns } = await verifyingOrder();
    for (const wait of [MINUTE, 2 * MINUTE, 0]) {
      await ports.agentRunner.fail(verifierRun(), "Docker went away.");
      await ports.clock.advance(wait);
    }
    const [item] = foreman.inbox();

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "slack" });

    expect(result).toEqual({ ok: true, orderId: order().id });
    expect(foreman.inbox()).toEqual([]);
    expect(verifierRuns()).toHaveLength(4);
    expect(order().holdout!.rounds).toEqual([{ number: 1, runId: verifierRun() }]);
    await ports.agentRunner.fail(verifierRun(), "Docker went away.");
    expect(order().conversation.at(-1)!.text).toMatch(/Retrying Verifying round 1 in 1 minute \(attempt 2 of 3\)\.$/);
  });

  it("abandons the Order when the owner chooses Stop", async () => {
    const { ports, foreman, order, verifierRun } = await verifyingOrder();
    for (const wait of [MINUTE, 2 * MINUTE, 0]) {
      await ports.agentRunner.fail(verifierRun(), "Docker went away.");
      await ports.clock.advance(wait);
    }

    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "reject", from: "ui" });

    expect(order().phase).toBe("Abandoned");
    expect(foreman.inbox()).toEqual([]);
  });

  it("isn't retried once the Order is abandoned", async () => {
    const { ports, foreman, order, orderId, verifierRun, verifierRuns } = await verifyingOrder();
    await ports.agentRunner.fail(verifierRun(), "Docker went away.");

    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });
    await ports.clock.advance(MINUTE);

    expect(order().phase).toBe("Abandoned");
    expect(verifierRuns()).toHaveLength(1);
  });
});

describe("the Verifier's evidence", () => {
  const BOOTED = { scenario: "boot", passed: true, evidence: "Booted with npm start; the health check passed after 4s." };

  it("is collected in an evidence folder of the Verifier Run's own", async () => {
    const { verifierRuns } = await verifyingOrder();

    expect(verifierRuns()[0]!.request.collectsEvidence).toBe(true);
  });

  it("is attached to each scenario's result from the scenario's folder, and to the round from the rest, with the boot verdict", async () => {
    const { ports, order, verifierRun } = await verifyingOrder();
    const runId = verifierRun();
    ports.evidenceStore.save(runId, "boot/app.log", "listening on 3000\n");
    ports.evidenceStore.save(runId, "H1/after-reload.png", new Uint8Array([137, 80, 78, 71]));
    ports.evidenceStore.save(runId, "H1/check.mjs", "await page.reload();");
    ports.evidenceStore.save(runId, "H3/response.json", "{}");
    ports.evidenceStore.save(runId, "notes.txt", "tried twice");

    await ports.agentRunner.finish(runId, verdict([BOOTED, PASSED("H1"), PASSED("H2"), PASSED("H3")]));

    expect(order().phase).toBe("MergeGate");
    const [round] = order().holdout!.rounds;
    expect(round!.boot).toEqual({ passed: true, evidence: "Booted with npm start; the health check passed after 4s." });
    expect(round!.files).toEqual([
      { path: "boot/app.log", contentType: "text/plain", size: 18 },
      { path: "notes.txt", contentType: "text/plain", size: 11 },
    ]);
    expect(round!.results!.map((result) => result.files)).toEqual([
      [
        { path: "H1/after-reload.png", contentType: "image/png", size: 4 },
        { path: "H1/check.mjs", contentType: "text/javascript", size: 20 },
      ],
      undefined,
      [{ path: "H3/response.json", contentType: "application/json", size: 2 }],
    ]);
  });

  it("is shown at the merge Gate: the Inbox item carries the Verifier Run, its boot verdict and every evidence file", async () => {
    const { ports, foreman, verifierRun } = await verifyingOrder();
    const runId = verifierRun();
    ports.evidenceStore.save(runId, "boot/app.log", "listening on 3000\n");
    ports.evidenceStore.save(runId, "H2/home.png", new Uint8Array([137, 80, 78, 71]));

    await ports.agentRunner.finish(runId, verdict([BOOTED, PASSED("H1"), PASSED("H2"), PASSED("H3")]));

    const gate = foreman.inbox().find((item) => item.kind === "MergeGate");
    if (gate?.kind !== "MergeGate") throw new Error("No merge Gate");
    expect(gate.holdout).toMatchObject({
      runId,
      passed: 3,
      scenarioCount: 3,
      boot: { passed: true, evidence: BOOTED.evidence },
      files: [{ path: "boot/app.log", contentType: "text/plain", size: 18 }],
    });
    expect(gate.holdout.results[1]!.files).toEqual([{ path: "H2/home.png", contentType: "image/png", size: 4 }]);
  });

  it("from an app that never passed its health check files one fix Ticket, and no scenario counts as checked", async () => {
    const { ports, order, orderId, verifierRun } = await verifyingOrder();
    const runId = verifierRun();
    ports.evidenceStore.save(runId, "boot/app.log", "Error: Cannot find module 'theme'\n");
    const bootFailed = {
      scenario: "boot",
      passed: false,
      evidence: "npm start crashed: Cannot find module 'theme'. The health check never passed.",
      fix: { title: "The app crashes on start", body: "npm start can't find the theme module.", roles: ["frontend"] },
    };

    // What it says about scenarios it couldn't have checked doesn't count.
    await ports.agentRunner.finish(runId, verdict([bootFailed, PASSED("H1")]));

    const fixes = (await ports.tracker.listTickets({ labels: [`order:${orderId}`, "holdout-fix"] }));
    expect(fixes).toEqual([expect.objectContaining({ title: "The app crashes on start" })]);
    const [round] = order().holdout!.rounds;
    expect(round!.boot).toEqual({ passed: false, evidence: bootFailed.evidence, fixTicketId: fixes[0]!.id });
    expect(round!.results!.map(({ passed, evidence }) => ({ passed, evidence }))).toEqual(
      ["H1", "H2", "H3"].map(() => ({ passed: false, evidence: "Not checked: the app didn't pass its health check." })),
    );
    expect(order().phase).toBe("Building");
    expect(order().conversation.map((message) => message.text)).toContain(
      "Verifying round 1: the app didn't pass its health check, so no Holdout Scenario was checked. Filed 1 fix Ticket and went back to Building.",
    );
  });
});

const RECIPE = [
  "# Run Recipe",
  "",
  "## Boot",
  "",
  "```sh",
  "npm ci && PORT=3000 npm start",
  "```",
  "",
  "Listens on port 3000.",
  "",
  "## Seed",
  "",
  "```sh",
  "npm run seed",
  "```",
  "",
  "## Health check",
  "",
  "`curl -fsS http://127.0.0.1:3000/health` answers 200 within 60 seconds.",
  "",
  "## Required secrets",
  "",
  "- `STRIPE_KEY`: test-mode key.",
  "",
].join("\n");

describe("the Verifier's instructions", () => {
  it("boot the app from the Target Repo's Run Recipe, wait for its health check, then check each scenario with throwaway scripts", async () => {
    const { verifierRuns } = await verifyingOrder({ recipe: RECIPE });

    const { prompt } = verifierRuns()[0]!.request;
    expect(prompt).toContain("## Boot\n\n```sh\nnpm ci && PORT=3000 npm start\n```\n\nListens on port 3000.");
    expect(prompt).toContain("## Seed\n\n```sh\nnpm run seed\n```");
    expect(prompt).toContain("## Health check\n\n`curl -fsS http://127.0.0.1:3000/health` answers 200 within 60 seconds.");
    expect(prompt).not.toContain("STRIPE_KEY");
    expect(prompt).toMatch(/wait.*health check/i);
    expect(prompt).toMatch(/throwaway Playwright or API scripts/);
  });

  it("aren't sent when the Run Recipe doesn't say how to boot the app or check its health: the owner decides in the Inbox", async () => {
    const { foreman, order, verifierRuns } = await verifyingOrder({ recipe: "# Run Recipe\n\n## Seed\n\nNone.\n" });

    expect(verifierRuns()).toHaveLength(0);
    expect(order().phase).toBe("Verifying");
    const reason =
      "The Run Recipe (docs/agents/run-recipe.md) has no Boot or Health check section, so the Verifier can't boot the app.";
    expect(foreman.inbox()).toEqual([expect.objectContaining({ kind: "VerifierFailed", round: 1, attempts: 1, reason })]);
    expect(order().conversation.at(-1)!.text).toBe(`${reason} The Order waits for you in the Inbox.`);
  });
});
