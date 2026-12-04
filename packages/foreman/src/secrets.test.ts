import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent, type SecretTier } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const REPO = "kobikis/example-app";
const SPEC = "# Payments page\n\nTake card payments.";

const RECIPE = [
  "# Run Recipe",
  "",
  "## Boot",
  "",
  "- `npm run dev` on port 3000",
  "",
  "## Required secrets",
  "",
  "- `DATABASE_URL`: Postgres. Dev value: the docker compose database.",
  "- `STRIPE_API_KEY`: Stripe. Dev value: a test-mode key.",
  "",
  "## Health check",
  "",
  "- `curl -f http://localhost:3000/health`",
].join("\n");

/** Distinctive values, so a leak anywhere is easy to spot. */
const VALUES: Record<SecretTier, Record<string, string>> = {
  dev: { DATABASE_URL: "postgres://dev-only@localhost/app", STRIPE_API_KEY: "sk_test_dev_51xyz" },
  production: { DATABASE_URL: "postgres://PROD-SECRET@db.internal/app", STRIPE_API_KEY: "sk_live_PROD_SECRET_99" },
};

/** A Foreman whose Target Repo declares two secrets, with both tiers in the secret store. */
function factory(options: { tickets?: unknown[]; dev?: Record<string, string> } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  ports.repoHost.writeFile(REPO, "docs/agents/run-recipe.md", RECIPE);
  const stored = { dev: options.dev ?? VALUES.dev, production: VALUES.production };
  for (const tier of ["dev", "production"] as const) {
    for (const [name, value] of Object.entries(stored[tier])) ports.secretStore.set({ targetRepo: REPO, name, tier }, value);
  }
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const tickets = options.tickets ?? [
    { key: "T1", title: "Checkout form", body: "A card form.", roles: ["frontend"], blockedBy: [] },
  ];

  /** Grills, approves the spec and cuts the Tickets, so the first Ticket Run is working. */
  async function building() {
    const started = await foreman.execute({ type: "StartOrder", request: "Take card payments", targetRepo: REPO });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", SPEC);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
    return started.orderId;
  }
  const order = (id: string) => foreman.orders().find((candidate) => candidate.id === id)!;
  const request = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)!.request;
  return { ports, foreman, events, building, order, request };
}

describe("secrets per Run", () => {
  it("gives an Implementer Run the dev values of its Target Repo's Run Recipe secrets, and no production value", async () => {
    const { ports, building, request } = factory();

    await building();

    expect(request("run-4")).toMatchObject({ role: "frontend", ticketId: "2", secrets: VALUES.dev });
    expect(ports.secretStore.reads.filter((ref) => ref.tier === "production")).toEqual([]);
  });

  it("gives PM Runs no secrets: they don't boot the app", async () => {
    const { building, request } = factory();

    await building();

    for (const runId of ["run-1", "run-2", "run-3"]) expect(request(runId).secrets).toBeUndefined();
  });

  it("starts the Run without a dev value the secret store lacks, and tells the owner which one", async () => {
    const { building, request, order } = factory({ dev: { DATABASE_URL: VALUES.dev.DATABASE_URL! } });

    const orderId = await building();

    expect(request("run-4").secrets).toEqual({ DATABASE_URL: VALUES.dev.DATABASE_URL });
    expect(order(orderId).conversation.map((message) => message.text)).toContainEqual(
      expect.stringMatching(/secret store has no dev value for STRIPE_API_KEY.*starts without it/i),
    );
  });

  it("gives Runs no secrets when the Run Recipe requires none", async () => {
    const { ports, building, request } = factory();
    ports.repoHost.writeFile(REPO, "docs/agents/run-recipe.md", "# Run Recipe\n\n## Required secrets\n\nNone.\n");

    await building();

    expect(request("run-4").secrets).toBeUndefined();
  });
});
