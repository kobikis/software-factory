import { createForeman, type Foreman, type InboxItem } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { startTelegramBot, type TelegramBotHandle } from "./telegram-bot.ts";

// The Assistant's GitHub actions on Telegram (ADR-0015): field by field, the
// full text as it would be posted (plain text, so nothing is read as
// formatting), Approve and Reject as for any Assistant action, and what the
// gateway made of an approved one, with its link.

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const BODY = "Thanks *all* for the report.\n\nFixed in #14 & released.";
const COMMENT = {
  kind: "create" as const,
  target: "octo-org/widgets#12",
  summary: "Reply on the crash issue",
  body: BODY,
  github: { op: "comment" as const, repo: "octo-org/widgets", number: 12, body: BODY },
};

const bots: TelegramBotHandle[] = [];
afterEach(() => {
  for (const bot of bots.splice(0)) bot.stop();
});

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-05T10:00:00Z") });
  const foreman: Foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const telegram = new FakeTelegram();
  const bot = startTelegramBot({
    foreman,
    api: telegram,
    token: FAKE_TELEGRAM_TOKENS.bot,
    retryDelayMs: 0,
    log: () => {},
    owner: () => String(OWNER.id),
    pair: async () => false,
  });
  bots.push(bot);
  telegram.message(OWNER, "reply on widgets#12");
  await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
  const taskId = ports.assistant.tasks[0]!.taskId;
  const item = () => foreman.inbox().find((candidate) => candidate.kind === "AssistantAction") as Extract<InboxItem, { kind: "AssistantAction" }>;
  const proposal = () =>
    vi.waitFor(() => {
      const found = telegram.messages(OWNER.id).find((message) => message.buttons !== undefined);
      expect(found).toBeDefined();
      return found!;
    });
  return { ports, foreman, telegram, taskId, item, proposal };
}

describe("the Assistant's GitHub actions on Telegram (ADR-0015)", () => {
  it("show the repo, the number and the full text exactly as it would be posted, with Approve and Reject", async () => {
    const { ports, taskId, item, proposal } = await factory();

    await ports.assistant.proposeAction(taskId, "a1", COMMENT);

    const message = await proposal();
    expect(message.text).toBe(
      [
        "Approve the Assistant's action: Reply on the crash issue",
        "The Assistant would comment on a GitHub issue or pull request. Nothing is posted unless you approve; then the factory posts exactly this, once.",
        "Repo: octo-org/widgets",
        "Issue or PR: #12",
        "Text:",
        BODY,
      ].join("\n"),
    );
    expect(message.buttons).toEqual([
      [
        { text: "Approve", callback_data: `approve:${item().id}` },
        { text: "Reject", callback_data: `reject:${item().id}` },
      ],
    ]);
  });

  it("show a new issue's title and text", async () => {
    const { ports, taskId, proposal } = await factory();

    await ports.assistant.proposeAction(taskId, "a1", {
      kind: "create",
      target: "octo-org/gadgets",
      summary: "Open an issue on octo-org/gadgets: Docs say v1",
      body: "",
      github: { op: "open-issue", repo: "octo-org/gadgets", title: "Docs say v1", body: "" },
    });

    expect((await proposal()).text).toBe(
      [
        "Approve the Assistant's action: Open an issue on octo-org/gadgets: Docs say v1",
        "The Assistant would open a GitHub issue. Nothing is posted unless you approve; then the factory posts exactly this, once.",
        "Repo: octo-org/gadgets",
        "Title: Docs say v1",
        "Text: None",
      ].join("\n"),
    );
  });

  it("fit the longest text the Assistant may propose in one message", async () => {
    const { ports, taskId, proposal } = await factory();
    const longest = "x".repeat(3000);

    await ports.assistant.proposeAction(taskId, "a1", { ...COMMENT, summary: "s".repeat(200), body: longest, github: { ...COMMENT.github, body: longest } });

    expect((await proposal()).text).toContain(longest);
  });

  it("send the link once the owner's press had the gateway post it", async () => {
    const { ports, foreman, telegram, item, taskId, proposal } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    const itemId = item().id;
    telegram.press(OWNER, (await proposal()).messageId, `approve:${itemId}`);
    await vi.waitFor(() => expect(foreman.inbox()).toEqual([]));

    await vi.waitFor(() => expect(ports.assistant.githubWrites).toEqual([{ writeId: itemId, write: COMMENT.github }]));
    await ports.assistant.settleGitHubWrite(itemId, {
      performed: true,
      detail: "Posted the comment on octo-org/widgets#12.",
      url: "https://github.com/octo-org/widgets/issues/12#issuecomment-901",
    });

    await vi.waitFor(() =>
      expect(telegram.messages(OWNER.id).at(-1)?.text).toBe(
        "Assistant: Done: Reply on the crash issue. Posted the comment on octo-org/widgets#12. https://github.com/octo-org/widgets/issues/12#issuecomment-901",
      ),
    );
  });

  it("say it may have been posted when no answer came, so the owner checks GitHub", async () => {
    const { ports, foreman, telegram, item, taskId, proposal } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    const itemId = item().id;
    telegram.press(OWNER, (await proposal()).messageId, `approve:${itemId}`);
    await vi.waitFor(() => expect(foreman.inbox()).toEqual([]));
    await vi.waitFor(() => expect(ports.assistant.githubWrites).toHaveLength(1));

    await ports.assistant.settleGitHubWrite(itemId, { performed: false, unknown: true, detail: "No answer from GitHub yet; it may still have posted. Check GitHub." });

    await vi.waitFor(() =>
      expect(telegram.messages(OWNER.id).at(-1)?.text).toBe(
        "Assistant: Not known yet: Reply on the crash issue. No answer from GitHub yet; it may still have posted. Check GitHub.",
      ),
    );
  });

  it("post nothing when the owner rejects it", async () => {
    const { ports, foreman, telegram, item, taskId, proposal } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    telegram.press(OWNER, (await proposal()).messageId, `reject:${item().id}`);

    await vi.waitFor(() => expect(foreman.inbox()).toEqual([]));
    expect(ports.assistant.githubWrites).toEqual([]);
  });
});
