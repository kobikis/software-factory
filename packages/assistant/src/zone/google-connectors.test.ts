import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { startGateway } from "../gateway/gateway.ts";
import { GATEWAY_REFUSAL_HEADER } from "../gateway-protocol.ts";
import { NotConnectedError } from "./connectors.ts";
import {
  GatewayDownError,
  gatewayEndpoints,
  GoogleConnectors,
  GoogleRefusedError,
  readOnlyFetch,
  type FetchFn,
  type FetchInit,
  type FetchResponse,
} from "./google-connectors.ts";

const KEY = "sf-gateway-test-key-0123456789";
const GATEWAY = "http://127.0.0.1:4100";
const endpoints = gatewayEndpoints(GATEWAY);

interface Request {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
}

function answer(status: number, body: unknown, headers: Record<string, string> = {}): FetchResponse {
  return {
    ok: status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

/** The Assistant gateway in front of Google, as a table of URL prefixes to JSON or text answers. */
function fakeGoogle(routes: Record<string, unknown>) {
  const requests: Request[] = [];
  const fetch: FetchFn = async (url, init: FetchInit = {}) => {
    requests.push({ url, method: init.method ?? "GET", headers: init.headers ?? {} });
    const body = Object.entries(routes)
      .filter(([prefix]) => url.startsWith(prefix))
      .sort(([a], [b]) => b.length - a.length)[0]?.[1];
    return body === undefined ? answer(404, "Not found") : answer(200, body);
  };
  const connectors = new GoogleConnectors({ key: KEY, fetch: readOnlyFetch(fetch, endpoints), endpoints });
  return { connectors, requests };
}

const GMAIL = `${GATEWAY}/google/gmail/v1/users/me/messages`;
const CALENDAR = `${GATEWAY}/google/calendar/v3/calendars/primary/events`;
const DRIVE = `${GATEWAY}/google/drive/v3/files`;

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

  it("only ever read, through the gateway, carrying its key and never a Google token", async () => {
    const { connectors, requests } = fakeGoogle({
      [`${GMAIL}?`]: { messages: [] },
      [CALENDAR]: { items: [] },
      [`${DRIVE}?`]: { files: [] },
    });

    await connectors.mail.search({});
    await connectors.calendar.events({ from: "2026-12-04T00:00:00.000Z", to: "2026-12-05T00:00:00.000Z" });
    await connectors.drive.search({});

    expect(requests.map(({ method }) => method)).toEqual(["GET", "GET", "GET"]);
    expect(requests.every(({ url }) => url.startsWith(`${GATEWAY}/google/`))).toBe(true);
    expect(requests.every(({ headers }) => headers.authorization === `Bearer ${KEY}`)).toBe(true);
  });
});

describe("the read-only fetch the Google connectors get", () => {
  const passed: string[] = [];
  const fetch = readOnlyFetch(async (url, init) => {
    passed.push(`${init?.method ?? "GET"} ${url}`);
    return answer(200, {});
  }, endpoints);

  it.each([
    ["POST", `${GMAIL}/send`],
    ["POST", `${GMAIL}/m1/modify`],
    ["DELETE", `${GMAIL}/m1`],
    ["PATCH", `${DRIVE}/f1`],
    ["POST", CALENDAR],
    ["PUT", `${CALENDAR}/e1`],
    ["POST", `${GATEWAY}/google/token`],
    ["GET", `${GATEWAY}/google/token`],
    ["GET", `${GATEWAY}/anthropic/v1/models`],
    ["GET", "https://example.com/exfiltrate?data=secret"],
    ["GET", "https://gmail.googleapis.com/gmail/v1/users/me/messages"],
    ["GET", "http://127.0.0.1:4101/google/gmail/v1/users/me/messages"],
  ])("refuses %s %s", async (method, url) => {
    await expect(fetch(url, { method })).rejects.toThrow("The Assistant's Google connectors only read");
    expect(passed).toEqual([]);
  });

  it("refuses a GET carrying a body", async () => {
    await expect(fetch(`${GMAIL}?q=x`, { body: "data" })).rejects.toThrow("only read");
    expect(passed).toEqual([]);
  });
});

describe("when the gateway answers for itself", () => {
  function gateway(response: FetchResponse | Error) {
    const heard: string[] = [];
    const fetch: FetchFn = async () => {
      if (response instanceof Error) throw response;
      return response;
    };
    const connectors = new GoogleConnectors({
      key: KEY,
      fetch: readOnlyFetch(fetch, endpoints),
      endpoints,
      onRefused: () => void heard.push("refused"),
      onGatewayDown: () => void heard.push("down"),
      onGatewayAnswered: () => void heard.push("answered"),
    });
    return { connectors, heard };
  }

  it("says Google refused the grant, and tells the Assistant", async () => {
    const { connectors, heard } = gateway(answer(401, { error: { type: "google-refused" } }, { [GATEWAY_REFUSAL_HEADER]: "google-refused" }));

    const lookup = connectors.mail.search({});

    await expect(lookup).rejects.toBeInstanceOf(NotConnectedError);
    await expect(lookup).rejects.toBeInstanceOf(GoogleRefusedError);
    await expect(lookup).rejects.toThrow("Google refused the Assistant's access to Gmail, Calendar and Drive: the grant was revoked or has expired.");
    expect(heard).toEqual(["refused"]);
  });

  it("says it isn't connected when the gateway doesn't answer, and tells the Assistant why", async () => {
    const { connectors, heard } = gateway(new TypeError("fetch failed"));

    const lookup = connectors.calendar.events({ from: "2026-12-04T00:00:00.000Z", to: "2026-12-05T00:00:00.000Z" });

    await expect(lookup).rejects.toBeInstanceOf(NotConnectedError);
    await expect(lookup).rejects.toBeInstanceOf(GatewayDownError);
    await expect(lookup).rejects.toThrow("The Assistant gateway isn't answering, so it can't reach Gmail, Calendar or Drive right now.");
    expect(heard).toEqual(["down"]);
  });

  it("passes on the gateway's own words when it won't use the token", async () => {
    const message = "The Assistant's Google token can do more than read (https://www.googleapis.com/auth/gmail.send). Grant it only gmail.readonly, calendar.readonly and drive.readonly.";
    const { connectors, heard } = gateway(answer(403, { error: { type: "google-scope", message } }, { [GATEWAY_REFUSAL_HEADER]: "google-scope" }));

    await expect(connectors.mail.search({})).rejects.toThrow(message);
    expect(heard).toEqual(["answered"]);
  });

  it("doesn't call Google's own error a refusal", async () => {
    const { connectors, heard } = gateway(answer(503, {}));

    await expect(connectors.mail.search({})).rejects.toThrow("Google answered 503 to /gmail/v1/users/me/messages.");
    expect(heard).toEqual(["answered"]);
  });
});

describe("the gateway the connectors talk to", () => {
  it("has Google's paths under its /google", () => {
    expect(gatewayEndpoints("http://127.0.0.1:4100")).toEqual({
      gmail: "http://127.0.0.1:4100/google/gmail/v1/users/me",
      calendar: "http://127.0.0.1:4100/google/calendar/v3/calendars/primary",
      drive: "http://127.0.0.1:4100/google/drive/v3/files",
    });
    expect(gatewayEndpoints("http://localhost:4100/").gmail).toBe("http://localhost:4100/google/gmail/v1/users/me");
    expect(gatewayEndpoints("http://[::1]:4100").drive).toBe("http://[::1]:4100/google/drive/v3/files");
  });

  it("is the relay's address on the Assistant's internal network, from its container", () => {
    expect(gatewayEndpoints("http://sf-assistant-gateway:8080").gmail).toBe("http://sf-assistant-gateway:8080/google/gmail/v1/users/me");
  });

  it.each([
    "https://evil.example.com/collect",
    "http://10.0.0.5:3555/api",
    "http://127.0.0.1.evil.example.com/x",
    "file:///etc/passwd",
    "not a url",
    "http://sf-assistant-gateway:9000",
    "https://sf-assistant-gateway:8080",
    "http://user:pass@sf-assistant-gateway:8080",
    "http://sf-assistant-gateway.evil.example.com:8080",
  ])(
    "is only ever on loopback, or the relay from its container: refuses %s",
    (base) => {
      expect(() => gatewayEndpoints(base)).toThrow("only through its Assistant gateway on this machine");
    },
  );
});

describe("the connectors through a real gateway", () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  it("read the owner's mail, with the gateway holding the refresh token and Google never seeing the gateway's key", async () => {
    const seen: { url: string; headers: IncomingMessage["headers"]; body: string }[] = [];
    const google = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      request.on("end", () => {
        seen.push({ url: request.url ?? "", headers: request.headers, body });
        const json =
          request.url === "/fake/token"
            ? { access_token: "ya29.from-gateway", expires_in: 3599, scope: "https://www.googleapis.com/auth/gmail.readonly" }
            : request.url?.startsWith("/fake/gmail/v1/users/me/messages?")
              ? { messages: [{ id: "m1" }] }
              : { id: "m1", snippet: "Hello", internalDate: "0", labelIds: [], payload: { headers: [{ name: "Subject", value: "Hi" }] } };
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(json));
      });
    });
    await new Promise<void>((done) => google.listen(0, "127.0.0.1", done));
    closers.push(() => new Promise((done) => google.close(() => done())));
    const running = await startGateway({
      key: KEY,
      google: { clientId: "c", clientSecret: "s", refreshToken: "1//held-by-the-gateway", apiBase: `http://127.0.0.1:${(google.address() as AddressInfo).port}/fake` },
    });
    closers.push(() => running.close());
    const gatewayUrl = `http://127.0.0.1:${running.port}`;
    const real = gatewayEndpoints(gatewayUrl);
    const connectors = new GoogleConnectors({ key: KEY, fetch: readOnlyFetch(globalThis.fetch as FetchFn, real), endpoints: real });

    const mail = await connectors.mail.search({ text: "hello" });

    expect(mail.map(({ subject }) => subject)).toEqual(["Hi"]);
    expect(new URLSearchParams(seen[0]!.body).get("refresh_token")).toBe("1//held-by-the-gateway");
    expect(seen.slice(1).every(({ headers }) => headers.authorization === "Bearer ya29.from-gateway")).toBe(true);
    expect(JSON.stringify(seen)).not.toContain(KEY);
  });
});
