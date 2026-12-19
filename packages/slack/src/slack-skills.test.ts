import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, expectTypeOf, it } from "vitest";
import { createFakeSlack } from "./fakes.ts";
import type { SlackSurfaceOptions } from "./slack-surface.ts";

// `skills` in Slack lists the factory's Skill Library, read-only (#135). The
// Assistant's skills moved to qbot with it (spec #275).

const skillMd = (name: string) => `---\nname: ${name}\ndescription: The ${name} skill.\n---\n\n# ${name}\n`;

function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-09T10:00:00Z") });
  const foreman = createForeman(ports);
  const commands: ForemanCommand[] = [];
  const recording: Foreman = {
    ...foreman,
    execute: (command) => {
      commands.push(command);
      return foreman.execute(command);
    },
  };
  const slack = createFakeSlack({ foreman: recording, factoryChannel: "CFACTORY", ownerUserId: "UOWNER", uiUrl: "http://factory.test" });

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
  return { foreman, commands, slack, ports, skill };
}

let nextTs = 1_700_300_000;
function ts(): string {
  nextTs += 1;
  return `${nextTs}.000100`;
}

function envelope(event: Record<string, unknown>) {
  return { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${ts()}`, event_time: 1_700_000_000, event };
}

function mention(botUserId: string, text: string, user = "UOWNER", channel = "CWORK") {
  const at = ts();
  return envelope({ type: "app_mention", user, text: `<@${botUserId}> ${text}`, ts: at, event_ts: at, channel });
}

function dm(text: string, user = "UOWNER") {
  const at = ts();
  return envelope({ type: "message", channel_type: "im", user, text, ts: at, event_ts: at, channel: `D${user}` });
}

describe("the Skill Library in Slack", () => {
  it("is handed to the Surface list-only, so nothing in Slack can change it", () => {
    expectTypeOf<keyof SlackSurfaceOptions["foreman"]["skills"]>().toEqualTypeOf<"list">();
  });
});

describe("`skills` in Slack", () => {
  it("lists Factory skills, each with whether it's enabled and its version, then the Built-in skills, marked; never the Assistant's", async () => {
    const { slack, skill } = setup();
    await skill("trip-planner");
    const review = await skill("review-checklist", ["reviewer", "security"], false);

    await slack.receive(mention(slack.botUserId, "skills"));

    const reply = slack.messages().at(-1)!.text;
    expect(reply).toContain("*Factory skills* (they reach factory Runs)");
    expect(reply).toContain(`\`review-checklist\` · for Reviewers and security Lens · disabled · version ${review.slice(0, 7)}`);
    expect(reply).not.toContain("trip-planner");
    expect(reply).not.toContain("Assistant");
    expect(reply).toContain("*Built-in skills*");
    expect(reply).toContain("`tdd` · Built-in · for every Order: the Foreman starts Runs with it · always on");
    expect(reply).toContain("`codebase-design` · Built-in · for backend, frontend and data Implementers · enabled");
    expect(reply).toContain("Add, change or remove Factory skills on <http://factory.test/settings/factory|Factory settings> in the factory UI.");
  });

  it("shows a Role-pack Built-in skill the owner disabled as disabled", async () => {
    const { slack, foreman } = setup();
    await foreman.skills.setEnabled("factory", "prototype", false);

    await slack.receive(dm("skills"));

    expect(slack.messages().at(-1)!.text).toContain("`prototype` · Built-in · for frontend Implementers · disabled");
  });

  it("answers in a DM, and says when the library is empty", async () => {
    const { slack, commands } = setup();

    await slack.receive(dm("Skills?"));

    expect(commands).toEqual([]);
    expect(slack.messages()).toEqual([expect.objectContaining({ channel: "DUOWNER", text: expect.stringContaining("*Factory skills* (they reach factory Runs)\nNone yet.") })]);
  });

  it("is read-only, like `settings`: anyone in the factory channel may ask, and elsewhere only the owner", async () => {
    const { slack } = setup();

    await slack.receive(mention(slack.botUserId, "skills", "USOMEONE", "CFACTORY"));
    await slack.receive(mention(slack.botUserId, "skills", "USOMEONE", "CWORK"));

    const replies = slack.messages().map((message) => message.text);
    expect(replies[0]).toContain("*Skill Library*");
    expect(replies[1]).toBe("Only this factory's owner can ask that here. The factory channel shows it to anyone in it.");
  });

  it("has no command that changes the library: asking to is refused, changes nothing and starts nothing", async () => {
    const { slack, commands, foreman, ports, skill } = setup();
    await skill("trip-planner");
    const before = await foreman.skills.list();
    const commits = ports.brainStore.commits.length;

    for (const text of ["skills disable trip-planner", "skill remove trip-planner", "skills add https://github.com/acme/skills", "skills enable prototype"]) {
      await slack.receive(mention(slack.botUserId, text));
      await slack.receive(dm(text));
    }

    expect(commands).toEqual([]);
    expect(await foreman.skills.list()).toEqual(before);
    expect(ports.brainStore.commits).toHaveLength(commits);
    for (const message of slack.messages()) expect(message.text).toContain(
      "The Skill Library changes only on Factory settings in the factory UI, where you can review a Skill's files first.",
    );
  });
});
