import { afterEach, describe, expect, it } from "vitest";
import { startFakeGitHub } from "../fake-github.ts";
import { startGateway } from "../gateway/gateway.ts";
import { NotConnectedError } from "./not-connected.ts";
import { githubReadOnlyFetch, type GitHubFetchFn } from "./github-gateway-connector.ts";
import { GatewayGitHubNotifications, GitHubNotificationsRefusedError, NO_GITHUB_NOTIFICATIONS } from "./github-notifications.ts";

// The Assistant's GitHub notifications connector, reached only through its
// Assistant gateway (which holds the notifications token), against the fake
// GitHub on loopback.

const KEY = "gateway-key-k1-0123456789";
// Built at run time, so no token-shaped text sits in the source.
const MAIN = ["github_pat_", "PLANTEDzoneMain0123456789abcdef"].join("");
const NOTIFICATIONS = ["ghp_", "PLANTEDnotificationsZone01234"].join("");

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function connector(options: { notificationsToken?: string | undefined; events?: string[] } = {}) {
  const fake = await startFakeGitHub();
  closers.push(() => fake.close());
  const notificationsToken = "notificationsToken" in options ? options.notificationsToken : NOTIFICATIONS;
  const gateway = await startGateway({ key: KEY, github: { token: MAIN, ...(notificationsToken !== undefined && { notificationsToken }), apiBase: fake.url } });
  closers.push(() => gateway.close());
  const url = `http://127.0.0.1:${gateway.port}`;
  const notifications = new GatewayGitHubNotifications({
    key: KEY,
    gatewayUrl: url,
    fetch: githubReadOnlyFetch(globalThis.fetch as GitHubFetchFn, url),
    onRefused: () => options.events?.push("refused"),
    onGatewayDown: () => options.events?.push("down"),
  });
  return { notifications, fake: fake.github };
}

describe("the Assistant's GitHub notifications connector, through its gateway", () => {
  it("lists the owner's unread notifications: why, which repo, what, and a link a person can open", async () => {
    const { notifications, fake } = await connector();

    expect(await notifications.unread()).toEqual([
      {
        id: "9001",
        reason: "review_requested",
        repo: "octo-org/widgets",
        kind: "pr",
        title: "Fix the crash on empty input",
        link: "https://github.com/octo-org/widgets/pull/14",
        updatedAt: "2026-12-05T08:30:00Z",
      },
      {
        id: "9002",
        reason: "mention",
        repo: "octo-org/gadgets",
        kind: "issue",
        title: "Gadget docs are out of date",
        link: "https://github.com/octo-org/gadgets/issues/3",
        updatedAt: "2026-12-04T17:00:00Z",
      },
      {
        id: "9003",
        reason: "subscribed",
        repo: "octo-org/widgets",
        kind: "issue",
        title: "Widgets crash on empty input",
        link: "https://github.com/octo-org/widgets/issues/12",
        updatedAt: "2026-12-04T09:00:00Z",
      },
    ]);
    expect(fake.requests()).toEqual([{ method: "GET", path: "/notifications" }]);
  });

  it("lists at most as many as asked", async () => {
    const { notifications } = await connector();

    expect((await notifications.unread(1)).map((notification) => notification.id)).toEqual(["9001"]);
  });

  it("says notifications aren't connected when the gateway holds no notifications token", async () => {
    const { notifications } = await connector({ notificationsToken: undefined });

    const failure = notifications.unread();

    await expect(failure).rejects.toBeInstanceOf(NotConnectedError);
    await expect(failure).rejects.toThrow("GitHub notifications aren't connected, so I can't list your review requests and mentions.");
  });

  it("says GitHub refused the notifications token, and tells the zone so", async () => {
    const events: string[] = [];
    const { notifications } = await connector({ notificationsToken: ["ghp_", "PLANTEDnotificationsrefused0"].join(""), events });

    await expect(notifications.unread()).rejects.toBeInstanceOf(GitHubNotificationsRefusedError);
    expect(events).toEqual(["refused"]);
  });

  it("passes on why the gateway won't use a token broader than notifications", async () => {
    const { notifications } = await connector({ notificationsToken: ["ghp_", "PLANTEDrepoScope0123456789"].join("") });

    await expect(notifications.unread()).rejects.toThrow("isn't a classic token with only the notifications scope");
  });

  it("without a notifications token at all, every lookup says notifications aren't connected and how to connect them", async () => {
    const failure = NO_GITHUB_NOTIFICATIONS.unread();

    await expect(failure).rejects.toBeInstanceOf(NotConnectedError);
    await expect(failure).rejects.toThrow("GitHub notifications aren't connected");
  });
});
