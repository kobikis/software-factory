import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import type { InboxItem, InboxResolution, NewInboxItem, UnknownSenderItem } from "./inbox.ts";

/**
 * The chat channels a Surface takes requests from, where only the owner may
 * ask the Assistant or change the factory. A channel added later (Telegram)
 * joins this list and SENDER_CHANNEL_TITLES.
 */
export const SENDER_CHANNELS = ["slack"] as const;

export type SenderChannel = (typeof SENDER_CHANNELS)[number];

/** What each channel is called in words: "Slack". */
export const SENDER_CHANNEL_TITLES: Readonly<Record<SenderChannel, string>> = { slack: "Slack" };

/**
 * Someone other than the owner, as a Surface knows them: the channel, the
 * channel's own id for them, and a label to show. Never what they said.
 */
export interface UnknownSender {
  readonly channel: SenderChannel;
  /** The channel's id for the sender, e.g. a Slack user id. */
  readonly senderId: string;
  /** How Surfaces name the sender, e.g. "Slack user U0123". */
  readonly senderLabel: string;
}

export type UnknownSenderReport = { readonly ok: true; readonly opened: boolean } | { readonly ok: false; readonly error: string };

const SENDER_ID = /^[\w.:@-]{1,64}$/;
const MAX_LABEL = 80;

/** Why a report can't be taken, if it can't. Nothing about its shape is trusted. */
function reportProblem(sender: UnknownSender): string | undefined {
  if (!(SENDER_CHANNELS as readonly unknown[]).includes(sender?.channel)) return `The channel must be ${SENDER_CHANNELS.join(" or ")}.`;
  if (typeof sender.senderId !== "string" || !SENDER_ID.test(sender.senderId)) return "The sender's id must be one short word.";
  const label = sender.senderLabel;
  if (typeof label !== "string" || label.trim() === "" || label.length > MAX_LABEL || !/^[^\p{Cc}]+$/u.test(label)) {
    return `The sender's label must be one line of at most ${MAX_LABEL} characters.`;
  }
  return undefined;
}

/** The UTC day an ISO-8601 time falls on, e.g. "2026-12-04". */
function dayOf(iso: string): string {
  return iso.slice(0, 10);
}

export interface UnknownSendersDeps {
  now(): string;
  /** Open items, then the recently resolved ones: whichever already tells the owner about a sender today. */
  inbox(): readonly InboxItem[];
  resolvedInbox(): readonly InboxItem[];
  openInboxItem(fields: NewInboxItem): Promise<void>;
  closeInboxItem(item: InboxItem, fields: Omit<InboxResolution, "at">): Promise<unknown>;
}

/**
 * Tells the owner when someone else tried to ask the Assistant or change the
 * factory from a chat channel (README "Slack"): an UnknownSender Inbox item,
 * at most one per sender per UTC day. The Surface has already refused them;
 * closing the item, either way, lets no one in.
 */
export function createUnknownSenders(deps: UnknownSendersDeps) {
  /** The day each sender was last reported, beyond what the Inbox still shows. */
  const reportedOn = new Map<string, string>();
  const key = (sender: Pick<UnknownSender, "channel" | "senderId">) => `${sender.channel}\u0000${sender.senderId}`;

  function reportedToday(sender: UnknownSender, today: string): boolean {
    if (reportedOn.get(key(sender)) === today) return true;
    return [...deps.inbox(), ...deps.resolvedInbox()].some(
      (item) => item.kind === "UnknownSender" && key(item) === key(sender) && dayOf(item.openedAt) === today,
    );
  }

  return {
    async report(sender: UnknownSender): Promise<UnknownSenderReport> {
      const problem = reportProblem(sender);
      if (problem !== undefined) return { ok: false, error: problem };
      const today = dayOf(deps.now());
      if (reportedToday(sender, today)) return { ok: true, opened: false };
      reportedOn.set(key(sender), today);
      const senderLabel = sender.senderLabel.trim();
      await deps.openInboxItem({
        kind: "UnknownSender",
        channel: sender.channel,
        senderId: sender.senderId,
        senderLabel,
        title: `${senderLabel} tried to use the factory from ${SENDER_CHANNEL_TITLES[sender.channel]}`,
      });
      return { ok: true, opened: true };
    },

    async resolve(item: UnknownSenderItem, command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
      await deps.closeInboxItem(item, { outcome: command.decision === "approve" ? "Approved" : "Rejected", from: command.from });
      return { ok: true };
    },
  };
}
