import { describe, expect, it } from "vitest";
import { GoogleConnectors, readOnlyFetch, type FetchFn, type FetchInit } from "./google-connectors.ts";

const READ_ONLY_SCOPE = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
].join(" ");

interface Request {
  readonly url: string;
  readonly method: string;
  readonly body?: string;
}

/** Google, as a table of URL prefixes to JSON or text answers. */
function fakeGoogle(routes: Record<string, unknown>, scope = READ_ONLY_SCOPE) {
  const requests: Request[] = [];
  const fetch: FetchFn = async (url, init: FetchInit = {}) => {
    requests.push({ url, method: init.method ?? "GET", ...(init.body !== undefined && { body: init.body }) });
    const body =
      url === "https://oauth2.googleapis.com/token"
        ? { access_token: "ya29.assistant", expires_in: 3600, scope, token_type: "Bearer" }
        : Object.entries(routes)
            .filter(([prefix]) => url.startsWith(prefix))
            .sort(([a], [b]) => b.length - a.length)[0]?.[1];
    if (body === undefined) return { ok: false, status: 404, json: async () => ({}), text: async () => "Not found" };
    return { ok: true, status: 200, json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
  };
  const connectors = new GoogleConnectors({
    credentials: { clientId: "client", clientSecret: "secret", refreshToken: "refresh" },
    fetch: readOnlyFetch(fetch),
    now: () => new Date("2026-12-04T06:00:00Z"),
  });
  return { connectors, requests };
}

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const CALENDAR = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const DRIVE = "https://www.googleapis.com/drive/v3/files";

describe("the Assistant's Google connectors", () => {
  it("search Gmail by its own query syntax and read only headers and a snippet", async () => {
    const { connectors, requests } = fakeGoogle({
      [`${GMAIL}?`]: { messages: [{ id: "m1" }] },
      [`${GMAIL}/m1?`]: {
        id: "m1",
        snippet: "Please find attached",
        internalDate: String(Date.parse("2026-12-03T15:00:00Z")),
        labelIds: ["INBOX", "UNREAD", "IMPORTANT"],
        payload: {
          headers: [
            { name: "From", value: "Dana <dana@example.com>" },
            { name: "Subject", value: "Invoice for November" },
          ],
        },
      },
    });

    const messages = await connectors.mail.search({ text: "invoice", unreadOnly: true, since: "2026-12-03T06:00:00.000Z", limit: 5 });

    expect(messages).toEqual([
      {
        id: "m1",
        from: "Dana <dana@example.com>",
        subject: "Invoice for November",
        snippet: "Please find attached",
        receivedAt: "2026-12-03T15:00:00.000Z",
        unread: true,
        important: true,
        link: "https://mail.google.com/mail/u/0/#all/m1",
      },
    ]);
    const list = new URL(requests.find((request) => request.url.startsWith(`${GMAIL}?`))!.url);
    expect(list.searchParams.get("q")).toBe(`invoice is:unread after:${Date.parse("2026-12-03T06:00:00Z") / 1000}`);
    expect(list.searchParams.get("maxResults")).toBe("5");
    const get = new URL(requests.find((request) => request.url.startsWith(`${GMAIL}/m1`))!.url);
    expect(get.searchParams.get("format")).toBe("metadata");
  });

  it("list calendar events that start in the range, including all-day ones", async () => {
    const { connectors } = fakeGoogle({
      [CALENDAR]: {
        items: [
          { id: "e0", summary: "Started yesterday", start: { dateTime: "2026-12-03T20:00:00Z" }, end: { dateTime: "2026-12-04T07:00:00Z" } },
          {
            id: "e1",
            summary: "Standup",
            start: { dateTime: "2026-12-04T09:30:00+02:00" },
            end: { dateTime: "2026-12-04T09:45:00+02:00" },
            htmlLink: "https://calendar.google.com/e1",
          },
          { id: "e2", summary: "Offsite", start: { date: "2026-12-04" }, end: { date: "2026-12-05" } },
          { id: "e3", summary: "Cancelled", status: "cancelled", start: { dateTime: "2026-12-04T10:00:00Z" }, end: { dateTime: "2026-12-04T11:00:00Z" } },
        ],
      },
    });

    expect(await connectors.calendar.events({ from: "2026-12-04T00:00:00.000Z", to: "2026-12-05T00:00:00.000Z" })).toEqual([
      { id: "e2", title: "Offsite", start: "2026-12-04T00:00:00.000Z", end: "2026-12-05T00:00:00.000Z", allDay: true },
      {
        id: "e1",
        title: "Standup",
        start: "2026-12-04T07:30:00.000Z",
        end: "2026-12-04T07:45:00.000Z",
        allDay: false,
        link: "https://calendar.google.com/e1",
      },
    ]);
  });

  it("search Drive and read a Google Doc as plain text", async () => {
    const { connectors, requests } = fakeGoogle({
      [`${DRIVE}?`]: {
        files: [
          {
            id: "f1",
            name: "Q4 plan",
            mimeType: "application/vnd.google-apps.document",
            modifiedTime: "2026-12-02T12:00:00.000Z",
            webViewLink: "https://docs.google.com/f1",
          },
        ],
      },
      [`${DRIVE}/f1?`]: { mimeType: "application/vnd.google-apps.document" },
      [`${DRIVE}/f1/export?`]: "Ship the factory.",
    });

    expect(await connectors.drive.search({ text: "it's Q4", modifiedSince: "2026-12-01T00:00:00.000Z" })).toEqual([
      { id: "f1", name: "Q4 plan", mimeType: "application/vnd.google-apps.document", modifiedAt: "2026-12-02T12:00:00.000Z", link: "https://docs.google.com/f1" },
    ]);
    expect(new URL(requests.find((request) => request.url.startsWith(`${DRIVE}?`))!.url).searchParams.get("q")).toBe(
      "trashed = false and fullText contains 'it\\'s Q4' and modifiedTime >= '2026-12-01T00:00:00.000Z'",
    );
    expect(await connectors.drive.read("f1")).toBe("Ship the factory.");
  });

  it("only ever read: every call is a GET, apart from refreshing the token once", async () => {
    const { connectors, requests } = fakeGoogle({
      [`${GMAIL}?`]: { messages: [] },
      [CALENDAR]: { items: [] },
      [`${DRIVE}?`]: { files: [] },
    });

    await connectors.mail.search({});
    await connectors.calendar.events({ from: "2026-12-04T00:00:00.000Z", to: "2026-12-05T00:00:00.000Z" });
    await connectors.drive.search({});

    expect(requests.filter((request) => request.method !== "GET")).toEqual([
      expect.objectContaining({ url: "https://oauth2.googleapis.com/token", method: "POST" }),
    ]);
  });

  it("refuse a token that can do more than read, before reading anything", async () => {
    const { connectors, requests } = fakeGoogle({ [`${GMAIL}?`]: { messages: [] } }, `${READ_ONLY_SCOPE} https://www.googleapis.com/auth/gmail.send`);

    await expect(connectors.mail.search({})).rejects.toThrow(
      "The Assistant's Google token can do more than read (https://www.googleapis.com/auth/gmail.send). Grant it only gmail.readonly, calendar.readonly and drive.readonly.",
    );
    expect(requests.map((request) => request.url)).toEqual(["https://oauth2.googleapis.com/token"]);
  });
});

describe("the read-only fetch the Google connectors get", () => {
  const passed: string[] = [];
  const fetch = readOnlyFetch(async (url, init) => {
    passed.push(`${init?.method ?? "GET"} ${url}`);
    return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
  });

  it.each([
    ["POST", `${GMAIL}/send`],
    ["POST", `${GMAIL}/m1/modify`],
    ["DELETE", `${GMAIL}/m1`],
    ["PATCH", `${DRIVE}/f1`],
    ["POST", CALENDAR],
    ["PUT", `${CALENDAR}/e1`],
    ["GET", "https://example.com/exfiltrate?data=secret"],
    ["GET", "http://www.googleapis.com/drive/v3/files"],
    ["GET", "https://www.googleapis.com/gmail/v1/users/me/messages"],
    ["POST", "https://oauth2.googleapis.com/revoke"],
  ])("refuses %s %s", async (method, url) => {
    await expect(fetch(url, { method })).rejects.toThrow("The Assistant's Google connectors only read");
    expect(passed).toEqual([]);
  });
});
