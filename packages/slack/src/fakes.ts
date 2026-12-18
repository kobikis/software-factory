import { App, LogLevel, type Receiver, type ReceiverEvent } from "@slack/bolt";
import type { StateStore, SurfaceForeman } from "@software-factory/foreman";
import { attachSlackSurface } from "./bolt.ts";
import type { PostedAt, SlackApi, SlackFileRead, SlackMessage, SlackMessageUpdate, SlackModal } from "./slack-api.ts";
import type { SlackWebCalls, SlackWebResult } from "./slack-connection.ts";
import { createSlackSurface, type SlackSurfaceOptions } from "./slack-surface.ts";
import { richTextMrkdwn, type RichTextBlock, type TableBlock } from "./rich-text.ts";

/**
 * A message's blocks as text to assert on: a rich text block back in the
 * Slack mrkdwn it was written in, a table as `| cell | cell |` rows of
 * mrkdwn, any other block as its JSON.
 */
export function blocksText(blocks: readonly unknown[] | undefined): string {
  return (blocks ?? [])
    .map((block) => {
      switch ((block as { type?: string }).type) {
        case "rich_text":
          return richTextMrkdwn(block as RichTextBlock);
        case "table":
          return (block as TableBlock).rows
            .map((row) => `| ${row.map((cell) => (cell.type === "rich_text" ? richTextMrkdwn(cell) : (cell.text ?? ""))).join(" | ")} |`)
            .join("\n");
        default:
          return JSON.stringify(block);
      }
    })
    .join("\n");
}

/** The text of each rich text block in a message, in mrkdwn. */
export function richTexts(blocks: readonly unknown[] | undefined): string[] {
  return (blocks ?? []).flatMap((block) => ((block as { type?: string }).type === "rich_text" ? [richTextMrkdwn(block as RichTextBlock)] : []));
}

/**
 * A message the Surface posted as words alone (one text's rich text, a table
 * perhaps among it), not an Inbox item with its blocks and buttons.
 */
export function isPlainMessage(message: SlackMessage): boolean {
  const blocks = message.blocks ?? [];
  const words = blocks.every((block) => block.type === "rich_text" || block.type === "table");
  // One text's blocks never put two rich text blocks side by side; an Inbox item's sections do.
  return words && !blocks.some((block, index) => index > 0 && block.type === "rich_text" && blocks[index - 1]!.type === "rich_text");
}

/** A message the fake Slack was asked to post, with the `ts` it was given. */
export interface PostedMessage extends SlackMessage {
  readonly ts: string;
}

/** A modal the fake Slack was asked to open. */
export interface OpenedModal {
  readonly triggerId: string;
  readonly view: SlackModal;
}

/**
 * The DM channel a post to a user id lands in, as Slack does: `UOWNER`'s DM
 * with the bot is `DOWNER`. Channel ids are kept as they are.
 */
export function fakeDmChannel(channel: string): string {
  return /^[UW][A-Z0-9]+$/.test(channel) ? `D${channel.slice(1)}` : channel;
}

/**
 * Records every message and modal instead of sending it; an update rewrites
 * the message in place. A message posted to a user id is recorded in their DM
 * channel, and only that channel can update it, as in Slack.
 */
export class InMemorySlackApi implements SlackApi {
  readonly messages: PostedMessage[] = [];
  readonly modals: OpenedModal[] = [];
  /** Files shared in the workspace, by id. */
  readonly files = new Map<string, { readonly name: string; readonly mimeType: string; readonly bytes: Uint8Array; readonly size: number }>();
  /** Every file id the Surface asked to read. */
  readonly fileReads: string[] = [];
  /** False for an app installed before the manifest gained files:read: Slack then answers `missing_scope`, as `files.info` does. */
  filesReadable = true;
  #next = 0;
  async readFile(fileId: string, maxBytes: number): Promise<SlackFileRead> {
    this.fileReads.push(fileId);
    if (!this.filesReadable) return { ok: false, error: "missing_scope" };
    const file = this.files.get(fileId);
    if (file === undefined) return { ok: false, error: "file_not_found" };
    if (file.size > maxBytes) return { ok: false, error: "too_large" };
    return { ok: true, name: file.name, mimeType: file.mimeType, bytes: file.bytes };
  }
  async postMessage(message: SlackMessage): Promise<PostedAt> {
    this.#next += 1;
    const ts = `9000000000.${String(this.#next).padStart(6, "0")}`;
    const channel = fakeDmChannel(message.channel);
    this.messages.push({ ...message, channel, ts });
    return { channel, ts };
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
  /** Puts a file in the workspace, as an upload does, and returns it as a message event lists it. `size` defaults to the bytes' length. */
  shareFile(file: { name: string; mimeType: string; bytes: Uint8Array; size?: number }): { id: string; name: string; mimetype: string; size: number };
  /** Every file id the Surface asked Slack to read. */
  fileReads(): readonly string[];
  stop(): void;
}

/**
 * The real Slack Surface and Bolt App, with Socket Mode replaced by direct
 * delivery and the Web API replaced by an in-memory recorder.
 */
export function createFakeSlack(options: {
  foreman: SurfaceForeman;
  factoryChannel: string;
  messageStore?: StateStore;
  uiUrl?: string;
  /** The owner's Slack user id, or a function reading it live; undefined when no owner is set (Slack then refuses requests and changes). */
  ownerUserId: string | undefined | (() => string | undefined);
  /** Judges a `claim <code>` sent to the bot; without it every claim is refused. */
  claimOwnership?: NonNullable<SlackSurfaceOptions["claimOwnership"]>;
  /** How the factory runs its agents since it started, for the `settings` reply. */
  runningAgents?: NonNullable<SlackSurfaceOptions["runningAgents"]>;
  /** False for an app installed before the manifest gained files:read. */
  filesReadable?: boolean;
  /** The Mac's clock, for the title of a `note` with no text. */
  now?: () => Date;
}): FakeSlack {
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
  const { ownerUserId, filesReadable = true, ...rest } = options;
  slack.filesReadable = filesReadable;
  const surface = createSlackSurface({ ...rest, slack, owner: typeof ownerUserId === "function" ? ownerUserId : () => ownerUserId });
  attachSlackSurface(app, surface);
  return {
    botUserId,
    receive: (body) => receiver.receive(body),
    messages: () => [...slack.messages],
    modals: () => [...slack.modals],
    shareFile: ({ name, mimeType, bytes, size = bytes.length }) => {
      const id = `F${String(slack.files.size + 1).padStart(6, "0")}`;
      slack.files.set(id, { name, mimeType, bytes, size });
      return { id, name, mimetype: mimeType, size };
    },
    fileReads: () => [...slack.fileReads],
    stop: () => surface.stop(),
  };
}

/**
 * Tokens the fake Slack workspace knows. Any other token is one Slack doesn't
 * recognise (`invalid_auth`).
 */
export const FAKE_SLACK_TOKENS = {
  /** A bot in #factory and the private #factory-private. */
  bot: "xoxb-fake-bot",
  /** A bot whose app was installed before the manifest gained channels:read and groups:read (and files:read). */
  botWithoutChannelScopes: "xoxb-fake-old-install",
  /** A bot whose app was installed before the manifest gained files:read. */
  // Put together so no token-shaped literal sits in the source.
  botWithoutFilesScope: ["xoxb", "fake", "no", "files"].join("-"),
  /** A bot that hasn't been invited to any channel yet. */
  botInNoChannel: "xoxb-fake-lonely-bot",
  /** An app-level token with connections:write, for the app AFAKEAPP. */
  app: "xapp-1-AFAKEAPP-1-fake",
} as const;

interface FakeChannel {
  readonly id: string;
  readonly name: string;
  readonly is_private: boolean;
  readonly is_member: boolean;
  readonly is_archived?: boolean;
}

const FAKE_CHANNELS: readonly FakeChannel[] = [
  { id: "CGENERAL", name: "general", is_private: false, is_member: false },
  { id: "CFACTORY", name: "factory", is_private: false, is_member: true },
  { id: "GFACTORY", name: "factory-private", is_private: true, is_member: true },
  { id: "COLD", name: "old-factory", is_private: false, is_member: true, is_archived: true },
];

/** The fake workspace's people, by Slack user id, as `users.info` gives them. */
const FAKE_USERS: Readonly<Record<string, { readonly name: string; readonly real_name: string; readonly profile: { readonly display_name: string; readonly real_name: string } }>> = {
  UOWNER: { name: "olive", real_name: "Olive Owner", profile: { display_name: "", real_name: "Olive Owner" } },
  UCOLLEAGUE: { name: "colin", real_name: "Colin Colleague", profile: { display_name: "colin", real_name: "Colin Colleague" } },
  UNEWOWNER: { name: "nadia", real_name: "Nadia New", profile: { display_name: "nadia", real_name: "Nadia New" } },
};

const FAKE_BOTS: readonly string[] = [FAKE_SLACK_TOKENS.bot, FAKE_SLACK_TOKENS.botWithoutChannelScopes, FAKE_SLACK_TOKENS.botWithoutFilesScope, FAKE_SLACK_TOKENS.botInNoChannel];

/**
 * A fake Slack workspace "Acme", answering the Web API calls connecting Slack
 * makes (`auth.test`, `apps.connections.open`, `conversations.list`,
 * `conversations.info`, `files.list` for the files:read check) and the card's owner name lookup (`users.info`) the
 * way Slack does, errors included.
 */
export class FakeSlackWorkspace implements SlackWebCalls {
  /** Every method called, in order, without its token. */
  readonly calls: string[] = [];

  async call(method: string, token: string, params: Readonly<Record<string, string>> = {}): Promise<SlackWebResult> {
    this.calls.push(method);
    const isBot = FAKE_BOTS.includes(token);
    switch (method) {
      case "auth.test":
        if (token === FAKE_SLACK_TOKENS.app) return { ok: false, error: "not_allowed_token_type" };
        if (!isBot) return { ok: false, error: "invalid_auth" };
        return { ok: true, url: "https://acme.slack.com/", team: "Acme", team_id: "TACME", user: "factory", user_id: "UFACTORY", bot_id: "BFACTORY" };
      case "apps.connections.open":
        if (isBot) return { ok: false, error: "not_allowed_token_type" };
        if (token !== FAKE_SLACK_TOKENS.app) return { ok: false, error: "invalid_auth" };
        return { ok: true, url: "wss://wss-primary.slack.com/link/?ticket=fake" };
      case "conversations.list": {
        if (!isBot) return { ok: false, error: "invalid_auth" };
        if (token === FAKE_SLACK_TOKENS.botWithoutChannelScopes) {
          return { ok: false, error: "missing_scope", needed: "channels:read,groups:read", provided: "app_mentions:read,chat:write" };
        }
        const types = (params.types ?? "public_channel").split(",");
        const channels = FAKE_CHANNELS.filter(
          (channel) =>
            types.includes(channel.is_private ? "private_channel" : "public_channel") && !(params.exclude_archived === "true" && channel.is_archived),
        ).map((channel) => (token === FAKE_SLACK_TOKENS.botInNoChannel ? { ...channel, is_member: false } : channel));
        // One channel per page, so a caller must follow the cursor.
        const start = Number(params.cursor ?? 0);
        const next = start + 1 < channels.length ? String(start + 1) : "";
        return { ok: true, channels: channels.slice(start, start + 1), response_metadata: { next_cursor: next } };
      }
      case "conversations.info": {
        if (!isBot) return { ok: false, error: "invalid_auth" };
        const channel = FAKE_CHANNELS.find((candidate) => candidate.id === params.channel);
        return channel === undefined ? { ok: false, error: "channel_not_found" } : { ok: true, channel };
      }
      case "users.info": {
        if (!isBot) return { ok: false, error: "invalid_auth" };
        if (token === FAKE_SLACK_TOKENS.botWithoutChannelScopes) return { ok: false, error: "missing_scope", needed: "users:read", provided: "app_mentions:read,chat:write" };
        const user = params.user === undefined ? undefined : FAKE_USERS[params.user];
        return user === undefined ? { ok: false, error: "user_not_found" } : { ok: true, user: { id: params.user, ...user } };
      }
      case "files.list": {
        if (!isBot) return { ok: false, error: "invalid_auth" };
        if (token === FAKE_SLACK_TOKENS.botWithoutChannelScopes || token === FAKE_SLACK_TOKENS.botWithoutFilesScope) {
          return { ok: false, error: "missing_scope", needed: "files:read", provided: "app_mentions:read,chat:write" };
        }
        return { ok: true, files: [], paging: { count: 1, total: 0, page: 1, pages: 0 } };
      }
      default:
        return { ok: false, error: "unknown_method" };
    }
  }
}
