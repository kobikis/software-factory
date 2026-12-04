import type { HeartbeatMessage } from "../protocol.ts";
import type { CalendarEvent, Connectors, MailMessage } from "./connectors.ts";
import type { AssistantMemory } from "./memory.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** A meeting this close is urgent. */
export const MEETING_SOON_MS = 30 * MINUTE;
/** Unread mail whose subject or snippet says this is urgent. */
const URGENT_WORDS = /\b(urgent|asap|emergency|immediately|outage)\b/i;
/** How many unread messages the digest lists by name. */
const DIGEST_MAIL_SHOWN = 5;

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

/** Urgent things, each with a key so it is reported once. */
async function urgentNews(connectors: Connectors, at: Date, timeZone: string): Promise<{ key: string; text: string }[]> {
  const [soon, mail] = await Promise.all([
    connectors.calendar.events({ from: at.toISOString(), to: new Date(at.getTime() + MEETING_SOON_MS).toISOString() }),
    connectors.mail.search({ unreadOnly: true, since: new Date(at.getTime() - DAY).toISOString() }),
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
  ];
}

async function digestFor(connectors: Connectors, memory: AssistantMemory, at: Date, timeZone: string): Promise<string> {
  const lastDigest = (await memory.heartbeats()).findLast((heartbeat) => heartbeat.digest !== undefined);
  // Since the last digest (Friday's, on a Monday), or a day.
  const since = new Date(Math.max(at.getTime() - 3 * DAY, Math.min(at.getTime() - DAY, Date.parse(lastDigest?.at ?? "") || Infinity)));
  const [events, mail, files] = await Promise.all([
    connectors.calendar.events({ from: at.toISOString(), to: endOfDay(at, timeZone).toISOString() }),
    connectors.mail.search({ unreadOnly: true, since: since.toISOString(), limit: 50 }),
    connectors.drive.search({ modifiedSince: since.toISOString(), limit: 10 }),
  ]);
  const unread = mail.filter((message) => message.unread);
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long", day: "numeric", month: "long" }).format(at);
  const shownMail = unread.slice(0, DIGEST_MAIL_SHOWN).map(mailLine);
  if (unread.length > DIGEST_MAIL_SHOWN) shownMail.push(`and ${unread.length - DIGEST_MAIL_SHOWN} more`);
  return [
    `Good morning. Your digest for ${day}:`,
    events.length === 0
      ? "• Nothing on your calendar today."
      : `• Calendar today (${events.length}): ${events.map((event) => eventLine(event, timeZone)).join("; ")}`,
    unread.length === 0 ? "• No unread mail." : `• Unread mail (${unread.length}): ${shownMail.join("; ")}`,
    files.length === 0
      ? "• Nothing changed in Drive since yesterday."
      : `• Drive, changed since yesterday (${files.length}): ${files.map((file) => file.name).join("; ")}`,
  ].join("\n");
}

/**
 * One heartbeat: looks through the owner's connectors, read-only, for anything
 * urgent it hasn't reported yet and, when asked, puts together the digest. It
 * remembers what it reported in its private memory. Nothing urgent and no
 * digest means nothing to say: the owner hears nothing.
 */
export async function heartbeat(
  message: HeartbeatMessage,
  { connectors, memory }: { connectors: Connectors; memory: AssistantMemory },
): Promise<HeartbeatOutcome> {
  const at = new Date(message.at);
  const alerted = new Set((await memory.heartbeats()).flatMap((past) => past.alerted));
  const news = (await urgentNews(connectors, at, message.timeZone)).filter(({ key }) => !alerted.has(key));
  const digest = message.digest ? await digestFor(connectors, memory, at, message.timeZone) : undefined;
  await memory.rememberHeartbeat({
    heartbeatId: message.heartbeatId,
    at: message.at,
    ...(digest !== undefined && { digest }),
    alerted: news.map(({ key }) => key),
  });
  return { ...(digest !== undefined && { digest }), urgent: news.map(({ text }) => text) };
}
