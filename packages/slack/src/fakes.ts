import { App, LogLevel, type Receiver, type ReceiverEvent } from "@slack/bolt";
import type { Foreman, StateStore } from "@software-factory/foreman";
import { attachSlackSurface } from "./bolt.ts";
import type { SlackApi, SlackMessage, SlackMessageUpdate, SlackModal } from "./slack-api.ts";
import { createSlackSurface } from "./slack-surface.ts";

/** A message the fake Slack was asked to post, with the `ts` it was given. */
export interface PostedMessage extends SlackMessage {
  readonly ts: string;
}

/** A modal the fake Slack was asked to open. */
export interface OpenedModal {
  readonly triggerId: string;
  readonly view: SlackModal;
}

/** Records every message and modal instead of sending it; an update rewrites the message in place. */
export class InMemorySlackApi implements SlackApi {
  readonly messages: PostedMessage[] = [];
  readonly modals: OpenedModal[] = [];
  #next = 0;
  async postMessage(message: SlackMessage): Promise<{ readonly ts: string }> {
    this.#next += 1;
    const ts = `9000000000.${String(this.#next).padStart(6, "0")}`;
    this.messages.push({ ...message, ts });
    return { ts };
  }
  async updateMessage({ channel, ts, text, blocks }: SlackMessageUpdate): Promise<void> {
    const index = this.messages.findIndex((message) => message.channel === channel && message.ts === ts);
    // Slack refuses to update a message that isn't there.
    if (index === -1) throw new Error(`No message ${ts} in ${channel}`);
    const { blocks: _replaced, ...message } = this.messages[index]!;
    this.messages[index] = { ...message, text, ...(blocks !== undefined && { blocks }) };
  }
  async openModal(modal: OpenedModal): Promise<void> {
    this.modals.push(modal);
  }
}

/** Stands in for Socket Mode: hands Slack payloads straight to the Bolt App. */
class DirectReceiver implements Receiver {
  #app: App | undefined;
  init(app: App): void {
    this.#app = app;
  }
  async start(): Promise<void> {}
  async stop(): Promise<void> {}
  async receive(body: Record<string, unknown>): Promise<void> {
    if (!this.#app) throw new Error("The Bolt App has not initialised its receiver.");
    await this.#app.processEvent({ body, ack: async () => {} } satisfies ReceiverEvent);
  }
}

export interface FakeSlack {
  /** The fake bot's user id, as Slack would put it in a mention. */
  readonly botUserId: string;
  /** Delivers a Slack payload (an event envelope, as Socket Mode would) to the real Bolt wiring. */
  receive(body: Record<string, unknown>): Promise<void>;
  /** Everything the Slack Surface has posted, oldest first, as last updated. */
  messages(): readonly PostedMessage[];
  /** Every modal the Slack Surface has opened, oldest first. */
  modals(): readonly OpenedModal[];
  stop(): void;
}

/**
 * The real Slack Surface and Bolt App, with Socket Mode replaced by direct
 * delivery and the Web API replaced by an in-memory recorder.
 */
export function createFakeSlack(options: { foreman: Foreman; factoryChannel: string; messageStore?: StateStore }): FakeSlack {
  const botUserId = "UFACTORY";
  const receiver = new DirectReceiver();
  const app = new App({
    token: "xoxb-fake",
    receiver,
    tokenVerificationEnabled: false,
    botId: "BFACTORY",
    botUserId,
    logLevel: LogLevel.ERROR,
  });
  const slack = new InMemorySlackApi();
  const surface = createSlackSurface({ ...options, slack });
  attachSlackSurface(app, surface);
  return {
    botUserId,
    receive: (body) => receiver.receive(body),
    messages: () => [...slack.messages],
    modals: () => [...slack.modals],
    stop: () => surface.stop(),
  };
}
