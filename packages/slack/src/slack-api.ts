import type { types, webApi } from "@slack/bolt";
import { richText } from "./rich-text.ts";

type WebClient = webApi.WebClient;

/** A Block Kit block, e.g. a section or a row of buttons. */
export type SlackBlock = types.KnownBlock;

/** A Block Kit modal. */
export type SlackModal = types.ModalView;

/** The part of Slack's Web API the Slack Surface writes to. */
export interface SlackApi {
  /**
   * Posts a message, in a thread when `threadTs` is set, and returns the new
   * message's `ts` and the channel it landed in: a post to a user id lands in
   * the DM with them (a `D…` id), which `updateMessage` needs.
   */
  postMessage(message: SlackMessage): Promise<PostedAt>;
  /** Replaces the text and blocks of a message the bot posted. */
  updateMessage(update: SlackMessageUpdate): Promise<void>;
  /** Opens a modal in answer to a click; `triggerId` comes from the click and expires after 3 s. */
  openModal(modal: { readonly triggerId: string; readonly view: SlackModal }): Promise<void>;
}

/** Where a posted message is: the channel Slack put it in and its `ts`. */
export interface PostedAt {
  readonly channel: string;
  readonly ts: string;
}

export interface SlackMessage {
  readonly channel: string;
  readonly threadTs?: string;
  /** Slack mrkdwn. With blocks, it is the notification and accessibility fallback. */
  readonly text: string;
  readonly blocks?: readonly SlackBlock[];
}

export interface SlackMessageUpdate {
  readonly channel: string;
  readonly ts: string;
  readonly text: string;
  readonly blocks?: readonly SlackBlock[];
}

/** The real Slack Web API, through Bolt's client. */
export function webClientSlackApi(client: WebClient): SlackApi {
  return {
    async postMessage({ channel, threadTs, text, blocks }) {
      const result = await client.chat.postMessage({
        channel,
        text,
        ...(threadTs !== undefined && { thread_ts: threadTs }),
        ...(blocks !== undefined && { blocks: [...blocks] }),
      });
      if (!result.ts) throw new Error(`Slack did not return a ts for a message to ${channel}`);
      return { channel: result.channel ?? channel, ts: result.ts };
    },
    async updateMessage({ channel, ts, text, blocks }) {
      await client.chat.update({ channel, ts, text, ...(blocks !== undefined && { blocks: [...blocks] }) });
    },
    async openModal({ triggerId, view }) {
      await client.views.open({ trigger_id: triggerId, view });
    },
  };
}

/** Slack's errors for blocks it won't take; the text alone still posts. */
const REFUSED_BLOCKS = new Set(["invalid_blocks", "invalid_blocks_format", "msg_blocks_too_long"]);

function refusedBlocks(error: unknown): boolean {
  const code = (error as { data?: { error?: unknown } } | undefined)?.data?.error;
  return typeof code === "string" && REFUSED_BLOCKS.has(code);
}

/** Blocks that are only words, so the text alone says all they do: no buttons lost without them. */
function onlyWords(blocks: readonly SlackBlock[]): boolean {
  return blocks.every((block) => block.type === "rich_text");
}

/**
 * Posts every message as rich text, as Slack's own composer does: a message
 * with only `text` gets that text's rich text block, and keeps the text as
 * its notification and accessibility fallback. Should Slack refuse a
 * message's rich text (too long, say), the text alone is posted instead; a
 * message with buttons is never posted without them.
 */
export function withRichText(api: SlackApi): SlackApi {
  async function send<T>(message: SlackMessage | SlackMessageUpdate, write: (message: SlackMessage & SlackMessageUpdate) => Promise<T>): Promise<T> {
    const blocks = message.blocks ?? [richText(message.text)];
    try {
      return await write({ ...(message as SlackMessage & SlackMessageUpdate), blocks });
    } catch (error) {
      if (!refusedBlocks(error) || !onlyWords(blocks)) throw error;
      const { blocks: _refused, ...text } = message;
      return write(text as SlackMessage & SlackMessageUpdate);
    }
  }
  return {
    postMessage: (message) => send(message, (sent) => api.postMessage(sent)),
    updateMessage: (update) => send(update, (sent) => api.updateMessage(sent)),
    openModal: (modal) => api.openModal(modal),
  };
}
