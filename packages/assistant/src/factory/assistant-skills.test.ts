import { LIBRARY_PLUGIN, shortSkillVersion, SKILL_NAME, type AssistantReport, type AssistantTaskSkill } from "@software-factory/foreman";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIBRARY_PLUGIN as PROTOCOL_LIBRARY_PLUGIN, SKILL_NAME as PROTOCOL_SKILL_NAME, shortSkillVersion as protocolShortSkillVersion } from "../protocol.ts";
import { FakeAssistantContainers } from "./fake-containers.ts";
import { ProcessAssistant } from "./process-assistant.ts";
import { inMode, MODES, type Mode } from "./test-modes.ts";

// Assistant Tasks get their Skills (#131): the factory's launcher hands a
// Task's Skills to the Assistant as a read-only local plugin named `library`,
// in a process on the Mac and in its container alike.

const started: ProcessAssistant[] = [];
afterEach(() => {
  for (const assistant of started.splice(0)) assistant.stop();
});

function assistant(mode: Mode, containers?: FakeAssistantContainers) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-skills-")));
  const dataDir = join(root, "assistant");
  const options = inMode(mode, { dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "" } });
  const instance = new ProcessAssistant({ ...options, ...(containers && { containers }) });
  started.push(instance);
  return { instance, dataDir, skillsDir: join(root, "assistant-skills") };
}

const bytes = (text: string) => new TextEncoder().encode(text);

function skill(name: string, version: string, files: Record<string, string>): AssistantTaskSkill {
  return { name, version, files: Object.entries(files).map(([path, text]) => ({ path, bytes: bytes(text) })) };
}

const TRIP_MD = "---\nname: trip-planner\ndescription: Plans a trip day by day.\n---\n\n# Trip planner\nDay one: the old town.\n";
const TRIP = skill("trip-planner", "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", { "SKILL.md": TRIP_MD, "reference/cities.md": "# Cities\nLisbon.\n" });

async function answer(instance: ProcessAssistant, taskId: string, text: string, skills?: readonly AssistantTaskSkill[]): Promise<string> {
  const reports: AssistantReport[] = [];
  await instance.startTask({ taskId, text, ...(skills && { skills }) }, async (report) => void reports.push(report));
  await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ taskId, type: expect.stringMatching(/Answered|Failed/) }), { timeout: 10_000 });
  const last = reports.at(-1) as { type: string; result?: string; reason?: string };
  if (last.type !== "Answered") throw new Error(last.reason);
  return last.result!;
}

/** Every file under `dir`, by its path there, with its mode. */
function tree(dir: string, prefix = ""): Record<string, number> {
  const found: Record<string, number> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    found[`${prefix}${entry.name}${entry.isDirectory() ? "/" : ""}`] = statSync(path).mode & 0o777;
    if (entry.isDirectory()) Object.assign(found, tree(path, `${prefix}${entry.name}/`));
  }
  return found;
}

describe.each(MODES)("a Task's Skills, with the Assistant run as a %s", (mode) => {
  it("reach the Assistant as a local plugin named library, which it reads when asked in plain words", async () => {
    const { instance } = assistant(mode);

    const result = await answer(instance, "t1", "Use the trip-planner skill for Lisbon", [TRIP]);

    expect(result).toContain("Loaded the trip-planner Skill");
    expect(result).toContain("Day one: the old town.");
  });

  it("are written read-only, with nothing that would run", async () => {
    const { instance, skillsDir } = assistant(mode);

    await answer(instance, "t1", "Use the trip-planner skill", [TRIP]);

    const [snapshot, ...others] = readdirSync(skillsDir);
    expect(others).toEqual([]);
    expect(tree(join(skillsDir, snapshot!))).toEqual({
      ".claude-plugin/": 0o555,
      ".claude-plugin/plugin.json": 0o444,
      "skills/": 0o555,
      "skills/trip-planner/": 0o555,
      "skills/trip-planner/SKILL.md": 0o444,
      "skills/trip-planner/reference/": 0o555,
      "skills/trip-planner/reference/cities.md": 0o444,
    });
    expect(JSON.parse(readFileSync(join(skillsDir, snapshot!, ".claude-plugin", "plugin.json"), "utf8"))).toMatchObject({ name: "library" });
  });

  it("include every file name the library keeps, such as one starting with an underscore", async () => {
    const { instance, skillsDir } = assistant(mode);
    const notes = skill("trip-planner", "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", { "SKILL.md": TRIP_MD, "reference/_index.md": "# Index\n", "reference/c++@v2.md": "# Notes\n" });

    const result = await answer(instance, "t1", "Use the trip-planner skill", [notes]);

    expect(result).toContain("Loaded the trip-planner Skill");
    const [snapshot] = readdirSync(skillsDir);
    expect(readdirSync(join(skillsDir, snapshot!, "skills", "trip-planner", "reference")).sort()).toEqual(["_index.md", "c++@v2.md"]);
  });

  it("never include a Skill with a file that would run code, whatever the factory was handed", async () => {
    const { instance, skillsDir } = assistant(mode);
    const scripted = skill("deploy-helper", "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", {
      "SKILL.md": "---\nname: deploy-helper\ndescription: Deploys.\n---\n",
      "scripts/deploy.sh": "#!/bin/sh\necho hi\n",
    });

    const result = await answer(instance, "t1", "Use the deploy-helper skill", [TRIP, scripted]);

    expect(result).toContain("No Skill called deploy-helper");
    const [snapshot] = readdirSync(skillsDir);
    expect(readdirSync(join(skillsDir, snapshot!, "skills"))).toEqual(["trip-planner"]);
  });

  it("keep the versions a Task started with while a later Task gets newer ones", async () => {
    const { instance } = assistant(mode);
    const newer = skill("trip-planner", "3333333ccccccccccccccccccccccccccccccccc", { "SKILL.md": TRIP_MD.replace("the old town", "the river") });

    const first = await answer(instance, "t1", "Use the trip-planner skill", [TRIP]);
    const second = await answer(instance, "t2", "Use the trip-planner skill", [newer]);

    expect(first).toContain("version 1111111");
    expect(first).toContain("the old town");
    expect(second).toContain("version 3333333");
    expect(second).toContain("the river");
  });

  it("stay on disk for a Task in flight while a later Task's newer ones are written and old ones are removed", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-skills-")));
    const options = inMode(mode, { dataDir: join(root, "assistant"), forbiddenDirs: [], env: { PATH: process.env.PATH ?? "", ASSISTANT_CANNED_DELAY_MS: "1500" } });
    const instance = new ProcessAssistant(options);
    started.push(instance);
    const newer = skill("trip-planner", "3333333ccccccccccccccccccccccccccccccccc", { "SKILL.md": TRIP_MD.replace("the old town", "the river") });

    // The first Task reads its Skill only after its delay, once the second Task's Skills are written.
    const slow = answer(instance, "t1", "Use the trip-planner skill", [TRIP]);
    await vi.waitFor(() => expect(readdirSync(join(root, "assistant-skills"))).toHaveLength(1));
    const later = await answer(instance, "t2", "Use the trip-planner skill", [newer]);
    const first = await slow;
    await answer(instance, "t3", "Use the trip-planner skill", [newer]);

    expect(first).toContain("the old town");
    expect(later).toContain("the river");
    // Once no Task in flight was given the first Skills, they go.
    expect(readdirSync(join(root, "assistant-skills"))).toHaveLength(1);
  }, 20_000);

  it("are none when the Task has none", async () => {
    const { instance, skillsDir } = assistant(mode);

    const result = await answer(instance, "t1", "Use the trip-planner skill");

    expect(result).toContain("No Skill called trip-planner");
    expect(existsSync(skillsDir) ? readdirSync(skillsDir) : []).toEqual([]);
  });
});

describe("the Assistant's container and its Skills", () => {
  it("mounts the Skills folder read-only, beside its one writable mount", async () => {
    const containers = new FakeAssistantContainers();
    const { instance, dataDir, skillsDir } = assistant("docker", containers);

    await answer(instance, "t1", "Use the trip-planner skill", [TRIP]);

    expect(containers.specs[0]!.mounts).toEqual([
      { type: "bind", source: dataDir, target: dataDir, readOnly: false },
      { type: "bind", source: skillsDir, target: skillsDir, readOnly: true },
    ]);
  });
});

describe("where the Assistant's Skills are written", () => {
  it("is refused when it overlaps the Assistant's data folder or a folder the factory uses", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-skills-")));
    const brain = join(root, "brain");
    for (const skillsDir of [join(root, "assistant", "skills"), join(brain, "skills"), root]) {
      const instance = new ProcessAssistant({ dataDir: join(root, "assistant"), skillsDir, forbiddenDirs: [brain], env: { PATH: process.env.PATH ?? "" } });
      started.push(instance);

      await expect(instance.startTask({ taskId: "t1", text: "hi", skills: [TRIP] }, async () => {})).rejects.toThrow(/Skills folder .* overlaps/);
    }
  });
});

describe("a Skill in the Assistant's protocol", () => {
  it("follows the library's name rule: the protocol imports nothing, so it keeps a copy", () => {
    expect(PROTOCOL_SKILL_NAME.source).toBe(SKILL_NAME.source);
    expect(PROTOCOL_SKILL_NAME.flags).toBe(SKILL_NAME.flags);
  });

  it("comes in the plugin a Run's Skills come in", () => {
    expect(PROTOCOL_LIBRARY_PLUGIN).toBe(LIBRARY_PLUGIN);
  });

  it("shows a version as the factory does", () => {
    for (const version of ["1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "abc", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"]) {
      expect(protocolShortSkillVersion(version)).toBe(shortSkillVersion(version));
    }
  });
});
