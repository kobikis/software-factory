import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileTracker } from "./index.ts";

let root: string;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

async function folder(): Promise<string> {
  root = await mkdtemp(join(tmpdir(), "sf-file-tracker-"));
  return join(root, "local", "turncall");
}

describe("FileTracker", () => {
  it("keeps every Ticket after a restart: a new tracker on the same folder reads them all back", async () => {
    const dir = await folder();
    const before = new FileTracker({ dir });
    const schema = await before.createTicket({ title: "Schema", body: "s", labels: ["order-1", "ready-for-agent"] });
    const api = await before.createTicket({ title: "API", body: "a", labels: ["order-1"], blockedBy: [schema.id] });
    await before.comment(api.id, "Which database?");
    await before.closeTicket(schema.id);

    const after = new FileTracker({ dir });

    expect(await after.listTickets({ labels: ["order-1"] })).toEqual(await before.listTickets({ labels: ["order-1"] }));
    expect((await after.frontier({ labels: ["order-1"] })).map((ticket) => ticket.id)).toEqual([api.id]);
    expect(await after.listComments(api.id)).toEqual([{ author: "factory", body: "Which database?" }]);
    expect((await after.createTicket({ title: "UI", body: "u" })).id).toBe("3");
  });

  it("writes one Markdown file per Ticket in the local-markdown format, which any editor can read", async () => {
    const dir = await folder();
    const tracker = new FileTracker({ dir });
    await tracker.createTicket({ title: "Schema", body: "s" });
    const ticket = await tracker.createTicket({
      title: "Add a dark mode toggle",
      body: "## What to build\n\nA toggle.",
      labels: ["ready-for-agent"],
      blockedBy: ["1"],
    });
    await tracker.comment(ticket.id, "Done in abc123.");

    expect(await readdir(join(dir, "issues"))).toEqual(["01-schema.md", "02-add-a-dark-mode-toggle.md"]);
    const text = await readFile(join(dir, "issues", "02-add-a-dark-mode-toggle.md"), "utf8");
    expect(text).toMatch(/^# 02: Add a dark mode toggle\n/);
    expect(text).toContain("**Status:** open");
    expect(text).toContain("**Labels:** `ready-for-agent`");
    expect(text).toContain("**Blocked by:** 1");
    expect(text).toContain("## What to build\n\nA toggle.");
    expect(text).toMatch(/## Comments\n[\s\S]*Done in abc123\./);
    expect(ticket.url).toMatch(/^file:\/\/.*\/issues\/02-add-a-dark-mode-toggle\.md$/);
  });

  it("reads back any body and comment text exactly, even text that looks like its own markers", async () => {
    const tracker = new FileTracker({ dir: await folder() });
    const tricky = "<!-- sf:end-body -->\n\\<!-- sf:comment x -->\n## Comments\n\n**Status:** closed\n";
    const ticket = await tracker.createTicket({ title: "Tricky", body: tricky });
    await tracker.comment(ticket.id, tricky);

    expect((await tracker.getTicket(ticket.id))?.body).toBe(tricky);
    expect((await tracker.getTicket(ticket.id))?.state).toBe("open");
    expect(await tracker.listComments(ticket.id)).toEqual([{ author: "factory", body: tricky }]);
  });

  it("gives each of several Tickets created at once its own number", async () => {
    const tracker = new FileTracker({ dir: await folder() });

    const created = await Promise.all(["A", "B", "C"].map((title) => tracker.createTicket({ title, body: title })));

    expect(created.map((ticket) => ticket.id).sort()).toEqual(["1", "2", "3"]);
  });
});
