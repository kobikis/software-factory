import { createForeman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

const HOUR = 3_600_000;

// Thursday 3 December 2026, 07:00 in Jerusalem.
function setup({ ownerUserId }: { ownerUserId: string | undefined } = { ownerUserId: "UOWNER" }) {
  const ports = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") });
  const foreman = createForeman(ports, { assistantHeartbeat: { everyMinutes: 60, digestAt: "08:00", timeZone: "Asia/Jerusalem" } });
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId });
  return { ports, slack, foreman };
}

describe("the Assistant's digest and urgent news in Slack", () => {
  it("posts the 08:00 digest to the owner's DM, not the factory channel", async () => {
    const { ports, slack } = setup();
    await ports.clock.advance(HOUR);

    await ports.assistant.reportHeartbeat({ digest: "Good morning. Your digest for Thursday 3 December:\n• No unread mail." });

    await vi.waitFor(() =>
      expect(slack.messages()).toEqual([
        expect.objectContaining({ channel: "DOWNER", text: "*Assistant digest*\nGood morning. Your digest for Thursday 3 December:\n• No unread mail." }),
      ]),
    );
  });

  it("posts urgent news to the owner's DM, and nothing for a quiet heartbeat", async () => {
    const { ports, slack } = setup();
    await ports.clock.advance(HOUR);
    await ports.assistant.reportHeartbeat({ digest: "Good morning." });
    await ports.clock.advance(HOUR);
    await ports.assistant.reportHeartbeat({ urgent: [] });
    await ports.clock.advance(HOUR);

    await ports.assistant.reportHeartbeat({ urgent: ["Urgent mail from <ops@example.com>: prod is down"] });

    await vi.waitFor(() =>
      expect(slack.messages()).toEqual([
        expect.objectContaining({ text: "*Assistant digest*\nGood morning." }),
        expect.objectContaining({ channel: "DOWNER", text: ":rotating_light: *Assistant:* Urgent mail from &lt;ops@example.com&gt;: prod is down" }),
      ]),
    );
  });

  it("posts to the factory channel while no owner is set, so nothing is lost", async () => {
    const { ports, slack } = setup({ ownerUserId: undefined });
    await ports.clock.advance(HOUR);

    await ports.assistant.reportHeartbeat({ digest: "Good morning.", urgent: ["Prod is down"] });

    await vi.waitFor(() =>
      expect(slack.messages()).toEqual([
        expect.objectContaining({ channel: "CFACTORY", text: "*Assistant digest*\nGood morning." }),
        expect.objectContaining({ channel: "CFACTORY", text: ":rotating_light: *Assistant:* Prod is down" }),
      ]),
    );
  });

  it("posts the factory's one-off notice to the owner's DM as the Assistant's word, neither digest nor alarm", async () => {
    const { slack, foreman } = setup();

    await foreman.postAssistantNotice("Google may still list the old grant at https://myaccount.google.com/permissions.");

    await vi.waitFor(() =>
      expect(slack.messages()).toEqual([
        expect.objectContaining({ channel: "DOWNER", text: "*Assistant:* Google may still list the old grant at https://myaccount.google.com/permissions." }),
      ]),
    );
  });
});
