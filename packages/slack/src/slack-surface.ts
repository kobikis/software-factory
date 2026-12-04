import type { Foreman, ForemanEvent } from "@software-factory/foreman";
import { renderOrderStarted, renderRefusal, renderStatus, unescapeMrkdwn } from "./render.ts";
import type { SlackApi } from "./slack-api.ts";

export interface SlackSurfaceOptions {
  readonly foreman: Foreman;
  readonly slack: SlackApi;
  /** Where Orders started on another Surface get their Slack thread. */
  readonly factoryChannel: string;
}

/** An `app_mention` event, as much of it as the Surface reads. */
export interface MentionEvent {
  readonly text: string;
  readonly channel: string;
  readonly ts: string;
  readonly thread_ts?: string | undefined;
}

/** A `message` event, as much of it as the Surface reads. */
export interface MessageEvent {
  readonly subtype?: string | undefined;
  readonly bot_id?: string | undefined;
  readonly text?: string | undefined;
  readonly channel: string;
  readonly channel_type?: string | undefined;
  readonly ts: string;
  readonly thread_ts?: string | undefined;
}

/**
 * The Slack Surface: translates Slack events into Foreman commands and
 * Foreman events into Slack messages. It holds no rules of its own (ADR-0005).
 */
export interface SlackSurface {
  onAppMention(event: MentionEvent): Promise<void>;
  /** `botUserId` is the factory bot's own user id, so mentions (handled by `onAppMention`) aren't answered twice. */
  onMessage(event: MessageEvent, botUserId: string | undefined): Promise<void>;
  /** Stops listening to the Foreman. */
  stop(): void;
}

const MENTION = /<@[A-Z0-9]+>/g;
const TARGET_REPO = /(?:^|\s)repo:(\S+)/i;
const STATUS = /^\s*status\??\s*$/i;

export function createSlackSurface({ foreman, slack, factoryChannel }: SlackSurfaceOptions): SlackSurface {
  async function render(event: ForemanEvent): Promise<void> {
    switch (event.type) {
      case "OrderCreated": {
        const { order } = event;
        if (order.slackThread) {
          await slack.postMessage({ channel: order.slackThread.channel, threadTs: order.slackThread.threadTs, text: renderOrderStarted(order) });
          return;
        }
        // Started on another Surface: this message becomes the Order's thread.
        const root = await slack.postMessage({ channel: factoryChannel, text: renderOrderStarted(order) });
        const linked = await foreman.execute({
          type: "LinkSlackThread",
          orderId: order.id,
          slackThread: { channel: factoryChannel, threadTs: root.ts },
        });
        if (!linked.ok) console.error("Slack Surface could not link a thread", linked.error);
        return;
      }
      case "SlackThreadLinked":
        return;
    }
  }

  const unsubscribe = foreman.subscribe((event) => {
    // The Foreman doesn't wait for Surfaces; a failed post must not reach it.
    render(event).catch((error: unknown) => console.error("Slack Surface failed to render an event", error));
  });

  return {
    async onAppMention(event) {
      const threadTs = event.thread_ts ?? event.ts;
      const text = unescapeMrkdwn(event.text.replace(MENTION, " "));
      if (STATUS.test(text)) {
        await slack.postMessage({ channel: event.channel, threadTs, text: renderStatus(foreman.status()) });
        return;
      }
      const targetRepo = TARGET_REPO.exec(text)?.[1] ?? "";
      const request = text.replace(TARGET_REPO, " ").replace(/\s+/g, " ").trim();
      const result = await foreman.execute({
        type: "StartOrder",
        request,
        targetRepo,
        slackThread: { channel: event.channel, threadTs },
      });
      if (!result.ok) await slack.postMessage({ channel: event.channel, threadTs, text: renderRefusal(result.error) });
    },
    async onMessage(event, botUserId) {
      if (event.subtype !== undefined || event.bot_id !== undefined || event.text === undefined) return;
      if (botUserId !== undefined && event.text.includes(`<@${botUserId}>`)) return;
      if (!STATUS.test(event.text)) return;
      // Thread the answer on the question, except in a DM where a plain reply reads better.
      const threadTs = event.thread_ts ?? (event.channel_type === "im" ? undefined : event.ts);
      await slack.postMessage({
        channel: event.channel,
        ...(threadTs !== undefined && { threadTs }),
        text: renderStatus(foreman.status()),
      });
    },
    stop: unsubscribe,
  };
}
