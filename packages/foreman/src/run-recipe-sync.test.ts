import { describe, expect, it, vi } from "vitest";
import { createForeman, syncStep } from "./index.ts";
import { CANNED_RUN_RECIPE, createFakePorts } from "./fakes/index.ts";

// A Run Recipe's `## Sync` (#361): the command that brings a warm image's
// dependencies in line with a branch whose Warm inputs differ from the
// default branch's, which the image was built from.

const REPO = "kobikis/turncall";
const recipe = (sync: string) => [CANNED_RUN_RECIPE, "", "## Warm", "", "```sh", "uv sync --frozen", "```", "", "## Warm inputs", "", "- `uv.lock`", "- `migrations/`", "", sync].join("\n");
const SYNC = "## Sync\n\n```sh\nuv sync --frozen --extra dev\n```\n\nTime limit: 4 minutes\n";

describe("the Run Recipe's Sync section", () => {
  it("gives the command, its time limit and the Warm inputs that call for it", () => {
    expect(syncStep(recipe(SYNC))).toEqual({ command: "uv sync --frozen --extra dev", timeoutSeconds: 240, inputs: ["uv.lock", "migrations"] });
  });

  it("takes 5 minutes by default and 10 at most", () => {
    expect(syncStep(recipe("## Sync\n\n`make sync`\n"))).toMatchObject({ command: "make sync", timeoutSeconds: 300 });
    expect(syncStep(recipe("## Sync\n\n`make sync`\n\nTime limit: 30 minutes\n"))).toMatchObject({ timeoutSeconds: 600 });
  });

  it("is nothing when it says None, or when there is no Warm step or input to compare with", () => {
    expect(syncStep(recipe("## Sync\n\nNone.\n"))).toBeUndefined();
    expect(syncStep(recipe(""))).toBeUndefined();
    expect(syncStep(`${CANNED_RUN_RECIPE}\n\n${SYNC}`)).toBeUndefined();
    expect(syncStep(`${CANNED_RUN_RECIPE}\n\n## Warm\n\n\`make warm\`\n\n${SYNC}`)).toBeUndefined();
  });
});

const TICKET = { key: "T1", title: "Adopt pipecat 1.19", body: "Bump it.", roles: ["backend"], blockedBy: [] };
const SCENARIOS = ["A call connects within two seconds.", "A caller hears the greeting first.", "Hanging up ends the call at once."];

/** An Order on a repo with this Run Recipe, taken from its first Run to its Verifier's. */
async function ranAnOrder(runRecipe: string) {
  const ports = createFakePorts({ now: new Date("2026-12-29T10:00:00Z") });
  ports.repoHost.writeFile(REPO, "docs/agents/run-recipe.md", runRecipe);
  const foreman = createForeman(ports);
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Adopt pipecat 1.19", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  await vi.waitFor(() => expect(ports.agentRunner.runs).toHaveLength(1));
  await ports.agentRunner.finish("run-1", `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish("run-2", "# Pipecat 1.19\n\nBump it.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify([TICKET]) + "\n```");
  await ports.agentRunner.finishReviewed(foreman.orders()[0]!.tickets[0]!.runId!, "Bumped.");
  const syncs = ports.agentRunner.runs.map(({ request }) => [request.readOnly === true ? "reviewer" : request.role, request.sync] as const);
  return { syncs };
}

describe("a Run on an Order's work", () => {
  it("is given the Sync step: the Implementer, its Reviewers and the Verifier, not the PM", async () => {
    const { syncs } = await ranAnOrder(recipe(SYNC));

    const sync = { command: "uv sync --frozen --extra dev", timeoutSeconds: 240, inputs: ["uv.lock", "migrations"] };
    expect(syncs.filter(([role]) => role === "pm").map(([, given]) => given)).toEqual([undefined, undefined, undefined]);
    expect(syncs.filter(([role]) => role !== "pm").length).toBeGreaterThanOrEqual(3);
    for (const [role, given] of syncs) if (role !== "pm") expect(given, role).toEqual(sync);
    expect(syncs.map(([role]) => role)).toEqual(expect.arrayContaining(["backend", "reviewer", "verifier"]));
  });

  it("gets none in a repo whose Run Recipe has no Sync section", async () => {
    const { syncs } = await ranAnOrder(recipe(""));

    expect(syncs.every(([, given]) => given === undefined)).toBe(true);
  });
});
