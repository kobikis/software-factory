import { assistantProcessEnv, gatewayConfigFromEnv } from "@software-factory/assistant";
import { FakeGitHub } from "@software-factory/assistant/fake-github";
import { connectionDetailRows, createForeman, type ConnectionView, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import { describe, expect, it } from "vitest";
import { fakeGitHubApi } from "./fake-github";
import { createGitHubAssistantConnection } from "./github-assistant";
import { checkGitHubNotificationsToken, type GitHubApi } from "./github-token-check";

// The GitHub card's optional notifications token (README "GitHub for the
// Assistant"): GitHub's notifications API takes classic tokens only, so the
// card checks a classic token with nothing but the `notifications` scope
// before keeping it, against the fake GitHub, with secrets in memory and the
// Assistant's restarts recorded.

// Built at run time: no token-shaped text sits in the source.
const pat = (marker = "") => ["github_pat_", `11PLANTED${marker}x0123456789abcdef`].join("");
const notificationsToken = (marker = "") => ["ghp_", `PLANTEDnotifications${marker}0123456789`].join("");
const repoToken = ["ghp_", "PLANTEDrepoScope0123456789abcdef"].join("");

const GRANT = {
  login: "octo-owner",
  repos: ["octo-org/widgets", "octo-org/gadgets"],
  repoCount: 2,
  permissions: ["metadata", "issues", "pulls", "contents", "actions"],
};

describe("checking a notifications token", () => {
  it("takes a classic token with only the notifications scope, asking GitHub whose it is and reading one notification", async () => {
    const github = new FakeGitHub();

    expect(await checkGitHubNotificationsToken(fakeGitHubApi(github), notificationsToken())).toEqual({ ok: true, login: "octo-owner" });
    expect(github.requests()).toEqual([
      { method: "GET", path: "/user" },
      { method: "GET", path: "/notifications" },
    ]);
  });

  it("refuses a fine-grained token unsent: GitHub's notifications API takes classic tokens only", async () => {
    const github = new FakeGitHub();

    expect(await checkGitHubNotificationsToken(fakeGitHubApi(github), pat())).toEqual({ ok: false, refusal: { problem: "fine-grained" } });
    expect(github.requests()).toEqual([]);
  });

  it.each([
    ["a classic token that can do more than notifications", repoToken, { problem: "beyond", scopes: ["repo"] }],
    ["a token GitHub refuses", notificationsToken("refused"), { problem: "refused" }],
    ["something that isn't a personal access token", "hunter2", { problem: "not-a-token" }],
    ["an OAuth app's token", ["gho_", "PLANTED0123456789"].join(""), { problem: "not-a-token" }],
  ])("refuses %s, saying why", async (_what, token, refusal) => {
    expect(await checkGitHubNotificationsToken(fakeGitHubApi(new FakeGitHub()), token)).toEqual({ ok: false, refusal });
  });

  it("refuses a classic token without the notifications scope", async () => {
    const noScopes: GitHubApi = async () => ({ status: 200, oauthScopes: "", body: { login: "octo-owner" } });

    expect(await checkGitHubNotificationsToken(noScopes, notificationsToken())).toEqual({ ok: false, refusal: { problem: "no-notifications" } });
  });

  it("says GitHub didn't answer when it can't be reached", async () => {
    const down: GitHubApi = async () => {
      throw new Error("ECONNREFUSED");
    };

    expect(await checkGitHubNotificationsToken(down, notificationsToken())).toEqual({ ok: false, refusal: { problem: "unreachable" } });
  });
});

async function setUp({ env = {}, stored = {} }: { env?: Record<string, string>; stored?: ConstructorParameters<typeof InMemoryConnectionSecrets>[0] } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-05T10:00:00Z") });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const github = new FakeGitHub();
  const secrets = new InMemoryConnectionSecrets(stored);
  let connectionEnv: Readonly<Record<string, string | undefined>> = env;
  const restarts: { gateway?: ReturnType<typeof gatewayConfigFromEnv>; assistant: Record<string, string> }[] = [];
  const connection = createGitHubAssistantConnection({
    foreman,
    secrets,
    env: () => env,
    setConnectionEnv: (next) => void (connectionEnv = next),
    restartAssistant: async () => {
      const gateway = gatewayConfigFromEnv(connectionEnv, "sf-gateway-test-key");
      restarts.push({ ...(gateway !== undefined && { gateway }), assistant: assistantProcessEnv(connectionEnv, "/data", gateway && { holds: gateway.holds, url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" }) });
    },
    api: fakeGitHubApi(github),
    now: () => new Date("2026-12-05T10:00:00Z"),
  });
  const card = () => foreman.connections().find((view) => view.name === "github-assistant") as Extract<ConnectionView, { name: "github-assistant" }>;
  return { foreman, events, github, secrets, connection, restarts, card, ports };
}

const CONNECTED = { "github-assistant-token": pat(), "github-assistant-grant": JSON.stringify(GRANT) };

describe("the GitHub card's notifications token", () => {
  it("says notifications aren't connected while GitHub is connected without one", async () => {
    const { connection, card } = await setUp({ stored: CONNECTED });

    await connection.report("start");

    expect(card()).toMatchObject({ state: "connected", details: { ...GRANT, notifications: false } });
    expect(connectionDetailRows(card(), { timeZone: "UTC" })).toContainEqual({ label: "Notifications", value: "Not connected" });
  });

  it("checks the token before saving, keeps it as a connection secret, hands it to the Assistant gateway alone and restarts the Assistant", async () => {
    const { connection, secrets, card, restarts, github } = await setUp({ stored: CONNECTED });
    const token = notificationsToken();

    expect(await connection.connectNotifications(token)).toEqual({
      ok: true,
      message: "Notifications connected. The Assistant restarted: your digest lists review requests and mentions, and a review request waiting on you is urgent news.",
    });

    expect(github.requests()).toEqual([
      { method: "GET", path: "/user" },
      { method: "GET", path: "/notifications" },
    ]);
    expect(await secrets.read("github-assistant-notifications-token")).toBe(token);
    expect(await secrets.read("github-assistant-token")).toBe(pat());
    expect(card()).toMatchObject({ state: "connected", details: { ...GRANT, notifications: true } });
    expect(connectionDetailRows(card(), { timeZone: "UTC" })).toContainEqual({ label: "Notifications", value: "Review requests and mentions" });
    expect(restarts).toHaveLength(1);
    expect(restarts[0]!.gateway).toMatchObject({ holds: { github: true, githubNotifications: true }, config: { github: { token: pat(), notificationsToken: token } } });
    expect(restarts[0]!.assistant).toMatchObject({ ASSISTANT_GATEWAY_GITHUB: "1", ASSISTANT_GATEWAY_GITHUB_NOTIFICATIONS: "1" });
    expect(JSON.stringify(restarts[0]!.assistant)).not.toContain(token);
  });

  it("refuses a fine-grained token, a broader one and a refused one with a reason, keeping nothing and restarting nothing", async () => {
    const { connection, secrets, restarts } = await setUp({ stored: CONNECTED });

    for (const [token, message] of [
      [pat("second"), "That's a fine-grained token, and GitHub's notifications API takes classic tokens only. Make a classic token with only the notifications scope."],
      [repoToken, "This token can do more than read notifications (repo). Make a new classic token with only the notifications scope."],
      [notificationsToken("refused"), "GitHub refused this token: it's wrong, expired or revoked. Make a new one and paste it."],
      ["hunter2", "That isn't a GitHub classic personal access token: one starts with ghp_."],
    ] as const) {
      expect(await connection.connectNotifications(token)).toEqual({ ok: false, status: 422, tokenProblem: message });
    }
    expect(await connection.connectNotifications("  ")).toEqual({ ok: false, status: 400, error: "Paste the notifications token first." });
    expect(await secrets.read("github-assistant-notifications-token")).toBeUndefined();
    expect(restarts).toEqual([]);
  });

  it("refuses a notifications token of another GitHub account than the Assistant's", async () => {
    const { connection, secrets } = await setUp({ stored: { ...CONNECTED, "github-assistant-grant": JSON.stringify({ ...GRANT, login: "someone-else" }) } });

    expect(await connection.connectNotifications(notificationsToken())).toEqual({
      ok: false,
      status: 422,
      tokenProblem: "This token is @octo-owner's, but the Assistant's GitHub token is @someone-else's. Make the notifications token on the same account.",
    });
    expect(await secrets.read("github-assistant-notifications-token")).toBeUndefined();
  });

  it("asks for GitHub to be connected first", async () => {
    const { connection, secrets } = await setUp();

    expect(await connection.connectNotifications(notificationsToken())).toEqual({ ok: false, status: 409, error: "Connect GitHub for the Assistant first, then add its notifications token." });
    expect(await secrets.read("github-assistant-notifications-token")).toBeUndefined();
  });

  it("removes the notifications token alone and restarts the Assistant without it", async () => {
    const { connection, secrets, card, restarts } = await setUp({ stored: CONNECTED });
    await connection.connectNotifications(notificationsToken());

    expect(await connection.disconnectNotifications()).toEqual({
      ok: true,
      message: "Notifications disconnected. The notifications token is deleted; revoke it on GitHub too if you won't use it again.",
    });

    expect(await secrets.read("github-assistant-notifications-token")).toBeUndefined();
    expect(await secrets.read("github-assistant-token")).toBe(pat());
    expect(card()).toMatchObject({ state: "connected", details: { notifications: false } });
    expect(restarts.at(-1)!.gateway).toMatchObject({ holds: { github: true } });
    expect(restarts.at(-1)!.gateway!.holds).not.toHaveProperty("githubNotifications");
  });

  it("Disconnect deletes the notifications token with the GitHub token", async () => {
    const { connection, secrets, restarts } = await setUp({ stored: CONNECTED });
    await connection.connectNotifications(notificationsToken());

    await connection.disconnect();

    expect(await secrets.read("github-assistant-notifications-token")).toBeUndefined();
    expect(restarts.at(-1)!.gateway).toBeUndefined();
    expect(restarts.at(-1)!.assistant).not.toHaveProperty("ASSISTANT_GATEWAY_GITHUB_NOTIFICATIONS");
  });

  it("takes ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN from the env file over the Keychain's, and leaves it to the env file", async () => {
    const fromEnv = notificationsToken("env");
    const { connection, card, secrets, restarts } = await setUp({
      env: { ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN: fromEnv },
      stored: { ...CONNECTED, "github-assistant-notifications-token": notificationsToken("stored") },
    });
    await connection.report("start");

    expect(card()).toMatchObject({ state: "connected", details: { notifications: true, notificationsFromEnv: true } });
    expect(connectionDetailRows(card(), { timeZone: "UTC" })).toContainEqual({ label: "Notifications", value: "Review requests and mentions (set in the env file)" });
    const refusal = {
      ok: false,
      status: 409,
      error: "The env file sets the notifications token (ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN). Change it there, or remove it to manage it here.",
    };
    expect(await connection.connectNotifications(notificationsToken())).toEqual(refusal);
    expect(await connection.disconnectNotifications()).toEqual(refusal);
    expect(await secrets.read("github-assistant-notifications-token")).toBe(notificationsToken("stored"));

    // The Assistant gets the env file's.
    await connection.connect(pat());
    expect(restarts.at(-1)!.gateway).toMatchObject({ config: { github: { notificationsToken: fromEnv } } });
  });

  it("records each change as a ConnectionChanged event, never with either token", async () => {
    const { connection, events, foreman, ports } = await setUp({ stored: CONNECTED });
    const token = notificationsToken();

    await connection.connectNotifications(repoToken);
    await connection.connectNotifications(token);
    await connection.disconnectNotifications();

    expect(events.flatMap((event) => (event.type === "ConnectionChanged" ? [event.reason] : []))).toEqual(["checked", "changed", "changed"]);
    for (const planted of [token, repoToken, pat()]) {
      expect(JSON.stringify(events)).not.toContain(planted);
      expect(JSON.stringify(foreman.connections())).not.toContain(planted);
      expect(JSON.stringify(ports)).not.toContain(planted);
    }
  });
});
