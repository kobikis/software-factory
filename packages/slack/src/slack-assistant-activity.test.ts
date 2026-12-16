import { createForeman, type AssistantAccessEntry } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER", uiUrl: "http://127.0.0.1:3000" });
  return { foreman, slack, ports };
}

let nextTs = 1_700_200_000;
function ts(): string {
  nextTs += 1;
  return `${nextTs}.000100`;
}

function mention(botUserId: string, text: string, user = "UOWNER", channel = "CWORK") {
  const at = ts();
  return {
    type: "event_callback",
    team_id: "T1",
    api_app_id: "A1",
    event_id: `Ev${at}`,
    event_time: 1_700_000_000,
    event: { type: "app_mention", user, text: `<@${botUserId}> ${text}`, ts: at, event_ts: at, channel },
  };
}

function dm(text: string, user = "UOWNER") {
  const at = ts();
  return {
    type: "event_callback",
    team_id: "T1",
    api_app_id: "A1",
    event_id: `Ev${at}`,
    event_time: 1_700_000_000,
    event: { type: "message", channel_type: "im", user, text, ts: at, event_ts: at, channel: `D${user}` },
  };
}

function entry(minute: number, fields: Partial<AssistantAccessEntry> = {}): AssistantAccessEntry {
  return {
    at: `2026-12-04T09:${String(minute).padStart(2, "0")}:00.000Z`,
    source: "task",
    sourceId: "gone",
    tool: "github_search",
    query: `q${minute}`,
    results: minute,
    ...fields,
  };
}

describe("`assistant activity` in Slack", () => {
  it("replies with the last 10 lookups, newest first, each with what it was for: the same lines as the UI", async () => {
    const { slack, ports } = setup();
    for (let minute = 1; minute <= 12; minute++) ports.assistant.recordAccess(entry(minute));
    ports.assistant.recordAccess(entry(30, { source: "digest", sourceId: "h1", tool: "github_file", query: "", results: 0 }));
    const payload = dm("assistant activity");

    await slack.receive(payload);

    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    const reply = slack.messages()[0]!;
    expect(reply).toMatchObject({ channel: "DUOWNER" });
    const lines = reply.text.split("\n");
    expect(lines[0]).toBe("*What the Assistant read*, latest 10 of 13:");
    expect(lines.slice(1, 11)).toEqual([
      "• <!date^1796376600^{date_short_pretty} {time}|2026-12-04T09:30:00.000Z> · Morning digest · GitHub file (everything): no results",
      ...[12, 11, 10, 9, 8, 7, 6, 5, 4].map(
        (minute) =>
          `• <!date^${Date.parse(entry(minute).at) / 1000}^{date_short_pretty} {time}|${entry(minute).at}> · Task gone · GitHub search “q${minute}”: ${minute} results`,
      ),
    ]);
    expect(lines.at(-1)).toBe("<http://127.0.0.1:3000/assistant?tab=activity|All of it, by Task, in the factory UI>");
  });

  it("words a call to an MCP connection's tool as the UI does: the connection, the tool and its arguments, never its result", async () => {
    const { slack, ports } = setup();
    ports.assistant.recordAccess(entry(5, { tool: "mcp_call", mcp: { connection: "notes", tool: "search_notes" }, query: '{"query":"plans"}', results: 1 }));

    await slack.receive(dm("assistant activity"));

    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    expect(slack.messages()[0]!.text).toContain('· Task gone · MCP notes · search_notes “{"query":"plans"}”: succeeded');
  });

  it("answers a DM too, rather than asking the Assistant", async () => {
    const { slack, ports } = setup();
    ports.assistant.recordAccess(entry(1, { tool: "web_fetch", query: "https://example.com", results: 1 }));

    await slack.receive(dm("assistant activity"));

    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    expect(slack.messages()[0]!.text).toContain("Web page “https://example.com”: 1 result");
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("asked in a channel, answers the owner by DM and says only that in the thread", async () => {
    const { slack, ports } = setup();
    ports.assistant.recordAccess(entry(1, { query: "private words" }));
    const payload = mention(slack.botUserId, "assistant activity");

    await slack.receive(payload);

    await vi.waitFor(() => expect(slack.messages()).toHaveLength(2));
    const inThread = slack.messages().filter((message) => message.channel === "CWORK");
    expect(inThread).toEqual([expect.objectContaining({ threadTs: payload.event.ts, text: "I've sent you that in a DM: what the Assistant read and remembers is for your eyes only." })]);
    expect(slack.messages().filter((message) => message.channel === "DOWNER")).toEqual([
      expect.objectContaining({ text: expect.stringContaining("GitHub search “private words”") }),
    ]);
    expect(JSON.stringify(inThread)).not.toContain("private words");
  });

  it("says when the Assistant has looked nothing up", async () => {
    const { slack } = setup();
    await slack.receive(dm("assistant activity"));
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    expect(slack.messages()[0]!.text).toBe(
      "The Assistant hasn't looked anything up in the last 30 days.\n<http://127.0.0.1:3000/assistant?tab=activity|What the Assistant read, in the factory UI>",
    );
  });

  it("says why when it can't read the log", async () => {
    const { slack, ports } = setup();
    ports.assistant.failAccessLog(new Error("The Assistant's process stopped."));
    await slack.receive(dm("assistant activity"));
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    expect(slack.messages()[0]!.text).toBe("Couldn't read what the Assistant read: The Assistant's process stopped.");
  });

  it("shows it to the owner only, even in the factory channel", async () => {
    const { slack, ports } = setup();
    ports.assistant.recordAccess(entry(1, { query: "private words" }));
    const payload = mention(slack.botUserId, "assistant activity", "USTRANGER", "CFACTORY");
    await slack.receive(payload);
    // The stranger hears a neutral reply in their thread; the owner hears who asked, through the Inbox.
    await vi.waitFor(() =>
      expect(slack.messages().filter((message) => message.threadTs === payload.event.ts)).toEqual([
        expect.objectContaining({ text: "Only this factory's owner can ask the Assistant." }),
      ]),
    );
    expect(JSON.stringify(slack.messages())).not.toContain("private words");
  });
});
