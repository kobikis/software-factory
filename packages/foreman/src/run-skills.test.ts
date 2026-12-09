import { describe, expect, it, vi } from "vitest";
import { createForeman, type Foreman, type RunRequest } from "./index.ts";
import { createFakePorts, type FakeSkillSource } from "./fakes/index.ts";

// Factory Runs get their Skills: when a Run starts, the enabled Factory skills
// aimed at its kind, Roles and Lens go with it (never an Assistant skill), at the versions
// they had then, for the runner to copy into its sandbox as the `library`
// plugin. Nothing about them is added to the prompt.

const TARGET_REPO = "kobikis/example-app";

function skillMd(name: string): string {
  return `---\nname: ${name}\ndescription: The ${name} Skill. Use when it fits.\n---\n\n# ${name}\n`;
}

/** Adds a Factory skill from (fake) GitHub, aims it and, unless `enabled` is false, turns it on. Returns its version. */
async function librarySkill(foreman: Foreman, github: FakeSkillSource, name: string, factory: string[], enabled = true): Promise<string> {
  const link = `https://github.com/acme/skills/tree/main/${name}`;
  const commit = github.publish(link, { "SKILL.md": skillMd(name), "reference/notes.md": `# Notes for ${name}\n` });
  const added = await foreman.skills.add("factory", { kind: "github", link, commit });
  if (!added.ok) throw new Error(added.error);
  const aimed = await foreman.skills.aim("factory", name, factory);
  if (!aimed.ok) throw new Error(aimed.error);
  if (enabled) await foreman.skills.setEnabled("factory", name, true);
  return commit;
}

/** The Skill names a Run's request carries, sorted. */
function skillNames(request: RunRequest): string[] {
  return (request.skills ?? []).map((skill) => skill.name).sort();
}

/** A factory whose library holds a Skill for each kind of Run, one for everyone, and a disabled one. */
async function factoryWithLibrary() {
  const ports = createFakePorts({ now: new Date("2026-12-09T10:00:00Z") });
  const foreman = createForeman(ports);
  const github = ports.skillSource;
  const versions: Record<string, string> = {};
  for (const [name, audience, enabled] of [
    ["house-style", ["everyone"], true],
    ["spec-conventions", ["pm"], true],
    ["api-checklist", ["backend"], true],
    ["build-habits", ["implementer"], true],
    ["review-checklist", ["reviewer"], true],
    ["threat-model", ["security"], true],
    ["boot-check", ["verifier"], true],
    ["ui-polish", ["frontend"], true],
    ["switched-off", ["everyone"], false],
  ] as const) {
    versions[name] = await librarySkill(foreman, github, name, [...audience], enabled);
  }
  return { ports, foreman, github, versions };
}

/** Takes the factory's Order through the PM's Runs to one backend Ticket, rated as given, whose Implementer is at work. */
async function building(context: Awaited<ReturnType<typeof factoryWithLibrary>>, rating: Record<string, unknown> = { risk: "low" }) {
  const { ports, foreman } = context;
  const started = await foreman.execute({ type: "StartOrder", request: "Add sign-in", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Sign-in\n\nSign in with a password.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const tickets = [{ key: "T1", title: "Sign-in form", body: "1. A form that signs the owner in.", roles: ["backend"], blockedBy: [], ...rating }];
  await ports.agentRunner.finish("run-3", ["```json", JSON.stringify(tickets), "```"].join("\n"));
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  const request = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)!.request;
  return { order, request };
}

describe("a factory Run gets the enabled Skills aimed at it", () => {
  it("the PM's Runs get the PM's Skills and everyone's, with every file, and nothing else", async () => {
    const context = await factoryWithLibrary();
    const { request } = await building(context);

    for (const runId of ["run-1", "run-2", "run-3"]) expect(skillNames(request(runId))).toEqual(["house-style", "spec-conventions"]);
    const pmSkill = request("run-1").skills!.find((skill) => skill.name === "spec-conventions")!;
    expect(pmSkill.version).toBe(context.versions["spec-conventions"]);
    expect(pmSkill.files.map((file) => [file.path, new TextDecoder().decode(file.bytes)])).toEqual([
      ["SKILL.md", skillMd("spec-conventions")],
      ["reference/notes.md", "# Notes for spec-conventions\n"],
    ]);
  });

  it("a backend Implementer gets the Implementers', backend's and everyone's Skills: not a Reviewer's, a Lens's, another Role's or a disabled one", async () => {
    const context = await factoryWithLibrary();
    const { order, request } = await building(context);

    const implementer = order().tickets[0]!.runId!;
    expect(skillNames(request(implementer))).toEqual(["api-checklist", "build-habits", "house-style"]);
  });

  it("a Reviewer gets the Reviewers' and its Role's Skills, and a Lens its own as well", async () => {
    const context = await factoryWithLibrary();
    const { ports } = context;
    const { order } = await building(context, { risk: "high" });

    await ports.agentRunner.finish(order().tickets[0]!.runId!, "Added the form.", { branch: "b", commits: ["abc"] });

    const reviewers = Object.fromEntries(
      ports.agentRunner.runs.filter((run) => run.request.readOnly === true).map((run) => [run.request.role, skillNames(run.request)]),
    );
    expect(reviewers.backend).toEqual(["api-checklist", "house-style", "review-checklist"]);
    expect(reviewers.security).toEqual(["house-style", "review-checklist", "threat-model"]);
    expect(reviewers.doubt).toEqual(["house-style", "review-checklist"]);
  });

  it("never gets an Assistant skill: the same Skill in both libraries reaches a Run as its Factory copy, at that copy's version", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-09T10:00:00Z") });
    const foreman = createForeman(ports);
    const link = "https://github.com/acme/skills/tree/main/trip-planner";
    const assistantOnly = "https://github.com/acme/skills/tree/main/packing-list";
    const older = ports.skillSource.publish(link, { "SKILL.md": skillMd("trip-planner") });
    await foreman.skills.add("assistant", { kind: "github", link, commit: older });
    await foreman.skills.setEnabled("assistant", "trip-planner", true);
    const packing = ports.skillSource.publish(assistantOnly, { "SKILL.md": skillMd("packing-list") });
    await foreman.skills.add("assistant", { kind: "github", link: assistantOnly, commit: packing });
    await foreman.skills.setEnabled("assistant", "packing-list", true);
    const newer = ports.skillSource.publish(link, { "SKILL.md": `${skillMd("trip-planner")}\nFor factory agents.\n` });
    await foreman.skills.add("factory", { kind: "github", link, commit: newer });
    await foreman.skills.aim("factory", "trip-planner", ["pm"]);
    await foreman.skills.setEnabled("factory", "trip-planner", true);

    await foreman.execute({ type: "StartOrder", request: "Add sign-in", targetRepo: TARGET_REPO });

    const given = ports.agentRunner.runs[0]!.request.skills!;
    expect(given.map((skill) => [skill.name, skill.version])).toEqual([["trip-planner", newer]]);
    expect(new TextDecoder().decode(given[0]!.files[0]!.bytes)).toContain("For factory agents.");
  });

  it("hands a Run each file's executable bit as the Brain keeps it", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-09T10:00:00Z") });
    const foreman = createForeman(ports);
    const link = "https://github.com/acme/skills/tree/main/fetcher";
    const commit = ports.skillSource.publish(link, { "SKILL.md": skillMd("fetcher"), "tools/fetch": { text: "curl example.com\n", executable: true } });
    expect((await foreman.skills.add("factory", { kind: "github", link, commit })).ok).toBe(true);
    await foreman.skills.aim("factory", "fetcher", ["pm"]);
    await foreman.skills.setEnabled("factory", "fetcher", true);

    await foreman.execute({ type: "StartOrder", request: "Add sign-in", targetRepo: TARGET_REPO });

    const files = ports.agentRunner.runs[0]!.request.skills![0]!.files;
    expect(files.find((file) => file.path === "tools/fetch")).toMatchObject({ executable: true });
    expect(files.find((file) => file.path === "SKILL.md")!.executable).not.toBe(true);
  });

  it("records each Skill's name and version on the Run, as every Surface sees it", async () => {
    const context = await factoryWithLibrary();
    const { order } = await building(context);

    const implementer = order().runs.find((run) => run.id === order().tickets[0]!.runId)!;
    expect(implementer.skills).toEqual([
      { name: "api-checklist", version: context.versions["api-checklist"] },
      { name: "build-habits", version: context.versions["build-habits"] },
      { name: "house-style", version: context.versions["house-style"] },
    ]);
  });

  it("a Run nothing is aimed at gets no Skills, and the Run records none", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);
    await librarySkill(foreman, ports.skillSource, "ui-polish", ["frontend"]);

    await foreman.execute({ type: "StartOrder", request: "Add sign-in", targetRepo: TARGET_REPO });

    expect(ports.agentRunner.runs[0]!.request.skills).toBeUndefined();
    expect(foreman.orders()[0]!.runs[0]!.skills).toBeUndefined();
  });
});

describe("a Run's Skills are available, never forced", () => {
  it("adds nothing to the prompt: no slash command for a library Skill, and the Built-in skill's prompt as it was", async () => {
    const withLibrary = await factoryWithLibrary();
    await withLibrary.foreman.execute({ type: "StartOrder", request: "Add sign-in", targetRepo: TARGET_REPO });
    const bare = createFakePorts({ now: new Date("2026-12-09T10:00:00Z") });
    await createForeman(bare).execute({ type: "StartOrder", request: "Add sign-in", targetRepo: TARGET_REPO });

    const prompt = withLibrary.ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toBe(bare.agentRunner.runs[0]!.request.prompt);
    expect(prompt).toMatch(/^\/mattpocock-skills:grill-with-docs /);
    expect(prompt).not.toContain("library:");
  });
});

describe("a Run keeps the Skill versions it started with", () => {
  it("an update or a removal mid-Run reaches only the Runs that start after it", async () => {
    const context = await factoryWithLibrary();
    const { ports, foreman, github, versions } = context;
    const { order, request } = await building(context);
    const implementer = order().tickets[0]!.runId!;
    const link = "https://github.com/acme/skills/tree/main/api-checklist";
    const newer = github.publish(link, { "SKILL.md": skillMd("api-checklist").replace("# api-checklist", "# api-checklist, revised") });

    const updated = await foreman.skills.approveUpdate("factory", "api-checklist", { kind: "github", link, commit: newer });
    expect(updated.ok).toBe(true);
    expect((await foreman.skills.remove("factory", "build-habits")).ok).toBe(true);

    const started = request(implementer).skills!;
    expect(started.find((skill) => skill.name === "api-checklist")!.version).toBe(versions["api-checklist"]);
    expect(new TextDecoder().decode(started.find((skill) => skill.name === "api-checklist")!.files[0]!.bytes)).not.toContain("revised");
    expect(started.map((skill) => skill.name)).toContain("build-habits");
    expect(order().runs.find((run) => run.id === implementer)!.skills).toContainEqual({ name: "api-checklist", version: versions["api-checklist"] });

    await ports.agentRunner.finish(implementer, "Added the form.", { branch: "b", commits: ["abc"] });
    const reviewer = ports.agentRunner.runs.find((run) => run.request.readOnly === true)!;
    const checklist = reviewer.request.skills!.find((skill) => skill.name === "api-checklist")!;
    expect(checklist.version).toBe(newer);
    expect(checklist.files.map((file) => file.path)).toEqual(["SKILL.md"]);
    expect(new TextDecoder().decode(checklist.files[0]!.bytes)).toContain("# api-checklist, revised");
  });

  it("a change to the library mid-Run reaches only the Runs that start after it", async () => {
    const context = await factoryWithLibrary();
    const { ports, foreman } = context;
    const { order, request } = await building(context);
    const implementer = order().tickets[0]!.runId!;
    const before = request(implementer).skills;

    await foreman.skills.setEnabled("factory", "house-style", false);
    await foreman.skills.aim("factory", "ui-polish", ["everyone"]);

    expect(request(implementer).skills).toBe(before);
    expect(order().runs.find((run) => run.id === implementer)!.skills!.map((skill) => skill.name)).toContain("house-style");
    await ports.agentRunner.finish(implementer, "Added the form.", { branch: "b", commits: ["abc"] });
    const reviewer = ports.agentRunner.runs.find((run) => run.request.readOnly === true)!;
    expect(skillNames(reviewer.request)).toEqual(["api-checklist", "review-checklist", "ui-polish"]);
  });
});

describe("a Run's Skills used", () => {
  it("each library Skill the Run loads is added once, with the version it started with, and every Surface and the event log hear of it", async () => {
    const context = await factoryWithLibrary();
    const { ports, foreman, github, versions } = context;
    const { order } = await building(context);
    const implementer = order().tickets[0]!.runId!;
    const heard: string[] = [];
    foreman.subscribe((event) => {
      if (event.type === "RunProgressed" && event.skill) heard.push(`${event.runId} ${event.skill.name}@${event.skill.version}`);
    });
    // An update mid-Run reaches only later Runs: what it used is the version it started with.
    const link = "https://github.com/acme/skills/tree/main/api-checklist";
    await foreman.skills.approveUpdate("factory", "api-checklist", { kind: "github", link, commit: github.publish(link, { "SKILL.md": skillMd("api-checklist") }) });

    await ports.agentRunner.progress(implementer, { kind: "skillLoaded", name: "api-checklist" });
    await ports.agentRunner.progress(implementer, { kind: "skillLoaded", name: "house-style" });
    await ports.agentRunner.progress(implementer, { kind: "skillLoaded", name: "api-checklist" });

    const run = () => order().runs.find((candidate) => candidate.id === implementer)!;
    expect(run().skillsUsed).toEqual([
      { name: "api-checklist", version: versions["api-checklist"] },
      { name: "house-style", version: versions["house-style"] },
    ]);
    expect(heard).toEqual([`${implementer} api-checklist@${versions["api-checklist"]}`, `${implementer} house-style@${versions["house-style"]}`]);
    const logged = (await ports.eventLog.read()).filter((record) => record.type === "RunProgressed" && record.payload.skill !== undefined);
    expect(logged.map((record) => [record.runId, record.payload.skill])).toEqual([
      [implementer, { name: "api-checklist", version: versions["api-checklist"] }],
      [implementer, { name: "house-style", version: versions["house-style"] }],
    ]);
    // Loading a Skill is no entry of its own in the activity stream: the Skill tool call is.
    expect(run().activity ?? []).toEqual([]);
  });

  it("a Skill the Run wasn't given is never recorded, and a Run that loads none has no Skills used", async () => {
    const context = await factoryWithLibrary();
    const { ports } = context;
    const { order } = await building(context);
    const implementer = order().tickets[0]!.runId!;

    await ports.agentRunner.progress(implementer, { kind: "skillLoaded", name: "review-checklist" });
    await ports.agentRunner.progress(implementer, { kind: "skillLoaded", name: "made-up" });

    expect(order().runs.find((run) => run.id === implementer)!.skillsUsed).toBeUndefined();
    expect(order().runs.find((run) => run.id === "run-1")!.skillsUsed).toBeUndefined();
  });
});

describe("a factory Run when the Skill Library can't be read", () => {
  it("fails, saying why, rather than start without its Skills", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-09T10:00:00Z") });
    const foreman = createForeman(ports);
    ports.brainStore.listFiles = async () => {
      throw new Error("The Brain is not a git repository.");
    };
    const heard: string[] = [];
    foreman.subscribe((event) => {
      if (event.type === "RunFailed") heard.push(event.reason);
    });

    const started = await foreman.execute({ type: "StartOrder", request: "Add sign-in", targetRepo: TARGET_REPO });
    if (!started.ok) throw new Error(started.error);

    const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
    await vi.waitFor(() => expect(order().runs[0]?.status).toBe("Failed"));
    expect(ports.agentRunner.runs).toEqual([]);
    expect(order().runs[0]!.failure).toBe("Couldn't read the Skill Library: The Brain is not a git repository.");
    expect(heard).toEqual(["Couldn't read the Skill Library: The Brain is not a git repository."]);
  });
});

describe("a factory Run while the owner changes the Skill Library", () => {
  it("starts without waiting for a Skill being added or updated from a GitHub that hasn't answered yet", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-09T10:00:00Z") });
    const foreman = createForeman(ports);
    const github = ports.skillSource;
    await librarySkill(foreman, github, "house-style", ["everyone"]);
    const link = "https://github.com/acme/skills/tree/main/api-checklist";
    const commit = github.publish(link, { "SKILL.md": skillMd("api-checklist") });
    const newer = github.publish("https://github.com/acme/skills/tree/main/house-style", { "SKILL.md": `${skillMd("house-style")}\nNewer.\n` });

    const release = github.hold();
    const adding = foreman.skills.add("factory", { kind: "github", link, commit });
    const updating = foreman.skills.approveUpdate("factory", "house-style", { kind: "github", link: "", commit: newer });
    const started = await foreman.execute({ type: "StartOrder", request: "Add sign-in", targetRepo: TARGET_REPO });
    if (!started.ok) throw new Error(started.error);

    expect(ports.agentRunner.runs).toHaveLength(1);
    expect(skillNames(ports.agentRunner.runs[0]!.request)).toEqual(["house-style"]);
    release();
    expect((await adding).ok).toBe(true);
    expect((await updating).ok).toBe(true);
  });

  it("refuses the second of two Skills with the same name added at once", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);
    const first = "https://github.com/acme/skills/tree/main/house-style";
    const second = "https://github.com/other/skills/tree/main/house-style";
    const firstCommit = ports.skillSource.publish(first, { "SKILL.md": skillMd("house-style") });
    const secondCommit = ports.skillSource.publish(second, { "SKILL.md": skillMd("house-style") });

    const release = ports.skillSource.hold();
    const both = Promise.all([
      foreman.skills.add("factory", { kind: "github", link: first, commit: firstCommit }),
      foreman.skills.add("factory", { kind: "github", link: second, commit: secondCommit }),
    ]);
    release();
    const [a, b] = await both;

    expect(a.ok).toBe(true);
    expect(b).toMatchObject({ ok: false, error: expect.stringMatching(/already has a Skill called house-style/) });
    expect((await foreman.skills.list()).factory.map((skill) => skill.source)).toMatchObject([{ repo: "acme/skills" }]);
  });
});
