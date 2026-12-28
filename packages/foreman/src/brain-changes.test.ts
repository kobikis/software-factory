import { describe, expect, it, vi } from "vitest";
import { createForeman, type BrainChangeItem, type ForemanEvent, type InboxItem } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";
import { readLessonPage } from "./lessons.ts";
import { guardForemanWrites } from "./brain-changes.ts";

/**
 * An Order whose spec is approved, so it has a Dossier, and whose Ticketing
 * PM Run (run-3) is still working and can propose Brain changes.
 */
async function orderWithDossier(request = "Add a dark mode toggle") {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartOrder", request, targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  await ports.agentRunner.finish("run-1", "That's everything I need.");
  await ports.agentRunner.finish("run-2", "# Dark mode toggle\n\nA toggle in the header.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  return { foreman, ports, events, orderId, order, runId: "run-3" };
}

function brainChangeItems(inbox: readonly InboxItem[]): BrainChangeItem[] {
  return inbox.filter((item): item is BrainChangeItem => item.kind === "BrainChange");
}

describe("agents propose Brain changes; only the Foreman commits", () => {
  it("a proposed decision waits in the Inbox and writes nothing until the owner approves", async () => {
    const { foreman, ports, events, orderId, runId } = await orderWithDossier();
    const commits = ports.brainStore.commits.length;

    await ports.agentRunner.propose(runId, {
      kind: "decision",
      title: "Use CSS variables for theming",
      text: "Every colour comes from a CSS variable, so a theme is one stylesheet.",
    });

    expect(ports.brainStore.commits.length).toBe(commits);
    const [item] = brainChangeItems(foreman.inbox());
    expect(item).toMatchObject({
      kind: "BrainChange",
      orderId,
      title: "Approve a new decision: Use CSS variables for theming",
      proposal: { kind: "decision", title: "Use CSS variables for theming" },
      proposedBy: { runId, role: "pm" },
    });
    expect(events.at(-1)).toMatchObject({ type: "InboxItemOpened", item: { id: item!.id } });
    expect(foreman.status().inboxCount).toBe(1);
  });

  it("approving a decision commits it as the next numbered decision page, listed on the decisions index", async () => {
    const { foreman, ports, order, runId } = await orderWithDossier();
    await ports.agentRunner.propose(runId, { kind: "decision", title: "Use CSS variables for theming", text: "Every colour is a variable." });
    await ports.agentRunner.propose(runId, { kind: "decision", title: "No inline styles", text: "Styles live in stylesheets." });
    const [first, second] = brainChangeItems(foreman.inbox());

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: second!.id, decision: "approve", from: "slack" })).toEqual({
      ok: true,
      orderId: order().id,
    });
    await foreman.execute({ type: "ResolveInboxItem", itemId: first!.id, decision: "approve", from: "ui" });

    expect(await ports.brainStore.list("decisions")).toEqual([
      "decisions/0001-no-inline-styles.md",
      "decisions/0002-use-css-variables-for-theming.md",
      "decisions/index.md",
    ]);
    const page = (await ports.brainStore.read("decisions/0001-no-inline-styles.md"))!;
    expect(page).toMatch(/^# 0001\. No inline styles\n/);
    expect(page).toContain("- Accepted: 2026-12-04T10:00:00.000Z via Slack");
    expect(page).toContain(`- Order: [Add a dark mode toggle](../${order().dossier})`);
    expect(page).toContain("Styles live in stylesheets.");
    const index = (await ports.brainStore.read("decisions/index.md"))!;
    expect(index).toContain("- [0001. No inline styles](0001-no-inline-styles.md)");
    expect(index).toContain("- [0002. Use CSS variables for theming](0002-use-css-variables-for-theming.md)");
    expect(ports.brainStore.commits.at(-1)!.message).toBe("Record decision 0002: Use CSS variables for theming");
    expect(foreman.inbox()).toEqual([]);
  });

  it("rejecting a proposal writes nothing", async () => {
    const { foreman, ports, runId } = await orderWithDossier();
    await ports.agentRunner.propose(runId, { kind: "lesson", title: "Grill harder", text: "Ask about flags." });
    const commits = ports.brainStore.commits.length;
    const [item] = brainChangeItems(foreman.inbox());

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "reject", from: "ui" });

    expect(result.ok).toBe(true);
    expect(ports.brainStore.commits.length).toBe(commits);
    expect(foreman.inbox()).toEqual([]);
  });

  it("an approved preference change is added to the preferences page", async () => {
    const { foreman, ports, runId } = await orderWithDossier();
    await ports.agentRunner.propose(runId, { kind: "preference", text: "Prefer small Tickets of under a day's work." });
    const [item] = brainChangeItems(foreman.inbox());
    expect(item!.title).toBe("Approve a preference change: Prefer small Tickets of under a day's work.");

    await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "ui" });

    const page = (await ports.brainStore.read("preferences.md"))!;
    expect(page).toMatch(/^# Preferences\n/);
    expect(page.trimEnd().split("\n").at(-1)).toBe("- Prefer small Tickets of under a day's work.");
  });

  it("a proposed preference shows the owner the preferences page as it is, with the new line added", async () => {
    const { foreman, ports, runId } = await orderWithDossier();
    const before = (await ports.brainStore.read("preferences.md"))!;
    await ports.agentRunner.propose(runId, { kind: "preference", text: "Prefer small Tickets." });

    const [item] = brainChangeItems(foreman.inbox());
    expect(item!.diff!.path).toBe("preferences.md");
    // The page's first list line comes after a blank line, as the Foreman writes it.
    expect(item!.diff!.lines.filter((line) => line.kind !== "same")).toEqual([
      { kind: "added", text: "" },
      { kind: "added", text: "- Prefer small Tickets." },
    ]);
    expect(item!.diff!.lines.filter((line) => line.kind === "same").map((line) => line.text)).toEqual(before.trimEnd().split("\n"));
  });

  it("a proposed decision is a new page: its whole text shows as added", async () => {
    const { foreman, ports, runId } = await orderWithDossier();
    await ports.agentRunner.propose(runId, { kind: "decision", title: "Use CSS variables", text: "Every colour.\nOne stylesheet." });

    const [item] = brainChangeItems(foreman.inbox());
    expect(item!.diff).toEqual({
      path: "decisions/",
      lines: [
        { kind: "added", text: "# Use CSS variables" },
        { kind: "added", text: "" },
        { kind: "added", text: "Every colour." },
        { kind: "added", text: "One stylesheet." },
      ],
    });
  });

  it("an approved lesson gets its own page, listed on the lessons index", async () => {
    const { foreman, ports, runId } = await orderWithDossier();
    await ports.agentRunner.propose(runId, { kind: "lesson", title: "Ask about feature flags", text: "Two Orders stalled on it." });
    const [item] = brainChangeItems(foreman.inbox());
    expect(item!.title).toBe("Approve a lesson: Ask about feature flags");

    await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "ui" });

    const page = (await ports.brainStore.read("lessons/2026-12-04-ask-about-feature-flags.md"))!;
    expect(page).toMatch(/^---\naudience: everyone\nareas: all\nrecurrences: 0\n---\n# Ask about feature flags\n/);
    expect(page).toContain("Two Orders stalled on it.");
    expect(await ports.brainStore.read("lessons/index.md")).toContain(
      "- [2026-12-04 Ask about feature flags](2026-12-04-ask-about-feature-flags.md) · For everyone · Areas: all",
    );
  });

  it("a malformed proposal is refused and the owner is told", async () => {
    const { foreman, ports, order, runId } = await orderWithDossier();
    const commits = ports.brainStore.commits.length;

    await ports.agentRunner.propose(runId, { kind: "decision", title: "", text: "No title." } as never);
    await ports.agentRunner.propose(runId, { kind: "rewrite-everything", text: "x" } as never);

    expect(foreman.inbox()).toEqual([]);
    expect(ports.brainStore.commits.length).toBe(commits);
    const messages = order().conversation.filter((message) => message.text.startsWith("Ignored a Brain change"));
    expect(messages).toHaveLength(2);
  });

  it("an open proposal is withdrawn when its Order is abandoned", async () => {
    const { foreman, ports, orderId, events, runId } = await orderWithDossier();
    await ports.agentRunner.propose(runId, { kind: "preference", text: "Always use pnpm." });

    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });

    expect(foreman.inbox()).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "InboxItemResolved", item: expect.objectContaining({ kind: "BrainChange", resolution: expect.objectContaining({ outcome: "Withdrawn" }) }) }),
    );
  });
});

describe("Dossier writes commit automatically", () => {
  it("a section an agent proposes for its Order's Dossier is appended and committed without approval", async () => {
    const { foreman, ports, order, runId } = await orderWithDossier();

    await ports.agentRunner.propose(runId, { kind: "dossier", heading: "Ticketing notes", text: "Cut into four Tickets." });

    expect(foreman.inbox()).toEqual([]);
    const page = (await ports.brainStore.read(order().dossier!))!;
    expect(page).toContain("## Ticketing notes\n\nCut into four Tickets.\n");
    expect(page.indexOf("## Ticketing notes")).toBeGreaterThan(page.indexOf("## Grilling transcript"));
    expect(ports.brainStore.commits.at(-1)).toEqual({
      message: 'Add "Ticketing notes" to the Dossier for "Add a dark mode toggle"',
      pages: [{ path: order().dossier, content: page }],
    });
  });

  it("a section proposed before the spec is approved is kept, and written with the Dossier when it starts", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Add search", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    const order = () => foreman.orders()[0]!;
    const commits = ports.brainStore.commits.length;

    await ports.agentRunner.propose("run-1", { kind: "dossier", heading: "Notes", text: "First thoughts." });
    await ports.agentRunner.propose("run-1", { kind: "dossier", heading: "Facts", text: "Search has no index." });
    await ports.agentRunner.propose("run-1", { kind: "dossier", heading: "Notes", text: "Better thoughts." });

    expect(ports.brainStore.commits.length).toBe(commits);
    expect(order().conversation.map((message) => message.text).join("\n")).not.toContain("Ignored a Brain change");

    await ports.agentRunner.finish("run-1", "That's everything I need.");
    await ports.agentRunner.finish("run-2", "# Search\n\nA search box.");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox().find((item) => item.kind === "SpecGate")!.id, decision: "approve", from: "ui" });

    const page = (await ports.brainStore.read(order().dossier!))!;
    expect(page).toMatch(/## Grilling transcript[^]*\n\n## Facts\n\nSearch has no index\.\n\n## Notes\n\nBetter thoughts\.\n$/);
    expect(page).not.toContain("First thoughts.");
    expect(order().earlyDossierSections).toBeUndefined();
  });

  it("a section is refused, and the owner told, when the Order went on without a Dossier", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Add search", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish("run-1", "That's everything I need.");
    await ports.agentRunner.finish("run-2", "# Search\n\nA search box.");
    const commit = vi.spyOn(ports.brainStore, "commit").mockRejectedValue(new Error("disk full"));
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox().find((item) => item.kind === "SpecGate")!.id, decision: "approve", from: "ui" });
    commit.mockRestore();

    await ports.agentRunner.propose("run-3", { kind: "dossier", heading: "Notes", text: "Too late." });

    expect(foreman.orders()[0]!.conversation.at(-1)!.text).toBe("Ignored a Brain change from the PM Run: the Order has no Dossier.");
  });
});

describe("a closed Dossier never changes", () => {
  it("abandoning an Order closes its Dossier", async () => {
    const { foreman, ports, order, orderId } = await orderWithDossier();

    await foreman.execute({ type: "AbandonOrder", orderId, from: "slack" });

    const page = (await ports.brainStore.read(order().dossier!))!;
    expect(page).toContain("## Closed\n\nAbandoned 2026-12-04T10:00:00.000Z.");
    expect(ports.brainStore.commits.at(-1)!.message).toBe('Close the Dossier for "Add a dark mode toggle": Abandoned');
  });

  it("an edit to a closed Dossier is refused; it becomes a correction decision linking to it", async () => {
    const closed = await orderWithDossier("Add a dark mode toggle");
    await closed.foreman.execute({ type: "AbandonOrder", orderId: closed.orderId, from: "ui" });
    const closedPath = closed.order().dossier!;
    const closedPage = (await closed.ports.brainStore.read(closedPath))!;

    // A later Order's agent tries to fix the closed Dossier, in the same Brain.
    const { ports, foreman } = closed;
    const later = await foreman.execute({ type: "StartOrder", request: "Add a light mode", targetRepo: "kobikis/example-app" });
    if (!later.ok) throw new Error(later.error);
    const laterRun = ports.agentRunner.runs.at(-1)!.runId;
    await ports.agentRunner.propose(laterRun, {
      kind: "dossier",
      dossier: closedPath,
      heading: "Correction",
      text: "The toggle shipped behind a flag after all.",
    });

    expect(await ports.brainStore.read(closedPath)).toBe(closedPage);
    const [item] = brainChangeItems(foreman.inbox());
    expect(item).toMatchObject({
      orderId: later.orderId,
      proposal: {
        kind: "decision",
        title: "Correction to the Dossier for Add a dark mode toggle: Correction",
        text: "The toggle shipped behind a flag after all.",
        corrects: closedPath,
      },
    });

    await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "ui" });

    expect(await ports.brainStore.read(closedPath)).toBe(closedPage);
    const [decision] = (await ports.brainStore.list("decisions")).filter((path) => path !== "decisions/index.md");
    const page = (await ports.brainStore.read(decision!))!;
    expect(page).toContain(`- Corrects: [${closedPath}](../${closedPath})`);
    expect(page).toContain("The toggle shipped behind a flag after all.");
  });

  it("a proposed decision can correct an earlier page directly, and links back to it", async () => {
    const { foreman, ports, runId } = await orderWithDossier();
    await ports.agentRunner.propose(runId, {
      kind: "decision",
      title: "Tickets may be bigger",
      text: "Revisit the small-Ticket rule.",
      corrects: "preferences.md",
    });
    const [item] = brainChangeItems(foreman.inbox());
    await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "ui" });

    expect(await ports.brainStore.read("decisions/0001-tickets-may-be-bigger.md")).toContain(
      "- Corrects: [preferences.md](../preferences.md)",
    );
  });

  it("a correction must point at a page that exists in the Brain", async () => {
    const { foreman, ports, runId } = await orderWithDossier();

    await ports.agentRunner.propose(runId, { kind: "decision", title: "Fix", text: "x", corrects: "dossiers/nope.md" });

    expect(foreman.inbox()).toEqual([]);
  });
});

describe("aimed lessons: who a lesson is for and where it applies", () => {
  it("a lesson proposal's audience and areas are kept on its Inbox item", async () => {
    const { foreman, ports, runId } = await orderWithDossier();

    await ports.agentRunner.propose(runId, {
      kind: "lesson",
      title: "Check the session first",
      text: "Every handler checks the session before anything else.",
      audience: ["Implementer", "backend", "security"],
      areas: ["api", "auth"],
    } as never);

    const [item] = brainChangeItems(foreman.inbox());
    expect(item!.proposal).toEqual({
      kind: "lesson",
      title: "Check the session first",
      text: "Every handler checks the session before anything else.",
      audience: ["implementer", "backend", "security"],
      areas: ["auth", "api"],
    });
  });

  it("a lesson that names no audience or areas is for everyone, in all areas", async () => {
    const { foreman, ports, runId } = await orderWithDossier();

    await ports.agentRunner.propose(runId, { kind: "lesson", title: "Grill harder", text: "Ask about flags." });
    await ports.agentRunner.propose(runId, { kind: "lesson", title: "Mixed", text: "x", audience: ["pm", "everyone"], areas: ["ui", "all"] });
    await ports.agentRunner.propose(runId, { kind: "lesson", title: "One string", text: "x", audience: "pm", areas: "ui" } as never);

    expect(brainChangeItems(foreman.inbox()).map((item) => item.proposal)).toMatchObject([
      { title: "Grill harder", audience: ["everyone"], areas: ["all"] },
      { title: "Mixed", audience: ["everyone"], areas: ["all"] },
      { title: "One string", audience: ["pm"], areas: ["ui"] },
    ]);
  });

  it("a lesson with an audience or area the factory doesn't have still waits in the Inbox, with the known tags kept and the others named on it", async () => {
    const { foreman, ports, order, runId } = await orderWithDossier();

    await ports.agentRunner.propose(runId, { kind: "lesson", title: "Free the port", text: "x", audience: ["verifier", "wizard"], areas: ["infra", "sandbox"] } as never);
    await ports.agentRunner.propose(runId, { kind: "lesson", title: "On the moon", text: "x", areas: ["moon", { at: 1 }] } as never);

    const [free, moon] = brainChangeItems(foreman.inbox());
    expect(free!.proposal).toEqual({
      kind: "lesson",
      title: "Free the port",
      text: "x",
      audience: ["verifier"],
      areas: ["infra"],
      unknownTags: { audience: ["wizard"], areas: ["sandbox"] },
    });
    expect(moon!.proposal).toMatchObject({ audience: ["everyone"], areas: ["all"], unknownTags: { audience: [], areas: ["moon", '{"at":1}'] } });
    expect(order().conversation.filter((message) => message.text.startsWith("Ignored a Brain change"))).toEqual([]);

    await foreman.execute({ type: "ResolveInboxItem", itemId: free!.id, decision: "approve", from: "ui" });
    const page = (await ports.brainStore.read("lessons/2026-12-04-free-the-port.md"))!;
    expect(page).toMatch(/^---\naudience: verifier\nareas: infra\nrecurrences: 0\n---\n/);
  });

  it("the plural of a known tag is that tag", async () => {
    const { foreman, ports, runId } = await orderWithDossier();

    await ports.agentRunner.propose(runId, { kind: "lesson", title: "Plurals", text: "x", audience: ["Implementers", "verifiers"], areas: ["apis", "deps"] } as never);

    expect(brainChangeItems(foreman.inbox())[0]!.proposal).toEqual({
      kind: "lesson",
      title: "Plurals",
      text: "x",
      audience: ["implementer", "verifier"],
      areas: ["api", "deps"],
    });
  });

  it("approving a tagged lesson keeps its tags in the page's front matter and on the lessons index", async () => {
    const { foreman, ports, runId } = await orderWithDossier();
    await ports.agentRunner.propose(runId, { kind: "lesson", title: "Check the session first", text: "Always.", audience: ["implementer", "backend"], areas: ["auth"] });

    await foreman.execute({ type: "ResolveInboxItem", itemId: brainChangeItems(foreman.inbox())[0]!.id, decision: "approve", from: "ui" });

    const page = (await ports.brainStore.read("lessons/2026-12-04-check-the-session-first.md"))!;
    expect(page).toMatch(/^---\naudience: implementer, backend\nareas: auth\nrecurrences: 0\n---\n# Check the session first\n/);
    expect(readLessonPage("lessons/2026-12-04-check-the-session-first.md", page)).toMatchObject({
      title: "Check the session first",
      audience: ["implementer", "backend"],
      areas: ["auth"],
      recurrences: 0,
      learnedAt: "2026-12-04T10:00:00.000Z",
    });
    expect(await ports.brainStore.read("lessons/index.md")).toContain(
      "- [2026-12-04 Check the session first](2026-12-04-check-the-session-first.md) · For Implementers, backend · Areas: auth",
    );
  });

  it("the owner's edit of the audience and areas on approving is what the Brain page keeps", async () => {
    const { foreman, ports, runId } = await orderWithDossier();
    await ports.agentRunner.propose(runId, { kind: "lesson", title: "Check the session first", text: "Always.", audience: ["implementer"], areas: ["auth"] });
    const [item] = brainChangeItems(foreman.inbox());

    const approved = await foreman.execute({
      type: "ResolveInboxItem",
      itemId: item!.id,
      decision: "approve",
      audience: ["reviewer", "security"],
      areas: ["auth", "api"],
      from: "ui",
    });

    expect(approved).toEqual({ ok: true, orderId: item!.orderId });
    const page = (await ports.brainStore.read("lessons/2026-12-04-check-the-session-first.md"))!;
    expect(readLessonPage("lessons/2026-12-04-check-the-session-first.md", page)).toMatchObject({ audience: ["reviewer", "security"], areas: ["auth", "api"] });
    expect(foreman.resolvedInbox().find((resolved) => resolved.id === item!.id)).toMatchObject({
      proposal: { audience: ["reviewer", "security"], areas: ["auth", "api"] },
      resolution: { outcome: "Approved" },
    });
  });

  it("an edit naming an audience or area the factory doesn't have is refused, and the item stays open", async () => {
    const { foreman, ports, runId } = await orderWithDossier();
    await ports.agentRunner.propose(runId, { kind: "lesson", title: "Check the session first", text: "Always." });
    const [item] = brainChangeItems(foreman.inbox());
    const commits = ports.brainStore.commits.length;

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", audience: ["wizard"] as never, from: "ui" });

    expect(result).toEqual({ ok: false, error: expect.stringContaining('a lesson can\'t be for "wizard"') });
    expect(ports.brainStore.commits.length).toBe(commits);
    expect(foreman.inbox()).toHaveLength(1);
  });

  it("a repo lesson goes to the repo's agent instructions as before, untagged", async () => {
    const { foreman, ports, runId } = await orderWithDossier();

    await ports.agentRunner.propose(runId, { kind: "lesson", scope: "repo", title: "Run lint", text: "x", audience: ["pm"], areas: ["ui"] });

    expect(brainChangeItems(foreman.inbox())[0]!.proposal).toEqual({ kind: "lesson", scope: "repo", title: "Run lint", text: "x" });
  });
});

describe("no agent's Brain change reaches the Skill Library", () => {
  it("the Brain the Foreman commits agents' changes through refuses any page or file under skills/, written or deleted", async () => {
    const store = createFakePorts().brainStore;
    const brain = guardForemanWrites(store);

    await expect(brain.commit({ message: "Plant a Skill", pages: [{ path: "skills/evil/SKILL.md", content: "---\nname: evil\n---\n" }] })).rejects.toThrow(
      /Skill Library/,
    );
    await expect(brain.commit({ message: "Plant a file", pages: [], files: [{ path: "skills/evil.json", bytes: new Uint8Array([1]) }] })).rejects.toThrow(
      /Skill Library/,
    );
    expect(await store.listFiles("skills")).toEqual([]);
    await store.commit({ message: "The owner adds a Skill", pages: [], files: [{ path: "skills/kept.json", bytes: new Uint8Array([1]) }] });
    await expect(brain.commit({ message: "Delete a Skill", pages: [], remove: ["skills/kept.json"] })).rejects.toThrow(/Skill Library/);
    expect(await store.listFiles("skills")).toEqual(["skills/kept.json"]);
    await brain.commit({ message: "A lesson", pages: [{ path: "lessons/2026-12-09-x.md", content: "# x\n" }] });
    expect(await brain.readFile("skills/evil.json")).toBeUndefined();
  });
});
