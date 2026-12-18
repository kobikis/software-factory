import type { types, webApi } from "@slack/bolt";
import { richTextBlocks, TABLE_MAX_CHARACTERS, tableAsMonospace, tableCharacters, type TableBlock } from "./rich-text.ts";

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
  /**
   * A file shared on a message, by its id: its name, type and bytes, read
   * with `files:read` (`files.info`, then its private download URL). A file
   * Slack says is over `maxBytes` isn't downloaded. `missing_scope` means
   * the app lacks files:read; any other error is Slack's code or the reason.
   */
  readFile(fileId: string, maxBytes: number): Promise<SlackFileRead>;
}

/** A file the bot read, or why it couldn't. */
export type SlackFileRead =
  | { readonly ok: true; readonly name: string; readonly mimeType: string; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly error: "missing_scope" | "too_large" | (string & {}) };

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

/** No link or media previews under the factory's messages: its links are references, not things to show. */
const NO_PREVIEWS = { unfurl_links: false, unfurl_media: false } as const;

/** The real Slack Web API, through Bolt's client. */
export function webClientSlackApi(client: WebClient): SlackApi {
  return {
    async postMessage({ channel, threadTs, text, blocks }) {
      const result = await client.chat.postMessage({
        channel,
        text,
        ...(threadTs !== undefined && { thread_ts: threadTs }),
        ...(blocks !== undefined && { blocks: [...blocks] }),
        ...NO_PREVIEWS,
      });
      if (!result.ts) throw new Error(`Slack did not return a ts for a message to ${channel}`);
      return { channel: result.channel ?? channel, ts: result.ts };
    },
    async updateMessage({ channel, ts, text, blocks }) {
      // Bolt's types leave the unfurl flags off chat.update; they go there too, so an edit adds no preview.
      const update = { channel, ts, text, ...(blocks !== undefined && { blocks: [...blocks] }), ...NO_PREVIEWS };
      await client.chat.update(update);
    },
    async openModal({ triggerId, view }) {
      await client.views.open({ trigger_id: triggerId, view });
    },
    async readFile(fileId, maxBytes) {
      let file: { name?: string; mimetype?: string; size?: number; url_private_download?: string } | undefined;
      try {
        file = (await client.files.info({ file: fileId })).file;
      } catch (error) {
        const code = (error as { data?: { error?: unknown } } | undefined)?.data?.error;
        return { ok: false, error: typeof code === "string" ? code : "unreachable" };
      }
      if (file?.url_private_download === undefined) return { ok: false, error: "no_download" };
      if ((file.size ?? 0) > maxBytes) return { ok: false, error: "too_large" };
      // Slack's file URLs take the bot token in the Authorization header, never the URL.
      let bytes: Uint8Array;
      try {
        const response = await fetch(file.url_private_download, { headers: { Authorization: `Bearer ${client.token ?? ""}` }, signal: AbortSignal.timeout(60_000) });
        if (!response.ok) return { ok: false, error: `http_${response.status}` };
        bytes = new Uint8Array(await response.arrayBuffer());
      } catch {
        return { ok: false, error: "unreachable" };
      }
      if (bytes.length > maxBytes) return { ok: false, error: "too_large" };
      return { ok: true, name: file.name ?? fileId, mimeType: file.mimetype ?? "application/octet-stream", bytes };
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
  return blocks.every((block) => block.type === "rich_text" || block.type === "table");
}

/**
 * A message's tables as Slack takes them: the first a table block while it
 * fits in 10,000 characters, the rest (or all, when `tables` is false) as
 * monospace columns.
 */
function fitTables(blocks: readonly SlackBlock[], tables: boolean): SlackBlock[] {
  let tabled = !tables;
  return blocks.map((block) => {
    if (block.type !== "table") return block;
    if (!tabled && tableCharacters(block as TableBlock) <= TABLE_MAX_CHARACTERS) {
      tabled = true;
      return block;
    }
    return tableAsMonospace(block as TableBlock);
  });
}

/**
 * Posts every message as rich text, as Slack's own composer does: a message
 * with only `text` gets that text's rich text blocks, a Markdown table among
 * them as a table block, and keeps the text as its notification and
 * accessibility fallback. Should Slack refuse a message's blocks (too long,
 * say), a table in them is posted as monospace columns instead, and should
 * it refuse those too, a message of words alone is posted as its text; a
 * message with buttons is never posted without them.
 */
export function withRichText(api: SlackApi): SlackApi {
  async function send<T>(message: SlackMessage | SlackMessageUpdate, write: (message: SlackMessage & SlackMessageUpdate) => Promise<T>): Promise<T> {
    const blocks = fitTables(message.blocks ?? richTextBlocks(message.text), true);
    const withBlocks = (sent: readonly SlackBlock[]) => write({ ...(message as SlackMessage & SlackMessageUpdate), blocks: sent });
    try {
      return await withBlocks(blocks);
    } catch (error) {
      if (!refusedBlocks(error)) throw error;
      let refusal = error;
      if (blocks.some((block) => block.type === "table")) {
        try {
          return await withBlocks(fitTables(blocks, false));
        } catch (again) {
          if (!refusedBlocks(again)) throw again;
          refusal = again;
        }
      }
      if (!onlyWords(blocks)) throw refusal;
      const { blocks: _refused, ...text } = message;
      return write(text as SlackMessage & SlackMessageUpdate);
    }
  }
  return {
    postMessage: (message) => send(message, (sent) => api.postMessage(sent)),
    updateMessage: (update) => send(update, (sent) => api.updateMessage(sent)),
    openModal: (modal) => api.openModal(modal),
    readFile: (fileId, maxBytes) => api.readFile(fileId, maxBytes),
  };
}
