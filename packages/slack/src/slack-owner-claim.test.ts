import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack, isPlainMessage } from "./fakes.ts";
import type { OwnershipClaim } from "./slack-surface.ts";

// Claiming the factory from Slack (README "Slack"): the Slack card shows a
// one-time code, and whoever DMs the bot `claim <code>` becomes the owner.
// The Surface only passes the claim on and answers; the server judges it.

const FACTORY_CHANNEL = "CFACTORY";
const OWNER = "UOWNER";
const CLAIMER = "UNEWOWNER";
const CODE = "482913";
const CLAIMED = "You're now this factory's owner.";
const REFUSED =
  "That claim didn't work. To claim this factory, start a claim on the Slack card in General settings, then DM me the one-time code it shows.";

function setup(options: { owner?: string | undefined; claims?: "claimed" | "refused" | "none" } = {}) {
  let owner = "owner" in options ? options.owner : OWNER;
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const commands: ForemanCommand[] = [];
  const recording: Foreman = {
    ...foreman,
    execute: (command) => {
      commands.push(command);
      return foreman.execute(command);
    },
  };
  const claimed: OwnershipClaim[] = [];
  const outcome = options.claims ?? "refused";
  const slack = createFakeSlack({
    foreman: recording,
    factoryChannel: FACTORY_CHANNEL,
    ownerUserId: () => owner,
    ...(outcome !== "none" && {
      claimOwnership: async (claim: OwnershipClaim) => {
        claimed.push(claim);
        if (outcome === "claimed") owner = claim.userId;
        return outcome;
      },
    }),
  });
  const unknownSenders = () => foreman.inbox().filter((item) => item.kind === "UnknownSender");
  const replies = () => slack.messages().filter((message) => isPlainMessage(message));
  return { foreman, commands, slack, claimed, unknownSenders, replies };
}

let nextTs = 1_700_300_000;
function ts(): string {
  nextTs += 1;
  return `${nextTs}.000100`;
}

function eventCallback(event: Record<string, unknown>) {
  return { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${ts()}`, event_time: 1_700_000_000, event };
}

function directMessage(text: string, user = CLAIMER) {
  const at = ts();
  return eventCallback({ type: "message", channel_type: "im", user, text, ts: at, event_ts: at, channel: `D${user}` });
}

function channelMessage(text: string, user = CLAIMER) {
  const at = ts();
  return eventCallback({ type: "message", channel_type: "channel", user, text, ts: at, event_ts: at, channel: FACTORY_CHANNEL });
}

function mention(text: string, user = CLAIMER) {
  const at = ts();
  return eventCallback({ type: "app_mention", user, text: `<@UFACTORY> ${text}`, ts: at, event_ts: at, channel: FACTORY_CHANNEL });
}

describe("claiming the factory from Slack", () => {
  it("passes a DMed code to the server, and the new owner hears they own the factory", async () => {
    const { slack, claimed, commands, replies, unknownSenders } = setup({ owner: undefined, claims: "claimed" });

    await slack.receive(directMessage(`claim ${CODE}`));

    expect(claimed).toEqual([{ userId: CLAIMER, code: CODE, direct: true }]);
    expect(replies()).toEqual([expect.objectContaining({ channel: `D${CLAIMER}`, text: CLAIMED })]);
    expect(replies()[0]).not.toHaveProperty("threadTs");
    expect(commands).toEqual([]);
    expect(unknownSenders()).toEqual([]);
  });

  it("reads the code however Slack sends it: any case, spaces, a # in front", async () => {
    const { slack, claimed } = setup();

    await slack.receive(directMessage(`  Claim   #${CODE} `));

    expect(claimed).toEqual([{ userId: CLAIMER, code: CODE, direct: true }]);
  });

  it("gives a refused claim the same neutral reply, whatever the reason, and opens an UnknownSender item", async () => {
    const { slack, replies, unknownSenders, commands } = setup({ claims: "refused" });

    await slack.receive(directMessage("claim 111111"));

    expect(replies()).toEqual([expect.objectContaining({ channel: `D${CLAIMER}`, text: REFUSED })]);
    expect(commands).toEqual([]);
    expect(unknownSenders()).toEqual([expect.objectContaining({ channel: "slack", senderId: CLAIMER, senderLabel: `Slack user ${CLAIMER}` })]);
  });

  it("reports a refused claim from anyone while no owner is set, but never the owner's own", async () => {
    const nobody = setup({ owner: undefined });
    await nobody.slack.receive(directMessage("claim 111111"));
    expect(nobody.unknownSenders()).toHaveLength(1);

    const theOwner = setup();
    await theOwner.slack.receive(directMessage("claim 111111", OWNER));
    expect(theOwner.replies().map((reply) => reply.text)).toEqual([REFUSED]);
    expect(theOwner.unknownSenders()).toEqual([]);
  });

  it("opens one UnknownSender item a day per sender, however many claims they try", async () => {
    const { slack, unknownSenders } = setup();

    for (const code of ["111111", "222222", "333333"]) await slack.receive(directMessage(`claim ${code}`));

    expect(unknownSenders()).toHaveLength(1);
  });

  it("passes a claim said in a channel on as not direct, so the server refuses it, and replies neutrally in a thread", async () => {
    const { slack, claimed, replies, commands } = setup();
    const said = channelMessage(`claim ${CODE}`);

    await slack.receive(said);

    expect(claimed).toEqual([{ userId: CLAIMER, code: CODE, direct: false }]);
    expect(replies()).toEqual([expect.objectContaining({ channel: FACTORY_CHANNEL, threadTs: said.event.ts, text: REFUSED })]);
    expect(commands).toEqual([]);
  });

  it("treats a claim mentioning the bot in a channel the same, and starts no Order from it", async () => {
    const { slack, claimed, replies, commands } = setup({ claims: "claimed" });
    const said = mention(`claim ${CODE}`, OWNER);

    await slack.receive(said);

    expect(claimed).toEqual([{ userId: OWNER, code: CODE, direct: false }]);
    expect(replies()).toEqual([expect.objectContaining({ channel: FACTORY_CHANNEL, threadTs: said.event.ts })]);
    expect(commands).toEqual([]);
  });

  it("refuses every claim when the server takes none, and a claim from no one", async () => {
    const { slack, replies, claimed } = setup({ claims: "none" });

    await slack.receive(directMessage(`claim ${CODE}`));
    await slack.receive(eventCallback({ type: "message", channel_type: "im", text: `claim ${CODE}`, ts: ts(), channel: "DSOMEONE" }));

    expect(claimed).toEqual([]);
    expect(replies().map((reply) => reply.text)).toEqual([REFUSED, REFUSED]);
  });

  it("doesn't take words after `claim` that aren't a code as a claim", async () => {
    const { slack, claimed, commands, replies } = setup();

    await slack.receive(directMessage("claim my expenses for November", OWNER));

    expect(claimed).toEqual([]);
    expect(commands).toEqual([]);
    expect(replies().map((reply) => reply.text)).toEqual(["The Assistant moved to qbot: message qbot's own Slack app."]);
  });

  it("never repeats the code: not in a reply, an Inbox item, or a command", async () => {
    const { slack, foreman, commands } = setup();

    await slack.receive(directMessage(`claim ${CODE}`));
    await slack.receive(channelMessage(`claim ${CODE}`));
    await slack.receive(mention(`claim ${CODE}`));

    // The UnknownSender item is posted to the factory channel too.
    await vi.waitFor(() => expect(slack.messages().some((message) => !isPlainMessage(message))).toBe(true));
    expect(slack.messages().length).toBeGreaterThan(3);
    expect(JSON.stringify({ messages: slack.messages(), inbox: foreman.inbox(), commands })).not.toContain(CODE);
  });
});
