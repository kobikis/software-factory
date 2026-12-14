import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { InMemoryConnectors, NO_CONNECTORS, type Connectors } from "./connectors.ts";

const NOW = new Date("2026-12-04T06:00:00.000Z");

const connectors = new InMemoryConnectors({
  mail: [
    {
      id: "m1",
      from: "Dana <dana@example.com>",
      subject: "Invoice overdue",
      snippet: "Please pay",
      receivedAt: "2026-12-04T05:55:00.000Z",
      unread: true,
      important: true,
    },
    { id: "m2", from: "news@example.com", subject: "Weekly news", snippet: "…", receivedAt: "2026-12-03T05:00:00.000Z", unread: false, important: false },
  ],
  events: [
    { id: "e1", title: "Standup", start: "2026-12-04T06:20:00.000Z", end: "2026-12-04T06:35:00.000Z", allDay: false },
    { id: "e2", title: "Next week", start: "2026-12-11T06:20:00.000Z", end: "2026-12-11T06:35:00.000Z", allDay: false },
  ],
  files: [{ id: "f1", name: "Q4 plan", mimeType: "text/plain", modifiedAt: "2026-12-03T12:00:00.000Z", text: "Ship the gateway." }],
});

async function ask(text: string, reach: Connectors = connectors) {
  return new CannedResearchRuntime({ connectors: reach, now: () => NOW }).research(text, () => {});
}

describe("the canned Assistant, asked to look something up", () => {
  it("lists the mail that matches, newest first", async () => {
    expect(await ask("look up mail: invoice")).toBe("Mail matching \"invoice\":\n• Dana <dana@example.com>: Invoice overdue");
  });

  it("lists the calendar's next day", async () => {
    expect(await ask("look up calendar")).toBe("Calendar, the next 24 hours:\n• 2026-12-04T06:20:00.000Z Standup");
  });

  it("finds Drive files that match and reads the first", async () => {
    expect(await ask("look up drive: q4")).toBe("Drive files matching \"q4\":\n• Q4 plan\n\nQ4 plan says: Ship the gateway.");
  });

  it("says when nothing matches", async () => {
    expect(await ask("look up mail: nothing-like-this")).toBe("Mail matching \"nothing-like-this\": none.");
  });

  it("passes on why it can't look, rather than saying nothing was found", async () => {
    expect(await ask("look up calendar", NO_CONNECTORS)).toBe(
      "Google Calendar isn't connected, so I can't see the calendar. The owner can connect Google for the Assistant on the factory's Assistant settings page.",
    );
  });

  it("still looks nothing up for anything else", async () => {
    expect(await ask("TOML parsers")).toContain("the canned Assistant looks nothing up");
  });
});

describe("the canned Assistant, asked to draft on GitHub (ADR-0015)", () => {
  it("proposes a comment on an issue or PR", async () => {
    expect(await ask("comment on octo-org/widgets#12: Thanks, the fix is in #14.")).toBe(
      'Drafted a GitHub comment; it waits for your approval in the Inbox.\n<outbound-action>{"github":{"op":"comment","repo":"octo-org/widgets","number":12,"body":"Thanks, the fix is in #14."}}</outbound-action>',
    );
  });

  it("proposes a new issue, with or without text", async () => {
    expect(await ask("open issue on octo-org/gadgets: Docs say v1 | They should say v2.")).toBe(
      'Drafted a GitHub issue; it waits for your approval in the Inbox.\n<outbound-action>{"github":{"op":"open-issue","repo":"octo-org/gadgets","title":"Docs say v1","body":"They should say v2."}}</outbound-action>',
    );
    expect(await ask("open issue on octo-org/gadgets: Docs say v1")).toContain('"title":"Docs say v1","body":""');
  });
});

describe("the canned Assistant, held by a test (ASSISTANT_CANNED_HOLD_FILE)", () => {
  it("answers only once the hold file exists, so a test decides when its Task ends", async () => {
    const holdFile = join(mkdtempSync(join(tmpdir(), "canned-hold-")), "release");
    let answer: string | undefined;
    const asked = new CannedResearchRuntime({ holdFile })
      .research("TOML parsers", () => {})
      .then((text) => (answer = text));

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(answer).toBeUndefined();

    writeFileSync(holdFile, "");
    await asked;
    expect(answer).toContain("the canned Assistant looks nothing up");
  });
});
