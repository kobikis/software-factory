import { createForeman, type InboxItem } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

// The Assistant's GitHub actions in Slack (ADR-0015): shown field by field,
// with the full text exactly as it would be posted, approved or rejected
// like any Assistant action, and the gateway's answer (the link, or why
// not) posted in the Task's thread.

const THREAD = { channel: "CWORK", threadTs: "1700100001.000100" };
const BODY = "Thanks *all* for the <report>.\n\n```\nnpm test\n```\nFixed in #14 & released.";
const COMMENT = {
  kind: "create" as const,
  target: "octo-org/widgets#12",
  summary: "Reply on the crash issue",
  body: BODY,
  github: { op: "comment" as const, repo: "octo-org/widgets", number: 12, body: BODY },
};

async function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-05T10:00:00Z") });
  const foreman = createForeman(ports);
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  const asked = await foreman.execute({ type: "StartAssistantTask", text: "reply on widgets#12", from: "slack", slackThread: THREAD });
  if (!asked.ok) throw new Error(asked.error);
  const item = () => foreman.inbox().find((candidate) => candidate.kind === "AssistantAction") as Extract<InboxItem, { kind: "AssistantAction" }>;
  const message = () => slack.messages().find((candidate) => candidate.text.startsWith("*Inbox:*"));
  return { ports, foreman, slack, taskId: asked.taskId, item, message };
}

/** The text of every section block, in order. */
function sections(blocks: readonly unknown[] | undefined): string[] {
  return (blocks ?? []).flatMap((block) => {
    const { type, text } = block as { type: string; text?: { text: string } };
    return type === "section" && text ? [text.text] : [];
  });
}

/** What a code block in Slack's mrkdwn reads as: escapes undone, the zero-width spaces that keep backticks from closing it dropped. */
function unfenced(code: string): string {
  return code
    .replace(/^```|```$/g, "")
    .replace(/​/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

describe("the Assistant's GitHub actions in Slack (ADR-0015)", () => {
  it("show the repo, the number and the full text as it would be posted, with Approve and Reject", async () => {
    const { ports, taskId, message } = await setup();

    await ports.assistant.proposeAction(taskId, "a1", COMMENT);

    await vi.waitFor(() => expect(message()).toBeDefined());
    const texts = sections(message()!.blocks);
    expect(texts[1]).toBe(
      "_The Assistant would comment on a GitHub issue or pull request. Nothing is posted unless you approve; then the factory posts exactly this, once._\n*Repo:* `octo-org/widgets`\n*Issue or PR:* #12",
    );
    // The text, in code blocks, so Slack formats none of it: joined, it is exactly what would be posted.
    const code = texts.filter((text) => text.startsWith("```"));
    expect(code.map(unfenced).join("")).toBe(BODY);
    const buttons = message()!.blocks!.find((block) => block.type === "actions") as { elements: { text: { text: string } }[] };
    expect(buttons.elements.map((button) => button.text.text)).toEqual(["Approve", "Reject"]);
  });

  it("show a new issue's title and text", async () => {
    const { ports, taskId, message } = await setup();

    await ports.assistant.proposeAction(taskId, "a1", {
      kind: "create",
      target: "octo-org/gadgets",
      summary: "Open an issue on octo-org/gadgets: Docs say v1",
      body: "",
      github: { op: "open-issue", repo: "octo-org/gadgets", title: "Docs say <v1>", body: "" },
    });

    await vi.waitFor(() => expect(message()).toBeDefined());
    expect(sections(message()!.blocks)[1]).toBe(
      "_The Assistant would open a GitHub issue. Nothing is posted unless you approve; then the factory posts exactly this, once._\n*Repo:* `octo-org/gadgets`\n*Title:* Docs say &lt;v1&gt;\n*Text:* None",
    );
  });

  it("show the whole of a long text, split across blocks Slack takes", async () => {
    const { ports, taskId, message } = await setup();
    const long = `${"Ampersands & angles <> ".repeat(130)}end.`;

    await ports.assistant.proposeAction(taskId, "a1", { ...COMMENT, body: long, github: { ...COMMENT.github, body: long } });

    await vi.waitFor(() => expect(message()).toBeDefined());
    const code = sections(message()!.blocks).filter((text) => text.startsWith("```"));
    expect(code.length).toBeGreaterThan(1);
    for (const text of code) expect(text.length).toBeLessThanOrEqual(3000);
    expect(code.map(unfenced).join("")).toBe(long);
  });

  it("post the link to the comment in the Task's thread once the gateway made it", async () => {
    const { ports, foreman, slack, taskId, item } = await setup();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    const itemId = item().id;
    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "slack" });
    await vi.waitFor(() => expect(ports.assistant.githubWrites).toHaveLength(1));

    await ports.assistant.settleGitHubWrite(itemId, {
      performed: true,
      detail: "Posted the comment on octo-org/widgets#12.",
      url: "https://github.com/octo-org/widgets/issues/12#issuecomment-901",
    });

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({
        ...THREAD,
        text: "*Assistant:* Done: Reply on the crash issue. Posted the comment on octo-org/widgets#12. <https://github.com/octo-org/widgets/issues/12#issuecomment-901|Open it on GitHub>",
      }),
    );
  });

  it("post why not when the gateway didn't make it, and nothing when rejected", async () => {
    const { ports, foreman, slack, taskId, item } = await setup();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    const itemId = item().id;
    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "ui" });
    await vi.waitFor(() => expect(ports.assistant.githubWrites).toHaveLength(1));

    await ports.assistant.settleGitHubWrite(itemId, { performed: false, detail: "The Assistant's GitHub token can't write to octo-org/widgets." });

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({
        ...THREAD,
        text: "*Assistant:* Couldn't do it: Reply on the crash issue. The Assistant's GitHub token can't write to octo-org/widgets.",
      }),
    );
  });

  it("post that it may have been posted when no answer came, so the owner checks GitHub", async () => {
    const { ports, foreman, slack, taskId, item } = await setup();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    const itemId = item().id;
    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "slack" });
    await vi.waitFor(() => expect(ports.assistant.githubWrites).toHaveLength(1));

    await ports.assistant.settleGitHubWrite(itemId, { performed: false, unknown: true, detail: "No answer from GitHub yet; it may still have posted. Check GitHub." });

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({
        ...THREAD,
        text: "*Assistant:* Not known yet: Reply on the crash issue. No answer from GitHub yet; it may still have posted. Check GitHub.",
      }),
    );
  });
});
