import { describe, expect, it } from "vitest";
import type { FromAssistant, OutboundAction } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import { InMemoryAssistantMemory } from "./memory.ts";
import { OUTBOUND_INSTRUCTIONS, type ActionPerformer } from "./outbound.ts";

// The Assistant's GitHub actions (ADR-0015): a comment on an issue or pull
// request, or a new issue, proposed as a structured block. The zone only
// proposes them: an approved one is written by the Assistant gateway on the
// factory's word, never by the Assistant's process.

function assistant(answer: string) {
  const sent: FromAssistant[] = [];
  const performed: OutboundAction[] = [];
  const performer: ActionPerformer = {
    async perform(action) {
      performed.push(action);
      return "performed";
    },
  };
  const zone = createAssistant({
    runtime: { research: async () => answer },
    memory: new InMemoryAssistantMemory(),
    now: () => new Date("2026-12-05T10:00:00Z"),
    send: (message) => sent.push(message),
    performer,
  });
  return { zone, sent, performed };
}

const block = (value: unknown) => `<outbound-action>${JSON.stringify(value)}</outbound-action>`;

describe("the Assistant's GitHub actions (ADR-0015)", () => {
  it("proposes a comment on an issue or PR field by field, with its exact text", async () => {
    const body = "Thanks for the report.\n\nThe fix is in #14.  ";
    const { zone, sent } = assistant(
      `Drafted a reply.\n${block({ summary: "Reply on the crash issue", github: { op: "comment", repo: "octo-org/widgets", number: 12, body } })}`,
    );

    await zone.handle({ type: "StartTask", taskId: "t1", text: "reply on widgets#12" });

    expect(sent).toEqual([
      {
        type: "ActionProposed",
        taskId: "t1",
        actionId: "t1:action:1",
        action: {
          kind: "create",
          target: "octo-org/widgets#12",
          summary: "Reply on the crash issue",
          body,
          github: { op: "comment", repo: "octo-org/widgets", number: 12, body },
        },
      },
      { type: "Answered", taskId: "t1", result: "Drafted a reply." },
    ]);
  });

  it("proposes a new issue, with a summary of its own when the block gives none", async () => {
    const { zone, sent } = assistant(block({ github: { op: "open-issue", repo: "octo-org/gadgets", title: "Docs say v1", body: "" } }));

    await zone.handle({ type: "StartTask", taskId: "t1", text: "file it" });

    expect(sent[0]).toEqual({
      type: "ActionProposed",
      taskId: "t1",
      actionId: "t1:action:1",
      action: {
        kind: "create",
        target: "octo-org/gadgets",
        summary: "Open an issue on octo-org/gadgets: Docs say v1",
        body: "",
        github: { op: "open-issue", repo: "octo-org/gadgets", title: "Docs say v1", body: "" },
      },
    });
  });

  it.each([
    ["a repo that isn't owner/name", { op: "comment", repo: "widgets", number: 1, body: "hi" }],
    ["a repo with a dot-only name", { op: "comment", repo: "octo-org/..", number: 1, body: "hi" }],
    ["a repo with a path in it", { op: "comment", repo: "octo-org/widgets/issues", number: 1, body: "hi" }],
    ["a number that isn't positive", { op: "comment", repo: "octo-org/widgets", number: 0, body: "hi" }],
    ["a number that isn't whole", { op: "comment", repo: "octo-org/widgets", number: 1.5, body: "hi" }],
    ["a number as text", { op: "comment", repo: "octo-org/widgets", number: "12", body: "hi" }],
    ["an empty comment", { op: "comment", repo: "octo-org/widgets", number: 1, body: "  " }],
    ["a comment too long", { op: "comment", repo: "octo-org/widgets", number: 1, body: "x".repeat(3001) }],
    ["an issue with no title", { op: "open-issue", repo: "octo-org/widgets", title: " ", body: "b" }],
    ["an issue title too long", { op: "open-issue", repo: "octo-org/widgets", title: "t".repeat(257), body: "b" }],
    ["an issue title on two lines", { op: "open-issue", repo: "octo-org/widgets", title: "one\ntwo", body: "b" }],
    ["control characters in the text", { op: "comment", repo: "octo-org/widgets", number: 1, body: "a\u0000b" }],
    ["another operation", { op: "merge", repo: "octo-org/widgets", number: 1, body: "hi" }],
    ["a GitHub field that isn't an object", "comment on #1"],
  ])("drops a GitHub action it can't read: %s", async (_what, github) => {
    const { zone, sent } = assistant(`Here.\n${block({ summary: "Do it", github })}`);

    await zone.handle({ type: "StartTask", taskId: "t1", text: "hi" });

    expect(sent).toEqual([{ type: "Answered", taskId: "t1", result: "Here." }]);
  });

  it("takes a comment of exactly the longest length", async () => {
    const { zone, sent } = assistant(block({ github: { op: "comment", repo: "octo-org/widgets", number: 1, body: "x".repeat(3000) } }));

    await zone.handle({ type: "StartTask", taskId: "t1", text: "hi" });

    expect(sent[0]).toMatchObject({ type: "ActionProposed", action: { summary: "Comment on octo-org/widgets#1" } });
  });

  it("never writes an approved GitHub action itself, and doesn't hold one to perform", async () => {
    const { zone, sent, performed } = assistant(block({ github: { op: "comment", repo: "octo-org/widgets", number: 12, body: "hi" } }));
    await zone.handle({ type: "StartTask", taskId: "t1", text: "hi" });

    await zone.handle({ type: "DecideAction", actionId: "t1:action:1", approved: true });

    expect(performed).toEqual([]);
    expect(sent.at(-1)).toEqual({ type: "ActionSettled", actionId: "t1:action:1", performed: false, detail: "The Assistant has no such action waiting." });
  });

  it("tells the model the GitHub block's format", () => {
    expect(OUTBOUND_INSTRUCTIONS).toContain('"github":{"op":"comment","repo":"owner/name","number":12,"body":"the exact text to post"}');
    expect(OUTBOUND_INSTRUCTIONS).toContain('"github":{"op":"open-issue","repo":"owner/name","title":"the issue title","body":"the exact text"}');
  });
});
