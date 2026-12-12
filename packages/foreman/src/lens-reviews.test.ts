import { describe, expect, it } from "vitest";
import { createForeman, SANDBOX_RETRY_BACKOFF_MS } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";

const TARGET_REPO = "kobikis/example-app";
const PASS = "Looks right to me.\n\n<verdict>pass</verdict>";
const CHANGES = (finding: string) => `1. ${finding}\n\n<verdict>changes</verdict>`;

/** An Order building one Ticket, rated as given, whose Implementer Run is working. */
async function building(rating: Record<string, unknown>, options: { maxReviewRounds?: number } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-05T10:00:00Z") });
  const foreman = createForeman(ports, options);
  const started = await foreman.execute({ type: "StartOrder", request: "Add sign-in", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Sign-in\n\nSign in with a password.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const tickets = [{ key: "T1", title: "Sign-in form", body: "1. A form that signs the owner in.", roles: ["backend"], blockedBy: [], ...rating }];
  await ports.agentRunner.finish("run-3", ["```json", JSON.stringify(tickets), "```"].join("\n"));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = () => order().tickets[0]!;
  const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket().id}`;
  const integrationBranch = `factory/order-${orderId.slice(0, 8)}/integration`;
  /** The Ticket's current Implementer commits `files` and finishes. */
  async function implement(summary: string, files: Record<string, string>) {
    const sha = await ports.repo.commit(TARGET_REPO, branch, summary, files, integrationBranch);
    await ports.agentRunner.finish(ticket().runId!, summary, { branch, commits: [sha] });
  }
  /** The Reviewer Runs working now, by Role or Lens. */
  const reviewers = () =>
    Object.fromEntries(
      ports.agentRunner.runs
        .filter((run) => run.request.readOnly === true && ports.agentRunner.state(run.runId) === "Running")
        .map((run) => [run.request.role, run]),
    );
  const comments = async () => (await ports.tracker.listComments(ticket().id)).map((comment) => comment.body);
  return { foreman, ports, order, ticket, branch, implement, reviewers, comments };
}

describe("Lenses", () => {
  it("a high-risk Ticket gets all three, read-only, beside its Role Reviewers, each with its own focus", async () => {
    const { order, ticket, branch, implement, reviewers } = await building({ risk: "high", areas: ["data"] });

    await implement("Added the form.", { "src/form.ts": "form" });

    const started = reviewers();
    expect(Object.keys(started).sort()).toEqual(["backend", "doubt", "privacy", "security"]);
    for (const lens of ["security", "privacy", "doubt"]) {
      const { request, runId } = started[lens]!;
      expect(request).toMatchObject({ role: lens, readOnly: true, ticketId: ticket().id, baseBranch: branch });
      expect(request.prompt).toMatch(/^\/mattpocock-skills:code-review /);
      expect(request.prompt).toContain(`You are the ${lens} Lens of Ticket #${ticket().id}`);
      expect(order().runs.find((run) => run.id === runId)).toMatchObject({ role: lens, lens, reviewer: true, status: "Running" });
    }
    expect(started.security!.request.prompt).toContain("what an attacker could now do");
    expect(started.privacy!.request.prompt).toContain("retention and deletion");
    expect(started.doubt!.request.prompt).toContain("try to prove it false");
    expect(started.doubt!.request.prompt).toContain("Added the form.");
    expect(ticket().lenses).toEqual([
      { lens: "security", reason: "high risk" },
      { lens: "privacy", reason: "areas: data" },
      { lens: "doubt", reason: "high risk" },
    ]);
  });

  it("a low-risk UI Ticket gets none: only its Role Reviewers judge it, and it lands when they pass", async () => {
    const { ports, ticket, implement, reviewers } = await building({ risk: "low", areas: ["ui"] });

    await implement("Styled the form.", { "src/form.tsx": "<form/>" });

    expect(Object.keys(reviewers())).toEqual(["backend"]);
    await ports.agentRunner.finish(reviewers().backend!.runId, PASS);
    expect(ticket()).toMatchObject({ state: "Done", lenses: [] });
  });

  it("a Lens that requests changes sends the work back to a new Implementer pass, with its findings, and every Lens reviews again", async () => {
    const { ports, ticket, implement, reviewers, comments } = await building({ risk: "medium" });
    await implement("Added the form.", { "src/form.ts": "form" });
    const first = ticket().runId!;
    await ports.agentRunner.finish(reviewers().backend!.runId, PASS);

    await ports.agentRunner.finish(reviewers().security!.runId, CHANGES("The password is logged in plain text."));

    expect(ticket()).toMatchObject({ state: "Running" });
    expect(ticket().runId).not.toBe(first);
    const { request } = ports.agentRunner.runs.find((run) => run.runId === ticket().runId)!;
    expect(request.prompt).toContain("## The security Lens's findings");
    expect(request.prompt).toContain("The password is logged in plain text.");
    expect(await comments()).toContainEqual(expect.stringMatching(/^The security Lens requested changes:/));

    await implement("Stopped logging it.", { "src/form.ts": "form v2" });
    expect(Object.keys(reviewers()).sort()).toEqual(["backend", "security"]);
    await ports.agentRunner.passReviews(ticket().id);
    expect(ticket().state).toBe("Done");
    expect(await comments()).toContainEqual(expect.stringMatching(/^The security Lens passed this Ticket/));
  });

  it("share the round limit with the Role Reviewers", async () => {
    const { ports, order, ticket, implement, reviewers } = await building({ risk: "medium" }, { maxReviewRounds: 2 });
    await implement("Added the form.", { "src/form.ts": "form" });
    await ports.agentRunner.finish(reviewers().backend!.runId, PASS);
    await ports.agentRunner.finish(reviewers().security!.runId, CHANGES("The password is logged."));

    await implement("Stopped logging it.", { "src/form.ts": "form v2" });
    await ports.agentRunner.finish(reviewers().security!.runId, PASS);
    await ports.agentRunner.finish(reviewers().backend!.runId, CHANGES("The error isn't shown."));

    expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
    expect(order().runs.filter((run) => run.status === "Failed").at(-1)?.failure).toBe("Its Reviewers still request changes after 2 review rounds.");
  });

  it("are added from the changed files when the PM didn't predict them, saying why on the Ticket", async () => {
    const { ticket, implement, reviewers, comments } = await building({ risk: "low", areas: ["ui"] });

    await implement("Added a form library.", { "src/form.tsx": "<form/>", "package.json": "{}" });

    expect(Object.keys(reviewers()).sort()).toEqual(["backend", "security"]);
    expect(ticket().lenses).toEqual([{ lens: "security", reason: "package.json changed (deps)", fromChanges: true }]);
    expect(await comments()).toContain("security Lens added: package.json changed (deps)");
  });

  it("keep a Lens added in an earlier round, and add one a later pass's files call for", async () => {
    const { ports, ticket, implement, reviewers, comments } = await building({ risk: "low" });
    await implement("Added a form library.", { "package.json": "{}" });
    await ports.agentRunner.finish(reviewers().security!.runId, CHANGES("Pin the version."));
    await ports.agentRunner.finish(reviewers().backend!.runId, PASS);

    await implement("Pinned it, and saved the email.", { "package.json": "{\"x\":\"1.0.0\"}", "db/migrations/0002.sql": "alter" });

    expect(Object.keys(reviewers()).sort()).toEqual(["backend", "privacy", "security"]);
    expect(ticket().lenses).toEqual([
      { lens: "security", reason: "package.json changed (deps)", fromChanges: true },
      { lens: "privacy", reason: "db/migrations/0002.sql changed (data)", fromChanges: true },
    ]);
    expect((await comments()).filter((body) => body.startsWith("security Lens added"))).toHaveLength(1);
  });

  it("come from the risk and areas alone when the changed files can't be read, saying so on the Ticket", async () => {
    const { ports, implement, reviewers, comments } = await building({ risk: "low", areas: ["data"] });
    ports.repo.changedFiles = async () => {
      throw new Error("fatal: bad object");
    };

    await implement("Added a form library.", { "package.json": "{}" });

    expect(Object.keys(reviewers()).sort()).toEqual(["backend", "privacy"]);
    expect(await comments()).toContainEqual(expect.stringContaining("Couldn't read what this work changed"));
  });

  it("a Lens whose sandbox fails to start starts again as the same Lens, and the work lands once it passes", async () => {
    const { ports, order, ticket, implement, reviewers } = await building({ risk: "medium" });
    await implement("Added the form.", { "src/form.ts": "form" });
    const failed = reviewers().security!.runId;

    await ports.agentRunner.failSandbox(failed, "docker: no space left on device");
    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);

    const again = reviewers().security!;
    expect(again.runId).not.toBe(failed);
    expect(order().runs.find((run) => run.id === again.runId)).toMatchObject({ lens: "security", reviewer: true });
    await ports.agentRunner.passReviews(ticket().id);
    expect(ticket().state).toBe("Done");
  });

  it("each read the Brain lessons aimed at their Lens and the Ticket's areas, and no other Lens's", async () => {
    const { ports, implement, reviewers } = await building({ risk: "high", areas: ["auth"] });
    const lesson = (title: string, text: string, audience: string, areas: string) =>
      `---\naudience: ${audience}\nareas: ${areas}\nrecurrences: 0\n---\n# ${title}\n\n- Learned: 2026-11-20T10:00:00.000Z via Slack\n\n${text}\n`;
    await ports.brainStore.commit({
      message: "Earlier lessons",
      pages: [
        { path: "lessons/2026-11-20-security.md", content: lesson("Check token expiry", "SECURITY-AUTH-LESSON", "security", "auth") },
        { path: "lessons/2026-11-20-security-ui.md", content: lesson("Escape output", "SECURITY-UI-LESSON", "security", "ui") },
        { path: "lessons/2026-11-20-doubt.md", content: lesson("Run the test yourself", "DOUBT-LESSON", "doubt", "all") },
      ],
    });

    await implement("Added the form.", { "src/form.ts": "form" });

    const { security, doubt, backend } = reviewers();
    expect(security!.request.prompt).toContain("SECURITY-AUTH-LESSON");
    expect(security!.request.prompt).not.toContain("SECURITY-UI-LESSON");
    expect(security!.request.prompt).not.toContain("DOUBT-LESSON");
    expect(doubt!.request.prompt).toContain("DOUBT-LESSON");
    expect(backend!.request.prompt).not.toContain("SECURITY-AUTH-LESSON");
  });

  it("route by the Run Recipe's area paths on the default branch", async () => {
    const { ports, implement, reviewers, comments } = await building({ risk: "low" });
    const recipe = (await ports.repoHost.readFile(TARGET_REPO, ONBOARDING_FILES.runRecipe)) ?? "";
    ports.repoHost.writeFile(
      TARGET_REPO,
      ONBOARDING_FILES.runRecipe,
      `${recipe}\n\n## Diff check\n\n- area deps: vendor/manifest.txt\n- area billing: billing/**\n`,
    );

    await implement("Added a form library.", { "package.json": "{}", "vendor/manifest.txt": "form-lib" });

    expect(Object.keys(reviewers()).sort()).toEqual(["backend", "security"]);
    expect(await comments()).toContain("security Lens added: vendor/manifest.txt changed (deps)");
    expect(await comments()).toContainEqual(expect.stringContaining("names an unknown area, billing"));
  });

  it("a Ticket that changes the Run Recipe's surface gets the docs Lens, read-only, judging the repo's docs, with its reason on the Ticket", async () => {
    const { ports, ticket, implement, reviewers, comments } = await building({ risk: "low" });
    const recipe = (await ports.repoHost.readFile(TARGET_REPO, ONBOARDING_FILES.runRecipe)) ?? "";
    ports.repoHost.writeFile(
      TARGET_REPO,
      ONBOARDING_FILES.runRecipe,
      `${recipe}\n\n## Docs\n\n- changelog: docs/changelog.mdx\n- docs: docs/**/*.mdx, README.md\n- surface: src/turncall/api/**\n- apidocs: docs/api/**\n`,
    );

    await implement("Added noise suppression.", { "src/turncall/api/v1/schemas/agents.py": "noise_suppression: bool" });

    // An API file is the api area's too, so the security Lens comes with it.
    expect(Object.keys(reviewers()).sort()).toEqual(["backend", "docs", "security"]);
    const docs = reviewers().docs!;
    expect(docs.request).toMatchObject({ role: "docs", readOnly: true });
    expect(docs.request.prompt).toContain("You are the docs Lens of Ticket");
    expect(docs.request.prompt).toContain("user-visible change");
    expect(docs.request.prompt).toContain("Don't ask for a changelog entry");
    expect(ticket().lenses).toContainEqual({ lens: "docs", reason: "src/turncall/api/v1/schemas/agents.py changed (surface)", fromChanges: true });
    expect(await comments()).toContainEqual(expect.stringContaining("docs Lens added: src/turncall/api/v1/schemas/agents.py changed (surface)"));
    expect(await comments()).toContainEqual(expect.stringContaining("line 4: apidocs isn't a Docs setting"));
  });

  it("a repo without a Docs section never gets the docs Lens, whatever the Ticket changes", async () => {
    const { implement, reviewers } = await building({ risk: "low", areas: ["ui"] });

    await implement("Styled the form.", { "src/form.tsx": "<form/>", "src/api/users.ts": "users" });

    expect(Object.keys(reviewers())).not.toContain("docs");
  });
});
