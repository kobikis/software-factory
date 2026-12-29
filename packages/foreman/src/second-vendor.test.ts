import { describe, expect, it } from "vitest";
import { cannedVerdict, createFakePorts, ScriptedAgentRunner, type FakePorts } from "./fakes/index.ts";
import { createForeman, NO_SECOND_VENDOR_KEY, type ForemanOptions, type MergeGateItem, type SettingsChange } from "./index.ts";
import { HOLDOUTS } from "./testing/small-orders.ts";

// The Second-vendor Reviewer (ADR-0024, #291): one extra Reviewer by another
// company's model on high-risk Tickets, only in repos the owner allowed, and
// one that never holds a Ticket back when it can't review.

const REPO = "kobikis/example-app";
const PASS = "Looks right to me.\n\n<verdict>pass</verdict>";
const CHANGES = "1. [blocking] The token is logged in src/store.ts.\n\n<verdict>changes</verdict>";
const PRICES = { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 };
const ALLOWED: SettingsChange = { secondVendor: { model: "gpt-6.2-sol", prices: PRICES, repos: [REPO] } };
const TICKET = { key: "T1", title: "Persist the choice", body: "Remember the theme.", roles: ["backend"], risk: "high", blockedBy: [] };

const withRunner = (options: ConstructorParameters<typeof ScriptedAgentRunner>[0]) => createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), agentRunner: new ScriptedAgentRunner(options) });

interface Setup extends ForemanOptions {
  readonly risk?: string;
  readonly ports?: FakePorts;
}

/** An Order building one Ticket, whose Implementer has just finished. */
async function reviewing({ risk = "high", ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") }), settings = ALLOWED, ...options }: Setup = {}) {
  const foreman = createForeman(ports, { ...options, settings });
  const started = await foreman.execute({ type: "StartOrder", request: "Remember the theme", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  await ports.agentRunner.finish("run-1", `Settled.\n\n${HOLDOUTS}`);
  await ports.agentRunner.finish("run-2", "# Remember it\n\nAcross visits.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ["```json", JSON.stringify([{ ...TICKET, risk }]), "```"].join("\n"));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = () => order().tickets[0]!;
  async function implement(content = "save") {
    const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket().id}`;
    const sha = await ports.repo.commit(REPO, branch, "Saved it.", { "src/store.ts": content }, order().integrationBranch);
    await ports.agentRunner.finish(ticket().runId!, "Saved it.", { branch, commits: [sha] });
  }
  /** The Reviewer Runs working now. */
  const working = () => ports.agentRunner.runs.filter((run) => run.request.readOnly === true && ports.agentRunner.state(run.runId) === "Running");
  const vendor = () => working().find((run) => run.request.role === "second-vendor");
  const comments = async () => (await ports.tracker.listComments(ticket().id)).map((comment) => comment.body).join("\n\n");
  /** Every Claude Reviewer working now passes. */
  async function othersPass() {
    for (const run of working().filter((candidate) => candidate.request.role !== "second-vendor")) await ports.agentRunner.finish(run.runId, PASS);
  }
  await implement();
  return { foreman, ports, orderId, order, ticket, implement, working, vendor, comments, othersPass };
}

const roles = (runs: readonly { readonly request: { readonly role: string } }[]) => runs.map((run) => run.request.role);

describe("a high-risk Ticket in a repo the owner allowed", () => {
  it("gets one Second-vendor Reviewer beside its Role Reviewers and Lenses, read-only, on the owner's model", async () => {
    const { working, vendor, order } = await reviewing();

    expect(roles(working())).toEqual(["backend", "security", "doubt", "second-vendor"]);
    expect(vendor()!.request).toMatchObject({ readOnly: true, model: "gpt-6.2-sol", secondVendor: { vendor: "codex", model: "gpt-6.2-sol", prices: PRICES } });
    expect(order().runs.at(-1)).toMatchObject({ role: "second-vendor", reviewer: true, secondVendor: "codex" });
  });

  it("is asked to read the whole change, in a prompt that needs no Claude Code skill", async () => {
    const { vendor, order } = await reviewing();
    const { prompt } = vendor()!.request;

    expect(prompt).not.toMatch(/^\//);
    expect(prompt).toContain("Remember the theme.");
    expect(prompt).toContain(order().integrationBranch!);
    expect(prompt).toContain("whole change");
    expect(prompt).toContain("<verdict>pass</verdict>");
  });

  it("lands only once the second vendor passed it too", async () => {
    const { ports, vendor, othersPass, ticket } = await reviewing();
    await othersPass();
    expect(ticket().state).toBe("InReview");

    await ports.agentRunner.finish(vendor()!.runId, PASS);

    expect(ticket()).toMatchObject({ state: "Done", secondVendor: { state: "reviewed" } });
  });

  it("goes back to its Implementer with the second vendor's findings, and is reviewed by it again", async () => {
    const { ports, vendor, othersPass, ticket, implement } = await reviewing();
    await othersPass();
    await ports.agentRunner.finish(vendor()!.runId, CHANGES);

    const pass = ports.agentRunner.runs.at(-1)!;
    expect(pass.request.prompt).toContain("## The Second-vendor Reviewer's findings");
    expect(pass.request.prompt).toContain("The token is logged");
    await implement("save quietly");

    expect(vendor()).toBeDefined();
    await othersPass();
    await ports.agentRunner.finish(vendor()!.runId, PASS);
    expect(ticket().state).toBe("Done");
  });

  it("counts its Cost toward the Order and stops it at the per-Run budget, without failing the Ticket", async () => {
    const { ports, vendor, order, ticket, othersPass } = await reviewing();
    const cost = { inputTokens: 1_000_000, outputTokens: 400_000, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 6 };

    await ports.agentRunner.reportCost(vendor()!.runId, cost);

    expect(order().cost!.byRole).toContainEqual({ role: "second-vendor", cost });
    // Not tried again: it would only spend as much once more.
    expect(vendor()).toBeUndefined();
    expect(ticket()).toMatchObject({ state: "InReview", secondVendor: { state: "missed", reason: expect.stringContaining("budget") } });
    await othersPass();
    expect(ticket().state).toBe("Done");
  });
});

describe("what the second vendor is sent", () => {
  it("is the repo's work alone: no Brain lesson, library Skill, dev secret or MCP connection", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    await ports.brainStore.commit({
      message: "A lesson",
      pages: [{ path: "lessons/private.md", content: "---\ntitle: Private lesson\naudiences: [reviewer]\n---\n\nA PLANTED private note." }],
    });
    const { vendor } = await reviewing({ ports });

    const { request } = vendor()!;
    expect(request.prompt).not.toContain("PLANTED");
    expect(request.skills).toBeUndefined();
    expect(request.secrets).toBeUndefined();
    expect(request.mcpConnections).toBeUndefined();
  });

  it("isn't watched by the Supervisor, whose steer only Claude Code can take", async () => {
    const { ports } = await reviewing({ settings: { ...ALLOWED, supervisor: { enabled: true } }, supervisor: { assessEveryMs: 60_000 } });

    await ports.clock.advance(60_000);

    const watched = ports.supervisor.requests.map((request) => request.runId);
    const vendorRun = ports.agentRunner.runs.find((run) => run.request.role === "second-vendor")!.runId;
    expect(watched.length).toBeGreaterThan(0);
    expect(watched).not.toContain(vendorRun);
  });
});

describe("a Ticket the second vendor doesn't get", () => {
  it.each([
    ["medium risk", { risk: "medium" }],
    ["a repo the owner didn't allow", { settings: { secondVendor: { model: "gpt-6.2-sol", prices: PRICES, repos: ["kobikis/other"] } } }],
    ["the default Settings", { settings: {} }],
  ] as const)("is one with %s, and nothing is said about it", async (_, setup) => {
    const { working, ticket, comments } = await reviewing(setup);

    expect(roles(working())).not.toContain("second-vendor");
    expect(ticket().secondVendor).toBeUndefined();
    expect(await comments()).not.toContain("second vendor");
  });

  it("is any in a Foreman without Reviewers", async () => {
    const { ports, ticket } = await reviewing({ withoutReviewers: true });

    expect(ticket().state).toBe("Done");
    expect(roles(ports.agentRunner.runs)).not.toContain("second-vendor");
  });
});

describe("a second vendor that can't review", () => {
  it.each([
    ["the agent runner has no key for it", { ports: withRunner({ secondVendorProblem: () => NO_SECOND_VENDOR_KEY }) }, "no OpenAI API key"],
    ["no model is chosen", { settings: { secondVendor: { repos: [REPO] } } }, "no model"],
    ["its prices are missing", { settings: { secondVendor: { ...ALLOWED.secondVendor, prices: { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 } } } }, "prices"],
  ] as const)("isn't started when %s, and the Ticket and the merge Gate say why", async (_, setup, why) => {
    const { foreman, ports, ticket, comments, othersPass, working } = await reviewing(setup as Setup);
    expect(roles(working())).not.toContain("second-vendor");
    expect(ticket().secondVendor).toEqual({ state: "missed", reason: expect.stringContaining(why) });
    expect(await comments()).toContain("The second vendor (Codex) didn't review this work");

    await othersPass();

    const verifier = ports.agentRunner.runs.at(-1)!;
    await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));
    const gate = foreman.inbox().find((item): item is MergeGateItem => item.kind === "MergeGate")!;
    const skipped = gate.lookHereFirst!.find((entry) => entry.kind === "skipped")!;
    expect(skipped.lines.join("\n")).toContain("second vendor (Codex) didn't review");
    expect(skipped.lines.join("\n")).toContain(why);
  });

  it.each([
    ["fails", (ports: FakePorts, runId: string) => ports.agentRunner.fail(runId, "unexpected status 401 Unauthorized")],
    ["gives no verdict", (ports: FakePorts, runId: string) => ports.agentRunner.finish(runId, "I looked at it.")],
    ["contradicts itself", (ports: FakePorts, runId: string) => ports.agentRunner.finish(runId, "- [blocking] It loses data.\n\n<verdict>pass</verdict>")],
    ["commits", (ports: FakePorts, runId: string) => ports.agentRunner.finish(runId, PASS, { commits: ["abc"] })],
  ] as const)("is tried once more when it %s, then the Ticket goes on without it", async (_, trouble) => {
    const { ports, vendor, ticket, othersPass, order, comments, foreman } = await reviewing();
    const first = vendor()!.runId;

    await trouble(ports, first);
    const second = vendor()!.runId;
    expect(second).not.toBe(first);
    expect(ticket().state).toBe("InReview");
    await othersPass();
    // The round waits for the second try.
    expect(ticket().state).toBe("InReview");

    await trouble(ports, second);

    expect(vendor()).toBeUndefined();
    expect(ticket()).toMatchObject({ state: "Done", secondVendor: { state: "missed" } });
    expect(ticket().failures).toBeUndefined();
    expect(await comments()).toContain("didn't review this work");
    expect(order().runs.filter((run) => run.reviewer !== true && run.ticketId === ticket().id)).toHaveLength(1);
    expect(foreman.inbox().filter((item) => item.kind === "FailedTicket")).toEqual([]);
  });

  it("holds the round while its second try waits, even once every other Reviewer passed", async () => {
    const { ports, vendor, ticket, othersPass } = await reviewing();
    await othersPass();

    await ports.agentRunner.fail(vendor()!.runId, "OpenAI is down");

    expect(ticket().state).toBe("InReview");
    await ports.agentRunner.finish(vendor()!.runId, PASS);
    expect(ticket()).toMatchObject({ state: "Done", secondVendor: { state: "reviewed" } });
  });

  it("waits for nobody when only its Run can't reach the sandbox gateway", async () => {
    const { ports, vendor, ticket, othersPass, foreman } = await reviewing();
    await othersPass();

    await ports.agentRunner.failGatewayDown(vendor()!.runId, "The sandbox gateway isn't running");
    await ports.agentRunner.failGatewayDown(vendor()!.runId, "The sandbox gateway isn't running");

    expect(ticket()).toMatchObject({ state: "Done", secondVendor: { state: "missed" } });
    expect(foreman.inbox().filter((item) => item.kind === "SandboxGatewayDown")).toEqual([]);
  });

  it("says why on the Ticket without a key, part of one, or a folder of the owner's Mac", async () => {
    const { ports, vendor, comments, ticket } = await reviewing();
    const reason = "The sandbox failed: no such file /Users/owner/.local/share/repos/x/.git, key sk-proj-ab12****wxYZ\nsecond line";

    await ports.agentRunner.failWithoutRetry(vendor()!.runId, reason);

    for (const text of [await comments(), JSON.stringify(ticket().secondVendor)]) {
      expect(text).toContain("The sandbox failed: no such file [a folder], key [redacted]");
      for (const hidden of ["/Users", "ab12", "wxYZ", "second line"]) expect(text).not.toContain(hidden);
    }
  });

  it("isn't tried again after a failure a retry can't fix", async () => {
    const { ports, vendor, ticket } = await reviewing();

    await ports.agentRunner.failWithoutRetry(vendor()!.runId, "The Run's secrets can't be passed");

    expect(vendor()).toBeUndefined();
    expect(ticket().secondVendor).toMatchObject({ state: "missed" });
  });

  it("doesn't stand in the failed Ticket's attempts when the Ticket fails for another reason", async () => {
    const { ports, vendor, working, ticket } = await reviewing();
    await ports.agentRunner.fail(vendor()!.runId, "OpenAI is down");
    await ports.agentRunner.fail(vendor()!.runId, "OpenAI is down");

    await ports.agentRunner.fail(working()[0]!.runId, "Claude Code crashed");

    expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
  });
});

describe("a restart of the factory", () => {
  it.each(["second-vendor", "security"])("starts the %s Reviewer again when it went down while that waited to retry its sandbox", async (role) => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const { working, ticket, orderId } = await reviewing({ ports });
    const waiting = working().find((run) => run.request.role === role)!;
    // Another Reviewer, asked again, is the last to start and finishes.
    const backend = working().find((run) => run.request.role === "backend")!;
    await ports.agentRunner.finish(backend.runId, "- [blocking] It loses data.\n\n<verdict>pass</verdict>");
    await ports.agentRunner.failSandbox(waiting.runId, "worktree is locked");
    for (const run of working()) await ports.agentRunner.finish(run.runId, PASS);
    expect(ticket().state).toBe("InReview");

    const restarted = createForeman(ports, { settings: ALLOWED });
    await restarted.ready();

    expect(roles(working())).toEqual([role]);
    await ports.agentRunner.finish(working()[0]!.runId, PASS);
    expect(restarted.orders().find((order) => order.id === orderId)!.tickets[0]!.state).toBe("Done");
  });

  it("tries the second vendor again when it went down between its two tries", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const { vendor, othersPass, order, ticket, foreman, orderId } = await reviewing({ ports, settings: { ...ALLOWED, orderCapUsd: 4 } });
    await othersPass();
    // At its cap the Order holds the second try.
    await ports.agentRunner.reportCost(vendor()!.runId, { inputTokens: 1, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 4 });
    await ports.agentRunner.fail(vendor()!.runId, "OpenAI is down");
    expect(order().hold?.reason).toBe("OrderCap");
    expect(vendor()).toBeUndefined();
    expect(ticket().state).toBe("InReview");
    await foreman.ready();

    const restarted = createForeman(ports, { settings: { ...ALLOWED, orderCapUsd: 4 } });
    await restarted.ready();
    await restarted.execute({ type: "SetOrderCap", orderId, capUsd: 50, from: "ui" });

    const running = ports.agentRunner.runs.filter((run) => ports.agentRunner.state(run.runId) === "Running").map((run) => run.request.role);
    expect(running).toEqual(["second-vendor"]);
  });
});

describe("the owner's Settings for it", () => {
  const change = async (...changes: unknown[]) => {
    const foreman = createForeman(createFakePorts());
    const results = [];
    for (const secondVendor of changes) results.push(await foreman.execute({ type: "UpdateSettings", settings: { secondVendor } as SettingsChange, from: "ui" }));
    return { last: results.at(-1)!, settings: foreman.settings().secondVendor };
  };

  it("keep the model, its prices and the allowed repos, each once", async () => {
    const { settings } = await change({ model: " gpt-6.2-sol ", prices: PRICES }, { repos: [REPO, "Kobikis/Example-App", "local/tools"] });

    expect(settings).toEqual({ model: "gpt-6.2-sol", prices: PRICES, repos: ["Kobikis/Example-App", "local/tools"] });
  });

  it.each([
    [{ model: "gpt-9" }, /needs its prices/],
    [{ prices: { ...PRICES, output: -1 } }, /output price/],
    [{ prices: { input: 1 } }, /cached input price/],
    [{ repos: ["not a repo"] }, /owner\/name/],
    [{ repos: "kobikis/example-app" }, /owner\/name/],
    [{ model: 'x" -c y' }, /model id/],
  ])("refuse %j", async (bad, error) => {
    const { last, settings } = await change({ model: "gpt-6.2-sol", prices: PRICES, repos: [REPO] }, bad);

    expect(last).toEqual({ ok: false, error: expect.stringMatching(error) });
    expect(settings).toEqual({ model: "gpt-6.2-sol", prices: PRICES, repos: [REPO] });
  });
});
