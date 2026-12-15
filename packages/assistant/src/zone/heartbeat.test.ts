import { describe, expect, it } from "vitest";
import type { FromAssistant } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import { InMemoryConnectors, type CalendarEvent, type MailMessage } from "./connectors.ts";
import { connectorMcpReads } from "./mcp-reads.ts";
import { InMemoryAssistantMemory } from "./memory.ts";

// Mail and the calendar come as through the owner's MCP connections to Google (spec #225), here over a made-up mailbox and calendar;
// mcp-reads.test.ts reads them through the gateway and the fake Google servers.

// Friday 4 December 2026, 08:00 in Jerusalem (06:00 UTC).
const EIGHT_AM = "2026-12-04T06:00:00.000Z";
const TZ = "Asia/Jerusalem";

function mail(id: string, subject: string, receivedAt: string, extra: Partial<MailMessage> = {}): MailMessage {
  return { id, from: "dana@example.com", subject, snippet: "…", receivedAt, unread: true, important: false, ...extra };
}

function event(id: string, title: string, start: string, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  const end = new Date(new Date(start).getTime() + 30 * 60_000).toISOString();
  return { id, title, start, end, allDay: false, ...extra };
}

function setup(world: ConstructorParameters<typeof InMemoryConnectors>[0] = {}) {
  const memory = new InMemoryAssistantMemory();
  const sent: FromAssistant[] = [];
  const zone = createAssistant({
    runtime: {
      async research() {
        throw new Error("A heartbeat never calls the model.");
      },
    },
    mcpReads: connectorMcpReads(new InMemoryConnectors(world)),
    memory,
    now: () => new Date(EIGHT_AM),
    send: (message) => sent.push(message),
  });
  let next = 0;
  async function heartbeat(at: string, digest: boolean) {
    const heartbeatId = `h${++next}`;
    await zone.handle({ type: "Heartbeat", heartbeatId, at, digest, timeZone: TZ });
    const report = sent.find((message) => "heartbeatId" in message && message.heartbeatId === heartbeatId);
    if (!report) throw new Error("No heartbeat report");
    return report;
  }
  return { heartbeat, memory, sent };
}

describe("the Assistant's heartbeat", () => {
  it("puts together the morning digest from the owner's calendar and unread mail, with no Drive", async () => {
    const { heartbeat } = setup({
      events: [
        event("e1", "Standup", "2026-12-04T07:30:00.000Z"),
        event("e2", "Dentist", "2026-12-04T13:00:00.000Z"),
        event("e3", "Tomorrow's thing", "2026-12-05T07:00:00.000Z"),
      ],
      mail: [
        mail("m1", "Invoice for November", "2026-12-03T15:00:00.000Z"),
        mail("m2", "Old read mail", "2026-12-03T16:00:00.000Z", { unread: false }),
      ],
      files: [{ id: "f1", name: "Q4 plan", mimeType: "text/plain", modifiedAt: "2026-12-03T20:00:00.000Z" }],
    });

    const report = await heartbeat(EIGHT_AM, true);

    expect(report).toEqual({
      type: "HeartbeatReported",
      heartbeatId: "h1",
      urgent: [],
      digest: [
        "Good morning. Your digest for Friday 4 December:",
        "• Calendar today (2): 09:30 Standup; 15:00 Dentist",
        "• Unread mail (1): dana@example.com: Invoice for November",
      ].join("\n"),
    });
  });

  it("says so when there is nothing to report in the digest", async () => {
    const { heartbeat } = setup();

    const report = await heartbeat(EIGHT_AM, true);

    expect(report).toMatchObject({
      digest: [
        "Good morning. Your digest for Friday 4 December:",
        "• Nothing on your calendar today.",
        "• No unread mail.",
      ].join("\n"),
    });
  });

  it("stays silent when nothing is urgent", async () => {
    const { heartbeat } = setup({
      events: [event("e1", "Lunch", "2026-12-04T10:00:00.000Z")],
      mail: [mail("m1", "Newsletter", "2026-12-04T05:00:00.000Z")],
    });

    expect(await heartbeat("2026-12-04T08:00:00.000Z", false)).toEqual({ type: "HeartbeatReported", heartbeatId: "h1", urgent: [] });
  });

  it("flags a meeting about to start and urgent unread mail, once each", async () => {
    const { heartbeat } = setup({
      events: [event("e1", "Board call", "2026-12-04T08:20:00.000Z"), event("e2", "All-day offsite", "2026-12-04T00:00:00.000Z", { allDay: true })],
      mail: [
        mail("m1", "URGENT: production is down", "2026-12-04T07:50:00.000Z", { from: "ops@example.com" }),
        mail("m2", "Can you look at this asap?", "2026-12-04T07:55:00.000Z", { unread: false }),
      ],
    });

    expect(await heartbeat("2026-12-04T08:00:00.000Z", false)).toMatchObject({
      urgent: ["Board call starts at 10:20, in 20 minutes.", "Urgent mail from ops@example.com: URGENT: production is down"],
    });
    expect(await heartbeat("2026-12-04T08:10:00.000Z", false)).toMatchObject({ urgent: [] });
  });

  it("remembers its digests in its private memory", async () => {
    const { heartbeat, memory } = setup();

    await heartbeat(EIGHT_AM, true);

    expect(await memory.heartbeats()).toEqual([
      expect.objectContaining({ heartbeatId: "h1", at: EIGHT_AM, digest: expect.stringContaining("Good morning"), alerted: [] }),
    ]);
  });

  it("keeps no digest while the owner has paused memory, yet still tells each urgent thing once", async () => {
    const { heartbeat, memory } = setup({ mail: [mail("m1", "URGENT: production is down", "2026-12-04T05:50:00.000Z", { from: "ops@example.com" })] });
    await memory.setPaused(true);

    expect(await heartbeat(EIGHT_AM, true)).toMatchObject({ digest: expect.stringContaining("Good morning"), urgent: [expect.stringContaining("production is down")] });
    expect(await heartbeat("2026-12-04T06:10:00.000Z", false)).toMatchObject({ urgent: [] });

    expect((await memory.heartbeats()).map((past) => past.digest)).toEqual([undefined, undefined]);
  });

  it("reports why it couldn't check in", async () => {
    const memory = new InMemoryAssistantMemory();
    const sent: FromAssistant[] = [];
    const working = connectorMcpReads(new InMemoryConnectors());
    const zone = createAssistant({
      runtime: { research: async () => "" },
      mcpReads: { ...working, mail: () => Promise.reject(new Error("Google said no.")) },
      memory,
      now: () => new Date(EIGHT_AM),
      send: (message) => sent.push(message),
    });

    await zone.handle({ type: "Heartbeat", heartbeatId: "h1", at: EIGHT_AM, digest: true, timeZone: TZ });

    expect(sent).toEqual([{ type: "HeartbeatFailed", heartbeatId: "h1", reason: "Google said no." }]);
  });

  describe("without Gmail or Calendar MCP connections it may read through", () => {
    function unconnected() {
      const sent: FromAssistant[] = [];
      const zone = createAssistant({
        runtime: { research: async () => "" },
        memory: new InMemoryAssistantMemory(),
        now: () => new Date(EIGHT_AM),
        send: (message) => sent.push(message),
      });
      return {
        async heartbeat(at: string, digest: boolean) {
          await zone.handle({ type: "Heartbeat", heartbeatId: "h1", at, digest, timeZone: TZ });
          return sent[0];
        },
      };
    }

    it("says in the digest that the calendar and mail aren't connected, rather than that there's nothing", async () => {
      expect(await unconnected().heartbeat(EIGHT_AM, true)).toEqual({
        type: "HeartbeatReported",
        heartbeatId: "h1",
        urgent: [],
        digest: [
          "Good morning. Your digest for Friday 4 December:",
          "• Calendar: not connected.",
          "• Mail: not connected.",
          "Set search_threads On on a Gmail MCP connection, and list_events On on a Google Calendar one, in Assistant settings to see them here.",
        ].join("\n"),
      });
    });

    it("stays silent on the urgent checks", async () => {
      expect(await unconnected().heartbeat(EIGHT_AM, false)).toEqual({ type: "HeartbeatReported", heartbeatId: "h1", urgent: [] });
    });
  });
});
