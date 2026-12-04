import type { types, webApi } from "@slack/bolt";

type WebClient = webApi.WebClient;

/** A Block Kit block, e.g. a section or a row of buttons. */
export type SlackBlock = types.KnownBlock;

/** A Block Kit modal. */
export type SlackModal = types.ModalView;

/** The part of Slack's Web API the Slack Surface writes to. */
export interface SlackApi {
  /** Posts a message, in a thread when `threadTs` is set, and returns the new message's `ts`. */
  postMessage(message: SlackMessage): Promise<{ readonly ts: string }>;
  /** Replaces the text and blocks of a message the bot posted. */
  updateMessage(update: SlackMessageUpdate): Promise<void>;
  /** Opens a modal in answer to a click; `triggerId` comes from the click and expires after 3 s. */
  openModal(modal: { readonly triggerId: string; readonly view: SlackModal }): Promise<void>;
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
      return { ts: result.ts };
    },
    async updateMessage({ channel, ts, text, blocks }) {
      await client.chat.update({ channel, ts, text, ...(blocks !== undefined && { blocks: [...blocks] }) });
    },
    async openModal({ triggerId, view }) {
      await client.views.open({ trigger_id: triggerId, view });
    },
  };
}
