/**
 * The real connectors: Google's own REST APIs (Gmail v1, Calendar v3, Drive
 * v3), reached only through the Assistant's credential gateway, which holds
 * its OAuth client and refresh token (ADR-0004, amendment). The Assistant
 * carries the gateway's key, never a Google token. Read-only three ways:
 * - the gateway forwards only GETs to those three APIs, and uses a token
 *   only if Google says it carries just the `.readonly` scopes;
 * - the fetch they get refuses anything but GETs to those three APIs on the
 *   gateway, so even a bug here can't send, change or delete;
 * - the Connectors interface has no method that writes.
 * No third-party MCP server is involved; the model reaches these through
 * the Assistant's own in-process tools.
 */
import { GATEWAY_GOOGLE_PATH, GATEWAY_REFUSAL_HEADER } from "../gateway-protocol.ts";
import { NotConnectedError, type CalendarEvent, type Connectors, type DriveFile, type MailMessage } from "./connectors.ts";
import { gatewayBase } from "./gateway-address.ts";

/** The bases of the three Google APIs the connectors read, on the credential gateway. */
export interface GoogleEndpoints {
  readonly gmail: string;
  readonly calendar: string;
  readonly drive: string;
}

/**
 * The Google APIs on the credential gateway at `gatewayUrl`
 * (ASSISTANT_GATEWAY_URL): Google's own paths under its `/google`. The
 * gateway must be plain http on this machine's loopback, so the gateway's
 * key can't be sent anywhere else.
 */
export function gatewayEndpoints(gatewayUrl: string): GoogleEndpoints {
  const root = `${gatewayBase(gatewayUrl)}${GATEWAY_GOOGLE_PATH}`;
  return {
    gmail: `${root}/gmail/v1/users/me`,
    calendar: `${root}/calendar/v3/calendars/primary`,
    drive: `${root}/drive/v3/files`,
  };
}

/**
 * Google refused the Assistant's token: the owner revoked the grant, Google
 * ended it (a consent screen in Testing ends grants after 7 days), or the
 * client is gone. Like having no Google access at all, every lookup says so
 * rather than "nothing found", and the owner reconnects from the Connections page.
 */
export class GoogleRefusedError extends NotConnectedError {
  constructor() {
    super(
      "Google refused the Assistant's access to Gmail, Calendar and Drive: the grant was revoked or has expired.",
      "The owner can reconnect Google for the Assistant on the factory's Connections page (Settings → Connections).",
    );
    this.name = "GoogleRefusedError";
  }
}

/**
 * The Assistant's credential gateway, which holds its Google token, isn't
 * running or isn't answering. Nothing hands the Assistant the token instead:
 * its lookups say so until the factory starts the gateway again.
 */
export class GatewayDownError extends NotConnectedError {
  constructor() {
    super(
      "The Assistant's credential gateway isn't answering, so it can't reach Gmail, Calendar or Drive right now.",
      "The factory starts the gateway again with the Assistant's next Task; if this keeps happening, the owner can check the factory's log.",
    );
    this.name = "GatewayDownError";
  }
}

/** Google access the Assistant has, held by a credential gateway that isn't running: every lookup says so. */
export function gatewayDownConnectors(): Connectors {
  const down = async (): Promise<never> => {
    throw new GatewayDownError();
  };
  return { mail: { search: down }, calendar: { events: down }, drive: { search: down, read: down } };
}

/** The read-only fetch refused a request before it left the Assistant: a bug, never the gateway being down. */
export class ReadOnlyRefusedError extends Error {
  constructor(method: string, url: string) {
    super(`The Assistant's Google connectors only read; refused ${method} ${url}.`);
    this.name = "ReadOnlyRefusedError";
  }
}

export interface FetchInit {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

export interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type FetchFn = (url: string, init?: FetchInit) => Promise<FetchResponse>;

/** A Drive file's text is cut at this many characters. */
const MAX_FILE_TEXT = 100_000;

/**
 * Wraps fetch so it can only read the owner's Gmail, Calendar and Drive
 * through the credential gateway. Every other request is refused before it
 * leaves the process.
 */
export function readOnlyFetch(inner: FetchFn, endpoints: GoogleEndpoints): FetchFn {
  // The only places a GET may go.
  const readable = [`${endpoints.gmail}/`, `${endpoints.calendar}/`, `${endpoints.drive}?`, `${endpoints.drive}/`];
  return (url, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    if (method !== "GET" || !readable.some((prefix) => url.startsWith(prefix)) || init.body !== undefined) {
      return Promise.reject(new ReadOnlyRefusedError(method, url));
    }
    return inner(url, init);
  };
}

export interface GoogleConnectorsOptions {
  /** The credential gateway's key: what the Assistant carries in place of a Google token. */
  readonly key: string;
  /** Should be `readOnlyFetch(...)` with the same endpoints. */
  readonly fetch: FetchFn;
  /** The Google APIs on the credential gateway, from `gatewayEndpoints(url)`. */
  readonly endpoints: GoogleEndpoints;
  /** Called when Google refuses the token (revoked or expired grant, deleted client), so the Assistant can tell the factory. */
  readonly onRefused?: () => void;
  /** Called when the gateway doesn't answer, so the Assistant can tell the factory it isn't connected, and why. */
  readonly onGatewayDown?: () => void;
  /** Called whenever the gateway answers, so the Assistant can say it reads Google again. */
  readonly onGatewayAnswered?: () => void;
}

type Json = Record<string, unknown>;

export class GoogleConnectors implements Connectors {
  readonly #options: GoogleConnectorsOptions;
  readonly #endpoints: GoogleEndpoints;

  constructor(options: GoogleConnectorsOptions) {
    this.#options = options;
    this.#endpoints = options.endpoints;
  }

  async #get(url: string): Promise<FetchResponse> {
    let response: FetchResponse;
    try {
      response = await this.#options.fetch(url, { headers: { authorization: `Bearer ${this.#options.key}` } });
    } catch (error) {
      if (error instanceof ReadOnlyRefusedError) throw error;
      this.#options.onGatewayDown?.();
      throw new GatewayDownError();
    }
    const refusal = response.headers.get(GATEWAY_REFUSAL_HEADER);
    if (refusal === "google-refused") {
      this.#options.onRefused?.();
      throw new GoogleRefusedError();
    }
    this.#options.onGatewayAnswered?.();
    if (refusal !== null) {
      // The gateway's own words: why it wouldn't use the token, or what it refused.
      const { error } = (await response.json().catch(() => ({}))) as { error?: { message?: unknown } };
      throw new Error(typeof error?.message === "string" ? error.message : `The Assistant's credential gateway refused that (${refusal}).`);
    }
    if (!response.ok) throw new Error(`Google answered ${response.status} to ${new URL(url).pathname.slice(GATEWAY_GOOGLE_PATH.length)}.`);
    return response;
  }

  async #json(url: string): Promise<Json> {
    return (await (await this.#get(url)).json()) as Json;
  }

  readonly mail: Connectors["mail"] = {
    search: async ({ text, unreadOnly, since, limit }) => {
      const q = [text?.trim(), unreadOnly && "is:unread", since && `after:${Math.floor(Date.parse(since) / 1000)}`].filter(Boolean).join(" ");
      const params = new URLSearchParams({ q, maxResults: String(limit ?? 20) });
      const { messages = [] } = (await this.#json(`${this.#endpoints.gmail}/messages?${params}`)) as { messages?: { id: string }[] };
      return Promise.all(messages.map(({ id }) => this.#message(id)));
    },
  };

  async #message(id: string): Promise<MailMessage> {
    const params = new URLSearchParams([
      ["format", "metadata"],
      ["metadataHeaders", "From"],
      ["metadataHeaders", "Subject"],
    ]);
    const message = (await this.#json(`${this.#endpoints.gmail}/messages/${encodeURIComponent(id)}?${params}`)) as {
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
      const { items = [] } = (await this.#json(`${this.#endpoints.calendar}/events?${params}`)) as { items?: Json[] };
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
      const { files = [] } = (await this.#json(`${this.#endpoints.drive}?${params}`)) as { files?: Json[] };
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
      const file = `${this.#endpoints.drive}/${encodeURIComponent(fileId)}`;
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
