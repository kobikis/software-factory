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
    InboxItemKind | "MergeGate (Delivered branch)" | "SandboxBuildFailed (a repo's image)" | "FailedTicket (a repeated conflict)" | "FailedTicket (the same failing tests)",
    { item: InboxItem; shows: string[]; controls: string[] }
  >
> = {
  SpecGate: {
    item: { ...base, id: "i1", kind: "SpecGate", title: "Approve the spec: Dark mode", spec: { ticketId: "7", url: "https://example.com/7", title: "Dark mode", body: "## Acceptance criteria" } },
    shows: ["Spec (Ticket #7)", "Acceptance criteria"],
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
  CredentialRequest: {
    item: { ...base, id: "i11", kind: "CredentialRequest", title: "Real credentials", runId: "r5", targetRepo: "kobikis/turncall", secrets: ["STRIPE_KEY"], reason: "To run the migration." },
    shows: ["Production tier", "STRIPE_KEY", "Why: To run the migration."],
    controls: ["Approve", "Deny…"],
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
  AssistantAction: {
    item: { id: "i15", openedAt: base.openedAt, kind: "AssistantAction", title: "Approve the Assistant's action", taskId: "t1", actionId: "a1", action: { kind: "send", target: "dana@example.com", summary: "Send a message", body: "Friday works." } },
    shows: ["The Assistant would send this (dana@example.com)", "Friday works."],
    controls: ["Approve", "Reject…"],
  },
  OrderSuggestion: {
    item: { id: "i16", openedAt: base.openedAt, kind: "OrderSuggestion", title: "The Assistant suggests an Order", taskId: "t2", suggestionId: "s1", suggestion: { request: "Fix the CSV export", targetRepo: "kobikis/turncall", reason: "An email asked." } },
    shows: ["Why: An email asked.", "Request", "Fix the CSV export", "Target Repo"],
    // The rewrite's Target Repo fields can take more repos, for a multi-repo Order.
    controls: ["Add a Target Repo", "Start Order", "Dismiss…"],
  },
  AssistantSkill: {
    item: {
      id: "i21",
      openedAt: base.openedAt,
      kind: "AssistantSkill",
      title: "Proposed Assistant Skill: flight-check",
      taskId: "t3",
      name: "flight-check",
      description: "Checks TLV–BKK fares for June.",
      skill: "---\nname: flight-check\ndescription: Checks TLV–BKK fares for June.\n---\nList the **three** cheapest.\n",
    },
    shows: ["flight-check", "Checks TLV–BKK fares for June.", "List the **three** cheapest.", "Nothing reaches the Skill Library unless you approve"],
    controls: ["Approve", "Reject…"],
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
  Schedule: {
    item: { id: "i20", openedAt: base.openedAt, kind: "Schedule", title: "Approve a schedule: every Monday at 08:00", scheduleId: "s1", text: "Summarise my mail", rule: { kind: "weekly", days: ["mon"], time: "08:00" }, timeZone: "Asia/Jerusalem", from: "slack" },
    shows: ["Summarise my mail", "every Monday at 08:00 (Asia/Jerusalem)", "Asked for in Slack", "It never runs until you approve"],
    controls: ["Approve", "Reject…"],
  },
  Watch: {
    item: {
      id: "i21",
      openedAt: base.openedAt,
      kind: "Watch",
      title: "Approve a watch: Invoices from Dana",
      watchId: "w1",
      name: "Invoices from Dana",
      source: { kind: "mail", query: "from:dana@x.com subject:invoice" },
      then: { kind: "ask", instruction: "summarise it" },
      from: "telegram",
    },
    shows: ["Looks at Gmail: from:dana@x.com subject:invoice", "Then: ask the Assistant: summarise it", "Asked for in Telegram", "never checked until you approve"],
    controls: ["Approve", "Reject…"],
  },
  UnknownSender: {
    item: { id: "i19", openedAt: base.openedAt, kind: "UnknownSender", title: "Slack user UCOLLEAGUE tried to use the factory from Slack", channel: "slack", senderId: "UCOLLEAGUE", senderLabel: "Slack user UCOLLEAGUE" },
    shows: ["Slack user UCOLLEAGUE ( UCOLLEAGUE ) tried to ask the Assistant or change the factory from Slack", "nothing ran", "at most once a day"],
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

  it("shows a GitHub action field by field, with its text whole as it would be posted (ADR-0015)", () => {
    const body = "Thanks for the report.\n\n  Fixed in #14 & <released>.";
    const comment = {
      ...SAMPLES.AssistantAction.item,
      title: "Approve the Assistant's action: Reply on the crash issue",
      action: { kind: "create", target: "octo-org/widgets#12", summary: "Reply on the crash issue", body, github: { op: "comment", repo: "octo-org/widgets", number: 12, body } },
    } as InboxItem;
    const html = renderToStaticMarkup(createElement(ItemDetail, { item: comment, orders: [order], onResolved: () => {} }));

    expect(render(comment)).toContain("The Assistant would comment on a GitHub issue or pull request. Nothing is posted unless you approve; then the factory posts exactly this, once.");
    const fields = /<dl aria-label="What would be posted"[^>]*>(.*?)<\/dl>/s.exec(html)?.[1] ?? "";
    expect([...fields.matchAll(/<dt[^>]*>(.*?)<\/dt>\s*<dd[^>]*>(.*?)<\/dd>/gs)].map(([, term, value]) => [term, value])).toEqual([
      ["Repo", "octo-org/widgets"],
      ["Issue or PR", "#12"],
    ]);
    expect(html).toContain('data-testid="github-text"');
    expect(/data-testid="github-text">(.*?)<\/div>/s.exec(html)?.[1]).toBe("Thanks for the report.\n\n  Fixed in #14 &amp; &lt;released&gt;.");
    expect(buttons(comment).filter((label) => label !== "Copy")).toEqual(["Approve", "Reject…"]);

    const issue = {
      ...comment,
      action: { kind: "create", target: "octo-org/gadgets", summary: "Open an issue", body: "", github: { op: "open-issue", repo: "octo-org/gadgets", title: "Docs say v1", body: "" } },
    } as InboxItem;
    const issueHtml = renderToStaticMarkup(createElement(ItemDetail, { item: issue, orders: [order], onResolved: () => {} }));
    const issueFields = /<dl aria-label="What would be posted"[^>]*>(.*?)<\/dl>/s.exec(issueHtml)?.[1] ?? "";
    expect([...issueFields.matchAll(/<dt[^>]*>(.*?)<\/dt>\s*<dd[^>]*>(.*?)<\/dd>/gs)].map(([, term, value]) => [term, value])).toEqual([
      ["Repo", "octo-org/gadgets"],
      ["Title", "Docs say v1"],
      ["Text", "None"],
    ]);
    expect(issueHtml).not.toContain('data-testid="github-text"');
  });

  it("shows a resolved item read-only, saying where it was resolved and how", () => {
    const item: InboxItem = { ...SAMPLES.OrderCap.item, resolution: { outcome: "Rejected", at: base.openedAt, from: "slack", comment: "Too dear." } } as InboxItem;

    expect(render(item)).toContain("Resolved in Slack : Stopped:");
    expect(render(item)).toContain("Too dear.");
    expect(buttons(item)).toEqual([]);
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

  it("renders an Onboarding summary, an Order suggestion's reason and a Credential request's reason as Markdown, safely", () => {
    for (const item of [
      { ...SAMPLES.Onboarding.item, summary: `Added **docs/agents/run-recipe.md**. ${HOSTILE}` },
      { ...SAMPLES.OrderSuggestion.item, suggestion: { ...(SAMPLES.OrderSuggestion.item as Extract<InboxItem, { kind: "OrderSuggestion" }>).suggestion, reason: `An **email** asked. ${HOSTILE}` } },
      { ...SAMPLES.CredentialRequest.item, reason: `To run the **migration**. ${HOSTILE}` },
    ] as InboxItem[]) {
      const page = html(item);
      expect(page, item.kind).toMatch(/<strong[^>]*>(docs\/agents\/run-recipe.md|email|migration)<\/strong>/);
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

  it("links only http, https and mailto addresses in a spec, whoever wrote it", () => {
    const spec = SAMPLES.SpecGate.item as Extract<InboxItem, { kind: "SpecGate" }>;
    const page = html({ ...spec, spec: { ...spec.spec, body: `## Notes\n\n[the RFC](https://example.com/rfc) ${HOSTILE}` } });
    expect(page).toContain('<a href="https://example.com/rfc" target="_blank" rel="noopener noreferrer"');
    expectSafe(page);
  });
});
