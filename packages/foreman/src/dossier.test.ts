import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";
const ANSWER = "1 yes, but *only* for admins\n2 no — ship it to everyone";

/** An Order whose grilling is over and whose spec waits at the spec Gate. */
async function orderAtSpecGate() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({
    type: "StartOrder",
    request: "Add a dark mode toggle",
    targetRepo: "kobikis/example-app",
  });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;

  await ports.agentRunner.ask(
    "run-1",
    [
      { question: "Who is this for?", recommendedAnswer: "Everyone." },
      { question: "Behind a feature flag?" },
    ],
    "Before I write the spec, a few questions.",
  );
  await foreman.execute({ type: "Answer", orderId, text: ANSWER, from: "slack" });
  await ports.agentRunner.finish("run-1", "That's everything I need.");
  await ports.agentRunner.finish("run-2", SPEC);
  const approve = (from: "ui" | "slack" = "ui") =>
    foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from });
  return { foreman, ports, events, orderId, order, approve };
}

describe("approving the spec Gate writes the Order's Dossier", () => {
  it("into the Brain as one commit, and the Order says where it is", async () => {
    const { ports, order, approve, orderId } = await orderAtSpecGate();
    const before = ports.brainStore.commits.length;

    await approve();

    const dossier = order().dossier;
    expect(dossier).toBe(`dossiers/2026-12-04-add-a-dark-mode-toggle-${orderId.slice(0, 8)}.md`);
    expect(ports.brainStore.commits.slice(before)).toEqual([
      {
        message: 'Start the Dossier for "Add a dark mode toggle": grilling transcript and spec',
        pages: [
          expect.objectContaining({ path: dossier }),
          expect.objectContaining({ path: "repos/kobikis/example-app.md" }),
        ],
      },
    ]);
    expect(order().phase).toBe("Ticketing");
  });

  it("with a link to the approved spec on the tracker", async () => {
    const { ports, order, approve } = await orderAtSpecGate();
    const spec = await ports.tracker.getTicket(order().spec!.ticketId);

    await approve("slack");

    const page = (await ports.brainStore.read(order().dossier!))!;
    expect(page).toMatch(/^# Dossier: Add a dark mode toggle\n/);
    expect(page).toContain(`[Dark mode toggle](${spec!.url}) (Ticket #${spec!.id})`);
    expect(page).toContain("approved 2026-12-04T10:00:00.000Z via Slack");
    expect(page).toContain("kobikis/example-app");
  });

  it("with the grilling transcript verbatim: every message, question and recommended answer", async () => {
    const { ports, order, approve } = await orderAtSpecGate();

    await approve();

    const page = (await ports.brainStore.read(order().dossier!))!;
    const transcript = page.slice(page.indexOf("## Grilling transcript"));
    expect(transcript).toBe(
      [
        "## Grilling transcript",
        "",
        "### 1. Factory, 2026-12-04T10:00:00.000Z",
        "",
        "Checking in the background that kobikis/example-app is ready to build on. Building waits for it.",
        "",
        "### 2. Factory, 2026-12-04T10:00:00.000Z",
        "",
        "kobikis/example-app is ready to build on: its tests (`npm ci && npm test`) pass and its app boots healthy.",
        "",
        "### 3. PM, 2026-12-04T10:00:00.000Z",
        "",
        "Before I write the spec, a few questions.",
        "",
        "Grilling round 1:",
        "",
        "1. Who is this for?",
        "   Recommended: Everyone.",
        "2. Behind a feature flag?",
        "",
        "### 4. Owner via Slack, 2026-12-04T10:00:00.000Z",
        "",
        ANSWER,
        "",
        "### 5. PM, 2026-12-04T10:00:00.000Z",
        "",
        "That's everything I need.",
        "",
      ].join("\n"),
    );
  });

  it("keeping the rejected rounds and the rejection when the spec was rewritten", async () => {
    const { foreman, ports, order } = await orderAtSpecGate();
    await foreman.execute({
      type: "ResolveInboxItem",
      itemId: foreman.inbox()[0]!.id,
      decision: "reject",
      comment: "It must follow the OS setting too.",
      from: "ui",
    });
    expect(order().dossier).toBeUndefined();
    await ports.agentRunner.ask("run-3", [{ question: "Follow the OS by default?", recommendedAnswer: "Yes." }]);
    await foreman.execute({ type: "Answer", orderId: order().id, text: "yes", from: "ui" });
    await ports.agentRunner.finish("run-3");
    await ports.agentRunner.finish("run-4", "# Dark mode toggle v2\n\nFollows the OS.");

    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    const page = (await ports.brainStore.read(order().dossier!))!;
    expect(page).toContain("[Dark mode toggle v2](memory://issues/2) (Ticket #2)");
    expect(page).toContain(ANSWER);
    expect(page).toContain("### 6. Owner via UI, 2026-12-04T10:00:00.000Z\n\nIt must follow the OS setting too.\n");
    expect(page).toContain("1. Follow the OS by default?\n   Recommended: Yes.");
    expect(page).toContain("### 8. Owner via UI, 2026-12-04T10:00:00.000Z\n\nyes\n");
  });

  it("and lists it on the Target Repo's page, which links to the repo's own glossary and ADRs", async () => {
    const { ports, order, approve } = await orderAtSpecGate();

    await approve();

    const repoPage = (await ports.brainStore.read("repos/kobikis/example-app.md"))!;
    expect(repoPage).toMatch(/^# kobikis\/example-app\n/);
    expect(repoPage).toContain("(https://github.com/kobikis/example-app/blob/HEAD/GLOSSARY.md)");
    expect(repoPage).toContain("(https://github.com/kobikis/example-app/tree/HEAD/docs/adr)");
    expect(repoPage).toContain(`- [2026-12-04 Add a dark mode toggle](../../${order().dossier})`);
  });

  it("adds a later Order's Dossier to the same repo page, keeping the earlier ones", async () => {
    const first = await orderAtSpecGate();
    await first.approve();
    // A second Order on the same Foreman and Brain.
    const started = await first.foreman.execute({
      type: "StartOrder",
      request: "Remember the chosen theme",
      targetRepo: "kobikis/example-app",
    });
    if (!started.ok) throw new Error(started.error);
    // run-3 is the first Order's to-tickets Run, still working.
    await first.ports.agentRunner.finish("run-4");
    await first.ports.agentRunner.finish("run-5", "# Remember the theme");
    await first.foreman.execute({
      type: "ResolveInboxItem",
      itemId: first.foreman.inbox()[0]!.id,
      decision: "approve",
      from: "ui",
    });

    const repoPage = (await first.ports.brainStore.read("repos/kobikis/example-app.md"))!;
    const dossiers = repoPage.split("\n").filter((line) => line.startsWith("- ["));
    expect(dossiers).toEqual([
      `- [2026-12-04 Add a dark mode toggle](../../${first.order().dossier})`,
      expect.stringMatching(/^- \[2026-12-04 Remember the chosen theme\]\(\.\.\/\.\.\/dossiers\/2026-12-04-remember-the-chosen-theme-/),
    ]);
  });

  it("still moves the Order on, and tells the owner, when the Brain can't be written", async () => {
    const { ports, order, approve, foreman } = await orderAtSpecGate();
    ports.brainStore.commit = async () => {
      throw new Error("disk full");
    };

    const result = await approve();

    expect(result.ok).toBe(true);
    expect(foreman.inbox()).toEqual([]);
    expect(order().phase).toBe("Ticketing");
    expect(order().dossier).toBeUndefined();
    expect(order().conversation.at(-1)).toMatchObject({
      author: "Factory",
      text: expect.stringContaining("disk full"),
    });
  });

  it("writes nothing to the Brain while the spec is only rejected", async () => {
    const { foreman, ports } = await orderAtSpecGate();
    const before = ports.brainStore.commits.length;

    await foreman.execute({
      type: "ResolveInboxItem",
      itemId: foreman.inbox()[0]!.id,
      decision: "reject",
      comment: "Too vague",
      from: "ui",
    });

    expect(ports.brainStore.commits.length).toBe(before);
  });
});
