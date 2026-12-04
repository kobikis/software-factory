import { describe, expect, it } from "vitest";
import type { Ticket, Tracker } from "../ports/index.ts";

export interface TrackerContractSubject {
  readonly tracker: Tracker;
  /**
   * Makes a branch that differs from `base`, so a pull request can be opened
   * from it. Real trackers push a commit; fakes just return names.
   */
  prepareBranch(name: string): Promise<{ readonly head: string; readonly base: string }>;
}

export interface TrackerContractOptions {
  readonly timeout?: number;
}

/**
 * The behaviour every Tracker must have. Run it against the in-memory fake and
 * against each real adapter so the fake stays honest.
 *
 * Every Ticket a test creates carries a label unique to that test, and every
 * query filters by it, so the suite also works against a shared real repo.
 */
export function trackerContract(
  name: string,
  makeSubject: () => Promise<TrackerContractSubject> | TrackerContractSubject,
  options: TrackerContractOptions = {},
): void {
  const timeout = options.timeout ?? 5_000;
  let counter = 0;
  const scopeLabel = () => `contract-${Date.now().toString(36)}-${(counter++).toString(36)}`;

  describe(`${name} honours the Tracker contract`, () => {
    it("creates a Ticket and reads it back", { timeout }, async () => {
      const { tracker } = await makeSubject();
      const scope = scopeLabel();

      const created = await tracker.createTicket({
        title: "Add a dark mode toggle",
        body: "As a user I want dark mode.",
        labels: [scope, "frontend"],
      });

      expect(created).toMatchObject({
        title: "Add a dark mode toggle",
        body: "As a user I want dark mode.",
        state: "open",
        blockedBy: [],
        url: expect.stringMatching(/^[a-z]+:\/\/\S+$/),
      });
      expect([...created.labels].sort()).toEqual([scope, "frontend"].sort());
      expect(await tracker.getTicket(created.id)).toEqual(created);
      expect(await tracker.listTickets({ labels: [scope] })).toEqual([created]);
    });

    it("knows nothing of a Ticket it never created", { timeout }, async () => {
      const { tracker } = await makeSubject();

      expect(await tracker.getTicket("987654321")).toBeUndefined();
    });

    it("lists only Tickets carrying every requested label, in the requested state", { timeout }, async () => {
      const { tracker } = await makeSubject();
      const scope = scopeLabel();
      const backend = await tracker.createTicket({ title: "API", body: "b", labels: [scope, "backend"] });
      const frontend = await tracker.createTicket({ title: "UI", body: "f", labels: [scope, "frontend"] });
      await tracker.closeTicket(frontend.id);

      expect(ids(await tracker.listTickets({ labels: [scope, "backend"] }))).toEqual([backend.id]);
      expect(ids(await tracker.listTickets({ labels: [scope], state: "open" }))).toEqual([backend.id]);
      expect(ids(await tracker.listTickets({ labels: [scope], state: "closed" }))).toEqual([frontend.id]);
      expect(ids(await tracker.listTickets({ labels: [scope] })).sort()).toEqual([backend.id, frontend.id].sort());
      expect(await tracker.getTicket(frontend.id)).toMatchObject({ state: "closed" });
    });

    it("adds and removes labels, ignoring a label the Ticket doesn't have", { timeout }, async () => {
      const { tracker } = await makeSubject();
      const scope = scopeLabel();
      const ticket = await tracker.createTicket({ title: "T", body: "b", labels: [scope, "ready-for-agent"] });

      await tracker.addLabels(ticket.id, ["needs-info", "backend"]);
      await tracker.removeLabels(ticket.id, ["ready-for-agent", "never-applied"]);

      const labels = (await tracker.getTicket(ticket.id))?.labels ?? [];
      expect([...labels].sort()).toEqual([scope, "backend", "needs-info"].sort());
    });

    it("records blockers given at creation and added later", { timeout }, async () => {
      const { tracker } = await makeSubject();
      const scope = scopeLabel();
      const schema = await tracker.createTicket({ title: "Schema", body: "s", labels: [scope] });
      const api = await tracker.createTicket({ title: "API", body: "a", labels: [scope] });
      const ui = await tracker.createTicket({ title: "UI", body: "u", labels: [scope], blockedBy: [api.id] });

      await tracker.addBlocker(ui.id, schema.id);
      await tracker.addBlocker(ui.id, schema.id);

      expect([...((await tracker.getTicket(ui.id))?.blockedBy ?? [])].sort()).toEqual([api.id, schema.id].sort());
    });

    it("refuses a blocking link to a Ticket that doesn't exist", { timeout }, async () => {
      const { tracker } = await makeSubject();
      const ticket = await tracker.createTicket({ title: "T", body: "b", labels: [scopeLabel()] });

      await expect(tracker.addBlocker(ticket.id, "987654321")).rejects.toThrow();
      expect((await tracker.getTicket(ticket.id))?.blockedBy).toEqual([]);
    });

    it("puts a Ticket on the Frontier only when every blocker is closed", { timeout }, async () => {
      const { tracker } = await makeSubject();
      const scope = scopeLabel();
      const schema = await tracker.createTicket({ title: "Schema", body: "s", labels: [scope] });
      const api = await tracker.createTicket({ title: "API", body: "a", labels: [scope], blockedBy: [schema.id] });
      const ui = await tracker.createTicket({
        title: "UI",
        body: "u",
        labels: [scope],
        blockedBy: [schema.id, api.id],
      });

      expect(ids(await tracker.frontier({ labels: [scope] }))).toEqual([schema.id]);

      await tracker.closeTicket(schema.id);
      expect(ids(await tracker.frontier({ labels: [scope] }))).toEqual([api.id]);

      await tracker.closeTicket(api.id);
      expect(ids(await tracker.frontier({ labels: [scope] }))).toEqual([ui.id]);

      await tracker.closeTicket(ui.id);
      expect(await tracker.frontier({ labels: [scope] })).toEqual([]);
    });

    it("counts a blocker outside the queried Tickets", { timeout }, async () => {
      const { tracker } = await makeSubject();
      const scope = scopeLabel();
      const elsewhere = await tracker.createTicket({ title: "Elsewhere", body: "e", labels: [scopeLabel()] });
      const waiting = await tracker.createTicket({ title: "Waiting", body: "w", labels: [scope] });
      await tracker.addBlocker(waiting.id, elsewhere.id);

      expect(await tracker.frontier({ labels: [scope] })).toEqual([]);

      await tracker.closeTicket(elsewhere.id);
      expect(ids(await tracker.frontier({ labels: [scope] }))).toEqual([waiting.id]);
    });

    it("keeps a Ticket's comments in the order they were posted", { timeout }, async () => {
      const { tracker } = await makeSubject();
      const ticket = await tracker.createTicket({ title: "T", body: "b", labels: [scopeLabel()] });

      await tracker.comment(ticket.id, "Which database should this use?");
      await tracker.comment(ticket.id, "Postgres.");

      const comments = await tracker.listComments(ticket.id);
      expect(comments.map((comment) => comment.body)).toEqual(["Which database should this use?", "Postgres."]);
      expect(comments.every((comment) => comment.author.length > 0)).toBe(true);
    });

    it("opens one pull request per branch pair, however often it is asked", { timeout }, async () => {
      const subject = await makeSubject();
      const { head, base } = await subject.prepareBranch(scopeLabel());

      const opened = await subject.tracker.openPullRequest({ head, base, title: "Order 12", body: "Merge Gate" });
      const again = await subject.tracker.openPullRequest({ head, base, title: "Order 12", body: "Merge Gate" });

      expect(opened).toMatchObject({ head, base, title: "Order 12" });
      expect(opened.url).toMatch(/\S/);
      expect(again).toEqual(opened);
    });
  });
}

function ids(tickets: readonly Ticket[]): string[] {
  return tickets.map((ticket) => ticket.id);
}
