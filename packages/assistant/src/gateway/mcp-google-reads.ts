/**
 * The gateway's model-free reads of the owner's mail and calendar (spec
 * #225), through the owner's MCP connections to Google's own Gmail and
 * Calendar servers: the query checked field by field, and Google's answer
 * mapped to messages and events. The exact shape of Google's answers isn't
 * pinned down, so the mapping takes the documented REST shapes and their
 * variants (structured content or JSON text; `threads` or `items`; headers
 * or plain fields) and tolerates any field missing. Every string it keeps
 * is cut short: the answer is a third party's text, as any MCP answer is.
 */
import type { CalendarEvent, CalendarRange, MailMessage, MailQuery } from "../gateway-protocol.ts";
import type { McpCallOutcome } from "./mcp-client.ts";

/** The longest sender, subject, snippet, title or location a read keeps. */
const FIELD_LIMIT = 500;
/** The longest words or sender a mail query takes. */
const QUERY_PART_LIMIT = 500;

type Json = { readonly [key: string]: unknown };

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" ? value.slice(0, FIELD_LIMIT) : undefined);
const isTime = (value: unknown): value is string => typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));

/** A mail query from the Assistant, field by field, or why it isn't one. */
export function checkMailQuery(value: unknown): MailQuery | string {
  if (!isObject(value)) return "A mail read is a JSON object.";
  const { text: words, from, unreadOnly, since, limit } = value;
  if (words !== undefined && (typeof words !== "string" || words.length > QUERY_PART_LIMIT)) return "A mail read's words are text.";
  if (from !== undefined && (typeof from !== "string" || from.length > QUERY_PART_LIMIT)) return "A mail read's sender is text.";
  if (unreadOnly !== undefined && typeof unreadOnly !== "boolean") return "A mail read's unreadOnly is true or false.";
  if (since !== undefined && !isTime(since)) return "A mail read's since is a time (ISO-8601).";
  if (limit !== undefined && (!Number.isSafeInteger(limit) || (limit as number) < 1)) return "A mail read's limit is a whole number.";
  return {
    ...(words !== undefined && { text: words as string }),
    ...(from !== undefined && { from: from as string }),
    ...(unreadOnly !== undefined && { unreadOnly: unreadOnly as boolean }),
    ...(since !== undefined && { since: since as string }),
    ...(limit !== undefined && { limit: limit as number }),
  };
}

/** A calendar range from the Assistant, or why it isn't one. */
export function checkCalendarRange(value: unknown): CalendarRange | string {
  if (!isObject(value) || !isTime(value.from) || !isTime(value.to)) return "A calendar read is a range: from and to, each a time (ISO-8601).";
  return { from: value.from, to: value.to };
}

/** The JSON a tool answered with: its structured content, else the first text that is JSON. */
function answerJson(result: Extract<McpCallOutcome, { ok: true }>): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  for (const part of result.content) {
    if (part.type !== "text" || part.text === undefined) continue;
    try {
      return JSON.parse(part.text);
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * The list in an answer: the answer itself, or the first of `keys` that
 * holds one. An answer with no list is empty only when it holds nothing
 * but fields Google sends beside the list (`emptyKeys`: a page token, an
 * estimate…); any other shape is no answer it knows (undefined), never
 * "nothing there".
 */
function listIn(answer: unknown, keys: readonly string[], emptyKeys: readonly string[]): readonly unknown[] | undefined {
  if (Array.isArray(answer)) return answer;
  if (!isObject(answer)) return undefined;
  for (const key of keys) if (Array.isArray(answer[key])) return answer[key] as unknown[];
  return Object.keys(answer).every((key) => emptyKeys.includes(key)) ? [] : undefined;
}

/** What Gmail's answer may hold beside its threads, and all it holds when nothing matched. */
const GMAIL_EMPTY_KEYS = ["nextPageToken", "resultSizeEstimate"];
/** What Calendar's answer may hold beside its events (its REST list's fields), and all it holds when there are none. */
const CALENDAR_EMPTY_KEYS = ["kind", "etag", "summary", "description", "updated", "timeZone", "accessRole", "defaultReminders", "nextPageToken", "nextSyncToken"];

/** Why an answer can't be read, for the owner. */
export class UnreadableAnswer extends Error {}

/** A header's value in Gmail's REST shape (`payload.headers`). */
function header(message: Json, name: string): string | undefined {
  const headers = isObject(message.payload) ? message.payload.headers : message.headers;
  if (!Array.isArray(headers)) return undefined;
  const found = headers.find((candidate): candidate is Json => isObject(candidate) && typeof candidate.name === "string" && candidate.name.toLowerCase() === name);
  return text(found?.value);
}

/** When a message arrived, in ms: its `internalDate` (ms, as Gmail's REST gives it), or a date Date.parse reads (RFC 2822 or ISO). */
function arrived(message: Json): number | undefined {
  const internal = message.internalDate;
  if ((typeof internal === "string" && /^\d{1,15}$/.test(internal)) || (typeof internal === "number" && Number.isSafeInteger(internal))) return Number(internal);
  for (const value of [message.date, message.receivedAt, header(message, "date")]) {
    if (typeof value !== "string" || value.length > 100) continue;
    const at = Date.parse(value);
    if (!Number.isNaN(at)) return at;
  }
  return undefined;
}

const labels = (value: Json): readonly string[] | undefined => (Array.isArray(value.labelIds) ? value.labelIds.filter((label): label is string => typeof label === "string") : undefined);

/** An https link, or nothing. */
function link(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2000) return undefined;
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * search_threads' answer as messages, one per thread, in Google's order
 * (newest first): the thread's newest message (of those Google lists with
 * it) by its id, sender and time, the thread's subject and snippet where the
 * message has none, unread if any of its messages is (or, with no labels at
 * all, if only unread mail was asked for), important likewise. A thread
 * listed without messages goes by its id and newest date. So what a read
 * counts is threads.
 */
export function mailFromAnswer(result: Extract<McpCallOutcome, { ok: true }>, query: MailQuery, readAt: number): MailMessage[] {
  const threads = listIn(answerJson(result), ["threads", "items", "messages"], GMAIL_EMPTY_KEYS);
  if (threads === undefined) throw new UnreadableAnswer("Google's Gmail server answered search_threads with something that isn't a list of threads.");
  const found: MailMessage[] = [];
  for (const thread of threads) {
    if (!isObject(thread)) continue;
    const listed = (Array.isArray(thread.messages) ? thread.messages : []).filter(isObject);
    const messages = listed.length > 0 ? listed : [thread];
    const newest = messages.reduce<Json | undefined>((latest, message) => (latest === undefined || (arrived(message) ?? 0) >= (arrived(latest) ?? 0) ? message : latest), undefined) ?? thread;
    // The newest message's id, so a new message in a thread already told about is news again. A thread
    // without its messages goes by its id and its newest date, for the same reason.
    const threadArrived = arrived(thread);
    const threadId = text(thread.id) ?? text(newest.threadId);
    const byThread = threadId === undefined || threadArrived === undefined ? threadId : `${threadId}@${new Date(threadArrived).toISOString()}`;
    const id = (listed.length > 0 ? text(newest.id) : undefined) ?? byThread;
    if (id === undefined || id === "") continue;
    const allLabels = [thread, ...messages].map(labels).filter((found): found is readonly string[] => found !== undefined);
    const at = arrived(newest) ?? arrived(thread) ?? readAt;
    const viewUrl = link(thread.viewUrl) ?? link(newest.viewUrl) ?? link(newest.link);
    found.push({
      id,
      from: text(newest.sender) ?? text(newest.from) ?? header(newest, "from") ?? "",
      subject: text(newest.subject) ?? header(newest, "subject") ?? text(thread.subject) ?? "",
      snippet: text(newest.snippet) ?? text(thread.snippet) ?? "",
      receivedAt: new Date(at).toISOString(),
      unread: allLabels.length === 0 ? query.unreadOnly === true : allLabels.some((found) => found.includes("UNREAD")),
      important: allLabels.some((found) => found.includes("IMPORTANT")),
      ...(viewUrl !== undefined && { link: viewUrl }),
    });
  }
  return found;
}

/** An event's start or end: `dateTime` for a timed event, `date` (its day's start in UTC) for an all-day one. */
function eventTime(value: unknown): { at: string; allDay: boolean } | undefined {
  if (isTime(value)) return { at: new Date(value).toISOString(), allDay: false };
  if (!isObject(value)) return undefined;
  if (isTime(value.dateTime)) return { at: new Date(value.dateTime).toISOString(), allDay: false };
  if (typeof value.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.date)) return { at: new Date(`${value.date}T00:00:00.000Z`).toISOString(), allDay: true };
  return undefined;
}

/** list_events' answer as events that start in the range, soonest first; a cancelled one (an instance of a recurring event, say) isn't one. */
export function eventsFromAnswer(result: Extract<McpCallOutcome, { ok: true }>, range: CalendarRange): CalendarEvent[] {
  const events = listIn(answerJson(result), ["events", "items"], CALENDAR_EMPTY_KEYS);
  if (events === undefined) throw new UnreadableAnswer("Google's Calendar server answered list_events with something that isn't a list of events.");
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  const found: CalendarEvent[] = [];
  for (const event of events) {
    if (!isObject(event) || event.status === "cancelled") continue;
    const id = text(event.id);
    const start = eventTime(event.start);
    const end = eventTime(event.end) ?? start;
    if (id === undefined || id === "" || start === undefined || end === undefined) continue;
    const at = Date.parse(start.at);
    if (at < from || at >= to) continue;
    const location = text(event.location);
    const htmlLink = link(event.htmlLink) ?? link(event.link);
    found.push({
      id,
      title: text(event.summary) ?? text(event.title) ?? "(no title)",
      start: start.at,
      end: end.at,
      allDay: start.allDay,
      ...(location !== undefined && location !== "" && { location }),
      ...(htmlLink !== undefined && { link: htmlLink }),
    });
  }
  return found.toSorted((a, b) => a.start.localeCompare(b.start));
}
