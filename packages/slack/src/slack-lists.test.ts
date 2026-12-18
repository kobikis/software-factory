import { createForeman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it } from "vitest";
import { createFakeSlack } from "./fakes.ts";
import { LIST_DELETE_NO_ACTION, LIST_DELETE_YES_ACTION, LIST_TICK_ACTION } from "./render-lists.ts";

// The owner's lists in Slack (spec #273): `list …` and `lists` in a DM or a
// mention, a tick button under each plain item, Delete / Keep before a list goes.

async function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-18T10:00:00Z") });
  const foreman = createForeman(ports);
  await foreman.ready();
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  return { foreman, slack, ports };
}

let nextTs = 1_700_400_000;
function ts(): string {
  nextTs += 1;
  return `${nextTs}.000100`;
}

function eventCallback(event: Record<string, unknown>) {
  return { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${String(event.ts)}`, event_time: 1_700_000_000, event };
}

function mention(botUserId: string, text: string, user = "UOWNER") {
  const at = ts();
  return eventCallback({ type: "app_mention", user, text: `<@${botUserId}> ${text}`, ts: at, event_ts: at, channel: "CWORK" });
}

function directMessage(text: string, user = "UOWNER") {
  const at = ts();
  return eventCallback({ type: "message", channel_type: "im", user, text, ts: at, event_ts: at, channel: "DOWNER" });
}

function click(actionId: string, value: string, channel: string, messageTs: string, user = "UOWNER") {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: user },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: messageTs, channel_id: channel, is_ephemeral: false },
    channel: { id: channel },
    message: { type: "message", ts: messageTs, text: "" },
    actions: [{ type: "button", action_id: actionId, block_id: "list", value, action_ts: "1" }],
  };
}

interface Button {
  readonly action_id: string;
  readonly value: string;
  readonly text: { readonly text: string };
}

function buttonsOf(blocks: readonly unknown[] | undefined): [string, string, string][] {
  return (blocks ?? []).flatMap((block) => ((block as { type?: string }).type === "actions" ? (block as { elements: Button[] }).elements : [])).map((button) => [button.text.text, button.action_id, button.value]);
}

describe("the owner's lists in Slack", () => {
  it("adds to a list and a key–value list in a DM, with no model, and lists them", async () => {
    const { slack, ports } = await setup();

    await slack.receive(directMessage("list groceries: milk &amp; honey, eggs"));
    await slack.receive(directMessage("list phones: kobi: 0546566578, bub: 1234"));
    await slack.receive(directMessage("list phones: bub: 0521112233"));
    await slack.receive(directMessage("lists"));
    await slack.receive(directMessage("list phones bub"));

    expect(slack.messages().map((message) => message.text)).toEqual([
      "groceries: added 2 (2 open)",
      "phones: added kobi, bub",
      "phones: bub changed from 1234 to 0521112233",
      "groceries (2 open) · phones (2)",
      "bub: 0521112233",
    ]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("answers a list asked for in a channel by DM, rather than starting an Order", async () => {
    const { slack, foreman } = await setup();
    await foreman.assistantLists.add("phones", [{ key: "bub", value: "1234" }], { changeValues: true });
    const payload = mention(slack.botUserId, "list phones bub");

    await slack.receive(payload);

    expect(slack.messages()).toEqual([
      expect.objectContaining({ channel: "DOWNER", text: "bub: 1234" }),
      expect.objectContaining({ channel: "CWORK", threadTs: payload.event.ts, text: expect.stringContaining("I've sent you that in a DM") }),
    ]);
  });

  it("shows a list with a tick button for each plain item; a click ticks it and updates the message in place", async () => {
    const { slack, foreman } = await setup();
    await slack.receive(directMessage("list groceries: milk, eggs, bub: 1234"));
    const list = (await foreman.assistantLists.all())[0]!;
    const [milk, eggs] = list.items;

    await slack.receive(directMessage("list groceries"));
    const shown = slack.messages().at(-1)!;
    expect(shown.text).toBe("groceries (2 open, 1 entry)\nbub: 1234\n☐ milk\n☐ eggs");
    expect(buttonsOf(shown.blocks)).toEqual([
      ["☐ milk", LIST_TICK_ACTION, `${list.id}:${milk!.id}`],
      ["☐ eggs", LIST_TICK_ACTION, `${list.id}:${eggs!.id}`],
    ]);
    // The owner's words are plain text: nothing in them is read as a link or formatting.
    expect(JSON.stringify(shown.blocks)).not.toContain("mrkdwn");

    await slack.receive(click(LIST_TICK_ACTION, `${list.id}:${milk!.id}`, "DOWNER", shown.ts));

    const updated = slack.messages().find((message) => message.ts === shown.ts)!;
    expect(updated.text).toBe("groceries (1 open, 1 entry)\nbub: 1234\n☐ eggs\n☑ milk");
    expect(buttonsOf(updated.blocks).map(([text]) => text)).toEqual(["☐ eggs", "☑ milk"]);
    expect(slack.messages()).toHaveLength(2);
  });

  it("asks Delete or Keep before deleting a list", async () => {
    const { slack, foreman } = await setup();
    await slack.receive(directMessage("list groceries: milk"));
    const list = (await foreman.assistantLists.all())[0]!;

    await slack.receive(directMessage("list delete groceries"));
    const asked = slack.messages().at(-1)!;
    expect(asked.text).toBe("Delete groceries and its 1 item?");
    expect(buttonsOf(asked.blocks)).toEqual([
      ["Delete", LIST_DELETE_YES_ACTION, list.id],
      ["Keep", LIST_DELETE_NO_ACTION, list.id],
    ]);

    await slack.receive(click(LIST_DELETE_NO_ACTION, list.id, "DOWNER", asked.ts));
    expect(slack.messages().find((message) => message.ts === asked.ts)).toMatchObject({ text: "Kept groceries.", blocks: [] });
    expect(await foreman.assistantLists.all()).toHaveLength(1);

    await slack.receive(click(LIST_DELETE_YES_ACTION, list.id, "DOWNER", asked.ts));
    expect(slack.messages().find((message) => message.ts === asked.ts)).toMatchObject({ text: "Deleted groceries." });
    expect(await foreman.assistantLists.all()).toEqual([]);
  });

  it("answers no one but the owner", async () => {
    const { slack, foreman } = await setup();
    await foreman.assistantLists.add("phones", [{ key: "bub", value: "1234" }], { changeValues: true });
    const list = (await foreman.assistantLists.all())[0]!;

    await slack.receive(directMessage("list phones", "USTRANGER"));
    await slack.receive(directMessage("list phones: bub: 666", "USTRANGER"));
    await slack.receive(click(LIST_DELETE_YES_ACTION, list.id, "DOWNER", ts(), "USTRANGER"));

    expect(slack.messages().map((message) => message.text).join("\n")).not.toContain("1234");
    expect(await foreman.assistantLists.all()).toEqual([expect.objectContaining({ items: [expect.objectContaining({ value: "1234" })] })]);
  });
});
