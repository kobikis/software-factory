import { describe, expect, it } from "vitest";
import { createForeman } from "./index.ts";
import { CANNED_RUN_RECIPE, createFakePorts } from "./fakes/index.ts";

const WEB = "kobikis/turncall-builder-web";
const API = "kobikis/turncall-builder-api";
const RUN_RECIPE = "docs/agents/run-recipe.md";

const SCENARIOS = [
  "Clicking Export on a call downloads a CSV of its turns.",
  "The exported CSV has one row per turn, in the order they were spoken.",
  "Exporting a call with no turns downloads a CSV with only its header row.",
];
const ONE_TICKET = [{ key: "T1", title: "Export button", body: "A button that calls /api/export.", roles: ["frontend"], blockedBy: [] }];

/** Web's Run Recipe: the canned one, plus `companions` as its Companions section. */
function webRecipe(companions: string): string {
  return `${CANNED_RUN_RECIPE}\n## Companions\n\nThe dev server proxies /api to the api.\n\n${companions}\n`;
}

const API_RECIPE = [
  "## Boot",
  "",
  "```sh",
  "uv run uvicorn app.main:app --port 8000",
  "```",
  "",
  "## Seed",
  "",
  "None.",
  "",
  "## Health check",
  "",
  "`curl -fsS http://127.0.0.1:8000/health` succeeds within 90 seconds.",
  "",
  "## Required secrets",
  "",
  "- `API_DATABASE_URL`: the dev database",
].join("\n");

/** A single-repo Order on web, built, so its Verifying round 1 has just tried to start the Verifier. */
async function verifyingWeb({ companions, apiRecipe = API_RECIPE }: { companions: string; apiRecipe?: string }) {
  const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z") });
  ports.repoHost.writeFile(WEB, RUN_RECIPE, webRecipe(companions));
  ports.repoHost.writeFile(API, RUN_RECIPE, apiRecipe);
  ports.secretStore.set({ targetRepo: API, name: "API_DATABASE_URL", tier: "dev" }, "postgres://dev-api-db");
  const foreman = createForeman(ports);
  const started = await foreman.execute({ type: "StartOrder", request: "Export a call as CSV", targetRepo: WEB });
  if (!started.ok) throw new Error(started.error);
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  await ports.agentRunner.finish("run-1", ["Done.", "<holdout-scenarios>", JSON.stringify(SCENARIOS), "</holdout-scenarios>"].join("\n"));
  await ports.agentRunner.finish("run-2", "# Export\n\nAn export button.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(ONE_TICKET) + "\n```");
  await ports.agentRunner.finishReviewed(order().tickets[0]!.runId!, "Added the button.");
  const runsOf = (role: string) => ports.agentRunner.runs.filter((run) => run.request.role === role);
  return { ports, foreman, order, orderId: started.orderId, runsOf };
}

describe("a Companion repo named in the Run Recipe", () => {
  it("is started for the Verifier from its default branch, in its Repo image, booted with its own Run Recipe, on the declared port", async () => {
    const { runsOf } = await verifyingWeb({ companions: `- ${API}: port 8000` });

    const [verifier] = runsOf("verifier");
    expect(verifier!.request.companions).toEqual([
      {
        repo: API,
        image: expect.any(String),
        port: 8000,
        boot: {
          boot: "uv run uvicorn app.main:app --port 8000",
          healthCheck: "curl -fsS http://127.0.0.1:8000/health",
          healthCheckSeconds: 90,
        },
        secrets: { API_DATABASE_URL: "postgres://dev-api-db" },
      },
    ]);
    // Its default branch: no ref, until #212 runs a Companion the Order changes from its Integration Branch.
    expect(verifier!.request.companions![0]).not.toHaveProperty("ref");
    // The Companion's secrets are for its app, never the Verifier's own environment.
    expect(Object.values(verifier!.request.secrets ?? {})).not.toContain("postgres://dev-api-db");
    expect(verifier!.request.prompt).toContain(`${API} is already running beside you, on localhost:8000`);
  });

  it("is never started for an Implementer's Run, whose finish check stays one repo", async () => {
    const { runsOf } = await verifyingWeb({ companions: `- ${API}: port 8000` });

    for (const run of runsOf("frontend")) expect(run.request).not.toHaveProperty("companions");
  });

  it("fails Verifying, naming the repo, when the Companion repo isn't onboarded", async () => {
    const { ports, foreman, order, orderId, runsOf } = await verifyingWeb({ companions: `- ${API}: port 8000` });
    // Checked before the Verifier starts: a later round finds the api not onboarded any more.
    ports.repoHost.setFiles(API, ["README.md"]);
    await ports.agentRunner.fail(runsOf("verifier")[0]!.runId, "Docker went away.");
    await ports.clock.advance(60_000);

    expect(runsOf("verifier")).toHaveLength(1);
    const reason = `The Companion repo ${API} isn't onboarded, so the Verifier can't start its app. Place an Order on ${API} to onboard it, then retry.`;
    expect(foreman.inbox()).toEqual([expect.objectContaining({ kind: "VerifierFailed", orderId, reason })]);
    expect(order().conversation.at(-1)!.text).toBe(`${reason} The Order waits for you in the Inbox.`);
  });

  it("fails Verifying, naming the repo, when the Companion's Run Recipe can't boot its app", async () => {
    const { foreman, orderId, runsOf } = await verifyingWeb({ companions: `- ${API}: port 8000`, apiRecipe: "## Test\n\n`make test`\n" });

    expect(runsOf("verifier")).toHaveLength(0);
    expect(foreman.inbox()).toEqual([
      expect.objectContaining({
        kind: "VerifierFailed",
        orderId,
        reason: `The Companion repo ${API}'s Run Recipe (${RUN_RECIPE}) has no Boot or Health check command, so the Verifier can't start its app.`,
      }),
    ]);
  });

  it("is left out, with the reason told in the conversation, when its line can't be read", async () => {
    const { order, runsOf } = await verifyingWeb({ companions: `- ${API}\n- kobikis/turncall-auth: port 9000` });

    expect(runsOf("verifier")[0]!.request.companions!.map((companion) => companion.repo)).toEqual(["kobikis/turncall-auth"]);
    expect(order().conversation.map((message) => message.text)).toContain(
      `The Run Recipe's Companions section has lines that couldn't be read, which are left out: line 3: ${API} names no port.`,
    );
  });

  it("changes nothing for a repo whose Run Recipe names none", async () => {
    const { runsOf } = await verifyingWeb({ companions: "None." });

    expect(runsOf("verifier")[0]!.request).not.toHaveProperty("companions");
    expect(runsOf("verifier")[0]!.request.prompt).not.toContain("running beside you");
  });
});
