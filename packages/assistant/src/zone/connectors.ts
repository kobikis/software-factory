/**
 * The Assistant's connectors to the owner's Google account: Gmail, Calendar
 * and Drive. They are read-only by construction (ADR-0004): these interfaces
 * have no way to send, create, change or delete anything, not even to mark a
 * message read. They live inside the Assistant's trust zone and use the
 * Assistant's own credentials; the factory never sees them.
 */

/** A mail message as the Assistant sees it: headers and a snippet, never attachments. */
export interface MailMessage {
  readonly id: string;
  readonly from: string;
  readonly subject: string;
  readonly snippet: string;
  /** ISO-8601. */
  readonly receivedAt: string;
  readonly unread: boolean;
  /** Gmail marked it important. */
  readonly important: boolean;
  readonly link?: string;
}

export interface MailQuery {
  /** Words to look for, in Gmail's search syntax for the real connector. */
  readonly text?: string;
  readonly unreadOnly?: boolean;
  /** ISO-8601: only mail received at or after this. */
  readonly since?: string;
  readonly limit?: number;
}

export interface CalendarEvent {
  readonly id: string;
  readonly title: string;
  /** ISO-8601; for an all-day event, the start of its day in UTC. */
  readonly start: string;
  readonly end: string;
  readonly allDay: boolean;
  readonly location?: string;
  readonly link?: string;
}

export interface DriveFile {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  /** ISO-8601. */
  readonly modifiedAt: string;
  readonly link?: string;
}

export interface DriveQuery {
  /** Words in the file's name or text. */
  readonly text?: string;
  /** ISO-8601: only files changed at or after this. */
  readonly modifiedSince?: string;
  readonly limit?: number;
}

export interface MailConnector {
  /** Messages matching the query, newest first. Reading never marks them read. */
  search(query: MailQuery): Promise<readonly MailMessage[]>;
}

export interface CalendarConnector {
  /** Events that start in [from, to), soonest first. */
  events(range: { readonly from: string; readonly to: string }): Promise<readonly CalendarEvent[]>;
}

export interface DriveConnector {
  /** Files matching the query, most recently changed first. */
  search(query: DriveQuery): Promise<readonly DriveFile[]>;
  /** A file's text, for documents and plain-text files. */
  read(fileId: string): Promise<string>;
}

export interface Connectors {
  readonly mail: MailConnector;
  readonly calendar: CalendarConnector;
  readonly drive: DriveConnector;
}

const DEFAULT_LIMIT = 20;

function matches(text: string | undefined, ...fields: readonly string[]): boolean {
  if (!text?.trim()) return true;
  const haystack = fields.join(" ").toLowerCase();
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "")
    .every((word) => haystack.includes(word));
}

/**
 * Connectors over a fixed mailbox, calendar and Drive, for tests and for
 * running the Assistant without a Google account. Read-only like the real ones.
 */
export class InMemoryConnectors implements Connectors {
  readonly #mail: readonly MailMessage[];
  readonly #events: readonly CalendarEvent[];
  readonly #files: readonly (DriveFile & { readonly text?: string })[];

  constructor(
    world: {
      mail?: readonly MailMessage[];
      events?: readonly CalendarEvent[];
      files?: readonly (DriveFile & { readonly text?: string })[];
    } = {},
  ) {
    this.#mail = structuredClone(world.mail ?? []);
    this.#events = structuredClone(world.events ?? []);
    this.#files = structuredClone(world.files ?? []);
  }

  readonly mail: MailConnector = {
    search: async ({ text, unreadOnly, since, limit }) =>
      this.#mail
        .filter((message) => matches(text, message.from, message.subject, message.snippet))
        .filter((message) => !unreadOnly || message.unread)
        .filter((message) => !since || message.receivedAt >= since)
        .toSorted((a, b) => b.receivedAt.localeCompare(a.receivedAt))
        .slice(0, limit ?? DEFAULT_LIMIT),
  };

  readonly calendar: CalendarConnector = {
    events: async ({ from, to }) =>
      this.#events
        .filter((event) => event.start >= from && event.start < to)
        .toSorted((a, b) => a.start.localeCompare(b.start)),
  };

  readonly drive: DriveConnector = {
    search: async ({ text, modifiedSince, limit }) =>
      this.#files
        .filter((file) => matches(text, file.name, file.text ?? ""))
        .filter((file) => !modifiedSince || file.modifiedAt >= modifiedSince)
        .toSorted((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
        .slice(0, limit ?? DEFAULT_LIMIT)
        .map(({ text: _text, ...file }) => file),
    read: async (fileId) => {
      const file = this.#files.find((candidate) => candidate.id === fileId);
      if (!file) throw new Error(`There is no Drive file ${fileId}.`);
      return file.text ?? "";
    },
  };
}

/** Where the owner can connect Google for the Assistant. */
export const CONNECT_GOOGLE_HINT = "The owner can connect Google for the Assistant on the factory's Connections page (Settings → Connections).";

/**
 * A lookup the Assistant can't make because it has no Google access. Its
 * message says so, for the model to relay, rather than "nothing found".
 */
export class NotConnectedError extends Error {
  constructor(what: string, hint = CONNECT_GOOGLE_HINT) {
    super(`${what} ${hint}`);
    this.name = "NotConnectedError";
  }
}

const notConnected = (what: string) => async (): Promise<never> => {
  throw new NotConnectedError(what);
};

/** No Google account: every lookup says that Gmail, Calendar or Drive isn't connected. */
export const NO_CONNECTORS: Connectors = {
  mail: { search: notConnected("Gmail isn't connected, so I can't read mail.") },
  calendar: { events: notConnected("Google Calendar isn't connected, so I can't see the calendar.") },
  drive: {
    search: notConnected("Google Drive isn't connected, so I can't search files."),
    read: notConnected("Google Drive isn't connected, so I can't read files."),
  },
};

/**
 * A small made-up mailbox, calendar and Drive around `now`, for trying the
 * Assistant (and its end-to-end tests) without a Google account: one unread
 * urgent mail, a meeting later today and a changed document.
 */
export function demoConnectors(now: Date): Connectors {
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
  return new InMemoryConnectors({
    mail: [
      {
        id: "demo-urgent",
        from: "ops@example.com",
        subject: "URGENT: the demo server is down",
        snippet: "The demo server stopped answering.",
        receivedAt: at(-1),
        unread: true,
        important: true,
      },
      { id: "demo-newsletter", from: "news@example.com", subject: "This week in Node", snippet: "…", receivedAt: at(-120), unread: true, important: false },
    ],
    events: [{ id: "demo-review", title: "Design review", start: at(180), end: at(240), allDay: false }],
    files: [{ id: "demo-plan", name: "Demo plan", mimeType: "text/plain", modifiedAt: at(-60), text: "Show the factory." }],
  });
}
