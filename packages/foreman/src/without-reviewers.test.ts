import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createForeman, DEFAULT_SETTINGS, type DiffCheckResult, type ForemanCommand, type ForemanOptions } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const TARGET_REPO = "kobikis/example-app";

const CLEAN: DiffCheckResult = { files: 1, findings: [] };
const SKIPPED: DiffCheckResult = { files: 1, findings: [{ rule: "skipped-test", severity: "fail", path: "src/login.test.ts", line: 12, detail: ".skip(" }] };

/** The Ticket that would get the most review: two Roles, high risk, and areas that call for Lenses. */
const TICKET = {
  key: "T1",
  title: "Sign-in form",
  body: "A form.\n\n## Acceptance criteria\n\n- [ ] It signs the owner in",
  roles: ["backend", "data"],
  risk: "high",
  areas: ["auth", "data"],
  blockedBy: [],
};

/** What the PM ends grilling with, so the Verifier has something to check. */
const SCENARIOS = [
  "An owner who signs in with the right password lands on the page they asked for before signing in.",
  "An owner who mistypes their password is told so, and the name they typed is still there.",
  "Somebody who never signed in sees nothing of an Order, whatever address they open.",
];

/** An Order whose one Ticket's Implementer Run is working. */
async function building(options: ForemanOptions = {}, commands: readonly ForemanCommand[] = []) {
  const ports = createFakePorts({ now: new Date("2026-12-05T10:00:00Z") });
  const foreman = createForeman(ports, options);
  for (const command of commands) await foreman.execute(command);
  const started = await foreman.execute({ type: "StartOrder", request: "Add sign-in", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1", `Settled.\n<holdout-scenarios>\n${JSON.stringify(SCENARIOS)}\n</holdout-scenarios>`);
  await ports.agentRunner.finish("run-2", "# Sign-in\n\nSign in with a password.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", `\`\`\`json\n${JSON.stringify([TICKET])}\n\`\`\``);
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  const ticket = () => order().tickets[0]!;
  const prefix = `factory/order-${started.orderId.slice(0, 8)}`;
  const integrationBranch = `${prefix}/integration`;
  /** The Ticket's current Implementer commits to files that call for Lenses, and finishes with this Diff check and proof. */
  async function implement({ diffCheck = CLEAN, proof = "src/auth/login.ts" } = {}) {
    const branch = `${prefix}/ticket-${ticket().id}`;
    const sha = await ports.repo.commit(TARGET_REPO, branch, "Sign in", { "src/auth/login.ts": "form", "db/migrations/0001.sql": "create", "package.json": "{}" }, integrationBranch);
    await ports.agentRunner.finish(ticket().runId!, `Added it.\n\n\`\`\`evidence-map\n1. ${proof} @ ${sha}\n\`\`\``, { branch, commits: [sha], diffCheck });
  }
  const request = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)!.request;
  /** Every Run that judged a Ticket, from the runner's side and from the Order's. */
  const reviews = () => [
    ...ports.agentRunner.runs.filter((run) => run.request.ticketId !== undefined && run.request.readOnly === true),
    ...order().runs.filter((run) => run.reviewer === true || run.lens !== undefined),
  ];
  return { ports, foreman, order, ticket, integrationBranch, implement, request, reviews };
}

describe("a Foreman without Reviewers", () => {
  it("lands a Ticket with no Reviewer and no Lens, whatever its Roles, risk, areas and changed files, and goes on to the Verifier", async () => {
    const { ports, order, ticket, implement, reviews, request, integrationBranch } = await building({ withoutReviewers: true });

    await implement();

    expect(reviews()).toEqual([]);
    expect(ticket()).toMatchObject({ state: "Done", roles: ["backend", "data"], risk: "high" });
    expect(ticket().lenses).toBeUndefined();
    expect(ports.repo.fileAt(TARGET_REPO, integrationBranch, "src/auth/login.ts")).toBe("form");
    expect(order().phase).toBe("Verifying");
    expect(request(order().runs.at(-1)!.id).role).toBe("verifier");
  });

  it("still gives the Implementer its finish check, and its Diff check still sends the work back", async () => {
    const { ports, ticket, implement, reviews, request, integrationBranch } = await building({ withoutReviewers: true });
    const first = ticket().runId!;
    expect(request(first).finishCheck).toMatchObject({ command: expect.any(String) });

    await implement({ diffCheck: SKIPPED });

    expect(ticket()).toMatchObject({ state: "Running" });
    const second = ticket().runId!;
    expect(second).not.toBe(first);
    expect(request(second).prompt).toContain("`src/login.test.ts` line 12");
    expect(request(second).finishCheck).toEqual(request(first).finishCheck);
    expect(ports.repo.fileAt(TARGET_REPO, integrationBranch, "src/auth/login.ts")).toBeUndefined();

    await implement();
    expect(ticket().state).toBe("Done");
    expect(reviews()).toEqual([]);
  });

  it("still counts an attempt that ends with its finish check failing as failed", async () => {
    const { ports, ticket, reviews } = await building({ withoutReviewers: true });

    await ports.agentRunner.progress(ticket().runId!, { kind: "finishCheck", check: { outcome: "failed", command: "npm test", output: "1 failed" } });
    await ports.agentRunner.fail(ticket().runId!, "Tests still failing after 2 continuations.");

    expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
    expect(reviews()).toEqual([]);
  });

  it("still sends work back whose evidence map proves nothing", async () => {
    const { ticket, implement, reviews, request } = await building({ withoutReviewers: true });

    await implement({ proof: "src/never.ts" });

    expect(ticket().state).toBe("Running");
    expect(request(ticket().runId!).prompt).toContain("src/never.ts (criterion 1) isn't a file this Ticket's branch changed.");

    await implement();
    expect(ticket().state).toBe("Done");
    expect(reviews()).toEqual([]);
  });

  it("is only ever made so: a Settings change, or a Setting it starts with, switches nothing off", async () => {
    const smuggled = { withoutReviewers: true } as object;
    const world = await building({ settings: smuggled }, [{ type: "UpdateSettings", settings: smuggled, from: "ui" } as ForemanCommand]);

    await world.implement();

    expect(world.ticket().state).toBe("InReview");
    expect(new Set(world.reviews().map((run) => ("request" in run ? run.request.role : run.role)))).toEqual(new Set(["backend", "data", "security", "privacy", "doubt"]));
    expect(world.foreman.settings()).toEqual(DEFAULT_SETTINGS);
  });

  it("is made by the Benchmark alone: nothing of the live factory names the option", async () => {
    const root = new URL("../../../", import.meta.url);
    const naming: string[] = [];
    for (const folder of ["apps", "packages", "scripts"]) {
      for (const path of await readdir(new URL(`${folder}/`, root), { recursive: true })) {
        if (!/\.(ts|tsx|mjs|js|sh)$/.test(path) || /\.test\.tsx?$/.test(path) || /(^|\/)(node_modules|\.next[^/]*|dist)\//.test(path)) continue;
        if (/withoutReviewers|WITHOUT_REVIEWERS/.test(await readFile(new URL(`${folder}/${path}`, root), "utf8"))) naming.push(`${folder}/${path}`);
      }
    }
    expect(naming.filter((path) => !path.startsWith("packages/benchmark/")).sort()).toEqual(["packages/foreman/src/foreman.ts", "packages/foreman/src/reviews.ts"]);
  });
});
