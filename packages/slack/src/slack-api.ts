import type { webApi } from "@slack/bolt";

type WebClient = webApi.WebClient;

/** The part of Slack's Web API the Slack Surface writes to. */
export interface SlackApi {
  /** Posts a message, in a thread when `threadTs` is set, and returns the new message's `ts`. */
  postMessage(message: SlackMessage): Promise<{ readonly ts: string }>;
}

export interface SlackMessage {
  readonly channel: string;
  readonly threadTs?: string;
  /** Slack mrkdwn. */
  readonly text: string;
}

/** The real Slack Web API, through Bolt's client. */
export function webClientSlackApi(client: WebClient): SlackApi {
  return {
    async postMessage({ channel, threadTs, text }) {
      const result = await client.chat.postMessage({
        channel,
        text,
        ...(threadTs !== undefined && { thread_ts: threadTs }),
      });
      if (!result.ts) throw new Error(`Slack did not return a ts for a message to ${channel}`);
      return { ts: result.ts };
    },
  };
}
