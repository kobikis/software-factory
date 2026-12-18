import type { AssistantTaskView } from "./assistant-tasks.ts";
import type { AssistantEarlierTurn, AssistantEarlierTurns } from "./ports/assistant.ts";

/**
 * Which conversation the owner's message belongs to (GLOSSARY:
 * Conversation): one by its id (the web chat's open one), the one a Task
 * of it belongs to (a Telegram reply to that Task's answer, a Slack reply
 * under a run posted on its own), or a new one. Missing, the Surface's own
 * rule picks (`pickConversation`).
 */
export type AssistantConversationChoice = { readonly id: string } | { readonly task: string } | "new";

/** At most this many earlier turns go with a Task. */
export const CONVERSATION_TURNS = 10;
/** And at most about this many characters of them, oldest dropped first. */
export const CONVERSATION_CHARS = 24_000;
/** On Telegram, a message within this long of the last answer continues that conversation. */
export const TELEGRAM_CONVERSATION_MS = 30 * 60_000;
/** While memory is paused, a conversation's unremembered turns are carried only while it is in use: until this long passes with no new turn. */
export const PAUSED_CONVERSATION_MS = 60 * 60_000;

/** What Slack and Telegram say when the owner's message waits for the conversation's Task at work. */
export const ASSISTANT_QUEUED = "Queued: I'll take this once I've answered the last one.";

/** What the Surface's message was refused for, when it named a conversation the factory doesn't know. */
export const UNKNOWN_CONVERSATION = "That conversation isn't there any more: start a new chat.";

/** The conversation a Task belongs to. A Task from before conversations is one on its own. */
export function conversationOf(task: Pick<AssistantTaskView, "id" | "conversationId">): string {
  return task.conversationId ?? task.id;
}

/**
 * The conversation a message joins: the id of an existing one, `undefined`
 * for a new one, or why the choice can't be followed. Without a choice:
 * Slack continues the thread's conversation (its latest Task in that thread);
 * Telegram continues its latest conversation while a Task of it is at work,
 * or within 30 minutes of its last answer (scheduled runs and watches'
 * firings continue only when replied to); the web starts a new one. A
 * Skill's draft is the factory's request, not the owner's conversation: no
 * Surface continues it unless asked to by its id.
 */
export function pickConversation(
  tasks: readonly AssistantTaskView[],
  message: Pick<AssistantTaskView, "from" | "slackThread"> & { readonly conversation?: unknown },
  now: string,
): { readonly conversationId: string | undefined } | { readonly error: string } {
  const choice = message.conversation;
  if (choice === "new") return { conversationId: undefined };
  if (typeof choice === "object" && choice !== null) {
    const { id, task: taskId } = choice as { id?: unknown; task?: unknown };
    if (typeof id === "string" && id !== "") {
      return tasks.some((task) => conversationOf(task) === id) ? { conversationId: id } : { error: UNKNOWN_CONVERSATION };
    }
    if (typeof taskId === "string" && taskId !== "") {
      const task = tasks.find((candidate) => candidate.id === taskId);
      return task === undefined ? { error: UNKNOWN_CONVERSATION } : { conversationId: conversationOf(task) };
    }
  }
  if (choice !== undefined) return { error: "Say which conversation the message continues, or that it starts a new one." };
  if (message.from === "slack" && message.slackThread !== undefined) {
    const { channel, threadTs } = message.slackThread;
    const inThread = tasks.findLast((task) => task.skillDraft === undefined && task.slackThread?.channel === channel && task.slackThread.threadTs === threadTs);
    return { conversationId: inThread === undefined ? undefined : conversationOf(inThread) };
  }
  if (message.from === "telegram") {
    const latest = tasks.findLast((task) => task.from === "telegram" && task.scheduleId === undefined && task.watchId === undefined && task.skillDraft === undefined);
    if (latest === undefined) return { conversationId: undefined };
    const atWork = latest.status === "Working" || latest.status === "Queued";
    const recent = latest.endedAt !== undefined && Date.parse(now) - Date.parse(latest.endedAt) <= TELEGRAM_CONVERSATION_MS;
    return { conversationId: atWork || recent ? conversationOf(latest) : undefined };
  }
  return { conversationId: undefined };
}

/** Whether a Task of the conversation is at work or waiting, so a new message queues behind it. */
export function conversationBusy(tasks: readonly AssistantTaskView[], conversationId: string): boolean {
  return tasks.some((task) => conversationOf(task) === conversationId && (task.status === "Working" || task.status === "Queued"));
}

/** A turn's size, as the cap counts it. */
function turnSize(turn: AssistantEarlierTurn): number {
  return turn.text.length + (turn.answer?.length ?? 0) + (turn.failure?.length ?? 0) + (turn.attachments?.join(", ").length ?? 0);
}

const CUT_SHORT = " … (cut short)";

/** A turn cut to `room` characters: its answer (or failure) first, then its words. */
function cutTo(turn: AssistantEarlierTurn, room: number): AssistantEarlierTurn {
  const cut = (text: string, keep: number) => (text.length <= keep ? text : `${text.slice(0, Math.max(0, keep - CUT_SHORT.length))}${CUT_SHORT}`);
  const text = cut(turn.text, Math.max(200, Math.floor(room / 4)));
  const left = Math.max(0, room - text.length - (turn.attachments?.join(", ").length ?? 0));
  return {
    ...turn,
    text,
    ...(turn.answer !== undefined && { answer: cut(turn.answer, left) }),
    ...(turn.failure !== undefined && { failure: cut(turn.failure, left) }),
  };
}

/**
 * The earlier turns a new Task of the conversation gets (README "Assistant
 * conversations"): the owner's words and the Assistant's answers, oldest
 * first, the last 10 within about 24,000 characters, oldest dropped first;
 * attachments by name only. A turn the owner forgot is left out. A turn the
 * Assistant didn't remember (memory was paused) is carried only while the
 * conversation is in use: within an hour of its last turn. `readPrivate` is
 * set when any earlier Task of it read the owner's private data (ADR-0017),
 * since what it read is in the context. Missing when there is nothing to carry.
 */
export function earlierTurns(tasks: readonly AssistantTaskView[], conversationId: string, now: string): AssistantEarlierTurns | undefined {
  const earlier = tasks.filter((task) => conversationOf(task) === conversationId && (task.status === "Done" || task.status === "Failed"));
  if (earlier.length === 0) return undefined;
  const last = earlier.at(-1)!;
  const inUse = Date.parse(now) - Date.parse(last.endedAt ?? last.startedAt) <= PAUSED_CONVERSATION_MS;
  const carried = earlier.filter((task) => task.forgotten !== true && (task.unremembered !== true || inUse)).map(turnOf);
  const taken: AssistantEarlierTurn[] = [];
  let room = CONVERSATION_CHARS;
  for (const turn of carried.toReversed()) {
    if (taken.length === CONVERSATION_TURNS || room <= 0) break;
    const size = turnSize(turn);
    if (size > room && taken.length > 0) break;
    taken.unshift(size > room ? cutTo(turn, room) : turn);
    room -= Math.min(size, room);
  }
  const readPrivate = earlier.some((task) => task.readPrivate === true);
  if (taken.length === 0 && !readPrivate) return undefined;
  return { turns: taken, leftOut: carried.length - taken.length, ...(readPrivate && { readPrivate: true as const }) };
}

function turnOf(task: AssistantTaskView): AssistantEarlierTurn {
  return {
    text: task.text,
    ...(task.result !== undefined && { answer: task.result }),
    ...(task.result === undefined && task.failure !== undefined && { failure: task.failure }),
    ...(task.attachments !== undefined && task.attachments.length > 0 && { attachments: task.attachments }),
    ...(task.external === true && { external: true as const }),
  };
}

/** One conversation as the web chat lists it: its id, its first message, its latest activity and its Tasks' count. */
export interface AssistantConversationSummary {
  readonly id: string;
  readonly first: AssistantTaskView;
  readonly latest: AssistantTaskView;
  readonly tasks: number;
}

/** Every conversation, the latest active first. */
export function conversationSummaries(tasks: readonly AssistantTaskView[]): AssistantConversationSummary[] {
  const byId = new Map<string, { first: AssistantTaskView; latest: AssistantTaskView; tasks: number }>();
  for (const task of tasks) {
    const id = conversationOf(task);
    const known = byId.get(id);
    byId.set(id, known === undefined ? { first: task, latest: task, tasks: 1 } : { ...known, latest: task, tasks: known.tasks + 1 });
  }
  return [...byId.entries()].map(([id, summary]) => ({ id, ...summary })).toReversed().sort((a, b) => b.latest.startedAt.localeCompare(a.latest.startedAt));
}
