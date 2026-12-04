import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createForeman, type Foreman, type Tracker } from "@software-factory/foreman";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "@software-factory/foreman/fakes";
import { FileTracker } from "./index.ts";

// The Foreman on a Local repo's Tickets, as the UI server wires it: each
// Local repo gets a FileTracker in the factory's data folder, and every other
// Target Repo keeps its usual tracker.

const ROOT = "/Users/owner/code";
const REPO = "local/notes";
const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";
const TICKETS = [
  { key: "T1", title: "Tokens", body: "Tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Toggle", body: "Toggle.", roles: ["frontend"], blockedBy: ["T1"] },
];

let dataDir: string;
afterEach(async () => {
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

/** A FileTracker per Local repo under `dataDir`, made afresh by each Foreman, as after a restart. */
function fileTrackers(ports: FakePorts) {
  const trackers = new Map<string, Tracker>();
  return (targetRepo: string): Tracker => {
    if (!targetRepo.startsWith("local/")) return ports.tracker;
    if (!trackers.has(targetRepo)) trackers.set(targetRepo, new FileTracker({ dir: join(dataDir, "trackers", targetRepo) }));
    return trackers.get(targetRepo)!;
  };
}

async function building(): Promise<{ ports: FakePorts; foreman: Foreman; orderId: string }> {
  dataDir = await mkdtemp(join(tmpdir(), "sf-foreman-local-"));
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), localReposRoot: ROOT });
  ports.localRepos.add(`${ROOT}/notes`, REPO);
  const foreman = createForeman({ ...ports, trackerFor: fileTrackers(ports) });
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "~/code/notes" });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", SPEC);
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(TICKETS) + "\n```");
  return { ports, foreman, orderId: started.orderId };
}

function orderOf(foreman: Foreman, orderId: string) {
  return foreman.orders().find((order) => order.id === orderId)!;
}

describe("the Foreman on a Local repo's Ticket files", () => {
  it("writes the spec and each Ticket as a Markdown file, and builds the Frontier from them", async () => {
    const { foreman, orderId } = await building();

    const files = await readdir(join(dataDir, "trackers", "local", "notes", "issues"));
    expect(files).toEqual(["01-dark-mode-toggle.md", "02-tokens.md", "03-toggle.md"]);
    expect(await readFile(join(dataDir, "trackers", "local", "notes", "issues", "03-toggle.md"), "utf8")).toContain("**Blocked by:** 2");
    expect(orderOf(foreman, orderId).spec?.url).toMatch(/^file:\/\/.*01-dark-mode-toggle\.md$/);
    expect(orderOf(foreman, orderId).tickets.map((ticket) => [ticket.title, ticket.state])).toEqual([
      ["Tokens", "Running"],
      ["Toggle", "Blocked"],
    ]);
    expect(await createFakePorts().tracker.listTickets()).toEqual([]);
  });

  it("keeps the Tickets through a restart: recovery reads them back, and the Frontier goes on", async () => {
    const { ports, orderId } = await building();
    ports.agentRunner.restart();
    const restarted: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
    const again = createForeman({ ...restarted, trackerFor: fileTrackers(restarted) });
    await again.ready();

    const tokens = orderOf(again, orderId).tickets[0]!;
    expect(tokens).toMatchObject({ title: "Tokens", state: "Running" });
    await ports.agentRunner.finishReviewed(tokens.runId!, "Added the tokens.");

    expect(orderOf(again, orderId).tickets.map((ticket) => ticket.state)).toEqual(["Done", "Running"]);
    const file = await readFile(join(dataDir, "trackers", "local", "notes", "issues", "02-tokens.md"), "utf8");
    expect(file).toContain("**Status:** closed");
  });

  it("marks a Ticket the runner fails without a retry as Failed, ready-for-human, in its file", async () => {
    const { ports, foreman, orderId } = await building();
    const tokens = orderOf(foreman, orderId).tickets[0]!;

    await ports.agentRunner.failWithoutRetry(tokens.runId!, "The clone has .sandcastle/.env.");

    expect(orderOf(foreman, orderId).tickets[0]).toMatchObject({ state: "Failed" });
    expect(foreman.inbox().map((item) => item.kind)).toContain("FailedTicket");
    const file = await readFile(join(dataDir, "trackers", "local", "notes", "issues", "02-tokens.md"), "utf8");
    expect(file).toContain("`ready-for-human`");
    expect(file).toMatch(/## Comments\n[\s\S]+\S/);
  });
});
