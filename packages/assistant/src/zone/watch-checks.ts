import type { HeartbeatWatch, HeartbeatWatched, HeartbeatWatchedItem } from "../protocol.ts";
import { GitHubNotificationsRefusedError, type GitHubNotification, type GitHubNotificationsConnector } from "./github-notifications.ts";
import type { CalendarEvent, CalendarConnector, MailConnector } from "./mcp-reads.ts";
import { NotConnectedError } from "./not-connected.ts";

/** How far ahead a Calendar watch looks for new or changed events. */
const CALENDAR_AHEAD_MS = 60 * 24 * 3_600_000;
/** The most items one watch reports from one check, and the longest title or sender kept. */
const ITEMS_PER_WATCH = 50;
const ITEM_TEXT_MAX = 200;
/** The longest reason a failed check gives. */
const REASON_MAX = 300;

const GMAIL_NOT_CONNECTED = "Gmail isn't connected: a Gmail MCP connection with search_threads On is needed.";
const CALENDAR_NOT_CONNECTED = "Google Calendar isn't connected: a Calendar MCP connection with list_events On is needed.";
const GITHUB_NOT_CONNECTED = "GitHub notifications aren't connected: add a notifications token on the GitHub card in Assistant settings.";

function cut(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  const characters = [...line];
  return characters.length <= max ? line : `${characters.slice(0, max - 1).join("")}…`;
}

function why(error: unknown, notConnected: string): string {
  if (error instanceof GitHubNotificationsRefusedError) return cut(error.message, REASON_MAX);
  if (error instanceof NotConnectedError) return cut(`${notConnected} (${error.message})`, REASON_MAX);
  return cut(error instanceof Error ? error.message : String(error), REASON_MAX);
}

/** A read made once for every watch that needs it, failing as one. */
function once<T>(read: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => (made ??= read());
}

const mailItem = ({ id, subject, from }: { id: string; subject: string; from: string }): HeartbeatWatchedItem => ({
  id,
  title: cut(subject, ITEM_TEXT_MAX),
  from: cut(from, ITEM_TEXT_MAX),
});
const githubItem = (notification: GitHubNotification): HeartbeatWatchedItem => ({
  id: notification.id,
  title: cut(notification.title, ITEM_TEXT_MAX),
  from: cut(notification.repo, ITEM_TEXT_MAX),
  link: notification.link,
});
const eventItem = (event: CalendarEvent): HeartbeatWatchedItem => ({ id: event.id, title: cut(event.title, ITEM_TEXT_MAX), start: event.start });

/**
 * The owner's watches (spec #262), checked on the heartbeat with no model:
 * a mail watch runs its Gmail query as the owner wrote it, a GitHub watch
 * looks through the unread notifications for its reason (and repo), and a
 * Calendar watch looks for its words in the titles of events in the next
 * 60 days. Each reports everything it finds now: the factory keeps what it
 * has seen, so only new items fire. One that can't look says why; it never
 * fails the heartbeat or the other watches.
 */
export async function checkWatches(
  watches: readonly HeartbeatWatch[],
  { mail, calendar, githubNotifications }: { mail: MailConnector; calendar: CalendarConnector; githubNotifications: GitHubNotificationsConnector | undefined },
  at: Date,
): Promise<HeartbeatWatched[]> {
  const unread = once(async () => {
    if (githubNotifications === undefined) throw new NotConnectedError(GITHUB_NOT_CONNECTED);
    return githubNotifications.unread();
  });
  const events = once(() => calendar.events({ from: at.toISOString(), to: new Date(at.getTime() + CALENDAR_AHEAD_MS).toISOString() }));
  return Promise.all(
    watches.map(async ({ watchId, source }): Promise<HeartbeatWatched> => {
      switch (source.kind) {
        case "mail":
          try {
            const found = await mail.search({ text: source.query, limit: ITEMS_PER_WATCH });
            return { watchId, items: found.slice(0, ITEMS_PER_WATCH).map(mailItem) };
          } catch (error) {
            return { watchId, failed: why(error, GMAIL_NOT_CONNECTED) };
          }
        case "github":
          try {
            const found = (await unread()).filter(
              (notification) => notification.reason === source.reason && (source.repo === undefined || notification.repo.toLowerCase() === source.repo.toLowerCase()),
            );
            return { watchId, items: found.slice(0, ITEMS_PER_WATCH).map(githubItem) };
          } catch (error) {
            if (error instanceof NotConnectedError && !(error instanceof GitHubNotificationsRefusedError)) return { watchId, failed: GITHUB_NOT_CONNECTED };
            return { watchId, failed: why(error, GITHUB_NOT_CONNECTED) };
          }
        case "calendar":
          try {
            const words = source.words.toLowerCase();
            const found = (await events()).filter((event) => event.title.toLowerCase().includes(words));
            return { watchId, items: found.slice(0, ITEMS_PER_WATCH).map(eventItem) };
          } catch (error) {
            return { watchId, failed: why(error, CALENDAR_NOT_CONNECTED) };
          }
      }
    }),
  );
}
