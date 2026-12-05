import { assistantProcessEnv, gatewayConfigFromEnv } from "@software-factory/assistant";
import { FakeGitHub } from "@software-factory/assistant/fake-github";
import { createForeman, type ConnectionView, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { fakeGitHubApi } from "./fake-github";
import { assistantLaunchEnv } from "./assistant-launch-env";
import { createGitHubAssistantConnection, githubLaunchEnv } from "./github-assistant";
import { checkGitHubToken, type GitHubApi } from "./github-token-check";

// GitHub for the Assistant's server side (README "GitHub for the Assistant"):
// the card's check, connect and disconnect, against the fake GitHub, with
// secrets in memory and the Assistant's restarts recorded.

// Built at run time: no token-shaped text sits in the source.
const pat = (marker = "") => ["github_pat_", `11PLANTED${marker}x0123456789abcdef`].join("");
const classic = ["ghp_", "PLANTEDclassic0123456789abcdef"].join("");

async function setUp({ env = {}, stored = {}, api }: { env?: Record<string, string>; stored?: ConstructorParameters<typeof InMemoryConnectionSecrets>[0]; api?: GitHubApi } = {}) {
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
    api: api ?? fakeGitHubApi(github),
    now: () => new Date("2026-12-05T10:00:00Z"),
  });
  const card = () => foreman.connections().find((view) => view.name === "github-assistant") as Extract<ConnectionView, { name: "github-assistant" }>;
  return { foreman, events, github, secrets, connection, restarts, card, ports };
}

const GRANT = {
  login: "octo-owner",
  repos: ["octo-org/widgets", "octo-org/gadgets"],
  repoCount: 2,
  permissions: ["metadata", "issues", "pulls", "contents", "actions", "statuses"],
  checkedOn: "octo-org/widgets",
};

describe("checking a GitHub token", () => {
  it("says whose a fine-grained token is, which repos it reaches and what it can read, asking GitHub with reads alone", async () => {
    const github = new FakeGitHub();

    expect(await checkGitHubToken(fakeGitHubApi(github), pat())).toEqual({ ok: true, grant: GRANT });
    expect(github.requests()).toEqual([
      { method: "GET", path: "/user" },
      { method: "GET", path: "/user/repos" },
      { method: "GET", path: "/repos/octo-org/widgets" },
      { method: "GET", path: "/repos/octo-org/widgets/issues" },
      { method: "GET", path: "/repos/octo-org/widgets/pulls" },
      { method: "GET", path: "/repos/octo-org/widgets/contents/" },
      { method: "GET", path: "/repos/octo-org/widgets/actions/runs" },
      { method: "GET", path: "/repos/octo-org/widgets/commits/main/status" },
    ]);
  });

  it("checks what it can read on a private repo when the token reaches one: a public repo's issues and pull requests read without the permission", async () => {
    const github = new FakeGitHub();

    expect(await checkGitHubToken(fakeGitHubApi(github), pat("publicfirst"))).toEqual({ ok: true, grant: { ...GRANT, checkedOn: "octo-org/gadgets" } });
    expect(github.requests().filter((request) => request.path.startsWith("/repos/")).every((request) => request.path.startsWith("/repos/octo-org/gadgets"))).toBe(true);
  });

  it("says when it could only check on a public repo, so its reads of issues and pull requests aren't proof", async () => {
    expect(await checkGitHubToken(fakeGitHubApi(new FakeGitHub()), pat("allpublic"))).toEqual({ ok: true, grant: { ...GRANT, checkedOnPublic: true } });
  });

  it("counts Contents as readable on a repo with no commits yet, saying the repo is empty", async () => {
    expect(await checkGitHubToken(fakeGitHubApi(new FakeGitHub()), pat("emptyrepos"))).toEqual({ ok: true, grant: { ...GRANT, emptyRepo: true } });
    // Without Contents, the empty repo still shows in its commit status having no commit to be on.
    expect(await checkGitHubToken(fakeGitHubApi(new FakeGitHub()), pat("emptyreposnocontents"))).toEqual({
      ok: true,
      grant: { ...GRANT, permissions: ["metadata", "issues", "pulls", "actions", "statuses"], missing: ["contents"], emptyRepo: true },
    });
  });

  it("says what the card asks for that a token can't read, without refusing it", async () => {
    expect(await checkGitHubToken(fakeGitHubApi(new FakeGitHub()), pat("noactions"))).toEqual({
      ok: true,
      grant: { ...GRANT, permissions: ["metadata", "issues", "pulls", "contents", "statuses"], missing: ["actions"] },
    });
    expect(await checkGitHubToken(fakeGitHubApi(new FakeGitHub()), pat("nostatuses"))).toEqual({
      ok: true,
      grant: { ...GRANT, permissions: ["metadata", "issues", "pulls", "contents", "actions"], missing: ["statuses"] },
    });
  });

  it.each([
    ["a token GitHub refuses", pat("refused"), { problem: "refused" }],
    ["a classic token", classic, { problem: "classic" }],
    ["something that isn't a personal access token", "hunter2", { problem: "not-a-token" }],
    ["an OAuth app's token", ["gho_", "PLANTED0123456789"].join(""), { problem: "not-a-token" }],
  ])("refuses %s, saying why", async (_what, token, refusal) => {
    expect(await checkGitHubToken(fakeGitHubApi(new FakeGitHub()), token)).toEqual({ ok: false, refusal });
  });

  it("says GitHub didn't answer when it can't be reached", async () => {
    const down: GitHubApi = async () => {
      throw new Error("ECONNREFUSED");
    };

    expect(await checkGitHubToken(down, pat())).toEqual({ ok: false, refusal: { problem: "unreachable" } });
  });
});

describe("the GitHub card", () => {
  it("checks a pasted token and says what it found, saving nothing, and records the check", async () => {
    const { connection, secrets, card, events, restarts } = await setUp();

    const answer = await connection.check(pat());

    expect(answer).toEqual({ ok: true, ...GRANT });
    expect(await secrets.read("github-assistant-token")).toBeUndefined();
    expect(restarts).toEqual([]);
    expect(card().state).toBe("not-connected");
    expect(events.map((event) => event.type === "ConnectionChanged" && event.reason)).toEqual(["checked"]);
  });

  it("explains a refused token in plain words and keeps nothing", async () => {
    const { connection, secrets } = await setUp();

    for (const [token, message] of [
      [pat("refused"), "GitHub refused this token: it's wrong, expired or revoked. Make a new one and paste it."],
      [classic, "That's a classic token, which reaches every repo you can. Make a fine-grained token instead, for only the repos the Assistant should read."],
    ] as const) {
      expect(await connection.check(token)).toEqual({ ok: false, status: 422, tokenProblem: message });
      expect(await connection.connect(token)).toEqual({ ok: false, status: 422, tokenProblem: message });
    }
    expect(await secrets.read("github-assistant-token")).toBeUndefined();
    expect(await secrets.read("github-assistant-grant")).toBeUndefined();
  });

  it("connects: checks the token again, keeps it as a connection secret, hands it to the Assistant gateway alone and restarts the Assistant", async () => {
    const { connection, secrets, card, restarts } = await setUp();
    const token = pat();

    expect(await connection.connect(token)).toEqual({ ok: true, message: "Connected as @octo-owner. The Assistant restarted and searches your GitHub issues and pull requests." });

    expect(await secrets.read("github-assistant-token")).toBe(token);
    expect(JSON.parse((await secrets.read("github-assistant-grant"))!)).toEqual(GRANT);
    expect(card()).toMatchObject({ state: "connected", details: GRANT });
    expect(restarts).toHaveLength(1);
    expect(restarts[0]!.gateway).toMatchObject({ holds: { github: true }, config: { github: { token } } });
    expect(restarts[0]!.assistant).toMatchObject({ ASSISTANT_GATEWAY_GITHUB: "1" });
    expect(JSON.stringify(restarts[0]!.assistant)).not.toContain(token);
  });

  it("disconnects: deletes the token and its facts and restarts the Assistant without them", async () => {
    const { connection, secrets, card, restarts } = await setUp();
    await connection.connect(pat());

    expect(await connection.disconnect()).toEqual({ ok: true, message: "Disconnected. The Assistant's GitHub token is deleted; revoke it on GitHub too if you won't use it again." });

    expect(await secrets.read("github-assistant-token")).toBeUndefined();
    expect(await secrets.read("github-assistant-grant")).toBeUndefined();
    expect(card()).toMatchObject({ state: "not-connected", details: {} });
    expect(restarts.at(-1)!.gateway).toBeUndefined();
    expect(restarts.at(-1)!.assistant).not.toHaveProperty("ASSISTANT_GATEWAY_GITHUB");
  });

  it("records each connect, check and disconnect as a ConnectionChanged event, never with the token", async () => {
    const { connection, events, foreman, ports } = await setUp();
    const token = pat();

    await connection.check(token);
    await connection.connect(token);
    await connection.disconnect();
    await connection.report("start");

    expect(events.flatMap((event) => (event.type === "ConnectionChanged" ? [event.reason] : []))).toEqual(["checked", "connected", "disconnected", "start"]);
    expect(JSON.stringify(events)).not.toContain(token);
    expect(JSON.stringify(foreman.connections())).not.toContain(token);
    expect(JSON.stringify(ports)).not.toContain(token);
  });

  it("is read-only while the env file sets ASSISTANT_GITHUB_TOKEN, which wins over the Keychain", async () => {
    const stored = pat("stored");
    const { connection, card, secrets } = await setUp({ env: { ASSISTANT_GITHUB_TOKEN: pat("env") }, stored: { "github-assistant-token": stored } });
    await connection.report("start");

    expect(card()).toMatchObject({ state: "from-env", envVariables: ["ASSISTANT_GITHUB_TOKEN"] });
    const refusal = {
      ok: false,
      status: 409,
      error: "The env file sets GitHub for the Assistant (ASSISTANT_GITHUB_TOKEN). Change it there, or remove it to manage it here.",
    };
    expect(await connection.connect(pat())).toEqual(refusal);
    expect(await connection.disconnect()).toEqual(refusal);
    expect(await secrets.read("github-assistant-token")).toBe(stored);
  });

  it("shows the demo's made-up issues as set in the env file", async () => {
    const { connection, card } = await setUp({ env: { ASSISTANT_CONNECTORS: "demo" } });

    await connection.report("start");

    expect(card()).toMatchObject({ state: "from-env", details: { demo: true }, envVariables: ["ASSISTANT_CONNECTORS"] });
  });

  it("shows a token kept in the Keychain as connected at start, with what its check found", async () => {
    const { connection, card } = await setUp({ stored: { "github-assistant-token": pat(), "github-assistant-grant": JSON.stringify(GRANT) } });

    await connection.report("start");

    expect(card()).toMatchObject({ state: "connected", details: GRANT });
  });

  it("needs attention once GitHub refuses the Assistant's token while it runs, and says why", async () => {
    const { connection, card, ports, events } = await setUp({ stored: { "github-assistant-token": pat(), "github-assistant-grant": JSON.stringify(GRANT) } });
    await connection.report("start");
    ports.assistant.reportGitHub({ github: "connected", notifications: "not-connected" });

    ports.assistant.changeGitHub({ github: "refused", notifications: "not-connected" });

    await vi.waitFor(() => expect(card()).toMatchObject({ state: "needs-attention", details: GRANT, problem: "GitHub refused the token; check or replace it." }));
    expect(events.filter((event) => event.type === "ConnectionChanged").at(-1)).toMatchObject({ reason: "refused" });
  });

  it("needs attention once GitHub refuses the notifications token while it runs", async () => {
    const { connection, card, ports } = await setUp({
      stored: { "github-assistant-token": pat(), "github-assistant-grant": JSON.stringify(GRANT), "github-assistant-notifications-token": classic },
    });
    await connection.report("start");
    ports.assistant.reportGitHub({ github: "connected", notifications: "connected" });

    ports.assistant.changeGitHub({ github: "connected", notifications: "refused" });

    await vi.waitFor(() =>
      expect(card()).toMatchObject({ state: "needs-attention", details: { notifications: true }, problem: "GitHub refused the notifications token; check or replace it." }),
    );
  });

  it("says so on the card when GitHub refuses the env file's token, which stays read-only", async () => {
    const { connection, card, ports } = await setUp({ env: { ASSISTANT_GITHUB_TOKEN: pat() } });
    await connection.report("start");
    ports.assistant.reportGitHub({ github: "connected", notifications: "not-connected" });

    ports.assistant.changeGitHub({ github: "refused", notifications: "not-connected" });

    await vi.waitFor(() => expect(card()).toMatchObject({ state: "from-env", problem: "GitHub refused the token; check or replace it." }));
  });
});

describe("the Assistant's launch env", () => {
  it("passes on the fake GitHub's address only while the factory runs with the fake GitHub", () => {
    const env = { ASSISTANT_GITHUB_TOKEN: pat(), ASSISTANT_GITHUB_API_BASE: "http://127.0.0.1:9/api/fake-github/api" };

    expect(githubLaunchEnv(env)).toEqual({ ASSISTANT_GITHUB_TOKEN: pat() });
    expect(githubLaunchEnv({ ...env, FACTORY_FAKE_GITHUB_ASSISTANT: "1" })).toEqual({ ...env, FACTORY_FAKE_GITHUB_ASSISTANT: "1" });
    // The Assistant's whole launch env drops it the same way.
    expect(assistantLaunchEnv(env)).toEqual({ ASSISTANT_GITHUB_TOKEN: pat() });
  });
});
