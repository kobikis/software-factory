import { describe, expect, it } from "vitest";
import { createForeman } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant } from "./fakes/index.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";

const REPO = "kobikis/example-app";
const SPEC = "# Noise suppression\n\nEach agent can turn on noise suppression for its callers.";
const SCENARIOS = [
  "An agent with noise suppression turned on answers a caller in a loud room without being cut off by the background noise.",
  "An agent created without the setting behaves exactly as agents did before the change.",
  "The agents page shows whether each agent has noise suppression turned on.",
];
const TICKETS = [
  { key: "T1", title: "Noise suppression setting", body: "Add `noise_suppression` to agents.", roles: ["backend"], risk: "low", blockedBy: [] },
  { key: "T2", title: "Show the setting", body: "Show it on the agents page.", roles: ["frontend"], risk: "low", blockedBy: ["T1"] },
];
const DOCS = '## Docs\n\n- changelog: docs/changelog.mdx (under "Unreleased")\n- docs: docs/**/*.mdx\n- surface: src/api/**\n';

function verdict(passed: boolean): string {
  const entries = [{ scenario: "boot", passed: true, evidence: "Booted." }, ...SCENARIOS.map((_, index) => ({ scenario: `H${index + 1}`, passed: passed || index > 0, evidence: "Tried it.", ...(!passed && index === 0 && { fix: { title: "Noise cuts the caller off", body: "It still cuts off.", roles: ["backend"] } }) }))];
  return ["Checked.", "", "```json", JSON.stringify(entries), "```"].join("\n");
}

/** An Order whose Run Recipe on the default branch ends with `docs` (null: the recipe as it was), building two Tickets; `build()` lands both. */
async function building(docs: string | null = DOCS) {
  const ports = createFakePorts({ now: new Date("2026-12-12T10:00:00Z") });
  const recipe = (await ports.repoHost.readFile(REPO, ONBOARDING_FILES.runRecipe)) ?? "";
  if (docs !== null) ports.repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, `${recipe}\n\n${docs}`);
  const foreman = createForeman(ports);
  const started = await foreman.execute({ type: "StartOrder", request: "Add noise suppression", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  await ports.agentRunner.finish("run-1", ["Done.", "", "<holdout-scenarios>", JSON.stringify(SCENARIOS), "</holdout-scenarios>"].join("\n"));
  await ports.agentRunner.finish("run-2", SPEC);
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(TICKETS) + "\n```");
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const integrationBranch = `factory/order-${orderId.slice(0, 8)}/integration`;
  const said = () => order().conversation.map((message) => message.text);
  const latest = () => ports.agentRunner.runs.at(-1)!;
  /** Each Ticket's Implementer commits a file on its branch, and its Reviewers pass it. */
  async function build() {
    for (const [index, file] of ["src/api/agents.py", "web/agents.tsx"].entries()) {
      const ticket = order().tickets[index]!;
      const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket.id}`;
      const sha = await ports.repo.commit(REPO, branch, `Ticket ${index + 1}`, { [file]: file }, integrationBranch);
      await ports.agentRunner.finishReviewed(ticket.runId!, `Ticket ${index + 1} done.`, { branch, commits: [sha] });
    }
  }
  /** The changelog Run commits `files` on its own branch and finishes. */
  async function writeEntry(files: Record<string, string> = { "docs/changelog.mdx": "## Unreleased\n\n- Agents can suppress background noise.\n" }) {
    const run = latest();
    const branch = `factory/order-${orderId.slice(0, 8)}/changelog-${run.runId}`;
    const sha = await ports.repo.commit(REPO, branch, "Changelog: noise suppression", files, integrationBranch);
    await ports.agentRunner.finish(run.runId, "Wrote the entry.", { branch, commits: [sha] });
  }
  return { ports, foreman, orderId, order, integrationBranch, said, latest, build, writeEntry };
}

describe("the Order's changelog entry", () => {
  it("is written by one Implementer Run on the Integration Branch once the last Ticket lands, before the Verifier starts", async () => {
    const { ports, order, orderId, integrationBranch, said, latest, build } = await building();

    await build();

    expect(order().phase).toBe("Verifying");
    expect(ports.agentRunner.runs.some((run) => run.request.role === "verifier")).toBe(false);
    const { request } = latest();
    expect(request).toMatchObject({
      role: "changelog",
      orderId,
      baseBranch: integrationBranch,
      editablePaths: ["docs/changelog.mdx"],
      // An Implementer's model.
      model: "claude-sonnet-5-5",
    });
    expect(request.readOnly).toBeUndefined();
    expect(request.finishCheck).toBeUndefined();
    expect(request.prompt).toContain("docs/changelog.mdx");
    expect(request.prompt).toContain('under "Unreleased"');
    expect(request.prompt).toContain("existing style");
    expect(request.prompt).toContain(SPEC);
    expect(request.prompt).toContain("Noise suppression setting");
    expect(request.prompt).toContain("Show the setting");
    expect(request.prompt).toMatch(/[0-9a-f]{7,} Ticket 1/);
    expect(order().runs.at(-1)).toMatchObject({ role: "changelog", status: "Running" });
    expect(said().at(-1)).toBe("A changelog Run writes the Order's entry in docs/changelog.mdx before Verifying.");
  });

  it("lands on the Integration Branch, touching only the changelog, and then Verifying starts", async () => {
    const { ports, order, integrationBranch, said, latest, build, writeEntry } = await building();
    await build();

    await writeEntry();

    expect(ports.repo.fileAt(REPO, integrationBranch, "docs/changelog.mdx")).toContain("suppress background noise");
    expect(said()).toContain("The changelog entry is on the Integration Branch, in docs/changelog.mdx.");
    expect(order().changelog).toMatchObject({ path: "docs/changelog.mdx", state: "written" });
    expect(latest().request.role).toBe("verifier");
    expect(order().holdout!.rounds).toHaveLength(1);
  });

  it("doesn't hold the Order up when its Run fails: Verifying starts, and the conversation says the entry is missing", async () => {
    const { ports, order, said, latest, build } = await building();
    await build();

    await ports.agentRunner.fail(latest().runId, "The changelog Run may change only docs/changelog.mdx, but its commits changed README.md.");

    expect(said()).toContainEqual(expect.stringMatching(/^The Order has no changelog entry in docs\/changelog\.mdx: the changelog Run failed: .*README\.md/));
    expect(order().changelog).toMatchObject({ state: "missing" });
    expect(latest().request.role).toBe("verifier");
  });

  it("is missing, and says so, when its Run finishes without committing", async () => {
    const { ports, said, latest, build } = await building();
    await build();

    await ports.agentRunner.finish(latest().runId, "Nothing to add.");

    expect(said()).toContainEqual(expect.stringMatching(/^The Order has no changelog entry in docs\/changelog\.mdx: its Run finished without a commit/));
    expect(latest().request.role).toBe("verifier");
  });

  it("is written once per Order: Verifying again after fix Tickets doesn't write another", async () => {
    const { ports, order, latest, build, writeEntry } = await building();
    await build();
    await writeEntry();
    await ports.agentRunner.finish(latest().runId, verdict(false));

    await ports.agentRunner.finishReviewed(order().tickets.at(-1)!.runId!, "Fixed the cut-offs.");

    expect(ports.agentRunner.runs.filter((run) => run.request.role === "changelog")).toHaveLength(1);
    expect(latest().request.role).toBe("verifier");
    expect(order().holdout!.rounds).toHaveLength(2);
  });

  it("starts again after a restart that lost its Run, and the Verifier waits for it", async () => {
    const { ports, orderId, build } = await building();
    await build();

    ports.agentRunner.restart();
    const foreman = createForeman({ ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() });
    await foreman.ready();

    const roles = ports.agentRunner.runs.map((run) => run.request.role);
    expect(roles.filter((role) => role === "changelog")).toHaveLength(2);
    expect(roles).not.toContain("verifier");
    const order = foreman.orders().find((candidate) => candidate.id === orderId)!;
    expect(order.changelog).toMatchObject({ state: "writing", runId: ports.agentRunner.runs.at(-1)!.runId });
  });

  it("keeps the Verifier waiting across a restart while its Run is still at work", async () => {
    const { ports, build } = await building();
    await build();

    const foreman = createForeman({ ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() });
    await foreman.ready();

    expect(ports.agentRunner.runs.map((run) => run.request.role).filter((role) => role === "changelog" || role === "verifier")).toEqual(["changelog"]);
  });

  it("isn't written when the Run Recipe names no changelog: the Verifier starts at once", async () => {
    const { ports, order, latest, build } = await building("## Docs\n\n- docs: docs/**/*.mdx\n");

    await build();

    expect(ports.agentRunner.runs.some((run) => run.request.role === "changelog")).toBe(false);
    expect(latest().request.role).toBe("verifier");
    expect(order().changelog).toBeUndefined();
  });
});

describe("the Verifier's docs check", () => {
  it("asks the Verifier whether the docs and the changelog describe what the Order built, when the recipe has a Docs section", async () => {
    const { latest, build, writeEntry } = await building();
    await build();
    await writeEntry();

    const prompt = latest().request.prompt;
    expect(prompt).toContain("docs/**/*.mdx");
    expect(prompt).toContain("docs/changelog.mdx");
    expect(prompt).toMatch(/describe what this Order built/);
  });

  it("isn't asked for without a Docs section", async () => {
    const { latest, build } = await building(null);
    await build();

    expect(latest().request.role).toBe("verifier");
    expect(latest().request.prompt).not.toMatch(/describe what this Order built/);
  });
});
