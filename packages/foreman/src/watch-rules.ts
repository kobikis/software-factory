/**
 * Watch rules (spec #262): "tell me when X happens", checked on the
 * Assistant's heartbeat without a model. This module is the pure part: the
 * owner's chat words, read by the factory (never by a model), and the words
 * every Surface shows. Client-safe: no Node imports.
 */

/** Where a watch looks, and for what. */
export type WatchSource =
  /** A Gmail search, run through the Gmail MCP connection's `search_threads`. */
  | { readonly kind: "mail"; readonly query: string }
  /** The owner's unread GitHub notifications with this reason, on one repo or any. */
  | { readonly kind: "github"; readonly reason: string; readonly repo?: string }
  /** Words in the title of a new or changed event on the owner's calendar. */
  | { readonly kind: "calendar"; readonly words: string };

/** What a watch does with each new item: the factory tells the owner, or it asks the Assistant with the owner's instruction. */
export type WatchThen = { readonly kind: "tell" } | { readonly kind: "ask"; readonly instruction: string };

/**
 * One item a watch's check found, as the Assistant's process read it. Its
 * title and sender come from someone's mail, GitHub or calendar: untrusted
 * text, shown as plain text and never sent to the Assistant as the owner's words.
 */
export interface WatchedItem {
  /** Gmail's message id, GitHub's thread id, or the calendar event's id. */
  readonly id: string;
  /** The mail's subject, the notification's title, the event's title. */
  readonly title: string;
  /** The mail's sender, or the notification's repo. */
  readonly from?: string;
  /** A page the owner can open. */
  readonly link?: string;
  /** ISO-8601: when a calendar event starts. */
  readonly start?: string;
}

export const WATCH_LIMITS = {
  /** A watch's name. */
  name: 60,
  /** A Gmail query. */
  query: 200,
  /** Calendar words. */
  words: 100,
  /** The instruction an "ask" watch gives the Assistant. */
  instruction: 1000,
  /** An item's title or sender, as kept and shown. */
  itemText: 200,
  /** An item's id. */
  itemId: 200,
  /** Items one check may report for one watch; the rest are dropped. */
  itemsPerCheck: 50,
} as const;

/** The reasons GitHub gives a notification (its REST API's `reason`). */
export const GITHUB_WATCH_REASONS: readonly string[] = [
  "approval_requested",
  "assign",
  "author",
  "ci_activity",
  "comment",
  "invitation",
  "manual",
  "member_feature_requested",
  "mention",
  "review_requested",
  "security_advisory_credit",
  "security_alert",
  "state_change",
  "subscribed",
  "team_mention",
];

/** The forms a watch takes, sent back with any line the factory can't read. */
export const WATCH_FORMS =
  'Say it like `watch mail from:dana@x.com subject:invoice then summarise it and tell me the amount`, `watch github review_requested kobikis/turncall then tell me` or `watch calendar "interview" then tell me`. A name in quotes may come first: `watch "Invoices from Dana" mail from:dana@x.com then tell me`.';

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function unquoted(text: string): string {
  const quoted = /^["“”'‘’](.*)["“”'‘’]$/.exec(text);
  return (quoted ? quoted[1]! : text).trim();
}

/** Text cut to `limit` characters with "…". */
export function cutText(text: string, limit: number): string {
  const characters = [...text];
  return characters.length <= limit ? text : `${characters.slice(0, limit - 1).join("")}…`;
}

const refused = (why: string) => ({ error: `${why} ${WATCH_FORMS}` });

/**
 * The owner's chat words after `watch` ("mail from:dana subject:invoice then
 * tell me"): a source, a condition and what to do, read by the factory with
 * no model. A name in quotes may come first. Everything up to the first
 * `then` is the condition; after it, `tell me` is a notice, anything else
 * the instruction an Assistant Task gets.
 */
export function parseWatchWords(words: string): { name: string; source: WatchSource; then: WatchThen } | { error: string } {
  let body = oneLine(words);
  let name: string | undefined;
  const named = /^["“]([^"“”]+)["”]\s*:?\s*/.exec(body);
  if (named) {
    name = named[1]!.trim();
    body = body.slice(named[0].length);
  }
  const split = /\s+then(?:\s+|$)/i.exec(body);
  if (!split) return refused("A watch says what to look for, then what to do.");
  const condition = body.slice(0, split.index).trim();
  const rawThen = body.slice(split.index + split[0].length).replace(/[\s.!]+$/, "").trim();
  if (rawThen === "") return refused("Say what to do after `then`: `tell me`, or what to ask the Assistant.");
  const source = /^(mail|gmail|email|github|calendar)\b\s*(.*)$/i.exec(condition);
  if (!source) return refused("A watch looks at mail, github or calendar.");
  const kind = source[1]!.toLowerCase();
  const rest = source[2]!.trim();
  let parsed: WatchSource;
  if (kind === "github") {
    const [reason = "", repo, ...extra] = rest.split(" ").filter((word) => word !== "");
    if (!GITHUB_WATCH_REASONS.includes(reason.toLowerCase())) {
      return refused(`A GitHub watch needs one of GitHub's reasons: ${GITHUB_WATCH_REASONS.join(", ")}.`);
    }
    if (extra.length > 0 || (repo !== undefined && !REPO.test(repo))) return refused("A GitHub watch's repo is owner/name.");
    parsed = { kind: "github", reason: reason.toLowerCase(), ...(repo !== undefined && { repo }) };
  } else if (kind === "calendar") {
    const calendarWords = unquoted(rest);
    if (calendarWords === "") return refused("A Calendar watch needs the words to look for in an event's title.");
    if (calendarWords.length > WATCH_LIMITS.words) return { error: `A watch's Calendar words are at most ${WATCH_LIMITS.words} characters.` };
    parsed = { kind: "calendar", words: calendarWords };
  } else {
    if (rest === "") return refused("A mail watch needs a Gmail search query.");
    if (rest.length > WATCH_LIMITS.query) return { error: `A watch's Gmail query is at most ${WATCH_LIMITS.query} characters.` };
    parsed = { kind: "mail", query: rest };
  }
  const then: WatchThen = /^(?:just\s+)?(?:tell|notify|ping)\s+me$/i.test(rawThen) ? { kind: "tell" } : { kind: "ask", instruction: rawThen };
  if (then.kind === "ask" && then.instruction.length > WATCH_LIMITS.instruction) {
    return { error: `A watch's instruction is at most ${WATCH_LIMITS.instruction} characters.` };
  }
  return { name: cutText(name ?? defaultName(parsed), WATCH_LIMITS.name), source: parsed, then };
}

function defaultName(source: WatchSource): string {
  switch (source.kind) {
    case "mail":
      return `mail ${source.query}`;
    case "github":
      return `GitHub ${source.reason}${source.repo !== undefined ? ` on ${source.repo}` : ""}`;
    case "calendar":
      return `Calendar "${source.words}"`;
  }
}

/** A watch command in chat (any Surface): list them, change one by number, or make one from the words after `watch`. */
export type WatchChatCommand =
  | { readonly kind: "list" }
  | { readonly kind: "change"; readonly change: "pause" | "resume" | "delete"; readonly watchId: string }
  | { readonly kind: "create"; readonly words: string };

/**
 * The owner's `watches`, `watch pause|resume|delete N` or `watch …` in chat.
 * Undefined when the message isn't one ("watching the game?" isn't).
 */
export function watchChatCommand(message: string): WatchChatCommand | undefined {
  if (/^\s*\/?(?:watches|watch\s+list|list\s+watches)(?:@\w+)?\s*\??\s*$/i.test(message)) return { kind: "list" };
  const change = /^\s*\/?watch(?:@\w+)?\s+(pause|resume|delete)\s+#?(\d+)\s*$/i.exec(message);
  if (change) return { kind: "change", change: change[1]!.toLowerCase() as "pause" | "resume" | "delete", watchId: change[2]! };
  const create = /^\s*\/?watch(?:@\w+)?(?:[\s:,-]+([\s\S]*))?$/i.exec(message);
  return create ? { kind: "create", words: (create[1] ?? "").trim() } : undefined;
}

/** "Gmail: from:dana subject:invoice": where a watch looks, in the words every Surface shows. */
export function describeWatchSource(source: WatchSource): string {
  switch (source.kind) {
    case "mail":
      return `Gmail: ${source.query}`;
    case "github":
      return `GitHub: ${source.reason} on ${source.repo ?? "any repo"}`;
    case "calendar":
      return `Calendar: "${source.words}" in an event's title`;
  }
}

/** "tell me", or the instruction: what a watch does. */
export function describeWatchThen(then: WatchThen): string {
  return then.kind === "tell" ? "tell me" : `ask the Assistant: ${then.instruction}`;
}

/** An item's untrusted text on one line, cut to the limit. */
export function itemText(text: string): string {
  return cutText(oneLine(text), WATCH_LIMITS.itemText);
}

/** "Watch 'Invoices from Dana': Invoice #42 from Dana": the factory's notice for a "tell me" watch, written with no model. */
export function watchFiredText(name: string, item: WatchedItem, when?: string): string {
  const title = itemText(item.title) || "(no subject)";
  const from = item.from !== undefined && item.from.trim() !== "" ? ` from ${itemText(item.from)}` : "";
  return `Watch '${name}': ${title}${from}${when !== undefined ? `, ${when}` : ""}`;
}

/** An id kept to the characters ids are made of, so nothing else rides along. */
function safeId(id: string): string {
  return id.replace(/[^A-Za-z0-9_@.:+=-]/g, "").slice(0, WATCH_LIMITS.itemId);
}

/** A link the factory recognises, or none. */
function safeLink(link: string | undefined): string | undefined {
  return link !== undefined && /^https:\/\/github\.com\/[A-Za-z0-9_.\/-]+$/.test(link) ? link : undefined;
}

/**
 * An "ask" watch's Task: the owner's instruction, and the item's id so the
 * Assistant reads it with its usual tools. Never the item's subject or
 * sender, which aren't the owner's words.
 */
export function watchTaskText(source: WatchSource, instruction: string, item: WatchedItem): string {
  const id = safeId(item.id);
  switch (source.kind) {
    case "mail":
      return `${instruction}\n\nThe mail: Gmail message id ${id}.`;
    case "github": {
      const link = safeLink(item.link);
      return `${instruction}\n\nThe GitHub notification: thread id ${id}${link !== undefined ? `, ${link}` : ""}.`;
    }
    case "calendar":
      return `${instruction}\n\nThe calendar event: Google Calendar event id ${id}.`;
  }
}
