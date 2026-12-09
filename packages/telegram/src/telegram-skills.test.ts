import { createForeman, type Foreman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { startTelegramBot, type TelegramBotHandle, type TelegramBotOptions } from "./telegram-bot.ts";

// `skills` on Telegram lists the Skill Library, read-only (#135), and an
// Assistant Task's answer says which of its Skills it used.

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const STRANGER = { id: 9999, username: "curious_cat", first_name: "Cat" };

const skillMd = (name: string) => `---\nname: ${name}\ndescription: The ${name} skill.\n---\n\n# ${name}\n`;

const bots: TelegramBotHandle[] = [];
afterEach(async () => {
  for (const bot of bots.splice(0)) await bot.stop();
});

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-09T10:00:00Z") });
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
  const toOwner = () => telegram.messages(OWNER.id).map((message) => message.text);

  /** Adds a Skill from the fake GitHub, aimed and enabled as asked. Returns its version. */
  async function skill(name: string, audience: { factory: string[]; assistant: boolean }, enabled = true): Promise<string> {
    const link = `https://github.com/acme/skills/tree/main/${name}`;
    const commit = ports.skillSource.publish(link, { "SKILL.md": skillMd(name) });
    const added = await foreman.skills.add({ kind: "github", link, commit });
    if (!added.ok) throw new Error(added.error);
    await foreman.skills.aim(name, audience);
    if (enabled) await foreman.skills.setEnabled(name, true);
    return commit;
  }
  return { ports, foreman, telegram, toOwner, skill };
}

describe("the Skill Library on Telegram", () => {
  it("is handed to the bot list-only, so nothing on Telegram can change it", () => {
    expectTypeOf<keyof TelegramBotOptions["foreman"]["skills"]>().toEqualTypeOf<"list">();
  });
});

describe("`skills` on Telegram", () => {
  it("lists each Skill with who it's for, whether it's enabled and its version, then the Built-in skills, marked", async () => {
    const { telegram, toOwner, skill, foreman, ports } = await factory();
    const trip = await skill("trip-planner", { factory: [], assistant: true });
    const review = await skill("review-checklist", { factory: ["implementer", "backend"], assistant: false }, false);
    await foreman.skills.setEnabled("diagnosing-bugs", false);

    telegram.message(OWNER, "skills");

    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    const reply = toOwner()[0]!;
    expect(reply).toContain(`review-checklist · for Implementers and backend · disabled · version ${review.slice(0, 7)}`);
    expect(reply).toContain(`trip-planner · for the Assistant · enabled · version ${trip.slice(0, 7)}`);
    expect(reply).toContain("Built-in skills");
    expect(reply).toContain("grill-with-docs · Built-in · for every Order: the Foreman starts Runs with it · always on");
    expect(reply).toContain("diagnosing-bugs · Built-in · for devops Implementers · disabled");
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("takes /skills as Telegram sends a command, and says when the library is empty", async () => {
    const { telegram, toOwner } = await factory();

    telegram.message(OWNER, "/skills@factory_bot");

    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    expect(toOwner()[0]).toContain("No Skills in the library yet.");
  });

  it("has no command that changes the library: asking to is refused, changes nothing and asks the Assistant nothing", async () => {
    const { telegram, toOwner, skill, foreman, ports } = await factory();
    await skill("trip-planner", { factory: [], assistant: true });
    const before = await foreman.skills.list();
    const commits = ports.brainStore.commits.length;
    const attempts = ["skills disable trip-planner", "/skills remove trip-planner", "skill add https://github.com/acme/skills", "/skill enable prototype"];

    for (const text of attempts) telegram.message(OWNER, text);

    await vi.waitFor(() => expect(toOwner()).toHaveLength(attempts.length));
    for (const reply of toOwner()) expect(reply).toContain("The Skill Library changes only on the Skills page in the factory UI");
    expect(await foreman.skills.list()).toEqual(before);
    expect(ports.brainStore.commits).toHaveLength(commits);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("answers its owner only", async () => {
    const { telegram, toOwner } = await factory();

    telegram.message(STRANGER, "skills");

    await vi.waitFor(() => expect(telegram.messages(STRANGER.id)).toHaveLength(1));
    expect(telegram.messages(STRANGER.id)[0]!.text).toBe("This bot answers its owner only.");
    expect(toOwner()).toEqual([]);
  });

  it("is named in the help reply", async () => {
    const { telegram, toOwner } = await factory();

    telegram.message(OWNER, "/help");

    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    expect(toOwner()[0]).toContain('"skills" lists the Skill Library');
  });
});

describe("an Assistant Task's answer on Telegram", () => {
  it("says which of its Skills it used, with their versions, answered or failed", async () => {
    const { telegram, toOwner, skill, ports } = await factory();
    const trip = await skill("trip-planner", { factory: [], assistant: true });
    telegram.message(OWNER, "Use the trip-planner skill for Lisbon");
    telegram.message(OWNER, "Use it again");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(2));
    const [first, second] = ports.assistant.tasks;

    await ports.assistant.report({ type: "Answered", taskId: first!.taskId, result: "Four days in Lisbon.", skillsUsed: ["trip-planner"] });
    await ports.assistant.report({ type: "Failed", taskId: second!.taskId, reason: "It stopped.", skillsUsed: ["trip-planner"] });

    await vi.waitFor(() =>
      expect(toOwner().slice(2)).toEqual([
        `Assistant: Four days in Lisbon.\n\nSkills used: trip-planner (version ${trip.slice(0, 7)})`,
        `The Assistant couldn't do that: It stopped.\n\nSkills used: trip-planner (version ${trip.slice(0, 7)})`,
      ]),
    );
  });
});
