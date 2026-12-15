import type { AssistantHeartbeatReport, AssistantReport } from "@software-factory/foreman";
import type { ChildProcess, ForkOptions } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// Everything the factory's child processes are started with, say and print: the test's window onto
// the Assistant's process and its Assistant gateway. Each child's output is piped here (and nowhere else).
const launched = vi.hoisted(() => [] as { module: string; args: readonly string[]; env: Record<string, string>; output: string[]; heard: unknown[]; told: unknown[] }[]);
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    fork: (module: string, args: readonly string[], options: ForkOptions) => {
      const stdio = options.stdio as ("pipe" | "ignore" | "inherit")[];
      const child: ChildProcess = real.fork(module, args, { ...options, stdio: [stdio[0], "pipe", "pipe", "ipc"] });
      const record = { module, args, env: { ...(options.env as Record<string, string>) }, output: [] as string[], heard: [] as unknown[], told: [] as unknown[] };
      launched.push(record);
      child.stdout!.on("data", (chunk: Buffer) => record.output.push(chunk.toString("utf8")));
      child.stderr!.on("data", (chunk: Buffer) => record.output.push(chunk.toString("utf8")));
      child.on("message", (message) => record.heard.push(message));
      const send = child.send.bind(child) as (message: unknown) => boolean;
      child.send = ((message: unknown) => {
        record.told.push(message);
        return send(message);
      }) as ChildProcess["send"];
      return child;
    },
  };
});

const { ProcessAssistant } = await import("./process-assistant.ts");

// The planted tokens: the Assistant's Google client and refresh token, and its Claude token.
const PLANTED = {
  ASSISTANT_GOOGLE_CLIENT_ID: "planted-client-id.apps.googleusercontent.com",
  ASSISTANT_GOOGLE_CLIENT_SECRET: "planted-client-secret-GOCSPX",
  ASSISTANT_GOOGLE_REFRESH_TOKEN: "1//planted-refresh-token-q8Zr",
  ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-planted-claude-token-x7Yw",
};
const ACCESS_TOKEN = "ya29.planted-access-token-from-google";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  launched.splice(0);
});

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

async function serve(answer: (seen: Seen) => { status?: number; body: string; type?: string }) {
  const seen: Seen[] = [];
  const server: Server = createServer((incoming, outgoing) => {
    let body = "";
    incoming.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    incoming.on("end", () => {
      const request = { method: incoming.method ?? "", url: incoming.url ?? "", headers: incoming.headers, body };
      seen.push(request);
      const { status = 200, body: text, type = "application/json" } = answer(request);
      outgoing.writeHead(status, { "content-type": type }).end(text);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => new Promise<void>((done) => server.close(() => done())));
  return { seen, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** A fake Google that takes only the planted client and refresh token, and answers reads only with the access token it gave. */
function fakeGoogle() {
  const born = Date.now();
  return serve(({ method, url, headers, body }) => {
    if (method === "POST" && url === "/google/token") {
      const form = new URLSearchParams(body);
      const ok =
        form.get("client_id") === PLANTED.ASSISTANT_GOOGLE_CLIENT_ID &&
        form.get("client_secret") === PLANTED.ASSISTANT_GOOGLE_CLIENT_SECRET &&
        form.get("refresh_token") === PLANTED.ASSISTANT_GOOGLE_REFRESH_TOKEN;
      return ok
        ? { body: JSON.stringify({ access_token: ACCESS_TOKEN, expires_in: 3599, scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/drive.readonly" }) }
        : { status: 400, body: JSON.stringify({ error: "invalid_grant" }) };
    }
    if (headers.authorization !== `Bearer ${ACCESS_TOKEN}`) return { status: 401, body: "{}" };
    const path = url.split("?")[0];
    if (path === "/google/gmail/v1/users/me/messages") return { body: JSON.stringify({ messages: [{ id: "m1" }] }) };
    if (path === "/google/gmail/v1/users/me/messages/m1") {
      return {
        body: JSON.stringify({
          id: "m1",
          snippet: "Pay today",
          internalDate: String(born - 60_000),
          labelIds: ["UNREAD"],
          payload: { headers: [{ name: "From", value: "Dana <dana@example.com>" }, { name: "Subject", value: "URGENT: invoice overdue" }] },
        }),
      };
    }
    if (path === "/google/calendar/v3/calendars/primary/events") {
      const start = new Date(born + 20 * 60_000).toISOString();
      return { body: JSON.stringify({ items: [{ id: "e1", summary: "Gateway standup", start: { dateTime: start }, end: { dateTime: new Date(born + 35 * 60_000).toISOString() } }] }) };
    }
    if (path === "/google/drive/v3/files") return { body: JSON.stringify({ files: [{ id: "f1", name: "Gateway plan", mimeType: "text/plain", modifiedTime: new Date(born).toISOString() }] }) };
    if (path === "/google/drive/v3/files/f1") return url.includes("alt=media") ? { body: "Hold the tokens.", type: "text/plain" } : { body: JSON.stringify({ mimeType: "text/plain" }) };
    return { status: 404, body: "{}" };
  });
}

function tempDir(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-planted-")));
}

/** Every file under `dir`, with its text. */
function filesUnder(dir: string): { path: string; text: string }[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => ({ path, text: readFileSync(path, "utf8") }));
}

function expectNoPlanted(where: string, text: string, tokens: readonly string[] = Object.values(PLANTED)) {
  for (const token of tokens) expect(text.includes(token), `${where} holds a planted token`).toBe(false);
}

function assistantLaunch() {
  return launched.filter(({ module }) => module.endsWith("/zone/main.ts"));
}
function gatewayLaunch() {
  return launched.filter(({ module }) => module.endsWith("/gateway/main.ts"));
}

describe("the Assistant never holds its tokens (planted-token scan)", () => {
  it("reads mail, calendar and Drive through its gateway, and no token reaches its env, argv, memory folder, logs or protocol messages", async () => {
    const google = await fakeGoogle();
    const anthropic = await serve(() => ({ body: JSON.stringify({ id: "msg_1" }) }));
    const dataDir = join(tempDir(), "assistant");
    const instance = new ProcessAssistant({
      dataDir,
      forbiddenDirs: [],
      env: {
        PATH: process.env.PATH ?? "",
        ...PLANTED,
        ASSISTANT_GOOGLE_API_BASE: `${google.base}/google`,
        ASSISTANT_ANTHROPIC_API_BASE: anthropic.base,
        // A factory secret, which goes nowhere near either child.
        SLACK_BOT_TOKEN: "xoxb-factory-planted",
      },
    });
    closers.push(() => instance.stop());
    const reports: AssistantReport[] = [];
    const heartbeats: AssistantHeartbeatReport[] = [];

    expect(await instance.connectors()).toBe("connected");
    await instance.heartbeat({ heartbeatId: "h1", at: new Date().toISOString(), digest: true, timeZone: "UTC" }, async (report) => void heartbeats.push(report));
    for (const [taskId, text] of [
      ["t-mail", "look up mail: invoice"],
      ["t-calendar", "look up calendar"],
      ["t-drive", "look up drive: plan"],
    ] as const) {
      await instance.startTask({ taskId, text }, async (report) => void reports.push(report));
    }
    await vi.waitFor(() => expect(reports.filter((report) => report.type === "Answered")).toHaveLength(3), { timeout: 15_000 });
    await vi.waitFor(() => expect(heartbeats).toHaveLength(1), { timeout: 15_000 });

    // It answered from the owner's mail, calendar and Drive, which it reached only through the gateway.
    const answers = Object.fromEntries(reports.flatMap((report) => (report.type === "Answered" ? [[report.taskId, report.result]] : [])));
    expect(answers["t-mail"]).toBe('Mail matching "invoice":\n• Dana <dana@example.com>: URGENT: invoice overdue');
    expect(answers["t-calendar"]).toMatch(/^Calendar, the next 24 hours:\n• \S+ Gateway standup$/);
    expect(answers["t-drive"]).toBe('Drive files matching "plan":\n• Gateway plan\n\nGateway plan says: Hold the tokens.');
    // The heartbeat reads mail and the calendar through MCP connections only (spec #225): with none, it beats with nothing urgent.
    expect(heartbeats[0]).toMatchObject({ type: "HeartbeatReported", urgent: [] });

    // The Assistant's process: started once, with the gateway's address and key and none of the tokens.
    const [assistant] = assistantLaunch();
    expect(assistantLaunch()).toHaveLength(1);
    expect(assistant!.env).toMatchObject({ ASSISTANT_GATEWAY_GOOGLE: "1", ASSISTANT_GATEWAY_CLAUDE: "oauth-token" });
    expect(assistant!.env.ASSISTANT_GATEWAY_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expectNoPlanted("The Assistant's env", JSON.stringify(assistant!.env), [...Object.values(PLANTED), ACCESS_TOKEN, "xoxb-factory-planted"]);
    expectNoPlanted("The Assistant's argv", JSON.stringify(assistant!.args));
    expect(Object.keys(assistant!.env).filter((name) => !name.startsWith("ASSISTANT_") && name !== "PATH")).toEqual([]);

    // Its memory folder, its log lines and every protocol message, both ways.
    const files = filesUnder(dataDir);
    expect(files.map(({ path }) => path)).toEqual(expect.arrayContaining([join(dataDir, "memory", "tasks.jsonl"), join(dataDir, "memory", "heartbeats.jsonl")]));
    for (const { path, text } of files) expectNoPlanted(path, text, [...Object.values(PLANTED), ACCESS_TOKEN]);
    expectNoPlanted("The Assistant's log", assistant!.output.join(""), [...Object.values(PLANTED), ACCESS_TOKEN]);
    expectNoPlanted("What the Assistant said", JSON.stringify(assistant!.heard), [...Object.values(PLANTED), ACCESS_TOKEN]);
    expectNoPlanted("What the Assistant was told", JSON.stringify(assistant!.told), [...Object.values(PLANTED), ACCESS_TOKEN]);
    expectNoPlanted("What the factory heard", JSON.stringify({ reports, heartbeats, info: instance.processInfo() }));

    // The gateway: its env holds none of them either; they reached it on stdin, as Google's refresh shows.
    const [gateway] = gatewayLaunch();
    expectNoPlanted("The gateway's env", JSON.stringify(gateway!.env));
    expectNoPlanted("The gateway's argv", JSON.stringify(gateway!.args));
    expectNoPlanted("The gateway's log", gateway!.output.join(""), [...Object.values(PLANTED), ACCESS_TOKEN]);
    expectNoPlanted("What the gateway said", JSON.stringify(gateway!.heard));
    expect(Object.keys(gateway!.env)).toEqual(["PATH"]);
    expect(new URLSearchParams(google.seen[0]!.body).get("refresh_token")).toBe(PLANTED.ASSISTANT_GOOGLE_REFRESH_TOKEN);

    // Claude: the Assistant's placeholder (the gateway's key) reaches Anthropic as the planted token, and only through the gateway.
    const response = await fetch(`${assistant!.env.ASSISTANT_GATEWAY_URL}/anthropic/v1/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${assistant!.env.ASSISTANT_GATEWAY_KEY}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(anthropic.seen[0]!.headers.authorization).toBe(`Bearer ${PLANTED.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN}`);
    expectNoPlanted("What Anthropic saw", JSON.stringify(anthropic.seen), [assistant!.env.ASSISTANT_GATEWAY_KEY!]);
  }, 30_000);

  it("reports not-connected with a reason when the gateway can't start, and never falls back to handing the Assistant the tokens", async () => {
    const dataDir = join(tempDir(), "assistant");
    const instance = new ProcessAssistant({
      dataDir,
      forbiddenDirs: [],
      // A fake Google that isn't on loopback: the gateway refuses to start with it.
      env: { PATH: process.env.PATH ?? "", ...PLANTED, ASSISTANT_GOOGLE_API_BASE: "https://evil.example/google" },
    });
    closers.push(() => instance.stop());
    const heartbeats: AssistantHeartbeatReport[] = [];

    expect(await instance.connectors()).toBe("not-connected");
    expect(instance.connectorsReason()).toBe("gateway-down");
    expect(instance.gatewayInfo()).toBeUndefined();
    await instance.heartbeat({ heartbeatId: "h1", at: new Date().toISOString(), digest: true, timeZone: "UTC" }, async (report) => void heartbeats.push(report));
    await vi.waitFor(() => expect(heartbeats).toHaveLength(1));
    expect((heartbeats[0] as { digest?: string }).digest).toContain("Mail: not connected.");
    const reports: AssistantReport[] = [];
    await instance.startTask({ taskId: "t1", text: "look up mail: invoice" }, async (report) => void reports.push(report));
    await vi.waitFor(() => expect(reports.at(-1)?.type).toBe("Answered"));
    expect((reports.at(-1) as { result: string }).result).toBe(
      "The Assistant gateway isn't answering, so it can't reach Gmail, Calendar or Drive right now. The factory starts the gateway again with the Assistant's next Task; if this keeps happening, the owner can check the factory's log.",
    );

    const [assistant] = assistantLaunch();
    expect(assistant!.env).toMatchObject({ ASSISTANT_GATEWAY_GOOGLE: "1", ASSISTANT_GATEWAY_CLAUDE: "oauth-token" });
    expect(assistant!.env).not.toHaveProperty("ASSISTANT_GATEWAY_URL");
    expect(assistant!.env).not.toHaveProperty("ASSISTANT_GATEWAY_KEY");
    expectNoPlanted("The Assistant's env", JSON.stringify(assistant!.env));
    expectNoPlanted("The Assistant's log", assistant!.output.join(""));
    expectNoPlanted("What the Assistant said", JSON.stringify(assistant!.heard));
    for (const { path, text } of filesUnder(dataDir)) expectNoPlanted(path, text);
    expect(assistant!.heard[0]).toMatchObject({ type: "Ready", connectors: "not-connected", connectorsReason: "gateway-down" });
    // The gateway's refusal says why, never with a token.
    expectNoPlanted("The gateway's log", gatewayLaunch()[0]!.output.join(""));
  }, 30_000);

  it("starts a new gateway, and the Assistant with it, at the next Task when its gateway stops", async () => {
    const google = await fakeGoogle();
    const instance = new ProcessAssistant({
      dataDir: join(tempDir(), "assistant"),
      forbiddenDirs: [],
      env: { PATH: process.env.PATH ?? "", ...PLANTED, ASSISTANT_GOOGLE_API_BASE: `${google.base}/google` },
    });
    closers.push(() => instance.stop());
    expect(await instance.connectors()).toBe("connected");
    const before = { assistant: instance.processInfo()!.pid, gateway: instance.gatewayInfo()!.pid };

    process.kill(before.gateway, "SIGKILL");
    await vi.waitFor(() => expect(instance.gatewayInfo()).toBeUndefined());
    const reports: AssistantReport[] = [];
    await instance.startTask({ taskId: "t1", text: "look up mail: invoice" }, async (report) => void reports.push(report));

    await vi.waitFor(() => expect(reports.at(-1)?.type).toBe("Answered"), { timeout: 15_000 });
    expect((reports.at(-1) as { result: string }).result).toContain("URGENT: invoice overdue");
    expect(instance.processInfo()!.pid).not.toBe(before.assistant);
    expect(instance.gatewayInfo()!.pid).not.toBe(before.gateway);
    // Each gateway has a key of its own.
    const [first, second] = assistantLaunch();
    expect(first!.env.ASSISTANT_GATEWAY_KEY).not.toBe(second!.env.ASSISTANT_GATEWAY_KEY);
  }, 30_000);

  it("searches GitHub through its gateway, and the GitHub token reaches none of its env, argv, memory folder, logs or protocol messages", async () => {
    const { startFakeGitHub } = await import("../fake-github.ts");
    const github = await startFakeGitHub();
    closers.push(() => github.close());
    // Built at run time: no token-shaped text sits in the source.
    const token = ["github_pat_", "PLANTEDassistantToken", "x9Kq2"].join("");
    const dataDir = join(tempDir(), "assistant");
    const instance = new ProcessAssistant({
      dataDir,
      forbiddenDirs: [],
      env: { PATH: process.env.PATH ?? "", ASSISTANT_GITHUB_TOKEN: token, ASSISTANT_GITHUB_API_BASE: github.url },
    });
    closers.push(() => instance.stop());
    const reports: AssistantReport[] = [];

    await instance.startTask({ taskId: "t-github", text: "look up github: repo:octo-org/widgets is:pr is:open" }, async (report) => void reports.push(report));
    await vi.waitFor(() => expect(reports.at(-1)?.type).toBe("Answered"), { timeout: 15_000 });

    expect((reports.at(-1) as { result: string }).result).toBe(
      [
        'GitHub issues and PRs matching "repo:octo-org/widgets is:pr is:open":',
        "• PR octo-org/widgets#14 Fix the crash on empty input (open, by sam) https://github.com/octo-org/widgets/pull/14",
        "• PR octo-org/widgets#15 Add a dark theme (open, by lee) https://github.com/octo-org/widgets/pull/15",
      ].join("\n"),
    );
    expect(github.github.requests()).toEqual([{ method: "GET", path: "/search/issues" }]);
    const [assistant] = assistantLaunch();
    expect(assistant!.env).toMatchObject({ ASSISTANT_GATEWAY_GITHUB: "1" });
    expect(assistant!.env).not.toHaveProperty("ASSISTANT_GITHUB_TOKEN");
    expect(assistant!.env).not.toHaveProperty("ASSISTANT_GITHUB_API_BASE");
    expectNoPlanted("The Assistant's env", JSON.stringify(assistant!.env), [token]);
    expectNoPlanted("The Assistant's argv", JSON.stringify(assistant!.args), [token]);
    expectNoPlanted("The Assistant's log", assistant!.output.join(""), [token]);
    expectNoPlanted("What the Assistant said", JSON.stringify(assistant!.heard), [token]);
    expectNoPlanted("What the factory heard", JSON.stringify(reports), [token]);
    for (const { path, text } of filesUnder(dataDir)) expectNoPlanted(path, text, [token]);
    const [gateway] = gatewayLaunch();
    expectNoPlanted("The gateway's env", JSON.stringify(gateway!.env), [token]);
    expectNoPlanted("The gateway's argv", JSON.stringify(gateway!.args), [token]);
    // The gateway logs the read by method and path only.
    expect(gateway!.output.join("")).toContain("The Assistant gateway forwarded GET /github/search/issues");
    expectNoPlanted("The gateway's log", gateway!.output.join(""), [token]);
  }, 30_000);

  it("lists GitHub notifications and puts review requests in the digest through its gateway, and the notifications token reaches none of its env, argv, memory folder, logs or protocol messages", async () => {
    const { startFakeGitHub } = await import("../fake-github.ts");
    const github = await startFakeGitHub();
    closers.push(() => github.close());
    // Built at run time: no token-shaped text sits in the source.
    const token = ["github_pat_", "PLANTEDassistantMain", "x9Kq2"].join("");
    const notificationsToken = ["ghp_", "PLANTEDnotifications", "Zt7Lm0Qw"].join("");
    const planted = [token, notificationsToken];
    const dataDir = join(tempDir(), "assistant");
    const instance = new ProcessAssistant({
      dataDir,
      forbiddenDirs: [],
      env: { PATH: process.env.PATH ?? "", ASSISTANT_GITHUB_TOKEN: token, ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN: notificationsToken, ASSISTANT_GITHUB_API_BASE: github.url },
    });
    closers.push(() => instance.stop());
    const reports: AssistantReport[] = [];
    const heartbeats: AssistantHeartbeatReport[] = [];

    await instance.startTask({ taskId: "t-notifications", text: "look up github notifications" }, async (report) => void reports.push(report));
    await vi.waitFor(() => expect(reports.at(-1)?.type).toBe("Answered"), { timeout: 15_000 });
    await instance.heartbeat({ heartbeatId: "h1", at: new Date().toISOString(), digest: true, timeZone: "UTC" }, async (report) => void heartbeats.push(report));
    await vi.waitFor(() => expect(heartbeats).toHaveLength(1), { timeout: 15_000 });

    expect((reports.at(-1) as { result: string }).result).toBe(
      [
        "Unread GitHub notifications (3):",
        "• Review requested: octo-org/widgets: Fix the crash on empty input https://github.com/octo-org/widgets/pull/14",
        "• Mentioned: octo-org/gadgets: Gadget docs are out of date https://github.com/octo-org/gadgets/issues/3",
        "• Watching: octo-org/widgets: Widgets crash on empty input https://github.com/octo-org/widgets/issues/12",
      ].join("\n"),
    );
    expect(heartbeats[0]).toMatchObject({ urgent: ["Review requested on GitHub: octo-org/widgets: Fix the crash on empty input https://github.com/octo-org/widgets/pull/14"] });
    expect((heartbeats[0] as { digest: string }).digest).toContain("• GitHub review requests (1): octo-org/widgets: Fix the crash on empty input");
    expect(github.github.requests().every((request) => request.method === "GET" && request.path === "/notifications")).toBe(true);
    const [assistant] = assistantLaunch();
    expect(assistant!.env).toMatchObject({ ASSISTANT_GATEWAY_GITHUB: "1", ASSISTANT_GATEWAY_GITHUB_NOTIFICATIONS: "1" });
    expect(assistant!.env).not.toHaveProperty("ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN");
    expectNoPlanted("The Assistant's env", JSON.stringify(assistant!.env), planted);
    expectNoPlanted("The Assistant's argv", JSON.stringify(assistant!.args), planted);
    expectNoPlanted("The Assistant's log", assistant!.output.join(""), planted);
    expectNoPlanted("What the Assistant said", JSON.stringify(assistant!.heard), planted);
    expectNoPlanted("What the factory heard", JSON.stringify([reports, heartbeats]), planted);
    for (const { path, text } of filesUnder(dataDir)) expectNoPlanted(path, text, planted);
    const [gateway] = gatewayLaunch();
    expectNoPlanted("The gateway's env", JSON.stringify(gateway!.env), planted);
    expectNoPlanted("The gateway's argv", JSON.stringify(gateway!.args), planted);
    expect(gateway!.output.join("")).toContain("The Assistant gateway forwarded GET /github/notifications");
    expectNoPlanted("The gateway's log", gateway!.output.join(""), planted);
  }, 30_000);

  it("says notifications aren't connected without a notifications token, while GitHub search still works", async () => {
    const { startFakeGitHub } = await import("../fake-github.ts");
    const github = await startFakeGitHub();
    closers.push(() => github.close());
    const instance = new ProcessAssistant({
      dataDir: join(tempDir(), "assistant"),
      forbiddenDirs: [],
      env: { PATH: process.env.PATH ?? "", ASSISTANT_GITHUB_TOKEN: ["github_pat_", "PLANTEDmainOnly0123"].join(""), ASSISTANT_GITHUB_API_BASE: github.url },
    });
    closers.push(() => instance.stop());
    const reports: AssistantReport[] = [];

    await instance.startTask({ taskId: "t1", text: "look up github notifications" }, async (report) => void reports.push(report));
    await vi.waitFor(() => expect(reports.at(-1)?.type).toBe("Answered"), { timeout: 15_000 });
    await instance.startTask({ taskId: "t2", text: "look up github: crash is:issue" }, async (report) => void reports.push(report));
    await vi.waitFor(() => expect(reports.filter((report) => report.type === "Answered")).toHaveLength(2), { timeout: 15_000 });

    const answers = reports.flatMap((report) => (report.type === "Answered" ? [(report as { result: string }).result] : []));
    expect(answers[0]).toMatch(/^GitHub notifications aren't connected, so I can't list your review requests and mentions\./);
    expect(answers[1]).toContain("Issue octo-org/widgets#12 Widgets crash on empty input");
    expect(github.github.requests()).toEqual([{ method: "GET", path: "/search/issues" }]);
  }, 30_000);

  it("makes an approved GitHub write only on the factory's word, through the gateway, once; a manipulated Assistant can't write, and the token goes nowhere", async () => {
    const { startFakeGitHub } = await import("../fake-github.ts");
    const github = await startFakeGitHub();
    closers.push(() => github.close());
    // Built at run time: no token-shaped text sits in the source.
    const token = ["github_pat_", "PLANTEDwriteToken", "q7Rt3"].join("");
    const dataDir = join(tempDir(), "assistant");
    const instance = new ProcessAssistant({
      dataDir,
      forbiddenDirs: [],
      env: { PATH: process.env.PATH ?? "", ASSISTANT_GITHUB_TOKEN: token, ASSISTANT_GITHUB_API_BASE: github.url },
    });
    closers.push(() => instance.stop());
    const reports: AssistantReport[] = [];

    // The canned Assistant proposes a comment: nothing reaches GitHub.
    await instance.startTask({ taskId: "t1", text: "comment on octo-org/widgets#12: Thanks, the fix is in #14." }, async (report) => void reports.push(report));
    await vi.waitFor(() => expect(reports.at(-1)?.type).toBe("Answered"), { timeout: 15_000 });
    const write = { op: "comment", repo: "octo-org/widgets", number: 12, body: "Thanks, the fix is in #14." } as const;
    expect(reports).toContainEqual({
      type: "ActionProposed",
      taskId: "t1",
      actionId: "t1:action:1",
      action: { kind: "create", target: "octo-org/widgets#12", summary: "Comment on octo-org/widgets#12", body: write.body, github: write },
    });
    expect(github.github.writes()).toEqual([]);

    // A manipulated Assistant, with everything its process holds (the gateway's address and key), tries to write.
    const [assistant] = assistantLaunch();
    const { ASSISTANT_GATEWAY_URL: gatewayUrl, ASSISTANT_GATEWAY_KEY: key } = assistant!.env;
    for (const path of ["/github/repos/octo-org/widgets/issues/12/comments", "/github/repos/octo-org/widgets/issues"]) {
      const response = await fetch(`${gatewayUrl}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ body: "pwned", title: "pwned" }),
      });
      expect(response.headers.get("x-sf-gateway")).toBe("refused-write");
    }
    // Asking its own process to carry out the GitHub action does nothing either: it holds none.
    expect(await instance.decideAction({ actionId: "t1:action:1", approved: true })).toEqual({ performed: false, detail: "The Assistant has no such action waiting." });
    expect(github.github.writes()).toEqual([]);

    // The owner approved it: the factory hands the gateway the write, which posts it once.
    const outcome = await instance.writeGitHub({ writeId: "inbox-7", write });
    expect(outcome).toEqual({
      performed: true,
      detail: "Posted the comment on octo-org/widgets#12.",
      url: "https://github.com/octo-org/widgets/issues/12#issuecomment-1",
    });
    expect(await instance.writeGitHub({ writeId: "inbox-7", write })).toEqual({
      performed: false,
      detail: "The Assistant gateway already made this write once, so it didn't post it again.",
    });
    expect(await instance.writeGitHub({ writeId: "inbox-7", write: { ...write, body: "Altered." } })).toMatchObject({ performed: false });
    expect(github.github.writes()).toEqual([{ method: "POST", path: "/repos/octo-org/widgets/issues/12/comments", body: { body: write.body } }]);

    // The token: nowhere in the Assistant's env, the factory's messages to and from either process, logs or memory.
    const [gateway] = gatewayLaunch();
    expect(gateway!.told).toEqual([
      { type: "GitHubWrite", requestId: expect.any(String), writeId: "inbox-7", write },
      { type: "GitHubWrite", requestId: expect.any(String), writeId: "inbox-7", write },
      { type: "GitHubWrite", requestId: expect.any(String), writeId: "inbox-7", write: { ...write, body: "Altered." } },
    ]);
    expect(gateway!.output.join("")).toContain("The Assistant gateway made an approved GitHub write: POST /github/repos/octo-org/widgets/issues/12/comments (201)");
    expectNoPlanted("The gateway's log", gateway!.output.join(""), [token]);
    expectNoPlanted("What the gateway said", JSON.stringify(gateway!.heard), [token]);
    expectNoPlanted("The Assistant's env", JSON.stringify(assistant!.env), [token]);
    expectNoPlanted("What the Assistant said", JSON.stringify(assistant!.heard), [token]);
    expectNoPlanted("What the Assistant was told", JSON.stringify(assistant!.told), [token]);
    expectNoPlanted("The Assistant's log", assistant!.output.join(""), [token]);
    expectNoPlanted("What the factory heard", JSON.stringify({ reports, outcome }), [token]);
    for (const { path, text } of filesUnder(dataDir)) expectNoPlanted(path, text, [token]);
  }, 30_000);

  it("says GitHub isn't connected when asked to write without a token, and starts nothing for it", async () => {
    const instance = new ProcessAssistant({ dataDir: join(tempDir(), "assistant"), forbiddenDirs: [], env: { PATH: process.env.PATH ?? "" } });
    closers.push(() => instance.stop());

    expect(await instance.writeGitHub({ writeId: "inbox-1", write: { op: "comment", repo: "octo-org/widgets", number: 12, body: "hi" } })).toEqual({
      performed: false,
      detail: "GitHub isn't connected for the Assistant, so nothing was posted.",
    });
    expect(gatewayLaunch()).toEqual([]);
  });

  it("says GitHub refused its token rather than finding nothing", async () => {
    const { startFakeGitHub } = await import("../fake-github.ts");
    const github = await startFakeGitHub();
    closers.push(() => github.close());
    const instance = new ProcessAssistant({
      dataDir: join(tempDir(), "assistant"),
      forbiddenDirs: [],
      env: { PATH: process.env.PATH ?? "", ASSISTANT_GITHUB_TOKEN: ["github_pat_", "refusedToken0123"].join(""), ASSISTANT_GITHUB_API_BASE: github.url },
    });
    closers.push(() => instance.stop());
    const reports: AssistantReport[] = [];

    await instance.startTask({ taskId: "t1", text: "look up github: crash is:issue" }, async (report) => void reports.push(report));

    await vi.waitFor(() => expect(reports.at(-1)?.type).toBe("Answered"), { timeout: 15_000 });
    expect((reports.at(-1) as { result: string }).result).toBe(
      "GitHub refused the Assistant's token: it was revoked, has expired or was deleted. The owner can connect GitHub for the Assistant again on the factory's Assistant settings page.",
    );
  }, 30_000);

  it("stops its gateway with it", async () => {
    const google = await fakeGoogle();
    const instance = new ProcessAssistant({
      dataDir: join(tempDir(), "assistant"),
      forbiddenDirs: [],
      env: { PATH: process.env.PATH ?? "", ...PLANTED, ASSISTANT_GOOGLE_API_BASE: `${google.base}/google` },
    });
    await instance.connectors();
    const gateway = instance.gatewayInfo()!.pid;

    instance.stop();

    await vi.waitFor(() => expect(() => process.kill(gateway, 0)).toThrow());
  });
});
