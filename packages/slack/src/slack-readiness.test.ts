import { createForeman, INBOX_CHOICE_TEXT, type TestRunResult } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { blocksText, createFakeSlack } from "./fakes.ts";

// A Target Repo that failed its Readiness check (spec #290), in the Order's Slack thread.

const THREAD = { channel: "CWORK", threadTs: "1700000000.000100" };
const REPO = "kobikis/example-app";
const TITLE = `${REPO} isn't ready to build on: its tests fail`;
const FAILED: TestRunResult = { outcome: "failed", output: "1 test failed: header <nav>" };
const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";
const TICKETS = [{ key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: [] }];

/** An Order started in a Slack thread, being grilled while its repo's tests run until the test ends them. */
async function checking() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  ports.agentRunner.holdsReadinessTests = true;
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  await slack.receive(mention(slack.botUserId, `Add a dark mode toggle repo:${REPO}`));
  const order = () => foreman.orders()[0]!;
  const finish = (summary?: string) => ports.agentRunner.finish(ports.agentRunner.runs.at(-1)!.runId, summary);
  return {
    ports,
    foreman,
    slack,
    order,
    item: () => foreman.inbox().find((candidate) => candidate.kind === "ReadinessFailed")!,
    message: () => slack.messages().find((message) => message.text.startsWith(`*Inbox:* ${TITLE}`)),
    /** What `status?` answers. */
    async status() {
      const asked = slack.messages().length;
      await slack.receive(mention(slack.botUserId, "status?", "1700000001.000100"));
      await vi.waitFor(() => expect(slack.messages().slice(asked).some(({ text }) => text.startsWith("*Open Orders*"))).toBe(true));
      return slack.messages().findLast(({ text }) => text.startsWith("*Open Orders*"))!.text;
    },
    /** Grilling, the spec Gate and Ticketing, up to Building. */
    async toBuilding() {
      await finish();
      await finish(SPEC);
      const gate = foreman.inbox().find((candidate) => candidate.kind === "SpecGate")!;
      await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
      await finish(["```json", JSON.stringify(TICKETS), "```"].join("\n"));
      expect(order().phase).toBe("Building");
    },
  };
}

/** The same Order once the check failed both its tries, its item posted. */
async function failed() {
  const context = await checking();
  await context.ports.agentRunner.finishTests(FAILED);
  await context.ports.agentRunner.finishTests(FAILED);
  await vi.waitFor(() => expect(context.message()).toBeDefined());
  return context;
}

function mention(botUserId: string, text: string, ts = THREAD.threadTs) {
  return {
    type: "event_callback",
    team_id: "T1",
    api_app_id: "A1",
    event_id: `Ev${ts}`,
    event_time: 1_700_000_000,
    event: { type: "app_mention", user: "UOWNER", text: `<@${botUserId}> ${text}`, ts, event_ts: ts, channel: THREAD.channel },
  };
}

function click(actionId: string, itemId: string, messageTs: string) {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: messageTs, channel_id: THREAD.channel, is_ephemeral: false },
    channel: { id: THREAD.channel },
    message: { type: "message", ts: messageTs, thread_ts: THREAD.threadTs, text: "" },
    actions: [{ type: "button", action_id: actionId, block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
  };
}

describe("a failed Readiness check, in the Order's Slack thread", () => {
  it("is posted with what failed, the end of the output, Check again and Go on anyway", async () => {
    const { item, message } = await failed();

    expect(message()).toMatchObject(THREAD);
    const blocks = blocksText(message()!.blocks);
    expect(blocks).toContain("`npm ci &amp;&amp; npm test`");
    expect(blocks).toContain("```1 test failed: header &lt;nav&gt;```");
    expect(blocks).toContain(INBOX_CHOICE_TEXT.ReadinessFailed);
    // Go on anyway is a way on, so neither button is a danger.
    expect(message()!.blocks!.find((block) => block.type === "actions")).toEqual({
      type: "actions",
      block_id: `inbox:${item().id}`,
      elements: [
        { type: "button", action_id: "inbox_approve", value: item().id, text: { type: "plain_text", text: "Check again" }, style: "primary" },
        { type: "button", action_id: "inbox_reject", value: item().id, text: { type: "plain_text", text: "Go on anyway" } },
      ],
    });
  });

  it("checks the repo again when the owner clicks Check again", async () => {
    const { ports, foreman, slack, item, message } = await failed();
    expect(ports.agentRunner.testRuns).toHaveLength(2);

    await slack.receive(click("inbox_approve", item().id, message()!.ts));

    expect(ports.agentRunner.testRuns).toHaveLength(3);
    expect(foreman.inbox()).toEqual([]);
    await vi.waitFor(() => expect(message()!.text).toContain("*Checked again* via Slack."));
    expect(message()!.blocks!.some((block) => block.type === "actions")).toBe(false);
  });

  it("starts Building when the owner clicks Go on anyway, with nothing more to fill in", async () => {
    const { foreman, slack, order, item, message, toBuilding } = await failed();
    await toBuilding();
    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Ready"]);

    await slack.receive(click("inbox_reject", item().id, message()!.ts));

    expect(slack.modals()).toEqual([]);
    expect(foreman.inbox()).toEqual([]);
    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Running"]);
    await vi.waitFor(() => expect(message()!.text).toContain("*Went on anyway* via Slack."));
  });

  it("is resolved in Slack too when the web UI decides first, and a late click changes nothing", async () => {
    const { ports, foreman, slack, order, item, message } = await failed();
    const { id } = item();

    await foreman.execute({ type: "ResolveInboxItem", itemId: id, decision: "reject", from: "ui" });

    await vi.waitFor(() => expect(message()!.text).toContain("*Went on anyway* via UI."));
    expect(message()!.blocks!.some((block) => block.type === "actions")).toBe(false);
    await slack.receive(click("inbox_approve", id, message()!.ts));
    expect(ports.agentRunner.testRuns).toHaveLength(2);
    expect(order().readiness).toEqual([expect.objectContaining({ targetRepo: REPO, state: "allowed" })]);
  });
});

describe("Slack's status? on an Order's Readiness check", () => {
  it("says the repo is being checked while the owner is grilled, then what Building waits for", async () => {
    const { ports, status, toBuilding } = await checking();
    expect(await status()).toContain(`• Add a dark mode toggle (\`${REPO}\`) · Readiness check of ${REPO} under way`);

    await toBuilding();
    expect(await status()).toContain(`• Add a dark mode toggle (\`${REPO}\`) · Building waits for the Readiness check of ${REPO}\n`);

    await ports.agentRunner.finishTests({ outcome: "passed" });
    expect(await status()).toContain(`• Add a dark mode toggle (\`${REPO}\`)\n`);
  });

  it("says a failed one waits for the owner's choice", async () => {
    const { status, toBuilding } = await failed();
    expect(await status()).toContain(`(\`${REPO}\`) · Readiness check of ${REPO} waits for your choice\n`);

    await toBuilding();
    expect(await status()).toContain(`(\`${REPO}\`) · Building waits for your choice on the Readiness check of ${REPO}\n`);
  });
});

describe("the owner's notice of a failed Readiness check", () => {
  it("reaches their DM once, a minute after the item opened", async () => {
    const { ports, slack, item } = await failed();
    const dms = () => slack.messages().filter((message) => message.channel === "DOWNER").map((message) => message.text);

    await ports.clock.advance(59_000);
    expect(dms()).toEqual([]);
    await ports.clock.advance(1_000);

    await vi.waitFor(() => expect(dms()).toEqual([`*${TITLE}*\nBuilding waits until ${REPO} passes its Readiness check or you go on anyway.\n\`/inbox?item=${item().id}\``]));
    await ports.clock.advance(3_600_000);
    expect(dms()).toHaveLength(1);
  });
});
