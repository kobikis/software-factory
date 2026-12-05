import {
  INBOX_OUTCOME_WORDS,
  isTelegramDecidable,
  type AssistantActionItem,
  type Foreman,
  type ForemanEvent,
  type InboxItem,
  type OrderSuggestionItem,
} from "@software-factory/foreman";
import { TelegramBot, withoutTokens, type TelegramBotApi, type TelegramCallbackQuery, type TelegramMessage, type TelegramUpdate } from "./bot-api.ts";
import { startTelegramPolling } from "./polling.ts";
import {
  proposalKeyboard,
  parseDecisionData,
  renderApprovalSettled,
  renderAssistantRefusal,
  renderDecidedProposal,
  renderNotice,
  renderProposal,
  renderTaskEnded,
  telegramGroupLabel,
  telegramSenderLabel,
  TELEGRAM_WORDS,
} from "./render.ts";

export interface TelegramBotOptions {
  readonly foreman: Foreman;
  readonly api: TelegramBotApi;
  /** The bot's token: handed to the Bot API transport and nothing else. */
  readonly token: string;
  /**
   * The paired owner's Telegram user id, read at every update so a new
   * pairing takes effect at once. Their private chat is where everything
   * goes. With none, the bot takes requests from no one.
   */
  owner(): string | undefined;
  /** Tries a pairing code, as the sender typed it, for the sender; true if it made them the owner. */
  pair(code: string, userId: string): Promise<boolean>;
  /** Telegram refused the token while polling: the bot has stopped. */
  onRefused?(problem: string): void;
  /** Another program keeps polling with this bot's token (the problem to show), or it stopped (undefined). */
  onConflict?(problem: string | undefined): void;
  /** One line per trouble, never a token, an address or what anyone wrote. */
  log?(line: string): void;
  /** How long one long poll waits, in seconds. */
  readonly pollSeconds?: number;
  /** Waits between failed polls; tests pass their own. */
  readonly pollWait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface TelegramBotHandle {
  /** Stops long polling and stops writing to Telegram. */
  stop(): Promise<void>;
}

type ProposalItem = AssistantActionItem | OrderSuggestionItem;

/** `/pair <code>`, or `/pair@bot_name <code>` as Telegram sends a command picked from the menu. */
const PAIR = /^\/pair(?:@\w+)?(?:\s+(.*))?$/is;
const COMMAND = /^\/\w+/;

/**
 * The factory's Telegram bot (README "Telegram"): an Assistant-only Surface
 * (ADR-0005) on long polling. In the paired owner's private chat, plain
 * messages are Assistant Tasks, and the Assistant's answers, digest, urgent
 * news and proposals (with Approve and Reject buttons) come back there.
 * Anyone else, and any group, gets a neutral refusal, starts nothing, and the
 * owner hears who (an UnknownSender Inbox item; never what they said). It
 * holds no rules of its own beyond who may talk to it.
 */
export function startTelegramBot(options: TelegramBotOptions): TelegramBotHandle {
  const { foreman } = options;
  const log = options.log ?? ((line: string) => console.error(line));
  const bot = new TelegramBot(options.api, options.token);
  /** Which message shows each open proposal, so a decision anywhere takes its buttons away. */
  const proposals = new Map<string, { readonly chatId: string; readonly messageId: number }>();
  let stopped = false;

  const owner = () => {
    const id = options.owner()?.trim();
    return id === undefined || id === "" ? undefined : id;
  };

  async function send(chatId: string | number, text: string, keyboard?: Parameters<TelegramBot["sendMessage"]>[2]): Promise<number | undefined> {
    if (stopped) return undefined;
    const sent = await bot.sendMessage(chatId, text, keyboard);
    if (sent.ok) return (sent.result as TelegramMessage | undefined)?.message_id;
    log(`Telegram didn't take a message (${sent.error_code ?? "no code"}): ${withoutTokens(sent.description ?? "no reason given")}`);
    return undefined;
  }

  async function report(id: string, label: string): Promise<void> {
    // With no owner yet there is no one to tell, as in Slack.
    if (owner() === undefined) return;
    const reported = await foreman.reportUnknownSender({ channel: "telegram", senderId: id, senderLabel: label });
    if (!reported.ok) log(`The Telegram bot couldn't tell the owner about a refused sender: ${reported.error}`);
  }

  async function onMessage(message: TelegramMessage): Promise<void> {
    const from = message.from;
    if (from === undefined || from.is_bot) return;
    if (message.chat.type !== "private") {
      await send(message.chat.id, TELEGRAM_WORDS.groups);
      await report(String(message.chat.id), telegramGroupLabel(message.chat.id));
      return;
    }
    const sender = String(from.id);
    const text = message.text?.trim() ?? "";
    const pairing = PAIR.exec(text);
    if (pairing !== null) {
      const code = (pairing[1] ?? "").trim().slice(0, 64);
      if (code !== "" && (await options.pair(code, sender))) {
        await send(message.chat.id, TELEGRAM_WORDS.paired);
        return;
      }
      await send(message.chat.id, TELEGRAM_WORDS.pairRefused);
      if (sender !== owner()) await report(sender, telegramSenderLabel(from));
      return;
    }
    const ownerId = owner();
    if (ownerId === undefined) {
      await send(message.chat.id, TELEGRAM_WORDS.notPaired);
      return;
    }
    if (sender !== ownerId) {
      await send(message.chat.id, TELEGRAM_WORDS.ownerOnly);
      await report(sender, telegramSenderLabel(from));
      return;
    }
    if (text === "") {
      await send(message.chat.id, TELEGRAM_WORDS.textOnly);
      return;
    }
    if (COMMAND.test(text)) {
      await send(message.chat.id, TELEGRAM_WORDS.help);
      return;
    }
    const result = await foreman.execute({ type: "StartAssistantTask", text, from: "telegram" });
    if (!result.ok) await send(message.chat.id, renderAssistantRefusal(result.error));
  }

  async function onPress(press: TelegramCallbackQuery): Promise<void> {
    const answer = async (text: string) => {
      const answered = await bot.answerCallbackQuery(press.id, text);
      if (!answered.ok) log(`Telegram didn't take a button's answer (${answered.error_code ?? "no code"}): ${withoutTokens(answered.description ?? "")}`);
    };
    const sender = String(press.from.id);
    if (owner() === undefined || sender !== owner()) {
      await answer(TELEGRAM_WORDS.ownerOnlyButton);
      await report(sender, telegramSenderLabel(press.from));
      return;
    }
    const choice = parseDecisionData(press.data);
    if (choice === undefined) {
      await answer("That button isn't one of the factory's.");
      return;
    }
    const item = foreman.inbox().find((candidate) => candidate.id === choice.itemId);
    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: choice.itemId, decision: choice.decision, from: "telegram" });
    if (!result.ok) {
      await answer(result.error);
      return;
    }
    await answer(item === undefined || !isProposal(item) ? "Done." : INBOX_OUTCOME_WORDS[item.kind][choice.decision === "approve" ? "Approved" : "Rejected"]);
  }

  async function onUpdate(update: TelegramUpdate): Promise<void> {
    if (update.message !== undefined) await onMessage(update.message);
    else if (update.callback_query !== undefined) await onPress(update.callback_query);
  }

  async function render(event: ForemanEvent): Promise<void> {
    const ownerId = owner();
    if (ownerId === undefined) return;
    switch (event.type) {
      case "AssistantTaskStarted":
      case "AssistantTaskFinished":
      case "AssistantTaskFailed": {
        // Only Tasks asked on Telegram are answered there; the UI's Assistant page shows them all.
        if (event.task.from !== "telegram") return;
        await send(ownerId, event.type === "AssistantTaskStarted" ? TELEGRAM_WORDS.working : renderTaskEnded(event.task));
        return;
      }
      case "AssistantNoticePosted":
        await send(ownerId, renderNotice(event.notice));
        return;
      case "InboxItemOpened": {
        if (!isProposal(event.item)) return;
        const messageId = await send(ownerId, renderProposal(event.item), proposalKeyboard(event.item));
        if (messageId !== undefined) proposals.set(event.item.id, { chatId: ownerId, messageId });
        return;
      }
      case "InboxItemResolved": {
        const posted = proposals.get(event.item.id);
        if (posted === undefined || !isProposal(event.item)) return;
        proposals.delete(event.item.id);
        if (stopped) return;
        const edited = await bot.editMessageText(posted.chatId, posted.messageId, renderDecidedProposal(event.item));
        if (!edited.ok) log(`Telegram didn't update a proposal's message (${edited.error_code ?? "no code"}): ${withoutTokens(edited.description ?? "")}`);
        return;
      }
      case "AssistantApprovalChanged": {
        const approval = event.task.approvals?.find((candidate) => candidate.itemId === event.itemId);
        if (event.task.from !== "telegram" || (approval?.status !== "Done" && approval?.status !== "Failed")) return;
        await send(ownerId, renderApprovalSettled(approval));
        return;
      }
      default:
        // Orders, Gates and the rest stay in the UI and Slack.
        return;
    }
  }

  // Events render one at a time, in the order the Foreman emitted them, so the chat reads in order.
  let rendering: Promise<void> = Promise.resolve();
  const unsubscribe = foreman.subscribe((event) => {
    rendering = rendering
      .then(() => render(event))
      // The Foreman doesn't wait for Surfaces; a failed message must not reach it.
      .catch((error: unknown) => log(`The Telegram bot couldn't send an update: ${withoutTokens(error instanceof Error ? error.message : String(error))}`));
  });

  const polling = startTelegramPolling({
    bot,
    onUpdate,
    log,
    ...(options.onRefused !== undefined && { onRefused: options.onRefused }),
    ...(options.onConflict !== undefined && { onConflict: options.onConflict }),
    ...(options.pollSeconds !== undefined && { timeoutSeconds: options.pollSeconds }),
    ...(options.pollWait !== undefined && { wait: options.pollWait }),
  });

  return {
    async stop() {
      stopped = true;
      unsubscribe();
      await polling.stop();
      await rendering;
    },
  };
}

function isProposal(item: InboxItem): item is ProposalItem {
  return isTelegramDecidable(item);
}
