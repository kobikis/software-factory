import { describe, expect, it } from "vitest";
import type { Check, InboxItem, OrderView } from "./index.ts";
import {
  brainChangeDestination,
  changeSize,
  changeSizeText,
  mergeGateChangeSize,
  checksSummary,
  holdoutSummary,
  INBOX_FILTERS,
  INBOX_SIDES,
  inboxFilterShows,
  inboxItemSubject,
  isInboxFilter,
  newestFirst,
  resolutionSummary,
} from "./inbox-view.ts";
import { INBOX_OUTCOME_WORDS, MERGE_GATE_RETURN_LABELS, rejectionComment, rejectionConfirmation, rejectionPrompt } from "./inbox.ts";

const item = (fields: Partial<InboxItem> & Pick<InboxItem, "id">): InboxItem =>
  ({ kind: "PlanLimit", title: "t", openedAt: "2026-12-04T10:00:00Z", resetsAt: "", resetKnown: true, message: "", orderIds: [], ...fields }) as InboxItem;

describe("the Inbox list's order", () => {
  it("puts the newest item first", () => {
    const items = [item({ id: "a", openedAt: "2026-12-04T09:00:00Z" }), item({ id: "b", openedAt: "2026-12-04T11:00:00Z" }), item({ id: "c", openedAt: "2026-12-04T10:00:00Z" })];

    expect(newestFirst(items).map(({ id }) => id)).toEqual(["b", "c", "a"]);
  });
});

describe("what an Inbox item is about", () => {
  const orders = [{ id: "o1", request: "Add a dark mode toggle", targetRepo: "kobikis/turncall" } as OrderView];

  it("is its Order's request", () => {
    expect(inboxItemSubject({ ...item({ id: "x" }), kind: "CreateRepo", orderId: "o1", targetRepo: "kobikis/turncall" } as InboxItem, orders)).toBe(
      "Add a dark mode toggle",
    );
  });

  it("names the open Orders a Claude account hold holds, which Stop would abandon", () => {
    const held = [
      ...orders,
      { id: "o2", request: "Add a changelog page", phase: "Grilling" } as OrderView,
      { id: "o3", request: "Gone already", phase: "Abandoned" } as OrderView,
    ];
    const account = { id: "x", kind: "ClaudeAccount", title: "t", openedAt: "", refusal: "credit", message: "", orderIds: ["o1", "o2", "o3"] } as InboxItem;
    expect(inboxItemSubject(account, held)).toBe("Add a dark mode toggle; Add a changelog page");
    expect(inboxItemSubject({ ...account, orderIds: ["o3"] } as InboxItem, held)).toBe("No open Orders");
  });

  it("names the factory, the Assistant or the paused Orders for items without an Order", () => {
    expect(inboxItemSubject({ ...item({ id: "x" }), orderIds: ["o1", "o2"] } as InboxItem, orders)).toBe("2 Orders paused");
    expect(inboxItemSubject({ id: "x", kind: "MonthlyCeiling", title: "t", openedAt: "", month: "2026-12", costUsd: 1, ceilingUsd: 1 }, orders)).toBe(
      "Every Order",
    );
    expect(
      inboxItemSubject(
        { id: "x", kind: "AssistantAction", title: "t", openedAt: "", taskId: "t1", actionId: "a1", action: { kind: "send", target: "a", summary: "s", body: "" } },
        orders,
      ),
    ).toBe("The Assistant");
    expect(
      inboxItemSubject({ id: "x", kind: "UnknownSender", title: "t", openedAt: "", channel: "slack", senderId: "U1", senderLabel: "Slack user U1" }, orders),
    ).toBe("Slack user U1 on Slack");
  });

  it("falls back to the Order's id while the Order isn't known yet", () => {
    expect(inboxItemSubject({ ...item({ id: "x" }), kind: "CreateRepo", orderId: "o9", targetRepo: "a/b" } as InboxItem, orders)).toBe("Order o9");
  });
});

const check = (name: string, state: Check["state"]): Check => ({ name, state });

describe("a merge Gate's Checks at a glance", () => {
  it("counts the passed Checks, and says failed if any failed", () => {
    expect(checksSummary([check("a", "passed"), check("b", "passed"), check("c", "passed")])).toEqual({ text: "3 of 3 Checks passed", state: "passed" });
    expect(checksSummary([check("a", "passed"), check("b", "failed")])).toEqual({ text: "1 of 2 Checks passed", state: "failed" });
    expect(checksSummary([check("a", "passed"), check("b", "pending")])).toEqual({ text: "1 of 2 Checks passed", state: "pending" });
  });

  it("says when the repo has none", () => {
    expect(checksSummary([])).toEqual({ text: "None", state: "none" });
  });
});

describe("a merge Gate's Holdout Scenarios at a glance", () => {
  it("counts the passing scenarios", () => {
    expect(holdoutSummary({ passed: 6, scenarioCount: 6 })).toEqual({ text: "6 of 6 Holdout Scenarios passed", state: "passed" });
    expect(holdoutSummary({ passed: 2, scenarioCount: 3 })).toEqual({ text: "2 of 3 Holdout Scenarios passed", state: "failed" });
  });
});

describe("the size of a change", () => {
  it("reads the lines added and removed from git's diff stat", () => {
    const stat = " src/a.ts | 10 +++++-----\n src/b.ts | 3 +++\n 2 files changed, 412 insertions(+), 37 deletions(-)";

    expect(changeSize(stat)).toEqual({ files: 2, insertions: 412, deletions: 37 });
  });

  it("reads a stat with only insertions or only deletions", () => {
    expect(changeSize(" a | 1 +\n 1 file changed, 1 insertion(+)")).toEqual({ files: 1, insertions: 1, deletions: 0 });
    expect(changeSize(" a | 2 --\n 1 file changed, 2 deletions(-)")).toEqual({ files: 1, insertions: 0, deletions: 2 });
  });

  it("is none for an empty or unknown stat", () => {
    expect(changeSize("")).toBeUndefined();
    expect(changeSize("something else")).toBeUndefined();
  });

  it("reads as lines added and removed, then files", () => {
    expect(changeSizeText({ files: 4, insertions: 120, deletions: 14 })).toBe("+120 −14 · 4 files");
    expect(changeSizeText({ files: 1, insertions: 1, deletions: 0 })).toBe("+1 −0 · 1 file");
  });

  it("of a merge Gate comes from the host for a pull request, and from the stat for a Delivered branch", () => {
    const gate = { kind: "MergeGate", pullRequest: { number: "3", url: "https://github.com/o/r/pull/3" } } as InboxItem & { kind: "MergeGate" };
    expect(mergeGateChangeSize({ ...gate, changeSize: { files: 6, insertions: 120, deletions: 14 } })).toEqual({ files: 6, insertions: 120, deletions: 14 });
    expect(mergeGateChangeSize(gate)).toBeUndefined();
    const delivered = { ...gate, pullRequest: { ...gate.pullRequest, delivered: { stat: " a | 1 +\n 1 file changed, 1 insertion(+)" } } } as never;
    expect(mergeGateChangeSize(delivered)).toEqual({ files: 1, insertions: 1, deletions: 0 });
  });
});

describe("where an approved Brain change goes", () => {
  it("names the Brain folder or page, or the Target Repo's file for a repo lesson", () => {
    expect(brainChangeDestination({ kind: "decision", title: "t", text: "x" })).toBe("decisions/");
    expect(brainChangeDestination({ kind: "preference", text: "x" })).toBe("preferences.md");
    expect(brainChangeDestination({ kind: "lesson", title: "t", text: "x" })).toBe("lessons/");
    expect(brainChangeDestination({ kind: "lesson", title: "t", text: "x", scope: "repo", path: "CODING.md" })).toBe("CODING.md in the Target Repo");
    expect(brainChangeDestination({ kind: "lesson", title: "t", text: "x", scope: "repo" })).toBe("CLAUDE.md or AGENTS.md in the Target Repo");
  });
});

describe("how a resolved item ended", () => {
  const capItem = { id: "x", kind: "OrderCap", title: "t", openedAt: "", orderId: "o1", costUsd: 2, capUsd: 1 } as const;

  it("says where it was resolved and the kind's own word for the outcome", () => {
    expect(resolutionSummary({ ...capItem, resolution: { outcome: "Rejected", at: "", from: "slack" } })).toEqual({ where: "Resolved in Slack", outcome: "Stopped" });
    expect(resolutionSummary({ ...capItem, resolution: { outcome: "Approved", at: "", from: "ui" } })).toEqual({ where: "Resolved in the UI", outcome: "Continued" });
    expect(INBOX_OUTCOME_WORDS.MergeGate).toEqual({ Approved: "Merged", Rejected: "Rejected" });
  });

  it("keeps the owner's comment, an answer and where a merge Gate went back to", () => {
    expect(
      resolutionSummary({ ...capItem, kind: "SpecGate", resolution: { outcome: "Rejected", at: "", from: "slack", comment: "Smaller." } } as unknown as InboxItem),
    ).toEqual({ where: "Resolved in Slack", outcome: "Rejected", comment: "Smaller." });
    expect(resolutionSummary({ ...capItem, kind: "Question", resolution: { outcome: "Answered", at: "", from: "ui", comment: "Yes." } } as unknown as InboxItem)).toEqual({
      where: "Resolved in the UI",
      outcome: "Answered",
      comment: "Yes.",
    });
    expect(
      resolutionSummary({ ...capItem, kind: "MergeGate", resolution: { outcome: "Rejected", at: "", from: "ui", comment: "No.", backTo: "Grilling" } } as unknown as InboxItem),
    ).toEqual({ where: "Resolved in the UI", outcome: "Rejected, back to Grilling", comment: "No." });
  });

  it("says the factory resolved it, or that it was withdrawn", () => {
    expect(resolutionSummary({ ...capItem, kind: "PlanLimit", resolution: { outcome: "Approved", at: "" } } as unknown as InboxItem)).toEqual({
      where: "Resolved by the factory",
      outcome: "Resumed now",
    });
    expect(resolutionSummary({ ...capItem, resolution: { outcome: "Withdrawn", at: "", comment: "The cap was raised." } })).toEqual({
      where: "Withdrawn",
      outcome: "Withdrawn",
      comment: "The cap was raised.",
    });
  });

  it("calls a Delivered branch's approval Done, or Merged by you when the factory saw the merge", () => {
    const delivered = { branch: "b", folder: "f", defaultBranch: "main", mergeCommand: "git merge b", stat: "", patch: "", patchTruncated: false };
    const gate = { ...capItem, kind: "MergeGate", pullRequest: { number: "b", url: "", delivered } } as unknown as InboxItem;

    expect(resolutionSummary({ ...gate, resolution: { outcome: "Approved", at: "", from: "ui" } })).toEqual({ where: "Resolved in the UI", outcome: "Done" });
    expect(resolutionSummary({ ...gate, resolution: { outcome: "Approved", at: "" } })).toEqual({ where: "Resolved by the factory", outcome: "Merged by you" });
  });

  it("is none for an open item", () => {
    expect(resolutionSummary(capItem)).toBeUndefined();
  });
});

describe("what a rejection asks the owner", () => {
  it("asks for a comment only where the Foreman uses it: required on a Gate, Onboarding or Brain change, optional on a failed Ticket or a credentials request", () => {
    for (const kind of ["SpecGate", "Onboarding", "BrainChange", "MergeGate"] as const) expect(rejectionComment(kind)).toBe("required");
    for (const kind of ["FailedTicket", "CredentialRequest"] as const) expect(rejectionComment(kind)).toBe("optional");
    for (const kind of [
      "OrderCap",
      "MonthlyCeiling",
      "VerifyingEscalation",
      "VerifierFailed",
      "PlanLimit",
      "ClaudeAccount",
      "AssistantAction",
      "OrderSuggestion",
      "CreateRepo",
      "DeliveryRefused",
      "Schedule",
    ] as const) {
      expect(rejectionComment(kind)).toBe("none");
    }
  });

  it("asks what should change on a Gate, for a note when taking over a Ticket, and why when denying credentials", () => {
    expect(rejectionPrompt("SpecGate")).toBe("What should change?");
    expect(rejectionPrompt("MergeGate")).toBe("What should change?");
    expect(rejectionPrompt("FailedTicket")).toBe("A note for the Ticket (optional)");
    expect(rejectionPrompt("CredentialRequest")).toBe("Why? (optional, the Run is told)");
  });

  it("asks a rejection without a comment to confirm it, by the item's subject and its reject label", () => {
    expect(rejectionConfirmation({ kind: "OrderCap" } as never, "Add a dark mode toggle")).toEqual({
      question: "Stop: Add a dark mode toggle?",
      action: "Stop",
    });
  });

  it("asks Stop on a Claude account hold to confirm abandoning the held Orders, by name", () => {
    expect(rejectionConfirmation({ kind: "ClaudeAccount" } as never, "Add a dark mode toggle; Add a changelog page")).toEqual({
      question: "Stop and abandon the held Orders: Add a dark mode toggle; Add a changelog page?",
      action: "Stop",
    });
  });

  it("names where a rejected merge Gate can send the Order", () => {
    expect(MERGE_GATE_RETURN_LABELS).toEqual({
      Building: "Back to Building: your comment becomes Tickets",
      Grilling: "Back to Grilling: the spec was wrong",
    });
  });
});

describe("the Inbox filter (All / Factory / Assistant)", () => {
  const of = (kind: InboxItem["kind"]) => ({ ...item({ id: kind }), kind }) as InboxItem;

  it("shows every item under All", () => {
    for (const kind of ["MergeGate", "AssistantAction", "UnknownSender"] as const) expect(inboxFilterShows("all", of(kind))).toBe(true);
  });

  it("shows factory items under Factory only", () => {
    for (const kind of ["MergeGate", "BrainChange", "CreateRepo", "PlanLimit", "MonthlyCeiling"] as const) {
      expect(inboxFilterShows("factory", of(kind))).toBe(true);
      expect(inboxFilterShows("assistant", of(kind))).toBe(false);
    }
  });

  it("shows the Assistant's items under Assistant only", () => {
    for (const kind of ["AssistantAction", "OrderSuggestion", "Schedule"] as const) {
      expect(inboxFilterShows("assistant", of(kind))).toBe(true);
      expect(inboxFilterShows("factory", of(kind))).toBe(false);
    }
  });

  it("shows a shared item, a stranger on Slack or Telegram, under both", () => {
    expect(INBOX_SIDES.UnknownSender).toBe("shared");
    expect(inboxFilterShows("factory", of("UnknownSender"))).toBe(true);
    expect(inboxFilterShows("assistant", of("UnknownSender"))).toBe(true);
  });

  it("knows its three choices, and nothing else", () => {
    expect(INBOX_FILTERS).toEqual(["all", "factory", "assistant"]);
    expect(isInboxFilter("factory")).toBe(true);
    expect(isInboxFilter("shared")).toBe(false);
    expect(isInboxFilter(null)).toBe(false);
  });
});
