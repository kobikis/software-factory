import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

// Assistant conversations in Slack (README "Assistant conversations"): a
// reply in a Task's thread continues that thread's conversation; a message
// written while its Task is at work waits, and Slack says so.

function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") });
  const foreman = createForeman(ports, { timeZone: "UTC" });
  const commands: ForemanCommand[] = [];
  const recording: Foreman = {
    ...foreman,
    execute: (command) => {
      commands.push(command);
      return foreman.execute(command);
    },
  };
  const slack = createFakeSlack({ foreman: recording, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  return { foreman, commands, slack, ports };
}

let nextTs = 1_700_300_000;
function dm(text: string, threadTs?: string) {
  nextTs += 1;
  const at = `${nextTs}.000100`;
  return {
    type: "event_callback",
    team_id: "T1",
    api_app_id: "A1",
    event_id: `Ev${at}`,
    event_time: 1_700_000_000,
    event: { type: "message", channel_type: "im", user: "UOWNER", text, ts: at, event_ts: at, channel: "DOWNER", ...(threadTs !== undefined && { thread_ts: threadTs }) },
  };
}

describe("Assistant conversations in Slack", () => {
  it("a reply in a Task's thread continues it, and says it is queued while the Task before it is at work", async () => {
    const { slack, ports, foreman } = setup();
    const first = dm("Which flights to Lisbon on Friday?");
    await slack.receive(first);
    await slack.receive(dm("The cheaper one?", first.event.ts));

    await vi.waitFor(() => expect(slack.messages().at(-1)).toMatchObject({ channel: "DOWNER", threadTs: first.event.ts, text: "Queued: I'll take this once I've answered the last one." }));
    const [asked, queued] = foreman.assistantTasks();
    expect(queued).toMatchObject({ status: "Queued", conversationId: asked!.conversationId });

    await ports.assistant.answer(asked!.id, "TAP at 9:05.");
    await vi.waitFor(() => expect(ports.assistant.tasks.at(-1)?.earlier?.turns).toEqual([{ text: "Which flights to Lisbon on Friday?", answer: "TAP at 9:05." }]));
  });

  it("a reply under a scheduled run posted on its own in the DM continues from that run", async () => {
    const { slack, ports, foreman, commands } = setup();
    expect((await foreman.execute({ type: "CreateSchedule", text: "Daily digest", rule: { kind: "daily", time: "08:00" }, from: "ui", sendTo: "slack" })).ok).toBe(true);
    await ports.clock.advance(4 * 3_600_000);
    const run = ports.assistant.tasks[0]!;
    await ports.assistant.answer(run.taskId, "Two new mails.");
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    const posted = slack.messages()[0]!;

    await slack.receive(dm("Who from?", posted.ts));

    expect(commands.at(-1)).toMatchObject({ type: "StartAssistantTask", text: "Who from?", conversation: { task: run.taskId } });
    expect(ports.assistant.tasks.at(-1)?.earlier?.turns).toEqual([{ text: "Daily digest", answer: "Two new mails." }]);
  });
});
