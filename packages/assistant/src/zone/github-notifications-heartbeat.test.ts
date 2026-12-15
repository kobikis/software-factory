import { afterEach, describe, expect, it } from "vitest";
import { startFakeGitHub } from "../fake-github.ts";
import { startGateway } from "../gateway/gateway.ts";
import type { FromAssistant } from "../protocol.ts";
import { InMemoryAccessLog } from "./access-log.ts";
import { createAssistant } from "./assistant.ts";
import { NO_CONNECTORS } from "./connectors.ts";
import { githubReadOnlyFetch, type GitHubFetchFn } from "./github-gateway-connector.ts";
import {
  GatewayGitHubNotifications,
  InMemoryGitHubNotifications,
  NO_GITHUB_NOTIFICATIONS,
  type GitHubNotification,
  type GitHubNotificationsConnector,
} from "./github-notifications.ts";
import { InMemoryAssistantMemory } from "./memory.ts";

// The heartbeat reads the owner's GitHub notifications without the model:
// the morning digest lists review requests and mentions, and a review request
// waiting on the owner is urgent news once, remembered in heartbeat memory.

// Saturday 5 December 2026, 08:00 in Jerusalem (06:00 UTC).
const EIGHT_AM = "2026-12-05T06:00:00.000Z";
const TZ = "Asia/Jerusalem";
const KEY = "gateway-key-k1-0123456789";
// Built at run time, so no token-shaped text sits in the source.
const MAIN = ["github_pat_", "PLANTEDheartbeatMain0123456789"].join("");
const NOTIFICATIONS = ["ghp_", "PLANTEDnotificationsBeat01234"].join("");

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** The owner's notifications on the fake GitHub, through a real gateway holding the notifications token. */
async function fakeGitHubNotifications(): Promise<GitHubNotificationsConnector> {
  const fake = await startFakeGitHub();
  closers.push(() => fake.close());
  const gateway = await startGateway({ key: KEY, github: { token: MAIN, notificationsToken: NOTIFICATIONS, apiBase: fake.url } });
  closers.push(() => gateway.close());
  const url = `http://127.0.0.1:${gateway.port}`;
  return new GatewayGitHubNotifications({ key: KEY, gatewayUrl: url, fetch: githubReadOnlyFetch(globalThis.fetch as GitHubFetchFn, url) });
}

function setup(githubNotifications: GitHubNotificationsConnector | undefined) {
  const memory = new InMemoryAssistantMemory();
  const accessLog = new InMemoryAccessLog();
  const sent: FromAssistant[] = [];
  const zone = createAssistant({
    runtime: {
      async research() {
        throw new Error("A heartbeat never calls the model.");
      },
    },
    connectors: NO_CONNECTORS,
    ...(githubNotifications !== undefined && { githubNotifications }),
    memory,
    accessLog,
    now: () => new Date(EIGHT_AM),
    send: (message) => sent.push(message),
  });
  let next = 0;
  async function heartbeat(at: string, digest: boolean) {
    const heartbeatId = `h${++next}`;
    await zone.handle({ type: "Heartbeat", heartbeatId, at, digest, timeZone: TZ });
    const report = sent.find((message) => "heartbeatId" in message && message.heartbeatId === heartbeatId);
    if (!report) throw new Error("No heartbeat report");
    return report as Extract<FromAssistant, { type: "HeartbeatReported" | "HeartbeatFailed" }>;
  }
  return { heartbeat, memory, accessLog };
}

/** Without Gmail and Calendar MCP connections it may read through (spec #225). */
const GOOGLE_NOT_CONNECTED = [
  "• Calendar: not connected.",
  "• Mail: not connected.",
  "Set search_threads On on a Gmail MCP connection, and list_events On on a Google Calendar one, in Assistant settings to see them here.",
];

describe("the heartbeat, with GitHub notifications", () => {
  it("lists review requests and mentions in the morning digest, from the fake GitHub through the gateway, leaving out the rest", async () => {
    const { heartbeat } = setup(await fakeGitHubNotifications());

    const report = await heartbeat(EIGHT_AM, true);

    expect(report).toMatchObject({ type: "HeartbeatReported" });
    expect((report as { digest: string }).digest.split("\n")).toEqual([
      "Good morning. Your digest for Saturday 5 December:",
      ...GOOGLE_NOT_CONNECTED,
      "• GitHub review requests (1): octo-org/widgets: Fix the crash on empty input https://github.com/octo-org/widgets/pull/14",
      "• GitHub mentions (1): octo-org/gadgets: Gadget docs are out of date https://github.com/octo-org/gadgets/issues/3",
    ]);
  });

  it("makes a review request waiting on the owner urgent news once, not on every heartbeat", async () => {
    const { heartbeat, memory } = setup(await fakeGitHubNotifications());

    const first = await heartbeat("2026-12-05T06:00:00.000Z", false);
    const second = await heartbeat("2026-12-05T06:15:00.000Z", false);
    const third = await heartbeat("2026-12-05T06:30:00.000Z", true);

    expect(first).toEqual({
      type: "HeartbeatReported",
      heartbeatId: "h1",
      urgent: ["Review requested on GitHub: octo-org/widgets: Fix the crash on empty input https://github.com/octo-org/widgets/pull/14"],
    });
    expect(second).toEqual({ type: "HeartbeatReported", heartbeatId: "h2", urgent: [] });
    expect(third).toMatchObject({ urgent: [] });
    // Heartbeat memory is what remembers it was told.
    expect((await memory.heartbeats()).map((past) => past.alerted)).toEqual([["github-review:9001"], [], []]);
  });

  it("tells a new review request when one arrives, but a mention is never urgent", async () => {
    const review = (id: string, title: string): GitHubNotification => ({
      id,
      reason: "review_requested",
      repo: "octo-org/widgets",
      kind: "pr",
      title,
      link: `https://github.com/octo-org/widgets/pull/${id}`,
      updatedAt: "2026-12-05T05:00:00Z",
    });
    const mention: GitHubNotification = { ...review("30", "Docs"), reason: "mention", kind: "issue", link: "https://github.com/octo-org/widgets/issues/30" };
    let waiting: GitHubNotification[] = [review("21", "First"), mention];
    const notifications: GitHubNotificationsConnector = { unread: async (limit) => new InMemoryGitHubNotifications(waiting).unread(limit) };
    const { heartbeat } = setup(notifications);

    expect(await heartbeat(EIGHT_AM, false)).toMatchObject({ urgent: [expect.stringContaining("First")] });
    waiting = [review("22", "Second"), ...waiting];

    expect(await heartbeat("2026-12-05T06:15:00.000Z", false)).toMatchObject({
      urgent: ["Review requested on GitHub: octo-org/widgets: Second https://github.com/octo-org/widgets/pull/22"],
    });
  });

  it("says no review requests or mentions when none are waiting", async () => {
    const { heartbeat } = setup(new InMemoryGitHubNotifications([]));

    const report = (await heartbeat(EIGHT_AM, true)) as { digest: string };

    expect(report.digest.split("\n").at(-1)).toBe("• No GitHub review requests or mentions.");
  });

  it("without a notifications token, the digest says notifications aren't connected, and everything else still works", async () => {
    const { heartbeat } = setup(NO_GITHUB_NOTIFICATIONS);

    const report = await heartbeat(EIGHT_AM, true);

    expect(report).toMatchObject({ type: "HeartbeatReported", urgent: [] });
    expect((report as { digest: string }).digest.split("\n")).toEqual([
      "Good morning. Your digest for Saturday 5 December:",
      ...GOOGLE_NOT_CONNECTED,
      "• GitHub notifications: not connected. Add a notifications token on the GitHub card (Assistant settings) to see review requests and mentions here.",
    ]);
  });

  it("still beats when notifications can't be read, saying why in the digest rather than failing the heartbeat", async () => {
    const why = "The Assistant's notifications token isn't a classic token with only the notifications scope, so the Assistant gateway won't use it.";
    const { heartbeat } = setup({
      unread: async () => {
        throw new Error(why);
      },
    });

    const beat = await heartbeat(EIGHT_AM, false);
    const digest = await heartbeat("2026-12-05T06:15:00.000Z", true);

    expect(beat).toEqual({ type: "HeartbeatReported", heartbeatId: "h1", urgent: [] });
    expect(digest).toMatchObject({ type: "HeartbeatReported", urgent: [] });
    expect((digest as { digest: string }).digest.split("\n")).toEqual([
      "Good morning. Your digest for Saturday 5 December:",
      ...GOOGLE_NOT_CONNECTED,
      `• GitHub notifications couldn't be read: ${why}`,
    ]);
  });

  it("leaves GitHub out of the digest while GitHub for the Assistant isn't connected at all", async () => {
    const { heartbeat } = setup(undefined);

    const report = (await heartbeat(EIGHT_AM, true)) as { digest: string };

    expect(report.digest).not.toContain("GitHub");
  });

  it("records the heartbeat's and the digest's notification lookups in the access log, never what they found", async () => {
    const { heartbeat, accessLog } = setup(await fakeGitHubNotifications());

    await heartbeat(EIGHT_AM, true);

    const entries = (await accessLog.entries()).filter((entry) => entry.tool === "github_notifications");
    expect(entries.map(({ source, sourceId, query, results }) => ({ source, sourceId, query, results })).toSorted((a, b) => a.source.localeCompare(b.source))).toEqual([
      { source: "digest", sourceId: "h1", query: "unread", results: 3 },
      { source: "heartbeat", sourceId: "h1", query: "unread", results: 3 },
    ]);
    expect(JSON.stringify(entries)).not.toContain("Fix the crash");
  });
});
