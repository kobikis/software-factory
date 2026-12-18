import { describe, expect, it } from "vitest";
import type { FromAssistant, HeartbeatWatch } from "../protocol.ts";
import { parseToAssistant } from "../protocol.ts";
import { InMemoryAccessLog } from "./access-log.ts";
import { createAssistant } from "./assistant.ts";
import { InMemoryGitHubNotifications, NO_GITHUB_NOTIFICATIONS, type GitHubNotification, type GitHubNotificationsConnector } from "./github-notifications.ts";
import { inMemoryMcpReads, MCP_READS_GATEWAY_DOWN, type CalendarEvent, type MailMessage, type McpReads } from "./mcp-reads.ts";
import { InMemoryAssistantMemory } from "./memory.ts";

// Watch rules (spec #262): each heartbeat runs every Active watch's check, with no model, and
// reports what each found (or why it couldn't look). The factory keeps what it has seen.

// Friday 4 December 2026, 08:00 in Jerusalem (06:00 UTC).
const AT = "2026-12-04T06:00:00.000Z";

function mail(id: string, from: string, subject: string, extra: Partial<MailMessage> = {}): MailMessage {
  return { id, from, subject, snippet: "…", receivedAt: "2026-12-04T05:00:00.000Z", unread: true, important: false, ...extra };
}

function event(id: string, title: string, start: string): CalendarEvent {
  return { id, title, start, end: new Date(Date.parse(start) + 3_600_000).toISOString(), allDay: false };
}

function notification(id: string, reason: string, repo: string, title: string): GitHubNotification {
  return { id, reason, repo, kind: "pr", title, link: `https://github.com/${repo}/pull/${id}`, updatedAt: "2026-12-04T05:00:00.000Z" };
}

function setup({ mcpReads = inMemoryMcpReads(), githubNotifications }: { mcpReads?: McpReads; githubNotifications?: GitHubNotificationsConnector } = {}) {
  const sent: FromAssistant[] = [];
  const accessLog = new InMemoryAccessLog();
  const zone = createAssistant({
    runtime: {
      async research() {
        throw new Error("A watch's check never calls the model.");
      },
    },
    mcpReads,
    ...(githubNotifications && { githubNotifications }),
    memory: new InMemoryAssistantMemory(),
    accessLog,
    now: () => new Date(AT),
    send: (message) => sent.push(message),
  });
  async function check(watches: readonly HeartbeatWatch[]) {
    await zone.handle({ type: "Heartbeat", heartbeatId: "h1", at: AT, digest: false, timeZone: "Asia/Jerusalem", watches });
    const report = sent.find((message) => message.type === "HeartbeatReported" || message.type === "HeartbeatFailed");
    if (report?.type !== "HeartbeatReported") throw new Error(`No heartbeat report: ${JSON.stringify(report)}`);
    return report.watched;
  }
  return { check, accessLog };
}

describe("a watch's check on the heartbeat", () => {
  it("runs a Gmail watch's query as the owner wrote it, and reports each thread's id, subject and sender", async () => {
    const { check, accessLog } = setup({
      mcpReads: inMemoryMcpReads({
        mail: [
          mail("m1", "Dana <dana@x.com>", "Invoice 42"),
          mail("m2", "Dana <dana@x.com>", "Lunch?"),
          mail("m3", "Bob <bob@y.com>", "Invoice 7"),
          mail("m4", "Dana <dana@x.com>", "Invoice 41", { unread: false }),
        ],
      }),
    });

    const watched = await check([{ watchId: "w1", source: { kind: "mail", query: "from:dana@x.com subject:invoice" } }]);

    expect(watched).toEqual([
      {
        watchId: "w1",
        items: [
          { id: "m1", title: "Invoice 42", from: "Dana <dana@x.com>" },
          { id: "m4", title: "Invoice 41", from: "Dana <dana@x.com>" },
        ],
      },
    ]);
    // In the access log: the search_threads call the watch made, with the query as Gmail got it.
    expect(await accessLog.entries()).toContainEqual(
      expect.objectContaining({ source: "heartbeat", mcp: { connection: "gmail", tool: "search_threads" }, query: expect.stringContaining("from:dana@x.com subject:invoice") }),
    );
  });

  it("reports GitHub notifications with the watch's reason, on its repo or any", async () => {
    const { check } = setup({
      githubNotifications: new InMemoryGitHubNotifications([
        notification("1", "review_requested", "kobikis/turncall", "Add charts"),
        notification("2", "review_requested", "kobikis/other", "Fix it"),
        notification("3", "mention", "kobikis/turncall", "Ping"),
      ]),
    });

    const watched = await check([
      { watchId: "w1", source: { kind: "github", reason: "review_requested", repo: "kobikis/turncall" } },
      { watchId: "w2", source: { kind: "github", reason: "review_requested" } },
    ]);

    expect(watched).toEqual([
      { watchId: "w1", items: [{ id: "1", title: "Add charts", from: "kobikis/turncall", link: "https://github.com/kobikis/turncall/pull/1" }] },
      {
        watchId: "w2",
        items: [
          { id: "1", title: "Add charts", from: "kobikis/turncall", link: "https://github.com/kobikis/turncall/pull/1" },
          { id: "2", title: "Fix it", from: "kobikis/other", link: "https://github.com/kobikis/other/pull/2" },
        ],
      },
    ]);
  });

  it("reports calendar events coming up whose title has the watch's words, any case", async () => {
    const { check } = setup({
      mcpReads: inMemoryMcpReads({
        events: [
          event("e1", "Interview: Sam", "2026-12-07T09:00:00.000Z"),
          event("e2", "Standup", "2026-12-07T07:00:00.000Z"),
          event("e3", "Past INTERVIEW", "2026-12-01T09:00:00.000Z"),
          event("e4", "Final interview", "2027-01-20T09:00:00.000Z"),
        ],
      }),
    });

    const watched = await check([{ watchId: "w1", source: { kind: "calendar", words: "interview" } }]);

    expect(watched).toEqual([
      {
        watchId: "w1",
        items: [
          { id: "e1", title: "Interview: Sam", start: "2026-12-07T09:00:00.000Z" },
          { id: "e4", title: "Final interview", start: "2027-01-20T09:00:00.000Z" },
        ],
      },
    ]);
  });

  it("says why a watch couldn't look, without failing the heartbeat or the other watches", async () => {
    const { check } = setup({ mcpReads: MCP_READS_GATEWAY_DOWN, githubNotifications: NO_GITHUB_NOTIFICATIONS });

    const watched = await check([
      { watchId: "w1", source: { kind: "mail", query: "invoice" } },
      { watchId: "w2", source: { kind: "github", reason: "mention" } },
    ]);

    expect(watched).toEqual([
      { watchId: "w1", failed: expect.stringContaining("Gmail isn't connected") },
      { watchId: "w2", failed: expect.stringContaining("GitHub notifications aren't connected") },
    ]);
  });

  it("says GitHub isn't connected when the Assistant has no GitHub at all", async () => {
    const { check } = setup();
    expect(await check([{ watchId: "w1", source: { kind: "github", reason: "mention" } }])).toEqual([
      { watchId: "w1", failed: expect.stringContaining("GitHub notifications aren't connected") },
    ]);
  });

  it("reports nothing about watches when the heartbeat has none", async () => {
    const { check } = setup();
    expect(await check([])).toBeUndefined();
  });

  it("cuts long titles, and reports at most 50 items for a watch", async () => {
    const many = Array.from({ length: 60 }, (_, at) => mail(`m${at}`, "a@x.com", `Invoice ${"x".repeat(300)}`));
    const { check } = setup({ mcpReads: inMemoryMcpReads({ mail: many }) });
    const [found] = (await check([{ watchId: "w1", source: { kind: "mail", query: "invoice" } }]))!;
    expect("items" in found! && found.items.length).toBeLessThanOrEqual(50);
    expect("items" in found! && [...found.items[0]!.title].length).toBe(200);
  });
});

describe("a heartbeat's watches across the wire", () => {
  it("takes well-formed watches and drops the heartbeat that carries a malformed one", () => {
    const base = { type: "Heartbeat", heartbeatId: "h1", at: AT, digest: false, timeZone: "UTC" };
    expect(parseToAssistant({ ...base, watches: [{ watchId: "w1", source: { kind: "mail", query: "x" } }] })).toEqual({
      ...base,
      watches: [{ watchId: "w1", source: { kind: "mail", query: "x" } }],
    });
    expect(parseToAssistant(base)).toEqual(base);
    expect(parseToAssistant({ ...base, watches: [{ watchId: "w1", source: { kind: "drive", query: "x" } }] })).toBeUndefined();
    expect(parseToAssistant({ ...base, watches: [{ watchId: "w1", source: { kind: "mail", query: "x".repeat(201) } }] })).toBeUndefined();
    expect(parseToAssistant({ ...base, watches: "all" })).toBeUndefined();
  });
});
