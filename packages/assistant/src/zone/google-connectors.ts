/**
 * The real connectors: Google's own REST APIs (Gmail v1, Calendar v3, Drive
 * v3), called with the Assistant's own OAuth client and refresh token, never
 * the owner's or the factory's. Read-only three ways (ADR-0004):
 * - the token must carry only the `.readonly` scopes, checked on every refresh;
 * - the fetch they get refuses anything but GETs to those three APIs (and the
 *   token refresh itself), so even a bug here can't send, change or delete;
 * - the Connectors interface has no method that writes.
 * No third-party MCP server holds the token; the model reaches these through
 * the Assistant's own in-process tools.
 */
import type { CalendarEvent, Connectors, DriveFile, MailMessage } from "./connectors.ts";

export const GOOGLE_READ_ONLY_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
] as const;

export interface FetchInit {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

export interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type FetchFn = (url: string, init?: FetchInit) => Promise<FetchResponse>;

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const CALENDAR = "https://www.googleapis.com/calendar/v3/calendars/primary";
const DRIVE = "https://www.googleapis.com/drive/v3/files";
/** The only places a GET may go. */
const READABLE = [`${GMAIL}/`, `${CALENDAR}/`, `${DRIVE}?`, `${DRIVE}/`];
/** A Drive file's text is cut at this many characters. */
const MAX_FILE_TEXT = 100_000;

/**
 * Wraps fetch so it can only read the owner's Gmail, Calendar and Drive, and
 * refresh the Assistant's token. Every other request is refused before it
 * leaves the process.
 */
export function readOnlyFetch(inner: FetchFn): FetchFn {
  return (url, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const allowed = method === "GET" ? READABLE.some((prefix) => url.startsWith(prefix)) : method === "POST" && url === TOKEN_URL;
    if (!allowed) return Promise.reject(new Error(`The Assistant's Google connectors only read; refused ${method} ${url}.`));
    return inner(url, init);
  };
}

export interface GoogleCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly refreshToken: string;
}

export interface GoogleConnectorsOptions {
  /** The Assistant's own OAuth client and refresh token. */
  readonly credentials: GoogleCredentials;
  /** Should be `readOnlyFetch(...)`. */
  readonly fetch: FetchFn;
  readonly now?: () => Date;
}

type Json = Record<string, unknown>;

export class GoogleConnectors implements Connectors {
  readonly #options: GoogleConnectorsOptions;
  #token: { value: string; until: number } | undefined;

  constructor(options: GoogleConnectorsOptions) {
    this.#options = options;
  }

  async #accessToken(): Promise<string> {
    const now = (this.#options.now ?? (() => new Date()))().getTime();
    if (this.#token && this.#token.until > now) return this.#token.value;
    const { clientId, clientSecret, refreshToken } = this.#options.credentials;
    const response = await this.#options.fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken }).toString(),
    });
    if (!response.ok) throw new Error(`Google refused the Assistant's token refresh (${response.status}).`);
    const { access_token, expires_in, scope } = (await response.json()) as Json;
    const beyondReading = String(scope ?? "")
      .split(/\s+/)
      .filter((granted) => granted !== "" && !(GOOGLE_READ_ONLY_SCOPES as readonly string[]).includes(granted));
    if (beyondReading.length > 0) {
      throw new Error(
        `The Assistant's Google token can do more than read (${beyondReading.join(", ")}). Grant it only gmail.readonly, calendar.readonly and drive.readonly.`,
      );
    }
    if (typeof access_token !== "string") throw new Error("Google gave the Assistant no access token.");
    this.#token = { value: access_token, until: now + (Number(expires_in) - 60) * 1000 };
    return access_token;
  }

  async #get(url: string): Promise<FetchResponse> {
    const response = await this.#options.fetch(url, { headers: { authorization: `Bearer ${await this.#accessToken()}` } });
    if (!response.ok) throw new Error(`Google answered ${response.status} to ${new URL(url).pathname}.`);
    return response;
  }

  async #json(url: string): Promise<Json> {
    return (await (await this.#get(url)).json()) as Json;
  }

  readonly mail: Connectors["mail"] = {
    search: async ({ text, unreadOnly, since, limit }) => {
      const q = [text?.trim(), unreadOnly && "is:unread", since && `after:${Math.floor(Date.parse(since) / 1000)}`].filter(Boolean).join(" ");
      const params = new URLSearchParams({ q, maxResults: String(limit ?? 20) });
      const { messages = [] } = (await this.#json(`${GMAIL}/messages?${params}`)) as { messages?: { id: string }[] };
      return Promise.all(messages.map(({ id }) => this.#message(id)));
    },
  };

  async #message(id: string): Promise<MailMessage> {
    const params = new URLSearchParams([
      ["format", "metadata"],
      ["metadataHeaders", "From"],
      ["metadataHeaders", "Subject"],
    ]);
    const message = (await this.#json(`${GMAIL}/messages/${encodeURIComponent(id)}?${params}`)) as {
      snippet?: string;
      internalDate?: string;
      labelIds?: string[];
      payload?: { headers?: { name: string; value: string }[] };
    };
    const header = (name: string) => message.payload?.headers?.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase())?.value ?? "";
    const labels = message.labelIds ?? [];
    return {
      id,
      from: header("From"),
      subject: header("Subject"),
      snippet: message.snippet ?? "",
      receivedAt: new Date(Number(message.internalDate ?? 0)).toISOString(),
      unread: labels.includes("UNREAD"),
      important: labels.includes("IMPORTANT"),
      link: `https://mail.google.com/mail/u/0/#all/${id}`,
    };
  }

  readonly calendar: Connectors["calendar"] = {
    events: async ({ from, to }) => {
      const params = new URLSearchParams({ timeMin: from, timeMax: to, singleEvents: "true", orderBy: "startTime", maxResults: "100" });
      const { items = [] } = (await this.#json(`${CALENDAR}/events?${params}`)) as { items?: Json[] };
      const at = (time: unknown) => {
        const { dateTime, date } = (time ?? {}) as { dateTime?: string; date?: string };
        return new Date(dateTime ?? `${date}T00:00:00Z`).toISOString();
      };
      return items
        .filter((item) => item.status !== "cancelled")
        .map((item): CalendarEvent => ({
          id: String(item.id),
          title: typeof item.summary === "string" ? item.summary : "(no title)",
          start: at(item.start),
          end: at(item.end),
          allDay: (item.start as { date?: string } | undefined)?.date !== undefined,
          ...(typeof item.location === "string" && { location: item.location }),
          ...(typeof item.htmlLink === "string" && { link: item.htmlLink }),
        }))
        // Google matches events that overlap the range; the port wants the ones that start in it.
        .filter((event) => event.start >= from && event.start < to)
        .toSorted((a, b) => a.start.localeCompare(b.start));
    },
  };

  readonly drive: Connectors["drive"] = {
    search: async ({ text, modifiedSince, limit }) => {
      const quote = (value: string) => `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
      const q = [
        "trashed = false",
        text?.trim() && `fullText contains ${quote(text.trim())}`,
        modifiedSince && `modifiedTime >= ${quote(modifiedSince)}`,
      ]
        .filter(Boolean)
        .join(" and ");
      const params = new URLSearchParams({
        q,
        orderBy: "modifiedTime desc",
        pageSize: String(limit ?? 20),
        fields: "files(id,name,mimeType,modifiedTime,webViewLink)",
      });
      const { files = [] } = (await this.#json(`${DRIVE}?${params}`)) as { files?: Json[] };
      return files.map(
        (file): DriveFile => ({
          id: String(file.id),
          name: String(file.name),
          mimeType: String(file.mimeType),
          modifiedAt: String(file.modifiedTime),
          ...(typeof file.webViewLink === "string" && { link: file.webViewLink }),
        }),
      );
    },
    read: async (fileId) => {
      const file = `${DRIVE}/${encodeURIComponent(fileId)}`;
      const { mimeType = "" } = (await this.#json(`${file}?fields=mimeType`)) as { mimeType?: string };
      const exportAs: Record<string, string> = {
        "application/vnd.google-apps.document": "text/plain",
        "application/vnd.google-apps.presentation": "text/plain",
        "application/vnd.google-apps.spreadsheet": "text/csv",
      };
      let url: string;
      if (exportAs[mimeType]) url = `${file}/export?${new URLSearchParams({ mimeType: exportAs[mimeType] })}`;
      else if (mimeType.startsWith("text/") || mimeType === "application/json") url = `${file}?alt=media`;
      else throw new Error(`The Assistant can only read documents and text files, not ${mimeType}.`);
      return (await (await this.#get(url)).text()).slice(0, MAX_FILE_TEXT);
    },
  };
}
