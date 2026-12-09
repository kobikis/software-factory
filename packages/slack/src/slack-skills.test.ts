import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";
import type { SlackSurfaceOptions } from "./slack-surface.ts";

// `skills` in Slack lists the Skill Library, read-only (#135), and an
// Assistant Task's reply says which of its Skills it used.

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
  it("lists each Skill with who it's for, whether it's enabled and its version, then the Built-in skills, marked", async () => {
    const { slack, skill } = setup();
    const trip = await skill("trip-planner", { factory: [], assistant: true });
    const review = await skill("review-checklist", { factory: ["reviewer", "security"], assistant: false }, false);

    await slack.receive(mention(slack.botUserId, "skills"));

    const reply = slack.messages().at(-1)!.text;
    expect(reply).toContain(`\`review-checklist\` · for Reviewers and security Lens · disabled · version ${review.slice(0, 7)}`);
    expect(reply).toContain(`\`trip-planner\` · for the Assistant · enabled · version ${trip.slice(0, 7)}`);
    expect(reply).toContain("*Built-in skills*");
    expect(reply).toContain("`tdd` · Built-in · for every Order: the Foreman starts Runs with it · always on");
    expect(reply).toContain("`codebase-design` · Built-in · for backend, frontend and data Implementers · enabled");
    expect(reply).toContain("<http://factory.test/settings/skills|");
  });

  it("shows a Role-pack Built-in skill the owner disabled as disabled", async () => {
    const { slack, foreman } = setup();
    await foreman.skills.setEnabled("prototype", false);

    await slack.receive(dm("skills"));

    expect(slack.messages().at(-1)!.text).toContain("`prototype` · Built-in · for frontend Implementers · disabled");
  });

  it("answers in a DM, where anything else would be an Assistant Task, and says when the library is empty", async () => {
    const { slack, commands } = setup();

    await slack.receive(dm("Skills?"));

    expect(commands).toEqual([]);
    expect(slack.messages()).toEqual([expect.objectContaining({ channel: "DUOWNER", text: expect.stringContaining("No Skills in the library yet") })]);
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
    await skill("trip-planner", { factory: [], assistant: true });
    const before = await foreman.skills.list();
    const commits = ports.brainStore.commits.length;

    for (const text of ["skills disable trip-planner", "skill remove trip-planner", "skills add https://github.com/acme/skills", "skills enable prototype"]) {
      await slack.receive(mention(slack.botUserId, text));
      await slack.receive(dm(text));
    }

    expect(commands).toEqual([]);
    expect(await foreman.skills.list()).toEqual(before);
    expect(ports.brainStore.commits).toHaveLength(commits);
    for (const message of slack.messages()) expect(message.text).toContain("The Skill Library changes only on the Skills page in the factory UI");
  });
});

describe("an Assistant Task's reply in Slack", () => {
  it("says which of its Skills it used, with their versions", async () => {
    const { slack, ports, skill } = setup();
    const trip = await skill("trip-planner", { factory: [], assistant: true });
    await slack.receive(mention(slack.botUserId, "ask use the trip-planner skill for Lisbon"));
    const { taskId } = ports.assistant.tasks[0]!;

    await ports.assistant.report({ type: "Answered", taskId, result: "Four days in Lisbon.", skillsUsed: ["trip-planner"] });

    await vi.waitFor(() => expect(slack.messages().at(-1)!.text).toBe(`*Assistant:* Four days in Lisbon.\n_Skills used: trip-planner (version ${trip.slice(0, 7)})_`));
  });

  it("says so on a failed Task too, and nothing of Skills when it used none", async () => {
    const { slack, ports, skill } = setup();
    const trip = await skill("trip-planner", { factory: [], assistant: true });
    await slack.receive(mention(slack.botUserId, "ask use the trip-planner skill"));
    await slack.receive(mention(slack.botUserId, "ask anything new?"));
    const [first, second] = ports.assistant.tasks;

    await ports.assistant.report({ type: "Failed", taskId: first!.taskId, reason: "It stopped.", skillsUsed: ["trip-planner"] });
    await vi.waitFor(() => expect(slack.messages().at(-1)!.text).toBe(`The Assistant couldn't do that: It stopped.\n_Skills used: trip-planner (version ${trip.slice(0, 7)})_`));
    await ports.assistant.answer(second!.taskId, "Nothing new.");
    await vi.waitFor(() => expect(slack.messages().at(-1)!.text).toBe("*Assistant:* Nothing new."));
  });
});
