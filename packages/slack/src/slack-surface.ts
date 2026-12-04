import type { ConversationMessage, Foreman, ForemanEvent, OrderView } from "@software-factory/foreman";
import {
  ABANDON_OUTSIDE_THREAD,
  renderAbandonRefusal,
  renderAnswerRefusal,
  renderMessage,
  renderOrderStarted,
  renderRefusal,
  renderStatus,
  unescapeMrkdwn,
} from "./render.ts";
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
const ABANDON = /^\s*abandon\s*$/i;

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
        // Whatever was said before the thread existed goes in first.
        for (const message of event.order.conversation) await postToThread(event.order, message);
        return;
      case "MessagePosted":
        await postToThread(event.order, event.message);
        return;
      case "OrderPhaseChanged":
      case "RunStarted":
      case "RunFinished":
      case "RunFailed":
        return;
    }
  }

  async function postToThread(order: OrderView, message: ConversationMessage): Promise<void> {
    // The owner's Slack messages are already in the thread.
    if (!order.slackThread || (message.author === "Owner" && message.from === "slack")) return;
    await slack.postMessage({ ...order.slackThread, text: renderMessage(message) });
  }

  function orderInThread(channel: string, threadTs: string | undefined): OrderView | undefined {
    if (threadTs === undefined) return undefined;
    return foreman
      .orders()
      .find((order) => order.slackThread?.channel === channel && order.slackThread.threadTs === threadTs);
  }

  // Events render one at a time, in the order the Foreman emitted them, so the thread reads in order.
  let rendering: Promise<void> = Promise.resolve();
  const unsubscribe = foreman.subscribe((event) => {
    rendering = rendering
      .then(() => render(event))
      // The Foreman doesn't wait for Surfaces; a failed post must not reach it.
      .catch((error: unknown) => console.error("Slack Surface failed to render an event", error));
  });

  return {
    async onAppMention(event) {
      const threadTs = event.thread_ts ?? event.ts;
      const text = unescapeMrkdwn(event.text.replace(MENTION, " "));
      if (STATUS.test(text)) {
        await slack.postMessage({ channel: event.channel, threadTs, text: renderStatus(foreman.status()) });
        return;
      }
      if (ABANDON.test(text)) {
        const order = orderInThread(event.channel, event.thread_ts);
        if (!order) {
          await slack.postMessage({ channel: event.channel, threadTs, text: ABANDON_OUTSIDE_THREAD });
          return;
        }
        const result = await foreman.execute({ type: "AbandonOrder", orderId: order.id, from: "slack" });
        if (!result.ok) await slack.postMessage({ channel: event.channel, threadTs, text: renderAbandonRefusal(result.error) });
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
      if (!STATUS.test(event.text)) {
        // Anything else the owner says in an Order's thread answers its grilling.
        const order = orderInThread(event.channel, event.thread_ts);
        if (!order || event.thread_ts === undefined) return;
        const result = await foreman.execute({
          type: "Answer",
          orderId: order.id,
          text: unescapeMrkdwn(event.text),
          from: "slack",
        });
        if (!result.ok) {
          await slack.postMessage({
            channel: event.channel,
            threadTs: event.thread_ts,
            text: renderAnswerRefusal(result.error),
          });
        }
        return;
      }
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
