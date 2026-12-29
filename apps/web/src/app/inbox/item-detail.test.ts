import type { DeliveredBranch, InboxItem, InboxItemKind, OrderView } from "@software-factory/foreman";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ItemDetail } from "./item-detail";

// One item of every kind, drawn as the Inbox's detail pane draws it: each
// shows what its kind holds and the controls INBOX_RESOLUTION gives it, with
// the labels from inbox.ts.

const base = { openedAt: "2026-12-04T10:00:00.000Z", orderId: "o1" };
const order = { id: "o1", request: "Add a dark mode toggle", targetRepo: "kobikis/turncall", targetRepos: ["kobikis/turncall"], tickets: [] } as unknown as OrderView;
const delivered: DeliveredBranch = {
  branch: "factory/order-71c2a0e4",
  folder: "/code/notes",
  defaultBranch: "main",
  mergeCommand: "git merge factory/order-71c2a0e4",
  stat: " a.ts | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)",
  patch: "diff --git a/a.ts b/a.ts",
  patchTruncated: false,
};
const holdout = { passed: 3, scenarioCount: 3, results: [{ scenarioId: "H1", passed: true, evidence: "Saw the toggle." }] };
const cost = { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 4.1 };

/** For each kind: a sample item, text its detail must show, and its controls' labels. */
const SAMPLES: Readonly<
  Record<
    InboxItemKind | "SpecGate (a small Order)" | "MergeGate (Delivered branch)" | "SandboxBuildFailed (a repo's image)" | "ReadinessFailed (its app)" | "ReadinessFailed (it couldn't run)" | "FailedTicket (a repeated conflict)" | "FailedTicket (the same failing tests)",
    { item: InboxItem; shows: string[]; controls: string[] }
  >
> = {
  SpecGate: {
    item: { ...base, id: "i1", kind: "SpecGate", title: "Approve the spec: Dark mode", spec: { ticketId: "7", url: "https://example.com/7", title: "Dark mode", body: "## Acceptance criteria" } },
    shows: ["Spec (Ticket #7)", "Acceptance criteria"],
    controls: ["Approve", "Reject…"],
  },
  "SpecGate (a small Order)": {
    item: {
      ...base,
      id: "i1s",
      kind: "SpecGate",
      title: "Approve the spec: Dark mode",
      spec: { ticketId: "7", url: "https://example.com/7", title: "Dark mode", body: "## Out of scope" },
      plannedTicket: { key: "T1", repo: "kobikis/turncall", title: "Header toggle", body: "A toggle in the header.\n\n- Every page turns **dark**.", roles: ["frontend", "backend"], risk: "medium", areas: ["ui", "api"], touches: [], blockedBy: [] },
    },
    shows: ["Small Order", "starts with no further PM Run", "Header toggle", "A toggle in the header.", "Roles", "frontend, backend", "Risk", "medium", "Areas", "ui, api", "Out of scope"],
    controls: ["Approve", "Reject…"],
  },
  Question: {
    item: { ...base, id: "i2", kind: "Question", title: "Should the CSV include deleted rows?", ticketId: "2", runId: "r1", preamble: "They are soft-deleted.", questions: [{ question: "Include them?", recommendedAnswer: "No." }] },
    shows: ["Ticket #2", "They are soft-deleted.", "Include them?", "Recommended: No."],
    controls: ["Send answer"],
  },
  SeamCheck: {
    item: { ...base, id: "i3", kind: "SeamCheck", title: "Answer the PM's seam check", runId: "r2", questions: [{ question: "Which seam?" }] },
    shows: ["Which seam?"],
    controls: ["Send answer"],
  },
  Onboarding: {
    item: { ...base, id: "i4", kind: "Onboarding", title: "Onboard kobikis/turncall", targetRepo: "kobikis/turncall", pullRequest: { number: "3", url: "https://example.com/pr/3" }, summary: "Added docs/agents/run-recipe.md. No tests found." },
    shows: ["Onboarding PR #3", "Added docs/agents/run-recipe.md. No tests found."],
    controls: ["Approve", "Reject…"],
  },
  BrainChange: {
    item: { ...base, id: "i5", kind: "BrainChange", title: "Approve a decision", proposal: { kind: "decision", title: "Use SQLite", text: "We use SQLite.\nAlways." }, proposedBy: { runId: "r3", role: "backend" } },
    shows: ["Proposed by the BACKEND Run", "decisions/", "We use SQLite.", "Always."],
    controls: ["Approve", "Reject…"],
  },
  OrderCap: {
    item: { ...base, id: "i6", kind: "OrderCap", title: "Continue past the $1.00 cap?", costUsd: 2.5, capUsd: 1 },
    shows: ["$2.50", "$1.00 cap"],
    controls: ["Continue", "Stop…"],
  },
  MonthlyCeiling: {
    item: { id: "i7", openedAt: base.openedAt, kind: "MonthlyCeiling", title: "New Runs are paused", month: "2026-12", costUsd: 101, ceilingUsd: 100 },
    shows: ["$101.00", "2026-12", "$100.00 ceiling"],
    controls: ["Continue", "Stay paused…"],
  },
  FailedTicket: {
    item: { ...base, id: "i8", kind: "FailedTicket", title: "Ticket #4 failed", ticketId: "4", attempts: [{ runId: "r4", attempt: 1, reason: "Tests failed." }] },
    shows: ["Attempt 1:", "Tests failed."],
    controls: ["Retry", "Take over…"],
  },
  "FailedTicket (a repeated conflict)": {
    item: {
      ...base,
      id: "i8c",
      kind: "FailedTicket",
      title: "Ticket #4 stopped: Persist the choice (the same conflict twice in a row)",
      ticketId: "4",
      attempts: [{ runId: "r4", attempt: 1, reason: "Its conflict pass ended with the branch still conflicting." }],
      repeated: { kind: "conflict", subject: ["src/theme.ts"], reason: "Its conflict pass ended with the branch still conflicting." },
    },
    shows: ["Two conflict passes in a row left the branch conflicting with the Integration Branch in the same files: src/theme.ts.", "Attempt 1:"],
    controls: ["Retry anyway", "Resolve the conflict", "Take over…"],
  },
  "FailedTicket (the same failing tests)": {
    item: {
      ...base,
      id: "i8t",
      kind: "FailedTicket",
      title: "Ticket #4 stopped: Persist the choice (the same failing tests twice in a row)",
      ticketId: "4",
      attempts: [
        { runId: "r4", attempt: 1, reason: "Tests still failing." },
        { runId: "r5", attempt: 2, reason: "Tests still failing." },
      ],
      repeated: { kind: "tests", subject: ["tests/test_a.py::test_b"], reason: "Tests still failing." },
    },
    shows: ["Two attempts in a row ended with the same tests failing: tests/test_a.py::test_b.", "Attempt 2:"],
    controls: ["Retry anyway", "Take over…"],
  },
  VerifyingEscalation: {
    item: { ...base, id: "i9", kind: "VerifyingEscalation", title: "Verifying keeps failing", failedRounds: 3, passed: 1, scenarioCount: 3 },
    shows: ["3 Verifying rounds failed", "1 of 3 Holdout Scenarios"],
    controls: ["Try again", "Stop…"],
  },
  VerifierFailed: {
    item: { ...base, id: "i10", kind: "VerifierFailed", title: "The Verifier failed", round: 2, attempts: 3, reason: "No boot section." },
    shows: ["round 2", "3 failed attempts", "No boot section."],
    controls: ["Retry", "Stop…"],
  },
  IssueRequest: {
    item: {
      ...base,
      id: "i10q",
      kind: "IssueRequest",
      title: "File 2 issues in kobikis/turncall for Ticket #4: Write the ADR",
      ticketId: "4",
      runId: "r4",
      targetRepo: "kobikis/turncall",
      issues: [
        { title: "Move to the new model", body: "The old one is **deprecated**.", labels: ["enhancement"] },
        { title: "Record to S3", body: "Skips a copy.", labels: ["needs-triage"] },
      ],
      filed: [{ id: "586", title: "Move to the new model", url: "https://example.com/586" }],
    },
    shows: ["exactly as shown", "Move to the new model", "The old one is **deprecated**.", "enhancement", "Record to S3", "Already filed: #586"],
    controls: ["File them", "Don't file…"],
  },
  SpecConflict: {
    item: {
      ...base,
      id: "i10s",
      kind: "SpecConflict",
      title: "Keep or change the spec: Add a dark mode toggle",
      round: 1,
      scenarioId: "H2",
      point: "The dark theme applies only to signed-in visitors.",
      evidence: "Signed out, the toggle does nothing.",
      fix: { title: "Dark mode when signed out", body: "It should turn the page dark.", roles: ["frontend"], targetRepo: "kobikis/turncall" },
    },
    shows: ["H2", "only to signed-in visitors", "Signed out, the toggle does nothing.", "Dark mode when signed out"],
    controls: ["Keep the spec", "Change the spec…"],
  },
  CredentialRequest: {
    item: { ...base, id: "i11", kind: "CredentialRequest", title: "Real credentials", runId: "r5", targetRepo: "kobikis/turncall", secrets: ["STRIPE_KEY"], reason: "To run the migration." },
    shows: ["Production tier", "STRIPE_KEY", "Why: To run the migration."],
    controls: ["Approve", "Deny…"],
  },
  McpAsk: {
    item: {
      ...base,
      id: "i30",
      kind: "McpAsk",
      title: "Approve create_note on notes for the BACKEND Implementer on Ticket #12: Dark mode toggle",
      runId: "r9",
      ticketId: "12",
      role: "backend",
      connection: "notes",
      url: "https://mcp.notes.example/mcp",
      tool: "create_note",
      args: { title: "Weekly plan", body: "<img src=x onerror=alert(1)>" },
    },
    shows: ["Nothing is sent unless you approve", "Connection", "notes", "Server", "mcp.notes.example", "Tool", "create_note", "Arguments", "&quot;title&quot;: &quot;Weekly plan&quot;", "&lt;img src=x onerror"],
    controls: ["Approve", "Reject…"],
  },
  PlanLimit: {
    item: { id: "i12", openedAt: base.openedAt, kind: "PlanLimit", title: "Claude's plan limit was reached", resetsAt: "2026-12-04T15:45:00.000Z", resetKnown: false, message: "You've hit your limit", orderIds: ["o1"] },
    shows: ["You've hit your limit", "a guess"],
    controls: ["Resume now", "Keep waiting…"],
  },
  ClaudeAccount: {
    item: {
      id: "i22",
      openedAt: base.openedAt,
      kind: "ClaudeAccount",
      title: "Claude's account refused the work: its credit ran out. 1 Order is held until you resume.",
      refusal: "credit",
      message: "Credit balance is too low",
      orderIds: ["o1"],
    },
    shows: ["Credit balance is too low", "credit ran out", "Claude Console", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "Factory settings → Claude for the factory", "Opened"],
    controls: ["Resume", "Stop…"],
  },
  MergeGate: {
    item: { ...base, id: "i13", kind: "MergeGate", title: "Merge Dark mode into main", pullRequest: { number: "18", url: "https://example.com/pr/18" }, changeSize: { files: 4, insertions: 120, deletions: 14 }, checks: [{ name: "CI / e2e", state: "passed" }], holdout, cost },
    shows: ["Checks", "1 of 1 Check passed", "Holdout Scenarios", "3 of 3 Holdout Scenarios passed", "Change", "+120 −14 · 4 files", "CI / e2e", "Saw the toggle.", "PR #18", "Cost: $4.10 estimated"],
    controls: ["Merge", "Reject…"],
  },
  "MergeGate (Delivered branch)": {
    item: { ...base, id: "i14", kind: "MergeGate", title: "Merge Dark mode into main", pullRequest: { number: delivered.branch, url: "", delivered }, checks: [{ name: "local tests", state: "passed" }], holdout, cost },
    shows: ["Delivered branch", "/code/notes", "git merge factory/order-71c2a0e4", "Copy", "+1", "−1", "1 file changed", "Patch"],
    controls: ["Done", "Reject…"],
  },
  CreateRepo: {
    item: { ...base, id: "i17", kind: "CreateRepo", title: "kobikis/new doesn't exist on GitHub", targetRepo: "kobikis/new" },
    shows: ["kobikis/new", "a private repo"],
    controls: ["Create", "Cancel…"],
  },
  DeliveryRefused: {
    item: { ...base, id: "i18", kind: "DeliveryRefused", title: "Let the factory deliver", branch: "factory/order-1", reason: "It is checked out.", tries: 2, nextTryAt: "2026-12-04T10:05:00.000Z" },
    shows: ["factory/order-1", "2 tries", "It is checked out.", "tries again at"],
    controls: ["Try now", "Stop…"],
  },
  PostMergeChecks: {
    item: {
      ...base,
      id: "i40",
      kind: "PostMergeChecks",
      title: "kobikis/api's Checks failed on main after merging Export",
      targetRepo: "kobikis/api",
      pullRequest: { number: "7", url: "https://github.com/kobikis/api/pull/7" },
      checks: [{ name: "publish image", state: "failed" }],
      waiting: ["kobikis/web"],
    },
    shows: ["PR #7", "kobikis/api", "publish image", "kobikis/web"],
    controls: ["Go on", "Stop…"],
  },
  ReadinessFailed: {
    item: {
      ...base,
      id: "i41",
      kind: "ReadinessFailed",
      title: "kobikis/api isn't ready to build on: its tests fail",
      targetRepo: "kobikis/api",
      part: "tests",
      problem: "its tests fail",
      command: "npm ci && npm test",
      commit: "0123456789abcdef0123456789abcdef01234567",
      output: "1 test failed: header",
    },
    shows: ["npm ci && npm test", "0123456789ab", "It was tried twice.", "End of the output", "1 test failed: header", "Check again reads the default branch afresh"],
    controls: ["Check again", "Go on anyway…"],
  },
  "ReadinessFailed (its app)": {
    item: {
      ...base,
      id: "i43",
      kind: "ReadinessFailed",
      title: "kobikis/api isn't ready to build on: its app didn't come up",
      targetRepo: "kobikis/api",
      part: "app",
      problem: "its app didn't come up",
      command: "npm start",
      reason: "Seed failed (exit 1)",
      missingSecrets: ["DATABASE_URL"],
      commit: "0123456789abcdef0123456789abcdef01234567",
      output: "relation users does not exist",
    },
    shows: ["npm start", "didn't come up", "0123456789ab", "its Seed failed (exit 1)", "It was tried twice.", "no dev value for", "DATABASE_URL", "End of the output", "relation users does not exist"],
    controls: ["Check again", "Go on anyway…"],
  },
  "ReadinessFailed (it couldn't run)": {
    item: {
      ...base,
      id: "i42",
      kind: "ReadinessFailed",
      title: "kobikis/api couldn't be checked: the sandbox couldn't start",
      targetRepo: "kobikis/api",
      part: "tests",
      problem: "the sandbox couldn't start",
      notRun: true,
      error: "Cannot connect to the Docker daemon.",
    },
    shows: ["isn't the repo's doing", "Cannot connect to the Docker daemon."],
    controls: ["Check again", "Go on anyway…"],
  },
  SandboxGatewayDown: {
    item: {
      ...base,
      id: "i21",
      kind: "SandboxGatewayDown",
      title: "The sandbox gateway is down: the PM Run didn't start",
      runId: "r9",
      role: "pm",
      reason: "The sandbox gateway isn't running, so the Run was not started: Docker is down.",
    },
    shows: ["The sandbox gateway isn't running, so the Run was not started: Docker is down."],
    controls: ["Retry", "Stop…"],
  },
  SandboxBuildFailed: {
    item: {
      id: "i23",
      openedAt: base.openedAt,
      kind: "SandboxBuildFailed",
      title: "The sandbox base image failed to build. Every Run waits until you retry.",
      image: "software-factory-sandbox:0123456789ab",
      error: "docker build exited with code 1.",
      logTail: "#7 [4/9] RUN apt-get install -y gh\n#7 ERROR: process did not complete successfully: exit code: 100",
    },
    shows: [
      "The factory couldn't build its sandbox base image software-factory-sandbox:0123456789ab: docker build exited with code 1.",
      "Every Run waits until it's built",
      "End of the build log",
      "#7 ERROR: process did not complete successfully: exit code: 100",
      "Retry builds the base image again",
    ],
    controls: ["Retry"],
  },
  "SandboxBuildFailed (a repo's image)": {
    item: {
      id: "i24",
      openedAt: base.openedAt,
      kind: "SandboxBuildFailed",
      title: "kobikis/turncall's Repo image failed to build. Its Runs wait until you retry or use the base image.",
      targetRepo: "kobikis/turncall",
      dockerfileHash: "0123456789abcdef",
      image: "sandcastle:kobikis-turncall-0123456789ab",
      error: "docker build exited with code 1.",
      logTail: "#6 9.87 E: Unable to locate package postgresql-15-pgvector",
    },
    shows: [
      "The factory couldn't build kobikis/turncall's Repo image sandcastle:kobikis-turncall-0123456789ab from .sandcastle/Dockerfile on its default branch: docker build exited with code 1.",
      "Its Runs wait until it's built",
      "End of the build log",
      "E: Unable to locate package postgresql-15-pgvector",
      "Use the base image runs the repo's Runs on the base image until that file changes.",
    ],
    controls: ["Retry", "Use the base image…"],
  },
  SandboxDockerfileOldForm: {
    item: {
      id: "i25",
      openedAt: base.openedAt,
      kind: "SandboxDockerfileOldForm",
      title: "kobikis/turncall's .sandcastle/Dockerfile needs converting to the short form. Its Runs wait until you convert it or use the base image.",
      targetRepo: "kobikis/turncall",
      dockerfileHash: "0123456789abcdef",
      problem: "its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE",
    },
    shows: [
      "The factory won't build .sandcastle/Dockerfile on kobikis/turncall's default branch: it isn't in the short form (its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE).",
      "Its Runs wait until then, and none counts as a failed attempt.",
      "The short form ARG FACTORY_BASE_IMAGE FROM ${FACTORY_BASE_IMAGE}",
      "USER root RUN apt-get update",
      "How to write .sandcastle/Dockerfile (docs: Sandbox images)",
      "Check again reads .sandcastle/Dockerfile from the default branch again",
    ],
    controls: ["Check again", "Use the base image…"],
  },
  RunFailed: {
    item: {
      ...base,
      id: "i22",
      kind: "RunFailed",
      title: "The PM Run failed while grilling: Add a dark mode toggle",
      step: "grilling",
      runId: "r10",
      role: "pm",
      reason: "claude-code exited with code 1: the agent crashed",
      lastActivity: [
        { kind: "text", text: "Reading the header.", at: "2026-12-04T09:59:00.000Z" },
        { kind: "toolCall", name: "Read", args: "src/header.tsx", at: "2026-12-04T09:59:30.000Z" },
      ],
    },
    shows: ["claude-code exited with code 1: the agent crashed", "Last activity", "Said: Reading the header.", "Read src/header.tsx", "grilling carries on from its conversation"],
    controls: ["Retry", "Abandon…"],
  },
  UnknownSender: {
    item: { id: "i19", openedAt: base.openedAt, kind: "UnknownSender", title: "Slack user UCOLLEAGUE tried to use the factory from Slack", channel: "slack", senderId: "UCOLLEAGUE", senderLabel: "Slack user UCOLLEAGUE" },
    shows: ["Slack user UCOLLEAGUE ( UCOLLEAGUE ) tried to change the factory from Slack", "nothing ran", "at most once a day"],
    controls: ["Got it", "Dismiss…"],
  },
};

/** The page's text, without tags, as a reader sees it. */
function render(item: InboxItem): string {
  const html = renderToStaticMarkup(createElement(ItemDetail, { item, orders: [order], onResolved: () => {} }));
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

/** The labels of the buttons the detail draws, key hints left out. */
function buttons(item: InboxItem): string[] {
  const html = renderToStaticMarkup(createElement(ItemDetail, { item, orders: [order], onResolved: () => {} }));
  return [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, inner]) =>
    inner!.replace(/<kbd[^>]*>.*?<\/kbd>/g, "").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").trim(),
  );
}

describe("the Inbox's detail pane", () => {
  for (const [kind, { item, shows, controls }] of Object.entries(SAMPLES)) {
    it(`shows a ${kind} item with its own detail and controls`, () => {
      const text = render(item);
      expect(text).toContain(item.title);
      for (const words of shows) expect(text).toContain(words);
      expect(buttons(item).filter((label) => label !== "Copy")).toEqual(controls);
    });
  }

  it("shows a resolved item read-only, saying where it was resolved and how", () => {
    const item: InboxItem = { ...SAMPLES.OrderCap.item, resolution: { outcome: "Rejected", at: base.openedAt, from: "slack", comment: "Too dear." } } as InboxItem;

    expect(render(item)).toContain("Resolved in Slack : Stopped:");
    expect(render(item)).toContain("Too dear.");
    expect(buttons(item)).toEqual([]);
  });

  it("names the tags a Brain lesson asked for that the factory doesn't know", () => {
    const lesson = { kind: "lesson", title: "Free the port", text: "Always.", audience: ["verifier"], areas: ["all"] };
    const item = { ...SAMPLES.BrainChange.item, proposal: { ...lesson, unknownTags: { audience: [], areas: ["sandbox", "ports"] } } } as InboxItem;

    expect(render(item)).toContain('Left out, as the factory has no such tag: areas "sandbox", "ports". Check who reads it and its areas before you approve.'.replaceAll('"', "&quot;"));
    // A lesson saved before the factory kept them.
    expect(render({ ...item, proposal: lesson } as InboxItem)).not.toContain("Left out");
  });

  it("shows a lesson to retire with its whole text as removed, why, and what approving does", () => {
    const item = {
      ...SAMPLES.BrainChange.item,
      proposal: { kind: "lesson", title: "Free the port", retires: "2026-11-01-free-the-port", text: "Fixed in **#12**." },
      proposedBy: { runId: "r9", role: "retro" },
      diff: { path: "lessons/2026-11-01-free-the-port.md", lines: [{ kind: "removed", text: "# Free the port" }, { kind: "removed", text: "Kill what holds it." }] },
    } as InboxItem;
    const text = render(item);

    expect(text).toContain("Proposed by the RETRO Run. Approving deletes this lesson from the Brain: its page and its line in the lessons index. No later Run gets it; git keeps its history.");
    expect(text).not.toContain("Approving writes it to");
    expect(text).toMatch(/Why: Fixed in #12 ?\./);
    expect(text).toContain("Removed: # Free the port");
    expect(text).toContain("Removed: Kill what holds it.");
    expect(buttons(item).filter((label) => label !== "Copy")).toEqual(["Approve", "Reject…"]);
  });

  it("shows an issue for the factory's own repo with its exact title and text, the repo, and that anyone may be able to read it", () => {
    const proposal = { kind: "factory-issue", title: "Ask a Run again", text: "The factory **drops** a proposal.\n\n- It could ask.", repo: "kobikis/software-factory" };
    const item = { ...SAMPLES.BrainChange.item, proposal, proposedBy: { runId: "r9", role: "retro" } } as InboxItem;
    const html = renderToStaticMarkup(createElement(ItemDetail, { item, orders: [order], onResolved: () => {} }));

    expect(render(item)).toContain("Proposed by the RETRO Run. Approving opens an issue in kobikis/software-factory, labelled needs-triage, with exactly the title and text below. It starts no work.");
    expect(render(item)).toContain("Anyone may be able to read it, so check that it says nothing private.");
    expect(html).toContain(">Ask a Run again</");
    // As it will be posted, not rendered.
    expect(html).toContain("The factory **drops** a proposal.\n\n- It could ask.</pre>");
    expect(buttons(item).filter((label) => label !== "Copy")).toEqual(["Approve", "Reject…"]);

    expect(render({ ...item, proposal: { ...proposal, lesson: "2026-11-01-x" }, openedIssue: "https://github.com/kobikis/software-factory/issues/9" } as InboxItem)).toContain(
      "The issue is open: https://github.com/kobikis/software-factory/issues/9. Approving again only marks the lesson 2026-11-01-x with it.",
    );
  });

  it("shows a Brain change to an existing page as a line diff, kept, removed and added lines marked", () => {
    const item = {
      ...SAMPLES.BrainChange.item,
      proposal: { kind: "preference", text: "Spaces" },
      diff: {
        path: "preferences.md",
        lines: [
          { kind: "same", text: "# Preferences" },
          { kind: "removed", text: "- Tabs" },
          { kind: "added", text: "- Spaces" },
        ],
      },
    } as InboxItem;
    const html = renderToStaticMarkup(createElement(ItemDetail, { item, orders: [order], onResolved: () => {} }));

    expect([...html.matchAll(/data-diff="(\w+)"/g)].map(([, kind]) => kind)).toEqual(["same", "removed", "added"]);
    expect(html).toContain('aria-label="Changes to preferences.md"');
    expect(render(item)).toContain("Removed: - Tabs");
    expect(render(item)).toContain("Added: - Spaces");
  });
});

describe("agent prose in the Inbox's detail pane", () => {
  const html = (item: InboxItem) => renderToStaticMarkup(createElement(ItemDetail, { item, orders: [order], onResolved: () => {} }));
  /** A hostile line an agent may have copied from what it read: a tracking pixel, a javascript: link, raw HTML. */
  const HOSTILE = "![pixel](https://evil.example/p.png) [run me](javascript:alert(1)) <img src=x onerror=alert(1)>";
  const expectSafe = (page: string) => {
    expect(page).not.toContain("<img");
    expect(page).not.toContain("javascript:");
    expect(page).not.toContain("evil.example");
    expect(page).toContain("&lt;img src=x");
  };

  it("renders an agent's question, its preamble and recommended answer as Markdown, safely", () => {
    const page = html({
      ...SAMPLES.Question.item,
      preamble: `Rows are **soft-deleted**. ${HOSTILE}`,
      questions: [{ question: "Include `deleted_at` rows? See [the schema](https://example.com/schema).", recommendedAnswer: "- No\n- Unless *asked*" }],
    } as InboxItem);
    expect(page).toMatch(/<strong[^>]*>soft-deleted<\/strong>/);
    expect(page).toMatch(/<code[^>]*>deleted_at<\/code>/);
    expect(page).toContain('<a href="https://example.com/schema" target="_blank" rel="noopener noreferrer"');
    expect(page).toMatch(/Recommended:[\s\S]*<ul[^>]*>[\s\S]*<em>asked<\/em>/);
    expectSafe(page);
  });

  it("renders an Onboarding summary and a Credential request's reason as Markdown, safely", () => {
    for (const item of [
      { ...SAMPLES.Onboarding.item, summary: `Added **docs/agents/run-recipe.md**. ${HOSTILE}` },
      { ...SAMPLES.CredentialRequest.item, reason: `To run the **migration**. ${HOSTILE}` },
    ] as InboxItem[]) {
      const page = html(item);
      expect(page, item.kind).toMatch(/<strong[^>]*>(docs\/agents\/run-recipe.md|migration)<\/strong>/);
      expectSafe(page);
    }
  });

  it("renders the Verifier's Holdout evidence as Markdown, safely", () => {
    const gate = SAMPLES.MergeGate.item as Extract<InboxItem, { kind: "MergeGate" }>;
    const page = html({
      ...gate,
      holdout: { ...gate.holdout, boot: { passed: true, evidence: "`npm start` answered on **:3000**" }, results: [{ scenarioId: "H1", passed: true, evidence: `Saw the **toggle**. ${HOSTILE}` }] },
    });
    expect(page).toMatch(/<strong[^>]*>toggle<\/strong>/);
    expect(page).toMatch(/<code[^>]*>npm start<\/code>/);
    expectSafe(page);
  });

  it("says an Order is small only at the Gate of one that is", () => {
    expect(html(SAMPLES.SpecGate.item)).not.toMatch(/small Order|Roles|Risk/i);
  });

  it("shows a small Order's Ticket as safely as its spec, and says when it names no areas", () => {
    const gate = SAMPLES["SpecGate (a small Order)"].item as Extract<InboxItem, { kind: "SpecGate" }>;
    const page = html({ ...gate, plannedTicket: { ...gate.plannedTicket!, body: `[the RFC](https://example.com/rfc) ${HOSTILE}`, areas: [] } });
    expect(page).toContain('<a href="https://example.com/rfc" target="_blank" rel="noopener noreferrer"');
    expect(page).toContain("none named");
    expect(html(gate)).toMatch(/turns <strong[^>]*>dark<\/strong>/);
    expectSafe(page);
  });

  it("links only http, https and mailto addresses in a spec, whoever wrote it", () => {
    const spec = SAMPLES.SpecGate.item as Extract<InboxItem, { kind: "SpecGate" }>;
    const page = html({ ...spec, spec: { ...spec.spec, body: `## Notes\n\n[the RFC](https://example.com/rfc) ${HOSTILE}` } });
    expect(page).toContain('<a href="https://example.com/rfc" target="_blank" rel="noopener noreferrer"');
    expectSafe(page);
  });
});
