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

  /**
   * Adds a Skill from the fake GitHub to Assistant skills, or with a list of
   * factory agents to Factory skills, aimed so, and enables it as asked. Returns its version.
   */
  async function skill(name: string, factory?: string[], enabled = true): Promise<string> {
    const library = factory === undefined ? "assistant" : "factory";
    const link = `https://github.com/acme/skills/tree/main/${name}`;
    const commit = ports.skillSource.publish(link, { "SKILL.md": skillMd(name) });
    const added = await foreman.skills.add(library, { kind: "github", link, commit });
    if (!added.ok) throw new Error(added.error);
    if (factory !== undefined) await foreman.skills.aim("factory", name, factory);
    if (enabled) await foreman.skills.setEnabled(library, name, true);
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
  it("lists Factory skills and Assistant skills under their own headings, each Skill with whether it's enabled and its version, then the Built-in skills, marked", async () => {
    const { telegram, toOwner, skill, foreman, ports } = await factory();
    const trip = await skill("trip-planner");
    const review = await skill("review-checklist", ["implementer", "backend"], false);
    const tripForAgents = await skill("trip-planner", ["pm"]);
    await foreman.skills.setEnabled("factory", "diagnosing-bugs", false);

    telegram.message(OWNER, "skills");

    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    const reply = toOwner()[0]!;
    const [factorySkills, assistantSkills] = reply.split("Assistant skills (they reach Assistant Tasks)");
    expect(factorySkills).toContain("Factory skills (they reach factory Runs)");
    expect(factorySkills).toContain(`review-checklist · for Implementers and backend · disabled · version ${review.slice(0, 7)}`);
    expect(factorySkills).toContain(`trip-planner · for PM · enabled · version ${tripForAgents.slice(0, 7)}`);
    expect(assistantSkills).toContain(`trip-planner · enabled · version ${trip.slice(0, 7)}`);
    expect(assistantSkills).not.toContain("review-checklist");
    expect(reply).toContain("Built-in skills");
    expect(reply).toContain("grill-with-docs · Built-in · for every Order: the Foreman starts Runs with it · always on");
    expect(reply).toContain("diagnosing-bugs · Built-in · for devops Implementers · disabled");
    expect(reply).toContain("Add, change or remove Factory skills on Factory settings and Assistant skills on Assistant settings in the factory UI.");
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("takes /skills as Telegram sends a command, and says when the library is empty", async () => {
    const { telegram, toOwner } = await factory();

    telegram.message(OWNER, "/skills@factory_bot");

    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    expect(toOwner()[0]).toContain("Factory skills (they reach factory Runs)\nNone yet.");
    expect(toOwner()[0]).toContain("Assistant skills (they reach Assistant Tasks)\nNone yet.");
  });

  it("has no command that changes the library: asking to is refused, changes nothing and asks the Assistant nothing", async () => {
    const { telegram, toOwner, skill, foreman, ports } = await factory();
    await skill("trip-planner");
    const before = await foreman.skills.list();
    const commits = ports.brainStore.commits.length;
    const attempts = ["skills disable trip-planner", "/skills remove trip-planner", "skill add https://github.com/acme/skills", "/skill enable prototype"];

    for (const text of attempts) telegram.message(OWNER, text);

    await vi.waitFor(() => expect(toOwner()).toHaveLength(attempts.length));
    for (const reply of toOwner()) expect(reply).toContain(
      "The Skill Library changes only in the factory UI, where you can review a Skill's files first: Factory skills on Factory settings, Assistant skills on Assistant settings.",
    );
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
    const trip = await skill("trip-planner");
    telegram.message(OWNER, "Use the trip-planner skill for Lisbon");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
    await ports.assistant.report({ type: "Answered", taskId: ports.assistant.tasks[0]!.taskId, result: "Four days in Lisbon.", skillsUsed: ["trip-planner"] });
    // Written once the first is answered, so it isn't queued behind it.
    telegram.message(OWNER, "Use it again");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(2));
    await ports.assistant.report({ type: "Failed", taskId: ports.assistant.tasks[1]!.taskId, reason: "It stopped.", skillsUsed: ["trip-planner"] });

    await vi.waitFor(() =>
      expect(toOwner().filter((text) => text.startsWith("Assistant:") || text.startsWith("The Assistant couldn't"))).toEqual([
        `Assistant: Four days in Lisbon.\n\nSkills used: trip-planner (version ${trip.slice(0, 7)})`,
        `The Assistant couldn't do that: It stopped.\n\nSkills used: trip-planner (version ${trip.slice(0, 7)})`,
      ]),
    );
  });
});
