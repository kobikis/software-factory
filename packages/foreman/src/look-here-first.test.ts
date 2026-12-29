import { describe, expect, it } from "vitest";
import { createForeman, ONBOARDING_FILES, PASS_VERDICT, type DiffCheckResult, type InboxItem } from "./index.ts";
import { CANNED_RUN_RECIPE, cannedVerdict, createFakePorts, type FakePorts } from "./fakes/index.ts";

// "Look here first" (#359): what deserves the owner's attention, at the top of
// the Order's pull request and on its merge Gate, from what the factory records.

const REPO = "kobikis/example-app";
const SCENARIOS = [
  "A visitor who switches to dark mode still sees it after reloading the page.",
  "A visitor whose system prefers dark colours sees the dark theme on their first visit.",
  "Switching themes never loses text typed into an open form.",
];
const TICKETS = [
  { key: "T1", title: "Header toggle", body: "A toggle.\n\n## Acceptance criteria\n\n- [ ] The toggle turns pages dark\n- [ ] The docs say so", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Theme tokens", body: "Light and dark tokens.", roles: ["frontend"], blockedBy: [] },
];

interface Work {
  readonly summary?: string;
  readonly review?: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly diffCheck?: DiffCheckResult;
}

async function ordered(targetRepo = REPO, ports: FakePorts = createFakePorts({ now: new Date("2026-12-29T10:00:00Z") })) {
  const foreman = createForeman(ports);
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo });
  if (!started.ok) throw new Error(started.error);
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  const last = () => ports.agentRunner.runs.at(-1)!;
  await ports.agentRunner.finish(last().runId, `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish(last().runId, "# Dark mode toggle\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(last().runId, "```json\n" + JSON.stringify(TICKETS) + "\n```");

  /** The Ticket's Implementer finishes this work, and its Reviewers pass it. `{sha}` in the summary is its commit. */
  async function build(title: string, { summary = "Built.", review = "No findings.", files = { [`src/${title.length}.ts`]: "x\n" }, diffCheck }: Work = {}) {
    const ticket = order().tickets.find((candidate) => candidate.title === title)!;
    const branch = `factory/order-${order().id.slice(0, 8)}/ticket-${ticket.id}`;
    const sha = await ports.repo.commit(targetRepo, branch, title, files, order().integrationBranch);
    await ports.agentRunner.finish(ticket.runId!, summary.replaceAll("{sha}", sha), { branch, commits: [sha], ...(diffCheck && { diffCheck }) });
    for (const run of ports.agentRunner.runs.filter(({ runId, request }) => request.readOnly === true && request.ticketId === ticket.id && ports.agentRunner.state(runId) === "Running")) {
      await ports.agentRunner.finish(run.runId, `${review}\n\n${PASS_VERDICT}`);
    }
    return ticket.id;
  }
  const verify = async () => {
    expect(last().request.role).toBe("verifier");
    await ports.agentRunner.finish(last().runId, cannedVerdict(last().request.prompt));
  };
  const gate = () => foreman.inbox().find((item): item is Extract<InboxItem, { kind: "MergeGate" }> => item.kind === "MergeGate")!;
  return { ports, foreman, order, build, verify, gate };
}

const MAP = "```evidence-map\n1. src/toggle.test.ts @ {sha} — turns dark\n2. docs/theme.md @ {sha} — says so\n```";
const FILES = { "src/toggle.test.ts": "test\n", "docs/theme.md": "Dark mode.\n" };

describe("Look here first", () => {
  it("opens the pull request with what the factory knows, each line naming its Ticket, and the Gate shows the same", async () => {
    const { ports, build, verify, gate } = await ordered();
    const toggle = await build("Header toggle", {
      summary: `Added it.\n\n\`\`\`choices\n- Dark is the default for signed-out visitors.\n- Ask @someone about the icon.\n\`\`\`\n\n${MAP}`,
      review: "1. [non-blocking] The icon has no tooltip.\n2. [non-blocking] `theme.ts` repeats a constant.",
      files: FILES,
      diffCheck: { files: 2, findings: [{ rule: "change-too-large", severity: "warn", detail: "912 lines, over 800" }] },
    });
    await build("Theme tokens");
    await verify();

    const [pr] = ports.repoHost.pullRequests;
    expect(pr!.body.startsWith("## Look here first\n")).toBe(true);
    const top = pr!.body.slice(0, pr!.body.indexOf("Add a dark mode toggle"));
    for (const line of [
      `- #${toggle} Header toggle: criterion 2 (The docs say so) is proved by docs/theme.md`,
      `- #${toggle} Header toggle: The icon has no tooltip.`,
      `- #${toggle} Header toggle: \`theme.ts\` repeats a constant.`,
      `- #${toggle} Header toggle: The whole change: too large (912 lines, over 800)`,
      `- #${toggle} Header toggle: Dark is the default for signed-out visitors.`,
      `- #${toggle} Header toggle: Ask @​someone about the icon.`,
    ]) expect(top).toContain(line);
    expect(top).not.toContain("criterion 1");
    expect(gate().lookHereFirst!.map(({ kind }) => kind)).toEqual(["proofs", "findings", "warnings", "choices"]);
    for (const { lines } of gate().lookHereFirst!) for (const line of lines) expect(top).toContain(line);
  });

  it("says so when there is nothing to report", async () => {
    const { ports, build, verify, gate } = await ordered();
    await build("Header toggle", { summary: `Done.\n\n\`\`\`choices\nnone\n\`\`\`\n\n${MAP.replace("docs/theme.md", "src/docs.test.ts")}`, files: { "src/toggle.test.ts": "t\n", "src/docs.test.ts": "t\n" } });
    await build("Theme tokens");
    await verify();

    expect(ports.repoHost.pullRequests[0]!.body).toMatch(/^## Look here first\n\nNothing the factory knows of\.\n/);
    expect(gate().lookHereFirst).toEqual([]);
  });

  it("counts scenarios that are outdated or were set aside, and never names or quotes one", async () => {
    const { ports, foreman, build, order, gate } = await ordered();
    await build("Header toggle", { summary: `Done.\n\n${MAP}`, files: FILES });
    await build("Theme tokens");
    const verdict = [
      { scenario: "H1", passed: false, contradicts_spec: "A toggle.", evidence: `Tried: ${SCENARIOS[0]}`, fix: { title: "x", body: "y" } },
      { scenario: "H2", passed: true, evidence: "Held." },
      { scenario: "H3", passed: true, evidence: "Held." },
    ];
    await ports.agentRunner.finish(order().holdout!.rounds.at(-1)!.runId!, "```json\n" + JSON.stringify(verdict) + "\n```");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    const body = ports.repoHost.pullRequests[0]!.body;
    expect(gate().lookHereFirst![0]).toEqual({ kind: "scenarios", lines: ["1 Holdout Scenario set aside: you kept the spec it contradicts."] });
    expect(body).toContain("1 Holdout Scenario set aside");
    expect(body).not.toMatch(/\bH1\b/);
    expect(body).not.toContain(SCENARIOS[0]);
  });

  it("names the Tickets whose work the repo's tests never checked before review", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-29T10:00:00Z") });
    ports.repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, CANNED_RUN_RECIPE.replace(/## Test\n[^]*?(?=\n## |$)/, ""));
    const { build, verify, gate } = await ordered(REPO, ports);
    const toggle = await build("Header toggle", { summary: `Done.\n\n${MAP}`, files: FILES });
    await build("Theme tokens");
    await verify();

    const skipped = gate().lookHereFirst!.find(({ kind }) => kind === "skipped")!;
    expect(skipped.lines).toHaveLength(2);
    expect(skipped.lines[0]).toBe(`#${toggle} Header toggle: the factory didn't run the repo's tests before review`);
  });

  it("shows at most five lines of a kind, then how many more and where they are", async () => {
    const { ports, build, verify, gate } = await ordered();
    await build("Header toggle", { summary: `Done.\n\n${MAP}`, files: FILES, review: Array.from({ length: 8 }, (_, index) => `${index + 1}. [non-blocking] Finding ${index + 1}.`).join("\n") });
    await build("Theme tokens");
    await verify();

    const findings = gate().lookHereFirst!.find(({ kind }) => kind === "findings")!;
    expect(findings.lines).toHaveLength(5);
    expect(findings.more).toBe(3);
    expect(ports.repoHost.pullRequests[0]!.body).toContain("- and 3 more, in the Tickets' comments");
  });

  it("is up to date when the Order comes back from its Gate, counting only the pass that landed", async () => {
    const { ports, foreman, order, build, verify, gate } = await ordered();
    await build("Header toggle", { summary: `Done.\n\n${MAP}`, files: FILES });
    await build("Theme tokens", { review: "1. [non-blocking] A stray comment." });
    await verify();
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate().id, decision: "reject", backTo: "Building", comment: "Add a tooltip.", from: "ui" });
    await ports.agentRunner.finish(ports.agentRunner.runs.at(-1)!.runId, "```json\n" + JSON.stringify([{ key: "T1", title: "Tooltip", body: "Add it.", roles: ["frontend"], blockedBy: [] }]) + "\n```");
    const id = await build("Tooltip", { review: "1. [non-blocking] The tooltip is long.", files: { "src/tip.ts": "x\n" } });
    await verify();

    expect(ports.repoHost.pullRequests).toHaveLength(1);
    const body = ports.repoHost.pullRequests[0]!.body;
    expect(body).toContain("A stray comment.");
    expect(body).toContain(`- #${id} Tooltip: The tooltip is long.`);
    expect(order().tickets).toHaveLength(3);
  });

  it("is on a Local repo's Gate, which has no pull request", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-29T10:00:00Z"), localReposRoot: "/code" });
    ports.localRepos.add("/code/notes", "local/notes");
    const { build, verify, gate } = await ordered("local/notes", ports);
    await build("Header toggle", { summary: `Done.\n\n${MAP}`, files: FILES, review: "1. [non-blocking] The icon has no tooltip." });
    await build("Theme tokens");
    await verify();

    expect(gate().pullRequest.delivered).toBeDefined();
    expect(gate().lookHereFirst!.find(({ kind }) => kind === "findings")!.lines).toEqual([expect.stringMatching(/Header toggle: The icon has no tooltip\.$/)]);
  });
});
