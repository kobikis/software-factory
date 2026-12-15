import type { HeartbeatMessage } from "../protocol.ts";
import type { CalendarConnector, CalendarEvent, MailConnector, MailMessage } from "./mcp-reads.ts";
import { NotConnectedError } from "./not-connected.ts";
import {
  GitHubNotificationsRefusedError,
  MENTION_REASONS,
  REVIEW_REQUEST_REASONS,
  type GitHubNotification,
  type GitHubNotificationsConnector,
} from "./github-notifications.ts";
import type { AssistantMemory } from "./memory.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** A meeting this close is urgent. */
export const MEETING_SOON_MS = 30 * MINUTE;
/** Unread mail whose subject or snippet says this is urgent. */
const URGENT_WORDS = /\b(urgent|asap|emergency|immediately|outage)\b/i;
/** How many unread messages the digest lists by name. */
const DIGEST_MAIL_SHOWN = 5;

/**
 * The owner's mail and calendar as the heartbeat reads them: through the
 * owner's MCP connections to Google's Gmail and Calendar servers, without
 * a model (spec #225). A source whose tool isn't On says it isn't connected.
 */
export interface MailAndCalendar {
  readonly mail: MailConnector;
  readonly calendar: CalendarConnector;
}

/** How the digest says to connect mail and the calendar, while either isn't. */
const CONNECT_MAIL_AND_CALENDAR = "Set search_threads On on a Gmail MCP connection, and list_events On on a Google Calendar one, in Assistant settings to see them here.";

/** What a heartbeat found: the digest, when one was asked for, and urgent news not reported before. */
export interface HeartbeatOutcome {
  readonly digest?: string;
  readonly urgent: readonly string[];
}

function clock(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}

/** The end of `at`'s day in the time zone. */
function endOfDay(at: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((candidate) => candidate.type === type)!.value);
  const msIntoDay = ((part("hour") * 60 + part("minute")) * 60 + part("second")) * 1000 + (at.getTime() % 1000);
  return new Date(at.getTime() + DAY - msIntoDay);
}

function mailLine(message: MailMessage): string {
  return `${message.from}: ${message.subject}`;
}

function eventLine(event: CalendarEvent, timeZone: string): string {
  return event.allDay ? `all day ${event.title}` : `${clock(new Date(event.start), timeZone)} ${event.title}`;
}

/** What a lookup found, or `undefined` when its connector isn't connected. Any other failure still fails the heartbeat. */
async function unlessNotConnected<T>(lookup: Promise<T>): Promise<T | undefined> {
  try {
    return await lookup;
  } catch (error) {
    if (error instanceof NotConnectedError) return undefined;
    throw error;
  }
}

/** GitHub notifications' reasons: a review request waiting on the owner, or a mention of them or their team. */
const isReviewRequest = (notification: GitHubNotification) => REVIEW_REQUEST_REASONS.includes(notification.reason);
const isMention = (notification: GitHubNotification) => MENTION_REASONS.includes(notification.reason);
/** Where and what a notification is about, with its link. */
const notificationPlace = (notification: GitHubNotification) => `${notification.repo}: ${notification.title} ${notification.link}`;

/** Urgent things, each with a key so it is reported once. A source that isn't connected has nothing urgent. */
async function urgentNews(
  connectors: MailAndCalendar,
  githubNotifications: GitHubNotificationsConnector | undefined,
  at: Date,
  timeZone: string,
): Promise<{ key: string; text: string }[]> {
  const [soon = [], mail = [], notifications = []] = await Promise.all([
    unlessNotConnected(connectors.calendar.events({ from: at.toISOString(), to: new Date(at.getTime() + MEETING_SOON_MS).toISOString() })),
    unlessNotConnected(connectors.mail.search({ unreadOnly: true, since: new Date(at.getTime() - DAY).toISOString() })),
    // Notifications that can't be read never cost the owner the rest of the urgent check; the digest says why.
    githubNotifications === undefined ? undefined : githubNotifications.unread().catch(() => undefined),
  ]);
  return [
    ...soon
      .filter((event) => !event.allDay)
      .map((event) => {
        const minutes = Math.round((new Date(event.start).getTime() - at.getTime()) / MINUTE);
        return {
          key: `event:${event.id}:${event.start}`,
          text: `${event.title} starts at ${clock(new Date(event.start), timeZone)}, in ${minutes} minutes.`,
        };
      }),
    ...mail
      .filter((message) => message.unread && URGENT_WORDS.test(`${message.subject} ${message.snippet}`))
      .toReversed()
      .map((message) => ({ key: `mail:${message.id}`, text: `Urgent mail from ${mailLine(message)}` })),
    // A review request is told once by its thread: it stays unread until the owner opens it, so every heartbeat sees it again.
    ...notifications
      .filter(isReviewRequest)
      .toReversed()
      .map((notification) => ({ key: `github-review:${notification.id}`, text: `Review requested on GitHub: ${notificationPlace(notification)}` })),
  ];
}

/**
 * The digest's GitHub lines: the review requests and mentions waiting on the
 * owner, or why it can't say (never failing the digest). None while GitHub
 * for the Assistant isn't connected at all.
 */
async function githubLines(githubNotifications: GitHubNotificationsConnector | undefined): Promise<string[]> {
  if (githubNotifications === undefined) return [];
  let unread: readonly GitHubNotification[];
  try {
    unread = await githubNotifications.unread();
  } catch (error) {
    if (error instanceof GitHubNotificationsRefusedError) {
      return ["• GitHub notifications: GitHub refused the notifications token. Add a new one on the GitHub card (Assistant settings)."];
    }
    if (error instanceof NotConnectedError) {
      return ["• GitHub notifications: not connected. Add a notifications token on the GitHub card (Assistant settings) to see review requests and mentions here."];
    }
    return [`• GitHub notifications couldn't be read: ${error instanceof Error ? error.message : String(error)}`];
  }
  const line = (what: string, found: readonly GitHubNotification[]) =>
    found.length === 0 ? [] : [`• GitHub ${what} (${found.length}): ${found.map(notificationPlace).join("; ")}`];
  const lines = [...line("review requests", unread.filter(isReviewRequest)), ...line("mentions", unread.filter(isMention))];
  return lines.length > 0 ? lines : ["• No GitHub review requests or mentions."];
}

async function digestFor(
  connectors: MailAndCalendar,
  githubNotifications: GitHubNotificationsConnector | undefined,
  memory: AssistantMemory,
  at: Date,
  timeZone: string,
): Promise<string> {
  const lastDigest = (await memory.heartbeats()).findLast((heartbeat) => heartbeat.digest !== undefined);
  // Since the last digest (Friday's, on a Monday), or a day.
  const since = new Date(Math.max(at.getTime() - 3 * DAY, Math.min(at.getTime() - DAY, Date.parse(lastDigest?.at ?? "") || Infinity)));
  const [events, mail, github] = await Promise.all([
    unlessNotConnected(connectors.calendar.events({ from: at.toISOString(), to: endOfDay(at, timeZone).toISOString() })),
    unlessNotConnected(connectors.mail.search({ unreadOnly: true, since: since.toISOString(), limit: 50 })),
    githubLines(githubNotifications),
  ]);
  const unread = mail?.filter((message) => message.unread);
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long", day: "numeric", month: "long" }).format(at);
  const shownMail = unread?.slice(0, DIGEST_MAIL_SHOWN).map(mailLine) ?? [];
  if (unread && unread.length > DIGEST_MAIL_SHOWN) shownMail.push(`and ${unread.length - DIGEST_MAIL_SHOWN} more`);
  const calendarLine = !events
    ? "• Calendar: not connected."
    : events.length === 0
      ? "• Nothing on your calendar today."
      : `• Calendar today (${events.length}): ${events.map((event) => eventLine(event, timeZone)).join("; ")}`;
  const unreadLine = !unread
    ? "• Mail: not connected."
    : unread.length === 0
      ? "• No unread mail."
      : `• Unread mail (${unread.length}): ${shownMail.join("; ")}`;
  return [
    `Good morning. Your digest for ${day}:`,
    calendarLine,
    unreadLine,
    ...(!events || !unread ? [CONNECT_MAIL_AND_CALENDAR] : []),
    ...github,
  ].join("\n");
}

/**
 * One heartbeat: looks through the owner's mail, calendar and GitHub, read-only, for anything
 * urgent it hasn't reported yet and, when asked, puts together the digest. It
 * remembers what it reported in its private memory. Nothing urgent and no
 * digest means nothing to say: the owner hears nothing.
 */
export async function heartbeat(
  message: HeartbeatMessage,
  {
    connectors,
    digestConnectors = connectors,
    githubNotifications,
    digestGitHubNotifications = githubNotifications,
    memory,
  }: {
    connectors: MailAndCalendar;
    /** What the digest reads through, when not the same (so the access log can tell the digest's lookups apart). */
    digestConnectors?: MailAndCalendar;
    /** The owner's GitHub notifications, for review requests and mentions; none while GitHub isn't connected at all. */
    githubNotifications?: GitHubNotificationsConnector | undefined;
    /** What the digest reads them through, when not the same. */
    digestGitHubNotifications?: GitHubNotificationsConnector | undefined;
    memory: AssistantMemory;
  },
): Promise<HeartbeatOutcome> {
  const at = new Date(message.at);
  const alerted = new Set((await memory.heartbeats()).flatMap((past) => past.alerted));
  const news = (await urgentNews(connectors, githubNotifications, at, message.timeZone)).filter(({ key }) => !alerted.has(key));
  const digest = message.digest ? await digestFor(digestConnectors, digestGitHubNotifications, memory, at, message.timeZone) : undefined;
  // While the owner has paused memory, the digest isn't kept; only what it alerted about, so it tells each thing once.
  const keepDigest = digest !== undefined && !(await memory.paused());
  await memory.rememberHeartbeat({
    heartbeatId: message.heartbeatId,
    at: message.at,
    ...(keepDigest && { digest }),
    alerted: news.map(({ key }) => key),
  });
  return { ...(digest !== undefined && { digest }), urgent: news.map(({ text }) => text) };
}
