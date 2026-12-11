import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { RunEvent, RunRequest, DeliveredSkill } from "@software-factory/foreman";
import { InMemoryStateStore } from "@software-factory/foreman/fakes";
import { SandcastleAgentRunner } from "./index.ts";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";

// A Run's library Skills reach its sandbox as a local Claude Code plugin named
// `library`: a host folder of the Run's own, written once when the Run starts
// and handed to every turn, which the sandbox mounts read-only.

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function skillsRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "sf-run-skills-test-"));
  roots.push(root);
  return root;
}

const text = (value: string) => new TextEncoder().encode(value);

const TRIP: DeliveredSkill = {
  name: "trip-planner",
  version: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  files: [
    { path: "SKILL.md", bytes: text("---\nname: trip-planner\ndescription: Plans a trip.\n---\n\n# Trip planner\n") },
    { path: "reference/cities.md", bytes: text("# Cities\n") },
    { path: "scripts/fetch.sh", bytes: text("#!/bin/sh\necho hi\n") },
  ],
};
const REVIEW: DeliveredSkill = {
  name: "review-checklist",
  version: "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  files: [{ path: "SKILL.md", bytes: text("---\nname: review-checklist\ndescription: What to check.\n---\n") }],
};

const REQUEST: RunRequest = {
  role: "backend",
  prompt: "/mattpocock-skills:tdd Implement Ticket #7: Persist the theme",
  orderId: "0c9e4f7a-1111-2222-3333-444455556666",
  ticketId: "7",
  targetRepo: "kobikis/example-app",
  image: "software-factory-sandbox:0123456789ab",
  skills: [REVIEW, TRIP],
};

function recorder() {
  const events: RunEvent[] = [];
  const onEvent = async (event: RunEvent) => {
    events.push(event);
  };
  async function reported<T extends RunEvent["type"]>(type: T): Promise<Extract<RunEvent, { type: T }>> {
    return vi.waitFor(() => {
      const found = events.findLast((event) => event.type === type);
      if (!found) throw new Error(`no ${type} yet`);
      return found as Extract<RunEvent, { type: T }>;
    });
  }
  return { events, onEvent, reported };
}

const DONE = "Done.\n<promise>COMPLETE</promise>";

describe("a Run's library Skills in its sandbox", () => {
  it("are written to a folder of the Run's own as the `library` plugin, which every turn gets", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox, skillsDir: skillsRoot() });
    const { onEvent, reported } = recorder();
    const { runId } = await runner.startRun(REQUEST, onEvent);

    const first = await sandbox.next();
    const plugin = first.invocation.pluginDir!;
    expect(plugin).toContain(runId);
    expect(JSON.parse(readFileSync(join(plugin, ".claude-plugin", "plugin.json"), "utf8"))).toMatchObject({ name: "library" });
    expect(readdirSync(join(plugin, "skills")).sort()).toEqual(["review-checklist", "trip-planner"]);
    expect(readFileSync(join(plugin, "skills", "trip-planner", "SKILL.md"), "utf8")).toContain("# Trip planner");
    expect(readFileSync(join(plugin, "skills", "trip-planner", "reference", "cities.md"), "utf8")).toBe("# Cities\n");
    // Read-only: nothing in the sandbox can change a Skill, even before the mount's own read-only flag.
    expect(statSync(join(plugin, "skills", "trip-planner", "SKILL.md")).mode & 0o222).toBe(0);
    // A script keeps the executable bit its shebang asks for.
    expect(statSync(join(plugin, "skills", "trip-planner", "scripts", "fetch.sh")).mode & 0o111).not.toBe(0);
    // The prompt is the Run's own: nothing about its Skills is added.
    expect(first.invocation.prompt).toBe(REQUEST.prompt);

    first.stream(line.init("s1"), line.result({ text: "Follow the OS setting?", sessionId: "s1" })).exit();
    await reported("RunAsked");
    await runner.resumeRun(runId, "Yes.");
    const second = await sandbox.next();
    expect(second.invocation.pluginDir).toBe(plugin);
    expect(readdirSync(join(plugin, "skills")).sort()).toEqual(["review-checklist", "trip-planner"]);
  });

  it("include every file name the library keeps, such as a Python package's __init__.py", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox, skillsDir: skillsRoot() });
    const pkg: DeliveredSkill = {
      name: "py-helper",
      version: "3333333ccccccccccccccccccccccccccccccccc",
      files: [
        { path: "SKILL.md", bytes: text("---\nname: py-helper\ndescription: Helps.\n---\n") },
        { path: "helper/__init__.py", bytes: text("") },
        { path: "notes/c++@v2.md", bytes: text("# Notes\n") },
      ],
    };
    const { onEvent, events } = recorder();

    await runner.startRun({ ...REQUEST, skills: [pkg] }, onEvent);

    const plugin = (await sandbox.next()).invocation.pluginDir!;
    expect(readdirSync(join(plugin, "skills", "py-helper", "helper"))).toEqual(["__init__.py"]);
    expect(readFileSync(join(plugin, "skills", "py-helper", "notes", "c++@v2.md"), "utf8")).toBe("# Notes\n");
    expect(events.some((event) => event.type === "RunFailed")).toBe(false);
  });

  it("keep a file's executable bit, which the library's Brain keeps, shebang or not", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox, skillsDir: skillsRoot() });
    const tool: DeliveredSkill = {
      name: "fetcher",
      version: "4444444ddddddddddddddddddddddddddddddddd",
      files: [
        { path: "SKILL.md", bytes: text("---\nname: fetcher\ndescription: Fetches.\n---\n") },
        { path: "tools/fetch", bytes: text("curl example.com\n"), executable: true },
        { path: "tools/notes", bytes: text("curl example.com\n") },
      ],
    };

    await runner.startRun({ ...REQUEST, skills: [tool] }, recorder().onEvent);

    const plugin = (await sandbox.next()).invocation.pluginDir!;
    expect(statSync(join(plugin, "skills", "fetcher", "tools", "fetch")).mode & 0o777).toBe(0o555);
    expect(statSync(join(plugin, "skills", "fetcher", "tools", "notes")).mode & 0o777).toBe(0o444);
  });

  it("are none for a Run without Skills: no plugin folder at all", async () => {
    const root = skillsRoot();
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox, skillsDir: root });
    const { skills: _, ...withoutSkills } = REQUEST;

    await runner.startRun(withoutSkills, recorder().onEvent);

    expect((await sandbox.next()).invocation.pluginDir).toBeUndefined();
    expect(readdirSync(root)).toEqual([]);
  });

  it("are removed from the host once the Run is over, finished or stopped", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox, skillsDir: skillsRoot() });
    const finished = recorder();
    await runner.startRun(REQUEST, finished.onEvent);
    const turn = await sandbox.next();
    turn.stream(line.init("s"), line.result({ text: DONE })).exit();
    await finished.reported("RunFinished");
    await vi.waitFor(() => expect(existsSync(turn.invocation.pluginDir!)).toBe(false));

    const { runId } = await runner.startRun(REQUEST, recorder().onEvent);
    const stopped = await sandbox.next();
    await runner.stopRun(runId);
    await vi.waitFor(() => expect(existsSync(stopped.invocation.pluginDir!)).toBe(false));
  });

  it("are handed again to a finished Run the Foreman continues (an Onboarding whose check failed), at the versions it started with", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox, skillsDir: skillsRoot() });
    const { onEvent, reported, events } = recorder();
    const { runId } = await runner.startRun(REQUEST, onEvent);
    const first = await sandbox.next();
    first.stream(line.init("s1"), line.result({ text: DONE, sessionId: "s1" })).exit();
    await reported("RunFinished");
    await vi.waitFor(() => expect(existsSync(first.invocation.pluginDir!)).toBe(false));

    await runner.continueRun(runId, "The image didn't build: fix it.");

    const second = await sandbox.next();
    const plugin = second.invocation.pluginDir!;
    expect(plugin).toContain(runId);
    expect(readdirSync(join(plugin, "skills")).sort()).toEqual(["review-checklist", "trip-planner"]);
    expect(readFileSync(join(plugin, "skills", "trip-planner", "SKILL.md"), "utf8")).toContain("# Trip planner");

    // The library-plugin check holds for the continued turn too.
    second.stream({ ...line.init("s1"), plugins: [{ name: "mattpocock-skills", path: "/home/agent/.claude/plugins/mattpocock-skills" }] }, line.result({ text: DONE, sessionId: "s1" })).exit();
    expect((await reported("RunFailed")).reason).toMatch(/didn't load the library plugin/);
    expect(events.filter((event) => event.type === "RunFinished")).toHaveLength(1);
    await vi.waitFor(() => expect(existsSync(plugin)).toBe(false));
  });

  it("fails the Run when Claude Code in the sandbox didn't load the library plugin, rather than run without its Skills", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox, skillsDir: skillsRoot() });
    const { onEvent, reported } = recorder();
    await runner.startRun(REQUEST, onEvent);

    (await sandbox.next())
      .stream({ ...line.init("s"), plugins: [{ name: "mattpocock-skills", path: "/home/agent/.claude/plugins/mattpocock-skills" }] }, line.result({ text: DONE }))
      .exit();

    expect((await reported("RunFailed")).reason).toMatch(/didn't load the library plugin/);
  });

  it("runs a Run whose sandbox loaded the library plugin", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox, skillsDir: skillsRoot() });
    const { onEvent, reported } = recorder();
    await runner.startRun(REQUEST, onEvent);

    (await sandbox.next())
      .stream(
        {
          ...line.init("s"),
          plugins: [
            { name: "mattpocock-skills", path: "/home/agent/.claude/plugins/mattpocock-skills" },
            { name: "library", path: "/opt/library" },
          ],
        },
        line.result({ text: DONE }),
      )
      .exit();

    await reported("RunFinished");
  });

  it("are kept for a waiting Run across a restart of the factory, without their files in the runner's saved state", async () => {
    const store = new InMemoryStateStore();
    const sandbox = new ScriptedSandbox();
    const root = skillsRoot();
    const before = recorder();
    const { runId } = await new SandcastleAgentRunner({ sandbox, store, skillsDir: root }).startRun(REQUEST, before.onEvent);
    const first = await sandbox.next();
    first.stream(line.init("s7"), line.result({ text: "Follow the OS setting?", sessionId: "s7" })).exit();
    await before.reported("RunAsked");
    await vi.waitFor(() => expect(store.text).toContain("s7"));
    expect(store.text).not.toContain("Trip planner");

    const sandboxAfter = new ScriptedSandbox();
    const restarted = new SandcastleAgentRunner({ sandbox: sandboxAfter, store, skillsDir: root });
    expect(await restarted.reattach(runId, recorder().onEvent)).toBe("waiting");
    await restarted.resumeRun(runId, "Yes.");

    const turn = await sandboxAfter.next();
    expect(turn.invocation.pluginDir).toBe(first.invocation.pluginDir);
    expect(readFileSync(join(turn.invocation.pluginDir!, "skills", "trip-planner", "SKILL.md"), "utf8")).toContain("# Trip planner");
  });

  it("are kept on the host for a Run that finished after a restart, so continuing it hands them again", async () => {
    const store = new InMemoryStateStore();
    const sandbox = new ScriptedSandbox();
    const root = skillsRoot();
    const before = recorder();
    const { runId } = await new SandcastleAgentRunner({ sandbox, store, skillsDir: root }).startRun(REQUEST, before.onEvent);
    const first = await sandbox.next();
    first.stream(line.init("s9"), line.result({ text: "Follow the OS setting?", sessionId: "s9" })).exit();
    await before.reported("RunAsked");
    await vi.waitFor(() => expect(store.text).toContain("s9"));

    const sandboxAfter = new ScriptedSandbox();
    const restarted = new SandcastleAgentRunner({ sandbox: sandboxAfter, store, skillsDir: root });
    const after = recorder();
    await restarted.reattach(runId, after.onEvent);
    await restarted.resumeRun(runId, "Yes.");
    (await sandboxAfter.next()).stream(line.init("s9"), line.result({ text: DONE, sessionId: "s9" })).exit();
    await after.reported("RunFinished");
    await restarted.continueRun(runId, "The tests failed: fix them.");

    const continued = await sandboxAfter.next();
    expect(continued.invocation.pluginDir).toBe(first.invocation.pluginDir);
    expect(readFileSync(join(continued.invocation.pluginDir!, "skills", "trip-planner", "SKILL.md"), "utf8")).toContain("# Trip planner");
  });
});

describe("Run Skill folders left behind", () => {
  it("are swept when the runner starts: only a waiting Run's folder is kept", async () => {
    const store = new InMemoryStateStore();
    const root = skillsRoot();
    const sandbox = new ScriptedSandbox();
    const before = recorder();
    const { runId } = await new SandcastleAgentRunner({ sandbox, store, skillsDir: root }).startRun(REQUEST, before.onEvent);
    (await sandbox.next()).stream(line.init("s8"), line.result({ text: "Follow the OS setting?", sessionId: "s8" })).exit();
    await before.reported("RunAsked");
    await vi.waitFor(() => expect(store.text).toContain("s8"));
    // A Run that was working when the factory went down left its folder behind, read-only files and all.
    const lost = join(root, "0d1e2f3a-4b5c-4d6e-8f70-8192a3b4c5d6");
    mkdirSync(join(lost, "skills", "trip-planner"), { recursive: true });
    writeFileSync(join(lost, "skills", "trip-planner", "SKILL.md"), "# Trip planner\n");
    chmodSync(join(lost, "skills", "trip-planner", "SKILL.md"), 0o444);
    // Whatever else is in the folder isn't a Run's, so it stays.
    writeFileSync(join(root, "README"), "Not a Run's.\n");

    const restarted = new SandcastleAgentRunner({ sandbox: new ScriptedSandbox(), store, skillsDir: root });
    expect(await restarted.reattach(runId, recorder().onEvent)).toBe("waiting");

    expect(readdirSync(root).sort()).toEqual(["README", runId].sort());
  });
});

describe("the library Skills a Run loads", () => {
  const LOADED = {
    ...line.init("s"),
    plugins: [
      { name: "mattpocock-skills", path: "/home/agent/.claude/plugins/mattpocock-skills" },
      { name: "library", path: "/opt/library" },
    ],
  };

  it("each Skill-tool call for a library Skill is reported by the Skill's name, from the main agent or a subagent", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox, skillsDir: skillsRoot() });
    const { events, onEvent, reported } = recorder();
    await runner.startRun(REQUEST, onEvent);

    (await sandbox.next())
      .stream(
        LOADED,
        line.toolUse("Skill", { skill: "mattpocock-skills:tdd" }),
        line.toolUse("Skill", { skill: "library:trip-planner" }),
        { ...line.toolUse("Skill", { skill: "library:review-checklist", args: "the diff" }), parent_tool_use_id: "toolu_0" },
        line.result({ text: DONE }),
      )
      .exit();

    await reported("RunFinished");
    const loaded = events.flatMap((event) => (event.type === "RunProgressed" && event.activity.kind === "skillLoaded" ? [event.activity.name] : []));
    expect(loaded).toEqual(["trip-planner", "review-checklist"]);
  });

  it("a Skill tool call for anything but a library Skill reports none", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox, skillsDir: skillsRoot() });
    const { events, onEvent, reported } = recorder();
    await runner.startRun(REQUEST, onEvent);

    (await sandbox.next())
      .stream(
        LOADED,
        line.toolUse("Skill", { skill: "trip-planner" }),
        line.toolUse("Skill", { skill: "library:" }),
        line.toolUse("Skill", { skill: 7 }),
        line.toolUse("Read", { file_path: "/opt/library/skills/trip-planner/SKILL.md", skill: "library:trip-planner" }),
        line.result({ text: DONE }),
      )
      .exit();

    await reported("RunFinished");
    expect(events.some((event) => event.type === "RunProgressed" && event.activity.kind === "skillLoaded")).toBe(false);
    // The Skill calls themselves are still in its activity, as every tool call is.
    expect(events.filter((event) => event.type === "RunProgressed" && event.activity.kind === "toolCall" && event.activity.name === "Skill")).toHaveLength(3);
  });
});
