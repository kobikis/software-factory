import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

// Watches asked for in Slack (spec #262): the factory reads the words, with no model, and the watch waits
// for the owner's approval in the Inbox, posted in the thread it was asked in.

async function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") });
  const foreman = createForeman(ports, { timeZone: "Asia/Jerusalem" });
  await foreman.ready();
  const commands: ForemanCommand[] = [];
  const recording: Foreman = {
    ...foreman,
    execute: (command) => {
      commands.push(command);
      return foreman.execute(command);
    },
  };
  const slack = createFakeSlack({ foreman: recording, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  return { foreman: recording, commands, slack };
}

let nextTs = 1_700_300_000;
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

function directMessage(text: string) {
  const at = ts();
  return eventCallback({ type: "message", channel_type: "im", user: "UOWNER", text, ts: at, event_ts: at, channel: "DOWNER" });
}

describe("watches asked for in Slack", () => {
  it("take the owner's words as typed, Slack's mail link undone, and post the approval in the thread", async () => {
    const { slack, commands, foreman } = await setup();
    const payload = mention(slack.botUserId, "watch mail from:<mailto:dana@x.com|dana@x.com> subject:invoice then summarise it");

    await slack.receive(payload);

    expect(commands).toEqual([
      { type: "WatchFromChat", words: "mail from:dana@x.com subject:invoice then summarise it", from: "slack", slackThread: { channel: "CWORK", threadTs: payload.event.ts } },
    ]);
    expect(foreman.watches()).toEqual([expect.objectContaining({ status: "Waiting", source: { kind: "mail", query: "from:dana@x.com subject:invoice" } })]);
    await vi.waitFor(() =>
      expect(slack.messages()).toEqual([expect.objectContaining({ channel: "CWORK", threadTs: payload.event.ts, text: expect.stringContaining("*Inbox:* Approve a watch") })]),
    );
  });

  it("send the expected forms back for words the factory can't read", async () => {
    const { slack, foreman } = await setup();
    const payload = directMessage("watch the weather then tell me");

    await slack.receive(payload);

    await vi.waitFor(() => expect(slack.messages()).toEqual([expect.objectContaining({ channel: "DOWNER", text: expect.stringContaining("Couldn't make that watch") })]));
    expect(slack.messages()[0]!.text).toContain("watch github review_requested kobikis/turncall then tell me");
    expect(foreman.inbox()).toEqual([]);
  });

  it("list, and change one by number", async () => {
    const { slack, foreman } = await setup();
    await foreman.execute({ type: "WatchFromChat", words: "github mention then tell me", from: "ui" });
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    await slack.receive(directMessage("watches"));
    await vi.waitFor(() => expect(slack.messages().at(-1)?.text).toContain("#1 GitHub mention: GitHub: mention on any repo, then tell me."));

    await slack.receive(directMessage("watch pause 1"));
    await vi.waitFor(() => expect(slack.messages().at(-1)?.text).toBe("Paused watch #1: GitHub mention."));
    expect(foreman.watches()[0]).toMatchObject({ status: "Paused" });
  });

  it("are the owner's alone", async () => {
    const { slack, commands } = await setup();
    await slack.receive(mention(slack.botUserId, "watch github mention then tell me", "USOMEONE"));
    await vi.waitFor(() => expect(slack.messages().length).toBeGreaterThan(0));
    expect(commands.filter((command) => command.type === "WatchFromChat")).toEqual([]);
  });
});
