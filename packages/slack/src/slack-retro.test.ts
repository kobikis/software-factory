import { createForeman } from "@software-factory/foreman";
import { cannedVerdict, createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack, blocksText } from "./fakes.ts";

const THREAD = { channel: "CWORK", threadTs: "1700000000.000100" };
const REPO = "kobikis/example-app";
const LESSON = "lessons/2026-11-01-free-the-port.md";

/** An Order started from Slack that merged, so its Retro Run is at work; the Brain has one lesson, saying `text`. */
async function inRetro(text = "Kill what holds it.") {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  await ports.brainStore.commit({ message: "Learn", pages: [{ path: LESSON, content: `# Free the port\n\n${text}\n` }] });
  const foreman = createForeman(ports, { factoryRepo: "kobikis/software-factory" });
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  await slack.receive({
    type: "event_callback",
    team_id: "T1",
    api_app_id: "A1",
    event_id: "Ev1",
    event_time: 1_700_000_000,
    event: { type: "app_mention", user: "UOWNER", text: `<@${slack.botUserId}> Add a dark mode toggle repo:${REPO}`, ts: THREAD.threadTs, event_ts: THREAD.threadTs, channel: THREAD.channel },
  });
  await ports.agentRunner.finish("run-1", 'Done.\n<holdout-scenarios>["Dark mode survives a reload.", "It follows the system setting on a first visit.", "Switching keeps the text in a form."]</holdout-scenarios>');
  await ports.agentRunner.finish("run-2", "# Dark mode toggle\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", '```json\n[{"key": "T1", "title": "Header toggle", "body": "A toggle.", "roles": ["frontend"], "blockedBy": []}]\n```');
  await ports.agentRunner.finishReviewed(foreman.orders()[0]!.tickets[0]!.runId!, "Built it.");
  const verifier = ports.agentRunner.runs.at(-1)!;
  await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox().find((item) => item.kind === "MergeGate")!.id, decision: "approve", from: "ui" });
  const retro = ports.agentRunner.runs.at(-1)!;
  expect(retro.request.role).toBe("retro");
  /** What the Order's thread says of the item the Retro's proposal opened. */
  async function proposed(proposal: unknown) {
    await ports.agentRunner.propose(retro.runId, proposal as never);
    const item = foreman.inbox().at(-1)!;
    const message = () => slack.messages().find((candidate) => candidate.text.startsWith(`*Inbox:* ${item.title}`))!;
    await vi.waitFor(() => expect(message()).toBeDefined());
    expect(message()).toMatchObject(THREAD);
    return { item, message, detail: blocksText(message().blocks) };
  }
  const click = (itemId: string, messageTs: string) =>
    slack.receive({
      type: "block_actions",
      team: { id: "T1" },
      user: { id: "UOWNER" },
      api_app_id: "A1",
      trigger_id: "trigger-1",
      container: { type: "message", message_ts: messageTs, channel_id: THREAD.channel, is_ephemeral: false },
      channel: { id: THREAD.channel },
      message: { type: "message", ts: messageTs, thread_ts: THREAD.threadTs, text: "" },
      actions: [{ type: "button", action_id: "inbox_approve", block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
    });
  return { ports, foreman, slack, proposed, click };
}

describe("A lesson the Retro proposes to retire, in the Order's Slack thread", () => {
  it("shows why, and the lesson's whole text as removed; approving it there retires it", async () => {
    const { ports, proposed, click } = await inRetro();

    const { item, message, detail } = await proposed({ kind: "lesson", retires: "2026-11-01-free-the-port", text: "Fixed in <#12>." });

    expect(item.title).toBe("Approve retiring the lesson: Free the port");
    expect(detail).toContain("Proposed by the RETRO Run for the Brain.");
    expect(detail).toContain("Approving deletes this lesson from the Brain: its page and its line in the lessons index. No later Run gets it; git keeps its history.");
    expect(detail).toContain("*Why:* Fixed in &lt;#12&gt;.");
    expect(detail).toContain(`Changes to \`${LESSON}\`:`);
    expect(detail).toContain("```− # Free the port\n− Kill what holds it.```");

    await click(item.id, message().ts);

    expect(await ports.brainStore.read(LESSON)).toBeUndefined();
    await vi.waitFor(() => expect(message().text).toContain("*Approved* via Slack"));
  });

  it("says so when the lesson is too long to show whole", async () => {
    const { proposed } = await inRetro("A long story. ".repeat(300));

    const { detail } = await proposed({ kind: "lesson", retires: "2026-11-01-free-the-port", text: "Fixed." });

    expect(detail).toContain("This is cut short here: read it whole in the web Inbox before you decide.");
    expect(detail).toContain("− # Free the port");
  });
});

describe("An issue the Retro proposes for the factory's own repo, in the Order's Slack thread", () => {
  it("shows the exact title and text, the repo, and that anyone may be able to read it", async () => {
    const { ports, proposed, click } = await inRetro();
    // The longest text there may be, with characters Slack escapes.
    const text = `The factory drops a <proposal>.\n\n${"a & b ".repeat(400)}`.trim();

    const { item, message, detail } = await proposed({ kind: "factory-issue", title: "Ask a Run again", text, lesson: "2026-11-01-free-the-port" });

    expect(item.title).toBe("Approve an issue in kobikis/software-factory: Ask a Run again");
    expect(detail).toContain("Proposed by the RETRO Run for the factory's own repo.");
    expect(detail).toContain("Approving opens an issue in kobikis/software-factory, labelled needs-triage, with exactly the title and text below, and marks the lesson 2026-11-01-free-the-port with it. It starts no work.");
    expect(detail).toContain("Anyone may be able to read it, so check that it says nothing private.");
    expect(detail).toContain("*Title:*\n```Ask a Run again```");
    expect(detail).toContain(`*Text:*\n\`\`\`${text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}\`\`\``);

    await click(item.id, message().ts);

    await vi.waitFor(() => expect(message().text).toContain("*Approved* via Slack"));
    expect((await ports.tracker.listTickets({ labels: ["needs-triage"] })).map(({ title, body }) => ({ title, body }))).toEqual([{ title: "Ask a Run again", body: text }]);
  });
});
