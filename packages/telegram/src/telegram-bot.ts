import {
  ASSISTANT_QUEUED,
  audioOnlyReply,
  factCommandReply,
  INBOX_OUTCOME_WORDS,
  listCommandReply,
  listDeleted,
  listKept,
  parseChatNote,
  parseListCommand,
  rememberProposalLine,
  parseFactCommand,
  type ChatAttachment,
  isSettledApproval,
  isTelegramDecidable,
  scheduleWords,
  watchChatCommand,
  type WatchItem,
  isTodoList,
  todoWords,
  parseSaveAsSkill,
  skillOfferLine,
  SKILL_CHANGE_VERBS,
  type AssistantActionItem,
  type AssistantSkillItem,
  type AssistantTaskView,
  type ForemanEvent,
  type InboxItem,
  type OrderSuggestionItem,
  type ScheduleChange,
  type ScheduleItem,
  type SurfaceForeman,
} from "@software-factory/foreman";
import {
  TELEGRAM_DOWNLOAD_MAX_BYTES,
  TelegramBot,
  TelegramUnreachable,
  withoutTokens,
  type TelegramBotApi,
  type TelegramCallbackQuery,
  type TelegramFileRef,
  type TelegramMessage,
  type TelegramUpdate,
} from "./bot-api.ts";
import { taskStatusMessages } from "./assistant-progress.ts";
import { startTelegramPolling } from "./polling.ts";
import { parseRememberData, rememberKeyboard, renderRememberProposal } from "./remember-proposals.ts";
import {
  NO_ANSWER_TO_SAVE,
  parseSkillOfferData,
  renderSaveAsSkillRefusal,
  renderSkillOffer,
  skillFitsTelegram,
  skillOfferKeyboard,
} from "./skill-offers.ts";
import { parseListData, renderList, renderListReply } from "./render-lists.ts";
import { parseTodoData, renderTodoAdded, renderTodoChanged, renderTodoRefusal, renderTodos } from "./render-todos.ts";
import {
  proposalKeyboard,
  parseDecisionData,
  renderApprovalSettled,
  renderAssistantRefusal,
  renderDecidedProposal,
  renderFileTooBig,
  renderNotice,
  renderOrderBlocked,
  renderProposal,
  renderSavedNote,
  renderScheduleChanged,
  renderScheduleChangeRefusal,
  renderScheduledTaskStarted,
  renderScheduleRefusal,
  renderSchedules,
  renderWatchChanged,
  renderWatchChangeRefusal,
  renderWatchRefusal,
  renderWatches,
  renderSkills,
  renderSkillsRefusal,
  renderTaskEnded,
  SKILL_CHANGE_REFUSED,
  telegramGroupLabel,
  telegramSenderLabel,
  TELEGRAM_WORDS,
} from "./render.ts";

export interface TelegramBotOptions {
  readonly foreman: SurfaceForeman;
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
  /** How long to wait before sending a message again when Telegram couldn't be reached; tests pass 0. */
  readonly retryDelayMs?: number;
  /** The factory UI's address, e.g. `https://factory.tail1234.ts.net`, for the link in an Order-blocked notice. */
  readonly uiUrl?: string;
  /** The Mac's clock, for the title of a `note` with no text; tests pass their own. */
  readonly now?: () => Date;
  /** How long to wait for the rest of an album after its last part; tests pass a short one. */
  readonly albumWaitMs?: number;
}

/** A file on the owner's message, with the name and type the Assistant gets it by. */
type SentFile = TelegramFileRef & { readonly name: string; readonly mimeType: string };

/**
 * How long the bot waits after an album's last part for the next one.
 * Telegram sends an album's parts one right after another, usually in one poll.
 */
const ALBUM_WAIT_MS = 1_500;

/** How long the bot waits before trying a message again. */
const RETRY_DELAY_MS = 2_000;

export interface TelegramBotHandle {
  /** Stops long polling and stops writing to Telegram. */
  stop(): Promise<void>;
}

type ProposalItem = AssistantActionItem | OrderSuggestionItem | AssistantSkillItem | ScheduleItem | WatchItem;

/** `schedules`, `schedule list` or `/schedules` lists them. */
const SCHEDULE_LIST = /^\s*\/?(?:schedules|schedule\s+list|list\s+schedules)(?:@\w+)?\s*\??\s*$/i;
/** `schedule pause 3` (or resume, delete) changes one, by its number. */
const SCHEDULE_CHANGE = /^\s*schedule\s+(pause|resume|delete)\s+#?(\d+)\s*$/i;
/** `/schedule …`, as Telegram sends a command, read as `schedule …`. */
const SCHEDULE_COMMAND = /^\/schedule(?:@\w+)?\b/i;

/** `/pair <code>`, or `/pair@bot_name <code>` as Telegram sends a command picked from the menu. */
const PAIR = /^\/pair(?:@\w+)?(?:\s+(.*))?$/is;
const COMMAND = /^\/\w+/;
/** `/new`, or `new` alone, starts a fresh conversation; `/new <words>` starts one with those words. */
const NEW_CONVERSATION = /^\s*(?:\/new(?:@\w+)?(?:\s+([\s\S]*))?|new\s*)$/i;
/** How many of its messages about Tasks the bot remembers, for the owner's replies to them. */
const ANSWERS_KEPT = 500;
/** `skills` or `/skills` lists the Skill Library. */
const SKILLS = /^\s*\/?skills(?:@\w+)?\s*\??\s*$/i;
/** `skills disable trip-planner` and the like: the bot can't change the library, and says where to. */
const SKILL_CHANGE = new RegExp(String.raw`^\s*\/?skills?(?:@\w+)?\s+(?:${SKILL_CHANGE_VERBS})\b`, "i");

/**
 * The factory's Telegram bot (README "Telegram"): an Assistant-only Surface
 * (ADR-0005) on long polling. In the paired owner's private chat, plain
 * messages are Assistant Tasks, and the Assistant's answers, digest, urgent
 * news and proposals (with Approve and Reject buttons) come back there, as
 * does a notice of each Inbox item that stops an Order (decided elsewhere).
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
  /** Which message shows each fact the Assistant proposed, by `taskId:proposalId`, so a decision anywhere takes its buttons away. */
  const rememberMessages = new Map<string, { readonly chatId: string; readonly messageId: number }>();
  let stopped = false;
  /** Albums still arriving, by `media_group_id`: their parts so far, and the wait for the next. */
  const albums = new Map<string, { readonly parts: TelegramMessage[]; timer: ReturnType<typeof setTimeout> }>();
  /** Albums being handled, one at a time, so stop can wait for them. */
  let handlingAlbums: Promise<void> = Promise.resolve();
  /** The Task each of the bot's messages about one is for, by message id, newest last: a reply to one continues its conversation, and `save as skill` in reply to one saves its answer. */
  const taskMessages = new Map<number, string>();
  /** The owner said `/new`: their next message starts a fresh conversation. */
  let freshNext = false;
  /** Which message shows each Task's Skill offer, and which kind, so a decision anywhere takes its buttons away (spec #264). */
  const skillOfferMessages = new Map<string, { readonly chatId: string; readonly messageId: number; readonly kind: string }>();

  function rememberTaskMessage(messageId: number | undefined, taskId: string): void {
    if (messageId === undefined) return;
    taskMessages.set(messageId, taskId);
    for (const id of [...taskMessages.keys()].slice(0, Math.max(0, taskMessages.size - ANSWERS_KEPT))) taskMessages.delete(id);
  }

  /**
   * The conversation the owner's message continues: the one of the bot's
   * message it replies to, a fresh one after `/new`, or, said nothing, the
   * Foreman's rule (the latest within 30 minutes of its answer).
   */
  function conversationFor(replyTo: number | undefined): { readonly conversation?: { readonly task: string } | "new" } {
    const taskId = replyTo === undefined ? undefined : taskMessages.get(replyTo);
    if (taskId !== undefined) {
      freshNext = false;
      return { conversation: { task: taskId } };
    }
    if (!freshNext) return {};
    freshNext = false;
    return { conversation: "new" };
  }

  const owner = () => {
    const id = options.owner()?.trim();
    return id === undefined || id === "" ? undefined : id;
  };

  /**
   * Sends a message; `what` names it in the log (never its text). When
   * Telegram can't be reached it tries once more, a moment later: a message
   * that timed out may have arrived after all, so the owner may rarely see it
   * twice, which beats never seeing the Assistant's answer.
   */
  async function send(chatId: string | number, text: string, what: string, keyboard?: Parameters<TelegramBot["sendMessage"]>[2]): Promise<number | undefined> {
    for (let attempt = 1; ; attempt += 1) {
      if (stopped) return undefined;
      try {
        const sent = await bot.sendMessage(chatId, text, keyboard);
        if (sent.ok) return (sent.result as TelegramMessage | undefined)?.message_id;
        log(`Telegram didn't take ${what} (${sent.error_code ?? "no code"}): ${withoutTokens(sent.description ?? "no reason given")}`);
        return undefined;
      } catch (error) {
        if (!(error instanceof TelegramUnreachable) || error.why === "stopped") throw error;
        if (attempt >= 2) {
          log(`The Telegram bot couldn't send ${what}, after trying twice: ${error.message}`);
          return undefined;
        }
        await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? RETRY_DELAY_MS));
      }
    }
  }

  // Each Task's "working on it" message, edited as it works (assistant-progress.ts).
  const taskStatuses = taskStatusMessages(async ({ chatId, messageId }, text) => {
    if (stopped) return;
    const edited = await bot.editMessageText(chatId, messageId, text);
    if (!edited.ok) log(`Telegram didn't update a Task's status message (${edited.error_code ?? "no code"}): ${withoutTokens(edited.description ?? "")}`);
  });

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
      await send(message.chat.id, TELEGRAM_WORDS.groups, "the refusal to a group");
      await report(String(message.chat.id), telegramGroupLabel(message.chat.id));
      return;
    }
    const sender = String(from.id);
    const text = (message.text ?? message.caption)?.trim() ?? "";
    const pairing = PAIR.exec(text);
    if (pairing !== null) {
      const code = (pairing[1] ?? "").trim().slice(0, 64);
      if (code !== "" && (await options.pair(code, sender))) {
        await send(message.chat.id, TELEGRAM_WORDS.paired, "the pairing confirmation");
        return;
      }
      await send(message.chat.id, TELEGRAM_WORDS.pairRefused, "the pairing refusal");
      if (sender !== owner()) await report(sender, telegramSenderLabel(from));
      return;
    }
    const ownerId = owner();
    if (ownerId === undefined) {
      await send(message.chat.id, TELEGRAM_WORDS.notPaired, "the not-paired reply");
      return;
    }
    if (sender !== ownerId) {
      await send(message.chat.id, TELEGRAM_WORDS.ownerOnly, "the owner-only refusal");
      await report(sender, telegramSenderLabel(from));
      return;
    }
    const album = message.media_group_id;
    if (album !== undefined) {
      gather(album, message);
      return;
    }
    await onOwnerMessage(message.chat.id, text, sentFiles([message]), message.reply_to_message?.message_id);
  }

  /**
   * Holds an album's part until the album seems whole: Telegram sends each
   * file of one message as its own update, sharing a `media_group_id`, with
   * the caption on one of them. The album is then one message.
   */
  function gather(album: string, message: TelegramMessage): void {
    const waiting = albums.get(album);
    if (waiting !== undefined) clearTimeout(waiting.timer);
    const parts = [...(waiting?.parts ?? []), message];
    albums.set(album, { parts, timer: setTimeout(() => finish(album), options.albumWaitMs ?? ALBUM_WAIT_MS) });
  }

  function finish(album: string): void {
    const waiting = albums.get(album);
    if (waiting === undefined) return;
    clearTimeout(waiting.timer);
    albums.delete(album);
    const { parts } = waiting;
    const text = parts.map((part) => (part.text ?? part.caption)?.trim() ?? "").find((caption) => caption !== "") ?? "";
    handlingAlbums = handlingAlbums
      .then(() => onOwnerMessage(parts[0]!.chat.id, text, sentFiles(parts), parts.find((part) => part.reply_to_message !== undefined)?.reply_to_message?.message_id))
      .catch((error: unknown) => log(`The Telegram bot couldn't handle an album: ${withoutTokens(reason(error))}`));
  }

  /** The owner's message, alone or an album gathered into one: its text, and its files. */
  async function onOwnerMessage(chatId: number, said: string, files: readonly SentFile[], replyTo?: number): Promise<void> {
    if (said === "" && files.length === 0) {
      await send(chatId, TELEGRAM_WORDS.textOnly, "the text-only reply");
      return;
    }
    const fresh = NEW_CONVERSATION.exec(said);
    const text = fresh === null ? said : (fresh[1] ?? "").trim();
    if (fresh !== null) freshNext = true;
    if (fresh !== null && text === "" && files.length === 0) {
      await send(chatId, TELEGRAM_WORDS.newConversation, "the new-conversation reply");
      return;
    }
    const note = parseChatNote(text, "Telegram", (options.now ?? (() => new Date()))());
    if (note !== undefined || files.length > 0) {
      await onNoteOrFile(chatId, text, note, files, replyTo);
      return;
    }
    const facts = parseFactCommand(text);
    if (facts !== undefined) {
      // The owner's facts, changed in the Assistant's zone with no Task (spec #266, #260).
      await send(chatId, await factCommandReply((request) => foreman.assistantFacts(request), facts), "a reply about the owner's facts");
      return;
    }
    const listCommand = parseListCommand(text);
    if (listCommand !== undefined) {
      // The owner's lists, changed in the Assistant's zone with no Task (spec #273).
      const reply = renderListReply(await listCommandReply(foreman.assistantLists, listCommand));
      await send(chatId, reply.text, "a reply about the owner's lists", reply.keyboard);
      return;
    }
    if (await onSaveAsSkill(text, chatId, replyTo)) return;
    if (await onScheduleCommand(text.replace(SCHEDULE_COMMAND, "schedule"), chatId)) return;
    if (await onWatchCommand(text, chatId)) return;
    if (await onSkillsCommand(text, chatId)) return;
    if (await onTodoCommand(text, chatId)) return;
    if (COMMAND.test(text)) {
      await send(chatId, TELEGRAM_WORDS.help, "the help reply");
      return;
    }
    const result = await foreman.execute({ type: "StartAssistantTask", text, from: "telegram", ...conversationFor(replyTo) });
    if (!result.ok) await send(chatId, renderAssistantRefusal(result.error), "why the Assistant couldn't take the message");
  }

  /**
   * A `note` message saves a note with its files, and starts no Task (the
   * Surface can only add notes, ADR-0021); any other message with files is a
   * Task carrying them, unless it is audio alone, which the Assistant can't
   * hear. A file that can't be read stops the whole message.
   */
  async function onNoteOrFile(chatId: number, text: string, note: { readonly title: string; readonly body: string } | undefined, sent: readonly SentFile[], replyTo: number | undefined): Promise<void> {
    const cantListen = note === undefined ? audioOnlyReply(text, sent) : undefined;
    if (cantListen !== undefined) {
      await send(chatId, cantListen, "the can't-listen reply");
      return;
    }
    const files: ChatAttachment[] = [];
    for (const file of sent) {
      const read = await download(file);
      if (typeof read === "string") {
        await send(chatId, read, "why a file couldn't be read");
        return;
      }
      files.push(read);
    }
    if (note === undefined) {
      const result = await foreman.execute({ type: "StartAssistantTask", text, from: "telegram", attachments: files, ...conversationFor(replyTo) });
      if (!result.ok) await send(chatId, renderAssistantRefusal(result.error), "why the Assistant couldn't take the message");
      return;
    }
    let reply = renderSavedNote(note.title);
    try {
      const saved = await foreman.assistantNotes({ type: "CreateNote", title: note.title, body: note.body });
      for (const { name, mimeType, data } of files) {
        try {
          await foreman.assistantNotes({ type: "AddNoteAttachment", noteId: saved.note.id, name, mimeType, data });
        } catch (error) {
          reply += `\nIt doesn't hold ${name}: ${reason(error)}`;
        }
      }
    } catch (error) {
      reply = `Couldn't save the note: ${reason(error)}`;
    }
    await send(chatId, reply, "how a note was saved");
  }

  /** The file's bytes, as the Assistant takes them, or what to tell the owner instead: over 20 MB, or Telegram wouldn't hand it over. */
  async function download(file: SentFile): Promise<ChatAttachment | string> {
    if ((file.file_size ?? 0) > TELEGRAM_DOWNLOAD_MAX_BYTES) return renderFileTooBig(options.uiUrl);
    const found = await bot.getFile(file.file_id);
    if (!found.ok) {
      if (/too big/i.test(found.description ?? "")) return renderFileTooBig(options.uiUrl);
      return `Couldn't read ${file.name} from Telegram: ${withoutTokens(found.description ?? "no reason given")}`;
    }
    if ((found.result.file_size ?? 0) > TELEGRAM_DOWNLOAD_MAX_BYTES) return renderFileTooBig(options.uiUrl);
    if (found.result.file_path === undefined) return `Couldn't read ${file.name} from Telegram: it gave no file to download.`;
    try {
      const bytes = await bot.download(found.result.file_path);
      return { name: file.name, mimeType: file.mimeType, data: Buffer.from(bytes).toString("base64") };
    } catch (error) {
      return `Couldn't read ${file.name} from Telegram: ${withoutTokens(reason(error))}`;
    }
  }

  /**
   * The owner's `schedules`, `schedule pause|resume|delete <n>`, or
   * `schedule <when> <what>` (which waits for their approval, here and in
   * the Inbox). False when the text is none of them.
   */
  async function onScheduleCommand(text: string, chatId: number): Promise<boolean> {
    if (SCHEDULE_LIST.test(text)) {
      await send(chatId, renderSchedules(foreman.schedules(), foreman.assistantTasks()), "the list of schedules");
      return true;
    }
    const change = SCHEDULE_CHANGE.exec(text);
    if (change) {
      const verb = change[1]!.toLowerCase() as ScheduleChange;
      const scheduleId = change[2]!;
      const before = foreman.schedules().find((schedule) => schedule.number === Number(scheduleId));
      const result = await foreman.execute({ type: "ChangeSchedule", scheduleId, change: verb, from: "telegram" });
      const after = foreman.schedules().find((schedule) => schedule.number === Number(scheduleId)) ?? before;
      const reply = result.ok && after ? renderScheduleChanged(verb, after) : renderScheduleChangeRefusal(scheduleId, result.ok ? "" : result.error);
      await send(chatId, reply, "how a schedule changed");
      return true;
    }
    const words = scheduleWords(text);
    if (words === undefined) return false;
    const result = await foreman.execute({ type: "ScheduleFromChat", words, from: "telegram" });
    if (!result.ok) await send(chatId, renderScheduleRefusal(result.error), "why a schedule couldn't be made");
    return true;
  }

  /**
   * The owner's `save as skill [name]` (spec #264): a Task drafts a Skill
   * from the answer they replied to, or else the latest one here; the
   * draft then waits for their approval. False when the text is something else.
   */
  async function onSaveAsSkill(text: string, chatId: number, replyTo: number | undefined): Promise<boolean> {
    const parsed = parseSaveAsSkill(text);
    if (parsed === undefined) return false;
    if ("error" in parsed) {
      await send(chatId, renderSaveAsSkillRefusal(parsed.error), "why an answer couldn't be saved as a Skill");
      return true;
    }
    const replied = replyTo === undefined ? undefined : taskMessages.get(replyTo);
    const taskId = replied ?? foreman.assistantTasks().filter((task) => toTelegram(task) && task.skillDraft === undefined).at(-1)?.id;
    if (taskId === undefined) {
      await send(chatId, NO_ANSWER_TO_SAVE, "that there's no answer to save as a Skill");
      return true;
    }
    const result = await foreman.execute({ type: "SaveAsSkill", taskId, ...(parsed.name !== undefined && { name: parsed.name }), from: "telegram" });
    if (!result.ok) await send(chatId, renderSaveAsSkillRefusal(result.error), "why an answer couldn't be saved as a Skill");
    return true;
  }

  /**
   * The owner's `watches` (or `/watches`), `watch pause|resume|delete N`, or
   * `watch <source> … then …` (spec #262), which waits for their approval,
   * here and in the Inbox. False when the text is none of them.
   */
  async function onWatchCommand(text: string, chatId: number): Promise<boolean> {
    const command = watchChatCommand(text);
    if (command === undefined) return false;
    if (command.kind === "list") {
      await send(chatId, renderWatches(foreman.watches()), "the list of watches");
      return true;
    }
    if (command.kind === "change") {
      const before = foreman.watches().find((watch) => watch.number === Number(command.watchId));
      const result = await foreman.execute({ type: "ChangeWatch", watchId: command.watchId, change: command.change, from: "telegram" });
      const after = foreman.watches().find((watch) => watch.number === Number(command.watchId)) ?? before;
      const reply = result.ok && after ? renderWatchChanged(command.change, after) : renderWatchChangeRefusal(command.watchId, result.ok ? "" : result.error);
      await send(chatId, reply, "how a watch changed");
      return true;
    }
    const result = await foreman.execute({ type: "WatchFromChat", words: command.words, from: "telegram" });
    if (!result.ok) await send(chatId, renderWatchRefusal(result.error), "why a watch couldn't be made");
    return true;
  }

  /**
   * The owner's `todo <text>`, which adds a to-do with no model, or `todos`,
   * which lists the open ones with Done and Snooze buttons (spec #263).
   * False when the text is neither.
   */
  async function onTodoCommand(text: string, chatId: number): Promise<boolean> {
    if (isTodoList(text)) {
      const list = renderTodos(foreman.todos(), foreman.todayForTodos());
      await send(chatId, list.text, "the list of to-dos", list.keyboard);
      return true;
    }
    const words = todoWords(text);
    if (words === undefined) return false;
    const result = await foreman.execute({ type: "AddTodo", text: words.text, ...(words.due !== undefined && { due: words.due }), from: "telegram" });
    const added = result.ok ? foreman.todos().find((todo) => todo.id === result.todoId) : undefined;
    await send(chatId, added !== undefined ? renderTodoAdded(added) : renderTodoRefusal(result.ok ? "" : result.error), "how a to-do was added");
    return true;
  }

  /** The owner's `skills`, or an attempt to change the library, which only its page does. False when the text is neither. */
  async function onSkillsCommand(text: string, chatId: number): Promise<boolean> {
    if (SKILL_CHANGE.test(text)) {
      await send(chatId, SKILL_CHANGE_REFUSED, "why the Skill Library can't change here");
      return true;
    }
    if (!SKILLS.test(text)) return false;
    let reply: string;
    try {
      reply = renderSkills(await foreman.skills.list());
    } catch (error) {
      reply = renderSkillsRefusal(error instanceof Error ? error.message : String(error));
    }
    await send(chatId, reply, "the Skill Library");
    return true;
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
    const remembering = parseRememberData(press.data);
    if (remembering !== undefined) {
      const result = await foreman.execute({ type: "DecideRememberProposal", ...remembering, from: "telegram" });
      const decided = foreman.assistantTasks().find((task) => task.id === remembering.taskId)?.rememberProposals?.find((proposal) => proposal.id === remembering.proposalId);
      // A list's value change says what came of it (spec #273); a fact, which fact it became.
      const said = decided?.change !== undefined ? rememberProposalLine(decided) : remembering.remember ? `Remembered${result.ok && result.factNumber !== undefined ? ` as fact ${result.factNumber}` : ""}.` : "Not remembered.";
      await answer(!result.ok ? result.error : said);
      return;
    }
    const offered = parseSkillOfferData(press.data);
    if (offered !== undefined) {
      const result = await foreman.execute({ type: "DecideSkillOffer", ...offered, from: "telegram" });
      const offer = foreman.assistantTasks().find((task) => task.id === offered.taskId)?.skillOffer;
      await answer(!result.ok ? result.error : offer === undefined ? "Done." : skillOfferLine(offer));
      return;
    }
    const list = parseListData(press.data);
    if (list !== undefined) {
      await onListPress(list, press.message, answer);
      return;
    }
    const todo = parseTodoData(press.data);
    if (todo !== undefined) {
      const changed = await foreman.execute({ type: "ChangeTodo", todoId: todo.todoId, change: todo.change, from: "telegram" });
      const after = changed.ok ? foreman.todos().find((candidate) => candidate.id === todo.todoId) : undefined;
      await answer(after !== undefined ? renderTodoChanged(after) : changed.ok ? "Done." : changed.error);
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

  /** A list's tick button, which ticks or unticks the item and redraws the list in place, or Delete / Keep under `list delete` (spec #273). */
  async function onListPress(
    press: NonNullable<ReturnType<typeof parseListData>>,
    message: TelegramCallbackQuery["message"],
    answer: (text: string) => Promise<void>,
  ): Promise<void> {
    const edit = async (text: string, keyboard?: Parameters<TelegramBot["editMessageText"]>[3]) => {
      if (message === undefined || stopped) return;
      const edited = await bot.editMessageText(message.chat.id, message.message_id, text, keyboard);
      if (!edited.ok) log(`Telegram didn't update a list's message (${edited.error_code ?? "no code"}): ${withoutTokens(edited.description ?? "")}`);
    };
    try {
      if ("remove" in press) {
        const list = (await foreman.assistantLists.all()).find((candidate) => candidate.id === press.listId);
        if (list === undefined) {
          await answer("That list is gone already.");
          return;
        }
        const words = press.remove ? listDeleted(list.title) : listKept(list.title);
        if (press.remove) await foreman.assistantLists.delete(list.id);
        await answer(words);
        await edit(words);
        return;
      }
      const list = await foreman.assistantLists.change(press.listId, { type: "toggle", itemId: press.itemId });
      const item = list.items.find((candidate) => candidate.id === press.itemId);
      await answer(item !== undefined && "done" in item ? `${item.done ? "Ticked" : "Unticked"} ${item.text}.` : "Done.");
      const shown = renderList(list);
      await edit(shown.text, shown.keyboard);
    } catch (error) {
      await answer(reason(error));
    }
  }

  async function onUpdate(update: TelegramUpdate): Promise<void> {
    if (update.message !== undefined) await onMessage(update.message);
    else if (update.callback_query !== undefined) await onPress(update.callback_query);
  }

  async function render(event: ForemanEvent): Promise<void> {
    const ownerId = owner();
    if (ownerId === undefined) return;
    switch (event.type) {
      case "OrderBlocked":
        // The Foreman decides when an item has blocked its Order long enough; the phone only hears of it.
        await send(ownerId, renderOrderBlocked(event.notice, options.uiUrl), "an Order-blocked notice");
        return;
      case "AssistantTaskStarted":
      case "AssistantTaskFinished":
      case "AssistantTaskFailed": {
        // Only Tasks asked on Telegram, and runs of schedules sent to it, are answered there; the UI's Assistant page shows them all.
        if (!toTelegram(event.task)) return;
        const scheduled = event.task.scheduleId === undefined ? undefined : foreman.schedules().find((schedule) => schedule.id === event.task.scheduleId);
        const messageId = await send(
          ownerId,
          event.type !== "AssistantTaskStarted"
            ? renderTaskEnded(event.task)
            : event.task.scheduleId === undefined
              ? TELEGRAM_WORDS.working
              : renderScheduledTaskStarted(event.task.text, scheduled, event.task.late === true),
          event.type === "AssistantTaskStarted" ? '"working on it"' : event.type === "AssistantTaskFinished" ? "the Assistant's answer" : "why the Assistant's Task failed",
        );
        // A reply to any of these continues the Task's conversation, and `save as skill` in reply to one saves its answer.
        rememberTaskMessage(messageId, event.task.id);
        // Only the plain "working on it" message shows progress: a scheduled run's names its schedule.
        if (event.type === "AssistantTaskStarted") {
          if (messageId !== undefined && event.task.scheduleId === undefined) taskStatuses.sent(event.task, { chatId: ownerId, messageId });
        } else await taskStatuses.ended(event.task);
        // Each fact it proposed, as its own message under the answer, with Remember and No.
        for (const proposal of event.type === "AssistantTaskFinished" ? (event.task.rememberProposals ?? []) : []) {
          if (proposal.status !== "Waiting") continue;
          const messageId = await send(ownerId, renderRememberProposal(proposal), "a fact the Assistant proposed", rememberKeyboard(event.task, proposal));
          if (messageId !== undefined) rememberMessages.set(`${event.task.id}:${proposal.id}`, { chatId: ownerId, messageId });
        }
        // A schedule's suggestion to save its request as a Skill, with Draft it and No.
        const offer = event.type === "AssistantTaskFinished" ? event.task.skillOffer : undefined;
        if (offer?.status === "Waiting") {
          const offerId = await send(ownerId, renderSkillOffer(offer), "a Skill offer", skillOfferKeyboard(event.task, offer));
          if (offerId !== undefined) skillOfferMessages.set(event.task.id, { chatId: ownerId, messageId: offerId, kind: offer.kind });
        }
        return;
      }
      case "AssistantSkillOfferChanged": {
        // A decided offer loses its buttons; a new one (Switch the schedule to the Skill?) is sent.
        const { task } = event;
        const offer = task.skillOffer;
        if (offer === undefined || !toTelegram(task) || stopped) return;
        const posted = skillOfferMessages.get(task.id);
        if (posted !== undefined && posted.kind === offer.kind) {
          if (offer.status === "Waiting") return;
          skillOfferMessages.delete(task.id);
          const edited = await bot.editMessageText(posted.chatId, posted.messageId, renderSkillOffer(offer));
          if (!edited.ok) log(`Telegram didn't update a Skill offer's message (${edited.error_code ?? "no code"}): ${withoutTokens(edited.description ?? "")}`);
          return;
        }
        if (offer.status !== "Waiting") return;
        const sent = await send(ownerId, renderSkillOffer(offer), "a Skill offer", skillOfferKeyboard(task, offer));
        if (sent !== undefined) skillOfferMessages.set(task.id, { chatId: ownerId, messageId: sent, kind: offer.kind });
        return;
      }
      case "AssistantRememberDecided": {
        const key = `${event.task.id}:${event.proposalId}`;
        const posted = rememberMessages.get(key);
        const proposal = event.task.rememberProposals?.find((candidate) => candidate.id === event.proposalId);
        if (posted === undefined || proposal === undefined || stopped) return;
        rememberMessages.delete(key);
        const edited = await bot.editMessageText(posted.chatId, posted.messageId, renderRememberProposal(proposal));
        if (!edited.ok) log(`Telegram didn't update a proposed fact's message (${edited.error_code ?? "no code"}): ${withoutTokens(edited.description ?? "")}`);
        return;
      }
      case "AssistantTaskQueued":
        // The owner wrote while the conversation's Task was at work: their message waits for its answer.
        if (toTelegram(event.task)) rememberTaskMessage(await send(ownerId, ASSISTANT_QUEUED, "that the message is queued"), event.task.id);
        return;
      case "AssistantTaskProgressed":
        if (toTelegram(event.task)) await taskStatuses.progressed(event.task, event.at);
        return;
      case "AssistantNoticePosted":
        await send(ownerId, renderNotice(event.notice), "an Assistant notice (digest, urgent news or a one-off notice)");
        return;
      case "InboxItemOpened": {
        if (!isProposal(event.item)) return;
        // A proposed Skill too long to read whole here is decided in the Inbox: no buttons under part of it.
        const keyboard = event.item.kind === "AssistantSkill" && !skillFitsTelegram(event.item) ? undefined : proposalKeyboard(event.item);
        const messageId = await send(ownerId, renderProposal(event.item), "a proposal to approve", keyboard);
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
        if (!toTelegram(event.task) || approval === undefined || !isSettledApproval(approval.status)) return;
        await send(ownerId, renderApprovalSettled({ ...approval, status: approval.status }), "how an approved action went");
        return;
      }
      default:
        // Orders, Gates and the rest stay in the UI and Slack.
        return;
    }
  }

  /** A Task asked on Telegram, or a run of a schedule made on the Assistant page with Send to Telegram. */
  function toTelegram(task: AssistantTaskView): boolean {
    return task.from === "telegram" || task.sendTo === "telegram";
  }

  // Events render one at a time, in the order the Foreman emitted them, so the chat reads in order.
  let rendering: Promise<void> = Promise.resolve();
  function queue(task: () => Promise<void>): void {
    rendering = rendering
      .then(task)
      // The Foreman doesn't wait for Surfaces; a failed message must not reach it.
      .catch((error: unknown) => log(`The Telegram bot couldn't send an update: ${withoutTokens(error instanceof Error ? error.message : String(error))}`));
  }
  const unsubscribe = foreman.subscribe((event) => {
    queue(() => render(event));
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
      await polling.stop();
      // An album still arriving is handled as it stands: its updates are already confirmed.
      for (const album of [...albums.keys()]) finish(album);
      await handlingAlbums;
      stopped = true;
      unsubscribe();
      await rendering;
    },
  };
}

/** The files on messages, in order: one per message, or none. */
function sentFiles(messages: readonly TelegramMessage[]): SentFile[] {
  return messages.map(sentFile).filter((file) => file !== undefined);
}

/** The file on a message, if any: a photo's largest size, a document, audio, a video or a voice message (Telegram sends one per message). */
function sentFile(message: TelegramMessage): SentFile | undefined {
  const largest = message.photo?.at(-1);
  if (largest !== undefined) return { ...largest, name: "photo.jpg", mimeType: "image/jpeg" };
  const kinds = [
    [message.document, "document", "application/octet-stream"],
    [message.audio, "audio.mp3", "audio/mpeg"],
    [message.video, "video.mp4", "video/mp4"],
    [message.voice, "voice.ogg", "audio/ogg"],
  ] as const;
  for (const [ref, name, mimeType] of kinds) {
    if (ref !== undefined) return { ...ref, name: ref.file_name ?? name, mimeType: ref.mime_type ?? mimeType };
  }
  return undefined;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isProposal(item: InboxItem): item is ProposalItem {
  return isTelegramDecidable(item);
}
