import { request as httpRequest, type IncomingMessage } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { startFakeGitHub } from "../fake-github.ts";
import { GATEWAY_REFUSAL_HEADER, type GatewayConfig } from "../gateway-protocol.ts";
import { startGateway } from "./gateway.ts";

// The Assistant gateway's GitHub notifications (README "GitHub for the
// Assistant"): `GET /github/notifications` alone goes out with the
// notifications token (a classic token with only the `notifications` scope),
// never with the main token; nothing else ever goes out with it. Against the
// fake GitHub on loopback.

const KEY = "gateway-key-k1-0123456789";
// Built at run time, so no token-shaped text sits in the source.
const TOKEN = ["github_pat_", "PLANTEDgatewayMain0123456789abcdef"].join("");
const NOTIFICATIONS = ["ghp_", "PLANTEDnotifications0123456789"].join("");
const BROADER = ["ghp_", "PLANTEDrepoScope0123456789abcd"].join("");
const REFUSED = ["ghp_", "PLANTEDnotificationsrefused01"].join("");

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function notificationsGateway(github: { token?: string; notificationsToken?: string | undefined } = {}, logs: string[] = []) {
  const fake = await startFakeGitHub();
  closers.push(() => fake.close());
  const notificationsToken = "notificationsToken" in github ? github.notificationsToken : NOTIFICATIONS;
  const config: GatewayConfig["github"] = { token: github.token ?? TOKEN, ...(notificationsToken !== undefined && { notificationsToken }), apiBase: fake.url };
  const running = await startGateway({ key: KEY, github: config }, { log: (line) => logs.push(line) });
  closers.push(() => running.close());
  return { fake: fake.github, port: running.port };
}

function send(port: number, options: { method?: string; path: string; body?: string }) {
  return new Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }>((resolve, reject) => {
    const headers = { authorization: `Bearer ${KEY}`, ...(options.body !== undefined && { "content-length": String(Buffer.byteLength(options.body)) }) };
    const outgoing = httpRequest({ host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path, headers }, (response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    outgoing.on("error", reject);
    outgoing.end(options.body);
  });
}

function expectRefused(answer: { status: number; headers: IncomingMessage["headers"]; body: string }, status: number, refusal: string) {
  expect(answer.status).toBe(status);
  expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe(refusal);
  for (const token of [TOKEN, NOTIFICATIONS, BROADER, REFUSED]) expect(answer.body).not.toContain(token);
}

describe("the Assistant gateway, for GitHub notifications", () => {
  it("forwards GET /notifications with the notifications token, and GitHub's answer comes back", async () => {
    const { fake, port } = await notificationsGateway();

    const answer = await send(port, { path: "/github/notifications?per_page=50" });

    expect(answer.status).toBe(200);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBeUndefined();
    expect(JSON.parse(answer.body).map((notification: { reason: string }) => notification.reason)).toEqual(["review_requested", "mention", "subscribed"]);
    expect(fake.requests()).toEqual([{ method: "GET", path: "/notifications" }]);
  });

  it("says it holds no notifications token when it was given none, sending the main token nowhere near /notifications", async () => {
    const { fake, port } = await notificationsGateway({ notificationsToken: undefined });

    const answer = await send(port, { path: "/github/notifications" });

    expectRefused(answer, 503, "not-held");
    expect(JSON.parse(answer.body).error.message).toBe("The Assistant gateway holds no GitHub notifications token for the Assistant.");
    expect(fake.requests()).toEqual([]);
    // Everything else still works with the main token.
    expect((await send(port, { path: "/github/search/issues?q=crash+is%3Aissue" })).status).toBe(200);
  });

  it("never uses the notifications token for anything else", async () => {
    const { port } = await notificationsGateway({ token: ["github_pat_", "PLANTEDrefusedMain0123"].join("") });

    expectRefused(await send(port, { path: "/github/search/issues?q=crash+is%3Aissue" }), 401, "github-refused");
  });

  it("says GitHub refused the notifications token when GitHub answers 401, apart from the main token", async () => {
    const { port } = await notificationsGateway({ notificationsToken: REFUSED });

    const answer = await send(port, { path: "/github/notifications" });

    expectRefused(answer, 401, "github-notifications-refused");
    expect(JSON.parse(answer.body).error.message).toBe("GitHub refused the Assistant's notifications token: it was revoked, has expired or was deleted.");
  });

  it.each([
    ["a classic token with more than the notifications scope", BROADER],
    ["a fine-grained token, which GitHub's notifications API refuses", ["github_pat_", "PLANTEDfineGrained0123"].join("")],
  ])("drops GitHub's answer for %s, so a token from the env file is held to what the card checks", async (_what, notificationsToken) => {
    const { port } = await notificationsGateway({ notificationsToken });

    const answer = await send(port, { path: "/github/notifications" });

    expectRefused(answer, 403, "github-scope");
    expect(answer.body).not.toContain("Fix the crash on empty input");
    expect(answer.body).not.toContain(notificationsToken);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("refuses every write to notifications (%s): marking them read is the owner's", async (method) => {
    const { fake, port } = await notificationsGateway();

    expectRefused(await send(port, { method, path: "/github/notifications", body: "{}" }), 405, "refused-write");
    expect(fake.requests()).toEqual([]);
  });

  it.each([
    ["one thread", "/github/notifications/threads/9001"],
    ["a thread's subscription", "/github/notifications/threads/9001/subscription"],
    ["a repo's notifications", "/github/repos/octo-org/widgets/notifications"],
  ])("forwards nothing else of the notifications family: %s", async (_what, path) => {
    const { fake, port } = await notificationsGateway();

    expectRefused(await send(port, { path }), 403, "refused-api");
    expect(fake.requests()).toEqual([]);
  });

  it("logs a notifications read by method and path only: never the query or a token", async () => {
    const logs: string[] = [];
    const { port } = await notificationsGateway({}, logs);

    await send(port, { path: "/github/notifications?per_page=50&secret=words" });

    expect(logs).toEqual(["The Assistant gateway forwarded GET /github/notifications"]);
  });
});
