import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { GitBrainStore } from "@software-factory/brain-git";
import { createForeman } from "@software-factory/foreman";
import { createFakePorts, FakeSkillSource } from "@software-factory/foreman/fakes";
import { zipArchive, type ZipEntry } from "@software-factory/foreman/testing";
import { afterAll, describe, expect, it, vi } from "vitest";
import { skillsApi } from "./skills";

// The Skill Library through its web API (Settings → Skills), on a real git
// Brain in a temp folder and a fake GitHub. That the routes refuse anyone but
// the owner is the login's job (proxy.ts), tested end to end in skills.spec.ts.

// Every test commits to a real git Brain, some of them a dozen times, which
// is slow when the whole suite runs at once.
vi.setConfig({ testTimeout: 30_000 });

const run = promisify(execFile);
const roots: string[] = [];

afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const TRIP = "https://github.com/acme/skills/tree/main/trip-planner";
const TRIP_COMMIT = "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TRIP_SKILL = "---\nname: trip-planner\ndescription: Plans a trip day by day. Use when the owner asks for an itinerary.\n---\n\n# Trip planner\n";

async function factory() {
  const root = await mkdtemp(join(tmpdir(), "sf-skills-test-"));
  roots.push(root);
  const brainPath = join(root, "brain");
  const github = new FakeSkillSource();
  github.publish(TRIP, { "SKILL.md": TRIP_SKILL, "reference/cities.md": "# Cities\n" }, TRIP_COMMIT);
  const brain = new GitBrainStore({ path: brainPath });
  const foreman = createForeman({ ...createFakePorts(), brainStore: brain, skillSource: github });
  const api = skillsApi(() => foreman.skills);
  const log = async () => (await run("git", ["log", "--format=%s"], { cwd: brainPath })).stdout.trim().split("\n");
  return { api, github, foreman, brain, brainPath, log };
}

function post(body: unknown): Request {
  return new Request("http://factory.test/api/skills", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

async function json(response: Response | Promise<Response>): Promise<{ status: number; body: any }> {
  const settled = await response;
  return { status: settled.status, body: await settled.json() };
}

async function added(api: ReturnType<typeof skillsApi>, link = TRIP) {
  const review = await json(api.review(post({ link })));
  expect(review.status).toBe(200);
  return json(api.add(post({ link, commit: review.body.review.version })));
}

describe("Settings → Skills lists the library", () => {
  it("shows the Built-in skills, the process skills locked and always on with the reason", async () => {
    const { api } = await factory();

    const { status, body } = await json(api.list());

    expect(status).toBe(200);
    expect(body.skills).toEqual([]);
    const tdd = body.builtIns.find((skill: { name: string }) => skill.name === "tdd");
    expect(tdd).toMatchObject({ kind: "process", enabled: true, locked: true });
    expect(tdd.why).toMatch(/Always on: the Foreman starts Runs with it/);
    expect(body.builtIns.filter((skill: { kind: string }) => skill.kind === "process").map((skill: { name: string }) => skill.name)).toEqual([
      "grill-with-docs",
      "to-spec",
      "to-tickets",
      "tdd",
      "code-review",
      "retro",
      "setup-matt-pocock-skills",
    ]);
    expect(body.builtIns.filter((skill: { kind: string }) => skill.kind === "role-pack").map((skill: { name: string }) => skill.name).sort()).toEqual([
      "codebase-design",
      "diagnosing-bugs",
      "domain-modeling",
      "prototype",
    ]);
  });
});

describe("adding a Skill from GitHub", () => {
  it("reviews the Skill without saving it: name, description, source, commit and every file", async () => {
    const { api, log } = await factory();

    const { status, body } = await json(api.review(post({ link: TRIP })));

    expect(status).toBe(200);
    expect(body.review).toEqual({
      name: "trip-planner",
      description: "Plans a trip day by day. Use when the owner asks for an itinerary.",
      version: TRIP_COMMIT,
      source: { kind: "github", repo: "acme/skills", path: "trip-planner", commit: TRIP_COMMIT, url: `https://github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner` },
      files: [
        { path: "SKILL.md", size: TRIP_SKILL.length, runsCode: false },
        { path: "reference/cities.md", size: 9, runsCode: false },
      ],
      runsCode: false,
      skipped: [],
    });
    expect(await log()).toEqual(["Start the Brain"]);
  });

  it("flags every file that would run: a script extension, a shebang or an executable bit", async () => {
    const { api, github } = await factory();
    const link = "https://github.com/acme/skills/tree/main/release-notes";
    github.publish(link, {
      "SKILL.md": "---\nname: release-notes\ndescription: Writes release notes.\n---\n",
      "scripts/collect.py": "print('hi')\n",
      "bin/collect": "#!/bin/sh\necho hi\n",
      "tools/run": { text: "binary-ish", executable: true },
      "template.md": "# Notes\n",
    });

    const { body } = await json(api.review(post({ link })));

    expect(body.review.runsCode).toBe(true);
    expect(Object.fromEntries(body.review.files.map((file: { path: string; runsCode: boolean }) => [file.path, file.runsCode]))).toEqual({
      "SKILL.md": false,
      "bin/collect": true,
      "scripts/collect.py": true,
      "template.md": false,
      "tools/run": true,
    });
  });

  it("refuses a link with no SKILL.md, saying what it found", async () => {
    const { api, github } = await factory();
    const link = "https://github.com/acme/notes";
    github.publish(link, { "README.md": "# Notes\n", "docs/a.md": "a\n" });

    const { status, body } = await json(api.review(post({ link })));

    expect(status).toBe(400);
    expect(body.error).toMatch(/No SKILL\.md/);
    expect(body.error).toContain("README.md");
    expect(body.error).toContain("docs/a.md");
  });

  it("refuses a link with several SKILL.md files, listing them", async () => {
    const { api, github } = await factory();
    const link = "https://github.com/acme/skills";
    github.publish(link, {
      "trip-planner/SKILL.md": TRIP_SKILL,
      "release-notes/SKILL.md": "---\nname: release-notes\ndescription: x\n---\n",
    });

    const { status, body } = await json(api.review(post({ link })));

    expect(status).toBe(400);
    expect(body.error).toMatch(/several SKILL\.md/);
    expect(body.error).toContain("trip-planner/SKILL.md");
    expect(body.error).toContain("release-notes/SKILL.md");
  });

  it("finds the one SKILL.md in a repo, whatever folder it is in", async () => {
    const { api, github } = await factory();
    const link = "https://github.com/acme/one-skill";
    github.publish(link, { "README.md": "# Repo\n", "skills/trip-planner/SKILL.md": TRIP_SKILL, "skills/trip-planner/notes.md": "n\n" });

    const { body } = await json(api.review(post({ link })));

    expect(body.review.name).toBe("trip-planner");
    expect(body.review.source.path).toBe("skills/trip-planner");
    expect(body.review.files.map((file: { path: string }) => file.path)).toEqual(["SKILL.md", "notes.md"]);
  });

  it.each([
    ["more than 200 files", Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`ref/${index}.md`, "x"])), /201 files.*at most 200/],
    ["more than 1 MB", { "big.md": "x".repeat(1024 * 1024) }, /at most 1 MB/],
  ])("refuses a Skill with %s, saying why", async (_, extra, reason) => {
    const { api, github } = await factory();
    const link = "https://github.com/acme/skills/tree/main/huge";
    github.publish(link, { "SKILL.md": "---\nname: huge\ndescription: Too big.\n---\n", ...extra });

    const { status, body } = await json(api.review(post({ link })));

    expect(status).toBe(400);
    expect(body.error).toMatch(reason);
  });

  it("refuses a name a Built-in skill has", async () => {
    const { api, github } = await factory();
    const link = "https://github.com/acme/skills/tree/main/my-tdd";
    github.publish(link, { "SKILL.md": "---\nname: tdd\ndescription: My own TDD.\n---\n" });

    const { status, body } = await json(api.review(post({ link })));

    expect(status).toBe(400);
    expect(body.error).toMatch(/Built-in skill is already called tdd/);
  });

  it("refuses a name the library already has", async () => {
    const { api, github } = await factory();
    await added(api);
    const link = "https://github.com/someone/else/tree/main/trip";
    github.publish(link, { "SKILL.md": TRIP_SKILL });

    const review = await json(api.review(post({ link })));
    const add = await json(api.add(post({ link, commit: github.latest(link) })));

    expect(review.status).toBe(400);
    expect(review.body.error).toMatch(/library already has a Skill called trip-planner/);
    expect(add.status).toBe(400);
  });

  it("refuses a SKILL.md without a name or description, or with a name agents can't call", async () => {
    const { api, github } = await factory();
    const cases = {
      "no-name": ["---\ndescription: x\n---\n", /no name/],
      "no-description": ["---\nname: no-description\n---\n", /no description/],
      "bad-name": ["---\nname: Bad Name\ndescription: x\n---\n", /lowercase letters, digits and hyphens/],
    } as const;
    for (const [folder, [skill, reason]] of Object.entries(cases)) {
      const link = `https://github.com/acme/skills/tree/main/${folder}`;
      github.publish(link, { "SKILL.md": skill });

      const { status, body } = await json(api.review(post({ link })));

      expect(status, folder).toBe(400);
      expect(body.error, folder).toMatch(reason);
    }
  });

  it("saves the Skill disabled and for nobody, at the reviewed commit, in one Brain commit naming it, its version and its source", async () => {
    const { api, brainPath, log } = await factory();

    const { status, body } = await added(api);

    expect(status).toBe(200);
    expect(body.skill).toMatchObject({
      name: "trip-planner",
      version: TRIP_COMMIT,
      enabled: false,
      audience: { factory: [], assistant: false },
    });
    expect(await log()).toEqual([
      `Add Skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner), disabled and for nobody`,
      "Start the Brain",
    ]);
    expect(await readFile(join(brainPath, "skills/trip-planner/SKILL.md"), "utf8")).toBe(TRIP_SKILL);
    expect(await readFile(join(brainPath, "skills/trip-planner/reference/cities.md"), "utf8")).toBe("# Cities\n");
    const listed = await json(api.list());
    expect(listed.body.skills).toEqual([body.skill]);
  });

  it("saves the commit the owner reviewed, even when the branch has moved on since", async () => {
    const { api, github, brainPath } = await factory();
    const review = await json(api.review(post({ link: TRIP })));
    github.publish(TRIP, { "SKILL.md": TRIP_SKILL.replace("day by day", "hour by hour") }, "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");

    const { body } = await json(api.add(post({ link: TRIP, commit: review.body.review.version })));

    expect(body.skill.version).toBe(TRIP_COMMIT);
    expect(await readFile(join(brainPath, "skills/trip-planner/SKILL.md"), "utf8")).toBe(TRIP_SKILL);
  });

  it("refuses to save without the reviewed commit", async () => {
    const { api, log } = await factory();
    await api.list();

    const { status, body } = await json(api.add(post({ link: TRIP })));

    expect(status).toBe(400);
    expect(body.error).toMatch(/Review the Skill first/);
    expect(await log()).toEqual(["Start the Brain"]);
  });

  it("refuses anything but JSON", async () => {
    const { api } = await factory();

    const response = await api.review(new Request("http://factory.test/api/skills/review", { method: "POST", body: "link=x" }));

    expect(response.status).toBe(415);
  });
});

describe("adding a Skill by upload", () => {
  const base64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString("base64");
  const zip = (entries: ZipEntry[]) => ({ zip: base64(zipArchive(entries)) });
  const folder = (files: Record<string, string>) => ({ files: Object.entries(files).map(([path, content]) => ({ path, content: base64(content) })) });

  it("unpacks a zip on the factory's side and reviews it: every file shown, scripts flagged, identified by its content hash", async () => {
    const { api, log } = await factory();
    const upload = zip([
      { name: "trip-planner/" },
      { name: "trip-planner/SKILL.md", content: TRIP_SKILL },
      { name: "trip-planner/reference/cities.md", content: "# Cities\n", method: "store" },
      { name: "trip-planner/scripts/fares", content: "fares\n", mode: 0o100755 },
    ]);

    const { status, body } = await json(api.review(post({ upload })));

    expect(status).toBe(200);
    expect(body.review).toMatchObject({
      name: "trip-planner",
      description: "Plans a trip day by day. Use when the owner asks for an itinerary.",
      source: { kind: "upload", hash: body.review.version },
      files: [
        { path: "SKILL.md", size: TRIP_SKILL.length, runsCode: false },
        { path: "reference/cities.md", size: 9, runsCode: false },
        { path: "scripts/fares", size: 6, runsCode: true },
      ],
      runsCode: true,
      skipped: [],
    });
    expect(body.review.version).toMatch(/^[0-9a-f]{64}$/);
    expect(await log()).toEqual(["Start the Brain"]);
  });

  it.each([
    ["a link", { name: "trip-planner/notes.md", content: "/etc/passwd", mode: 0o120777 }, /link, "trip-planner\/notes\.md"/],
    ["an absolute path", { name: "/trip-planner/notes.md", content: "x" }, /absolute path, "\/trip-planner\/notes\.md"/],
    ["a Windows absolute path", { name: "C:\\skills\\notes.md", content: "x" }, /absolute path/],
    ["a .. path", { name: "trip-planner/../../notes.md", content: "x" }, /path with "\.\.", "trip-planner\/\.\.\/\.\.\/notes\.md"/],
    ["a .. path with backslashes", { name: "trip-planner\\..\\notes.md", content: "x" }, /"\.\."/],
  ])("refuses a zip with %s, saying why, and saves nothing", async (_, bad, reason) => {
    const { api, log } = await factory();
    await api.list();
    const upload = zip([{ name: "trip-planner/SKILL.md", content: TRIP_SKILL }, bad]);

    const review = await json(api.review(post({ upload })));
    const add = await json(api.add(post({ upload, hash: "0".repeat(64) })));

    expect(review.status).toBe(400);
    expect(review.body.error).toMatch(reason);
    expect(add.status).toBe(400);
    expect(add.body.error).toMatch(reason);
    expect(await log()).toEqual(["Start the Brain"]);
  });

  it("refuses an upload too big to be a Skill before reading it all, whether or not it says its size, and takes a 4 MB zip", async () => {
    const { api, foreman } = await factory();
    const review = vi.spyOn(foreman.skills, "review");
    const huge = JSON.stringify({ upload: { zip: "A".repeat(9 * 1024 * 1024) } });
    const streamed = (body: string) =>
      new Request("http://factory.test/api/skills/review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: new Blob([body]).stream(),
        duplex: "half",
      } as RequestInit);
    const said = new Request("http://factory.test/api/skills/review", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(huge.length) },
      body: huge,
    });

    const unsaid = await json(api.review(streamed(huge)));
    const declared = await json(api.add(said));
    const fourMegabytes = await json(api.review(streamed(JSON.stringify({ upload: { zip: base64(new Uint8Array(4 * 1024 * 1024)) } }))));

    for (const refused of [unsaid, declared]) {
      expect(refused.status).toBe(413);
      expect(refused.body.error).toMatch(/too big/);
    }
    expect(fourMegabytes.status).toBe(400);
    expect(fourMegabytes.body.error).toMatch(/isn't a zip/);
    expect(review).toHaveBeenCalledTimes(1);
  });

  it("refuses an upload that isn't a zip, or a damaged one", async () => {
    const { api } = await factory();
    const damaged = zipArchive([{ name: "SKILL.md", content: TRIP_SKILL }]);
    damaged[40] = damaged[40]! ^ 0xff;

    const notZip = await json(api.review(post({ upload: { zip: base64("just text") } })));
    const broken = await json(api.review(post({ upload: { zip: base64(damaged) } })));

    expect(notZip.status).toBe(400);
    expect(notZip.body.error).toMatch(/isn't a zip/);
    expect(broken.status).toBe(400);
    expect(broken.body.error).toMatch(/SKILL\.md/);
  });

  it("reviews an uploaded folder the same way, keeping only the folder of its one SKILL.md", async () => {
    const { api } = await factory();

    const { status, body } = await json(
      api.review(post({ upload: folder({ "trip-planner/SKILL.md": TRIP_SKILL, "trip-planner/reference/cities.md": "# Cities\n", "trip-planner/.DS_Store": "x" }) })),
    );

    expect(status).toBe(200);
    expect(body.review.files.map((file: { path: string }) => file.path)).toEqual(["SKILL.md", "reference/cities.md"]);
    expect(body.review.skipped).toEqual([".DS_Store"]);
    expect(body.review.runsCode).toBe(false);
  });

  it("knows the same files by the same content hash, however they were uploaded", async () => {
    const { api } = await factory();

    const fromZip = await json(api.review(post({ upload: zip([{ name: "trip-planner/SKILL.md", content: TRIP_SKILL }, { name: "trip-planner/reference/cities.md", content: "# Cities\n" }]) })));
    const fromFolder = await json(api.review(post({ upload: folder({ "reference/cities.md": "# Cities\n", "SKILL.md": TRIP_SKILL }) })));
    const changed = await json(api.review(post({ upload: folder({ "reference/cities.md": "# Towns\n", "SKILL.md": TRIP_SKILL }) })));

    expect(fromZip.body.review.version).toBe(fromFolder.body.review.version);
    expect(changed.body.review.version).not.toBe(fromZip.body.review.version);
  });

  it("refuses an upload with no SKILL.md, or with several, saying what it found", async () => {
    const { api } = await factory();

    const none = await json(api.review(post({ upload: folder({ "notes/README.md": "# Notes\n" }) })));
    const several = await json(api.review(post({ upload: zip([{ name: "a/SKILL.md", content: TRIP_SKILL }, { name: "b/SKILL.md", content: TRIP_SKILL }]) })));

    expect(none.status).toBe(400);
    expect(none.body.error).toMatch(/No SKILL\.md in the upload\. Found notes\/README\.md/);
    expect(several.status).toBe(400);
    expect(several.body.error).toMatch(/several SKILL\.md files in the upload: a\/SKILL\.md, b\/SKILL\.md/);
  });

  it.each([
    ["more than 200 files", Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`ref/${index}.md`, "x"])), /201 files.*at most 200/],
    ["more than 1 MB", { "big.md": "x".repeat(1024 * 1024) }, /at most 1 MB/],
    ["a Built-in skill's name", {}, /Built-in skill is already called tdd/, "tdd"],
    ["a name agents can't call", {}, /lowercase letters, digits and hyphens/, "Trip Planner"],
  ])("refuses a zip with %s, as for a GitHub Skill", async (_, extra, reason, name = "huge") => {
    const { api } = await factory();
    const entries: ZipEntry[] = Object.entries({ "SKILL.md": `---\nname: ${name}\ndescription: Too much.\n---\n`, ...extra }).map(([path, content]) => ({ name: path, content }));

    const { status, body } = await json(api.review(post({ upload: zip(entries) })));

    expect(status).toBe(400);
    expect(body.error).toMatch(reason);
  });

  it("refuses a name the library already has, whichever way it came", async () => {
    const { api } = await factory();
    await added(api);

    const { status, body } = await json(api.review(post({ upload: folder({ "SKILL.md": TRIP_SKILL }) })));

    expect(status).toBe(400);
    expect(body.error).toMatch(/library already has a Skill called trip-planner/);
  });

  it("saves an upload disabled and for nobody, in one Brain commit recording it as uploaded with its content hash", async () => {
    const { api, brainPath, log } = await factory();
    const upload = zip([
      { name: "trip-planner/SKILL.md", content: TRIP_SKILL },
      { name: "trip-planner/reference/cities.md", content: "# Cities\n" },
      { name: "__MACOSX/trip-planner/._SKILL.md", content: "junk" },
    ]);
    const review = await json(api.review(post({ upload })));
    const hash = review.body.review.version;

    const { status, body } = await json(api.add(post({ upload, hash })));

    expect(status).toBe(200);
    expect(body.skill).toMatchObject({
      name: "trip-planner",
      version: hash,
      source: { kind: "upload", hash },
      enabled: false,
      audience: { factory: [], assistant: false },
      changed: { why: "Uploaded" },
    });
    expect(await log()).toEqual([
      `Add Skill trip-planner (version ${hash.slice(0, 7)}, uploaded, content hash sha256:${hash}), disabled and for nobody`,
      "Start the Brain",
    ]);
    expect(await readFile(join(brainPath, "skills/trip-planner/SKILL.md"), "utf8")).toBe(TRIP_SKILL);
    expect(await readFile(join(brainPath, "skills/trip-planner/reference/cities.md"), "utf8")).toBe("# Cities\n");
    expect((await json(api.list())).body.skills).toEqual([body.skill]);
  });

  it("keeps an uploaded Skill's source through later changes, each commit naming it as uploaded", async () => {
    const { api, log } = await factory();
    const upload = folder({ "SKILL.md": TRIP_SKILL });
    const hash = (await json(api.review(post({ upload })))).body.review.version;
    await api.add(post({ upload, hash }));
    const put = (body: unknown) => new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    await api.aim("trip-planner", put({ factory: ["pm"], assistant: true }));
    const { body } = await json(api.enable("trip-planner", put({ enabled: true })));

    expect(body.skill).toMatchObject({ enabled: true, source: { kind: "upload", hash }, audience: { factory: ["pm"], assistant: true } });
    expect((await log())[0]).toBe(`Enable Skill trip-planner (version ${hash.slice(0, 7)}, uploaded, content hash sha256:${hash})`);
  });

  it("refuses to save an upload without the content hash the owner reviewed, or with another one", async () => {
    const { api, log } = await factory();
    const upload = folder({ "SKILL.md": TRIP_SKILL });

    const missing = await json(api.add(post({ upload })));
    const other = await json(api.add(post({ upload, hash: "f".repeat(64) })));

    expect(missing.status).toBe(400);
    expect(missing.body.error).toMatch(/Review the Skill first: saving needs the content hash you reviewed/);
    expect(other.status).toBe(400);
    expect(other.body.error).toMatch(/not the f{64} you reviewed/);
    expect(await log()).toEqual(["Start the Brain"]);
  });
});

describe("who a Skill is for, and the Enable switch", () => {
  function put(body: unknown): Request {
    return new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }

  it("saves who the Skill is for in one Brain commit, keeping it disabled", async () => {
    const { api, log } = await factory();
    await added(api);

    const { status, body } = await json(api.aim("trip-planner", put({ factory: ["backend", "implementer"], assistant: true })));

    expect(status).toBe(200);
    expect(body.skill).toMatchObject({ enabled: false, audience: { factory: ["implementer", "backend"], assistant: true } });
    expect((await log())[0]).toBe(
      `Skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner) is now for Implementers, backend and the Assistant`,
    );
    expect((await json(api.list())).body.skills[0].audience).toEqual({ factory: ["implementer", "backend"], assistant: true });
  });

  it("takes everyone as the whole factory, and nobody as nobody", async () => {
    const { api, log } = await factory();
    await added(api);

    const everyone = await json(api.aim("trip-planner", put({ factory: ["pm", "everyone"], assistant: false })));
    const nobody = await json(api.aim("trip-planner", put({ factory: [], assistant: false })));

    expect(everyone.body.skill.audience.factory).toEqual(["everyone"]);
    expect(nobody.body.skill.audience).toEqual({ factory: [], assistant: false });
    expect((await log())[0]).toMatch(/is now for nobody$/);
  });

  it("refuses an audience it doesn't know", async () => {
    const { api } = await factory();
    await added(api);

    const { status, body } = await json(api.aim("trip-planner", put({ factory: ["marketing"], assistant: false })));

    expect(status).toBe(400);
    expect(body.error).toContain("marketing");
  });

  it("refuses the Assistant for a Skill with scripts: the Assistant has no shell", async () => {
    const { api, github, log } = await factory();
    const link = "https://github.com/acme/skills/tree/main/release-notes";
    github.publish(link, { "SKILL.md": "---\nname: release-notes\ndescription: Writes release notes.\n---\n", "collect.sh": "echo\n" });
    await added(api, link);
    const before = await log();

    const { status, body } = await json(api.aim("release-notes", put({ factory: ["implementer"], assistant: true })));

    expect(status).toBe(400);
    expect(body.error).toMatch(/has scripts/);
    expect(await log()).toEqual(before);
  });

  it("disables and enables a Skill in one Brain commit each, keeping its version and who it's for", async () => {
    const { api, log } = await factory();
    await added(api);
    await api.aim("trip-planner", put({ factory: ["reviewer"], assistant: false }));

    const enabled = await json(api.enable("trip-planner", put({ enabled: true })));
    const disabled = await json(api.enable("trip-planner", put({ enabled: false })));

    expect(enabled.body.skill).toMatchObject({ enabled: true, version: TRIP_COMMIT, audience: { factory: ["reviewer"], assistant: false } });
    expect(disabled.body.skill).toMatchObject({ enabled: false, version: TRIP_COMMIT, audience: { factory: ["reviewer"], assistant: false } });
    const [disable, enable] = await log();
    expect(enable).toBe(`Enable Skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner)`);
    expect(disable).toBe(`Disable Skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner)`);
  });

  it("answers 404 for a Skill the library doesn't have, and 400 for a switch that isn't true or false", async () => {
    const { api } = await factory();
    await added(api);

    expect((await api.enable("nope", put({ enabled: true }))).status).toBe(404);
    expect((await api.aim("nope", put({ factory: [], assistant: false }))).status).toBe(404);
    expect((await api.enable("trip-planner", put({ enabled: "yes" }))).status).toBe(400);
  });

  it("can't aim a Built-in skill", async () => {
    const { api } = await factory();

    expect((await api.aim("domain-modeling", put({ factory: ["everyone"], assistant: true }))).status).toBe(404);
  });
});

describe("the Enable switch on a Built-in skill", () => {
  const put = (body: unknown) => new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const builtIn = async (api: ReturnType<typeof skillsApi>, name: string) =>
    (await json(api.list())).body.builtIns.find((skill: { name: string }) => skill.name === name);

  it("lists the Role-pack skills enabled with a switch, and the process skills locked", async () => {
    const { api } = await factory();

    expect(await builtIn(api, "domain-modeling")).toMatchObject({ kind: "role-pack", enabled: true, locked: false });
    expect(await builtIn(api, "grill-with-docs")).toMatchObject({ kind: "process", enabled: true, locked: true });
  });

  it("disables and enables a Role-pack skill in one Brain commit each, saved in the Brain like any other Skill", async () => {
    const { api, brain, log } = await factory();
    await added(api);
    const before = await log();

    const disabled = await json(api.enable("domain-modeling", put({ enabled: false })));

    expect(disabled.status).toBe(200);
    expect(disabled.body.builtIn).toMatchObject({ name: "domain-modeling", enabled: false, locked: false });
    expect(await builtIn(api, "domain-modeling")).toMatchObject({ enabled: false, changed: { why: "Disabled" } });
    expect(await log()).toEqual([
      "Disable Built-in skill domain-modeling (from the sandbox image's mattpocock-skills plugin): out of the backend and data Implementers' Role packs",
      ...before,
    ]);
    expect(JSON.parse(new TextDecoder().decode(await brain.readFile("skills/domain-modeling.json")))).toMatchObject({ name: "domain-modeling", enabled: false });
    // It is no library Skill: the library lists only what the owner added.
    expect((await json(api.list())).body.skills.map((skill: { name: string }) => skill.name)).toEqual(["trip-planner"]);
    expect(await brain.listFiles("skills/domain-modeling")).toEqual([]);

    const enabled = await json(api.enable("domain-modeling", put({ enabled: true })));

    expect(enabled.body.builtIn).toMatchObject({ name: "domain-modeling", enabled: true });
    expect(await builtIn(api, "domain-modeling")).toMatchObject({ enabled: true });
    expect((await log())[0]).toBe(
      "Enable Built-in skill domain-modeling (from the sandbox image's mattpocock-skills plugin): back in the backend and data Implementers' Role packs",
    );
    expect(await log()).toHaveLength(before.length + 2);
  });

  it("refuses to disable a process skill, saying why, and changes nothing", async () => {
    const { api, log } = await factory();
    await added(api);
    const before = await log();

    const { status, body } = await json(api.enable("grill-with-docs", put({ enabled: false })));

    expect(status).toBe(400);
    expect(body.error).toBe(
      "grill-with-docs is a process skill, so it can't be disabled. Always on: the Foreman starts Runs with it (/mattpocock-skills:grill-with-docs), so every Order needs it.",
    );
    expect(await builtIn(api, "grill-with-docs")).toMatchObject({ enabled: true, locked: true });
    expect(await log()).toEqual(before);
  });

  it("can't remove a Built-in skill, disabled or not", async () => {
    const { api, log } = await factory();
    await api.enable("prototype", put({ enabled: false }));
    const before = await log();
    const remove = new Request("http://factory.test/api/skills/x", { method: "DELETE", headers: { "content-type": "application/json" }, body: "{}" });

    expect((await api.remove("prototype", remove)).status).toBe(404);
    expect(await log()).toEqual(before);
    expect(await builtIn(api, "prototype")).toMatchObject({ enabled: false });
  });
});

describe("which enabled Skills reach whom", () => {
  it("gives each reader the enabled Skills aimed at it, and the Assistant none with scripts", async () => {
    const { api, github, foreman } = await factory();
    const publish = (name: string, extra: Record<string, string> = {}) => {
      const link = `https://github.com/acme/skills/tree/main/${name}`;
      github.publish(link, { "SKILL.md": `---\nname: ${name}\ndescription: ${name}.\n---\n`, ...extra });
      return link;
    };
    const put = (body: unknown) => new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const aimAndEnable = async (name: string, factory: string[], assistant: boolean, enabled = true) => {
      expect((await api.aim(name, put({ factory, assistant }))).status).toBe(200);
      expect((await api.enable(name, put({ enabled }))).status).toBe(200);
    };
    for (const name of ["for-all", "for-backend", "for-security", "off", "for-assistant"]) await added(api, publish(name));
    await added(api, publish("scripted", { "run.sh": "echo\n" }));
    await aimAndEnable("for-all", ["everyone"], false);
    await aimAndEnable("for-backend", ["backend"], false);
    await aimAndEnable("for-security", ["security"], false);
    await aimAndEnable("off", ["everyone"], true, false);
    await aimAndEnable("for-assistant", [], true);
    await aimAndEnable("scripted", ["implementer"], false);

    const names = async (reader: Parameters<typeof foreman.skills.enabledFor>[0]) => (await foreman.skills.enabledFor(reader)).map((skill) => skill.name);

    expect(await names({ audiences: ["implementer", "backend"] })).toEqual(["for-all", "for-backend", "scripted"]);
    expect(await names({ audiences: ["reviewer", "frontend", "security"] })).toEqual(["for-all", "for-security"]);
    expect(await names({ audiences: ["pm"] })).toEqual(["for-all"]);
    expect(await names("assistant")).toEqual(["for-assistant"]);
  });

  it("never gives the Assistant a Skill with scripts, even when its manifest says it is for the Assistant", async () => {
    const { api, github, foreman, brain } = await factory();
    const link = "https://github.com/acme/skills/tree/main/scripted";
    github.publish(link, { "SKILL.md": "---\nname: scripted\ndescription: x\n---\n", "run.sh": "echo\n" });
    await added(api, link);
    // Someone edits the manifest by hand with git.
    const manifest = JSON.parse(new TextDecoder().decode(await brain.readFile("skills/scripted.json")));
    const edited = { ...manifest, enabled: true, audience: { factory: [], assistant: true }, runsCode: false };
    await brain.commit({ message: "Hand edit", pages: [], files: [{ path: "skills/scripted.json", bytes: new TextEncoder().encode(JSON.stringify(edited)) }] });

    expect(await foreman.skills.enabledFor("assistant")).toEqual([]);
  });
});

describe("removing a Skill", () => {
  const put = (body: unknown) => new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const remove = () => new Request("http://factory.test/api/skills/x", { method: "DELETE", headers: { "content-type": "application/json" }, body: "{}" });

  it("deletes the Skill and its manifest in one Brain commit naming it, its version and its source", async () => {
    const { api, brain, brainPath, log } = await factory();
    await added(api);

    const { status, body } = await json(api.remove("trip-planner", remove()));

    expect(status).toBe(200);
    expect(body.skill).toMatchObject({ name: "trip-planner", version: TRIP_COMMIT });
    expect((await log())[0]).toBe(`Remove Skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner)`);
    expect(await brain.listFiles("skills")).toEqual([]);
    expect((await json(api.list())).body.skills).toEqual([]);
    const { stdout } = await run("git", ["show", "HEAD~1:skills/trip-planner/reference/cities.md"], { cwd: brainPath });
    expect(stdout).toBe("# Cities\n");
  });

  it("reaches no new Run or Task once removed, and frees its name", async () => {
    const { api, foreman } = await factory();
    await added(api);
    await api.aim("trip-planner", put({ factory: ["everyone"], assistant: true }));
    await api.enable("trip-planner", put({ enabled: true }));
    expect((await foreman.skills.enabledFor("assistant")).map((skill) => skill.name)).toEqual(["trip-planner"]);

    await api.remove("trip-planner", remove());

    expect(await foreman.skills.enabledFor("assistant")).toEqual([]);
    expect(await foreman.skills.enabledFor({ audiences: ["pm"] })).toEqual([]);
    expect((await added(api)).body.skill).toMatchObject({ name: "trip-planner", enabled: false });
  });

  it("answers 404 for a Skill the library doesn't have, a Built-in skill among them, and changes nothing", async () => {
    const { api, log } = await factory();
    await added(api);
    const before = await log();

    expect((await api.remove("nope", remove())).status).toBe(404);
    expect((await api.remove("tdd", remove())).status).toBe(404);
    expect(await log()).toEqual(before);
  });
});

describe("updating a Skill from GitHub", () => {
  const NEW_COMMIT = "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const NEW_SKILL = TRIP_SKILL.replace("# Trip planner\n", "# Trip planner\n\nAsk for the dates first.\n");
  const put = (body: unknown) => new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("Check for update shows which files changed and how between the saved commit and the latest, and changes nothing", async () => {
    const { api, github, log } = await factory();
    await added(api);
    github.publish(TRIP, { "SKILL.md": NEW_SKILL, "reference/fares.md": "# Fares\n" }, NEW_COMMIT);
    const before = await log();

    const { status, body } = await json(api.checkUpdate("trip-planner", post({})));

    expect(status).toBe(200);
    expect(body.update).toMatchObject({ name: "trip-planner", from: TRIP_COMMIT, upToDate: false, unchanged: 0 });
    expect(body.update.review).toMatchObject({ name: "trip-planner", version: NEW_COMMIT, runsCode: false });
    expect(body.update.changes).toEqual([
      {
        path: "SKILL.md",
        change: "changed",
        runsCode: false,
        lines: [
          { kind: "same", text: "---" },
          { kind: "same", text: "name: trip-planner" },
          { kind: "same", text: "description: Plans a trip day by day. Use when the owner asks for an itinerary." },
          { kind: "same", text: "---" },
          { kind: "same", text: "" },
          { kind: "same", text: "# Trip planner" },
          { kind: "added", text: "" },
          { kind: "added", text: "Ask for the dates first." },
        ],
      },
      { path: "reference/cities.md", change: "removed", runsCode: false, lines: [{ kind: "removed", text: "# Cities" }] },
      { path: "reference/fares.md", change: "added", runsCode: false, lines: [{ kind: "added", text: "# Fares" }] },
    ]);
    expect(await log()).toEqual(before);
    expect((await json(api.list())).body.skills[0].version).toBe(TRIP_COMMIT);
  });

  it("says when the Skill is up to date", async () => {
    const { api } = await factory();
    await added(api);

    const { body } = await json(api.checkUpdate("trip-planner", post({})));

    expect(body.update).toMatchObject({ from: TRIP_COMMIT, upToDate: true, changes: [], unchanged: 2 });
  });

  it("follows the branch of the link the Skill was added from", async () => {
    const { api, github } = await factory();
    const devLink = "https://github.com/acme/skills/tree/dev/trip-planner";
    github.publish(devLink, { "SKILL.md": TRIP_SKILL }, "3333333ccccccccccccccccccccccccccccccccc");
    await added(api, devLink);
    github.publish(TRIP, { "SKILL.md": NEW_SKILL }, NEW_COMMIT);
    github.publish(devLink, { "SKILL.md": TRIP_SKILL.replace("# Trip planner", "# Trip planner (dev)") }, "4444444ddddddddddddddddddddddddddddddddd");

    const { body } = await json(api.checkUpdate("trip-planner", post({})));

    expect(body.update.review.version).toBe("4444444ddddddddddddddddddddddddddddddddd");
  });

  it("looks on the default branch when the Skill was added from a link pinned to a commit", async () => {
    const { api, github } = await factory();
    const pinned = `https://github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner`;
    expect((await json(api.add(post({ link: pinned, commit: TRIP_COMMIT })))).status).toBe(200);
    github.publish(TRIP, { "SKILL.md": NEW_SKILL }, NEW_COMMIT);

    const { body } = await json(api.checkUpdate("trip-planner", post({})));

    expect(body.update.review.version).toBe(NEW_COMMIT);
  });

  it("Approve update saves the reviewed commit in one Brain commit, keeping whether it is enabled and who it's for", async () => {
    const { api, github, brain, brainPath, log } = await factory();
    await added(api);
    await api.aim("trip-planner", put({ factory: ["pm"], assistant: true }));
    await api.enable("trip-planner", put({ enabled: true }));
    github.publish(TRIP, { "SKILL.md": NEW_SKILL, "reference/fares.md": "# Fares\n" }, NEW_COMMIT);
    const checked = await json(api.checkUpdate("trip-planner", post({})));

    const { status, body } = await json(api.approveUpdate("trip-planner", post({ commit: checked.body.update.review.version })));

    expect(status).toBe(200);
    expect(body.note).toBeUndefined();
    expect(body.skill).toMatchObject({
      name: "trip-planner",
      version: NEW_COMMIT,
      source: { kind: "github", commit: NEW_COMMIT },
      enabled: true,
      audience: { factory: ["pm"], assistant: true },
      files: [
        { path: "SKILL.md", size: NEW_SKILL.length, runsCode: false },
        { path: "reference/fares.md", size: 8, runsCode: false },
      ],
      changed: { why: "Updated from version 1111111" },
    });
    expect((await log()).slice(0, 2)).toEqual([
      `Update Skill trip-planner (version 2222222, from github.com/acme/skills/tree/${NEW_COMMIT}/trip-planner) from version 1111111`,
      `Enable Skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner)`,
    ]);
    expect(await brain.listFiles("skills")).toEqual(["skills/trip-planner.json", "skills/trip-planner/SKILL.md", "skills/trip-planner/reference/fares.md"]);
    expect(await readFile(join(brainPath, "skills/trip-planner/SKILL.md"), "utf8")).toBe(NEW_SKILL);
    // The old version stays in git, for whatever started with it.
    expect((await run("git", ["show", "HEAD~1:skills/trip-planner/reference/cities.md"], { cwd: brainPath })).stdout).toBe("# Cities\n");
    expect((await json(api.list())).body.skills).toEqual([body.skill]);
  });

  it("saves the commit the owner reviewed, even when the branch has moved on since", async () => {
    const { api, github, brainPath } = await factory();
    await added(api);
    github.publish(TRIP, { "SKILL.md": NEW_SKILL }, NEW_COMMIT);
    await api.checkUpdate("trip-planner", post({}));
    github.publish(TRIP, { "SKILL.md": "---\nname: trip-planner\ndescription: Newer still.\n---\n" }, "5555555eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");

    const { body } = await json(api.approveUpdate("trip-planner", post({ commit: NEW_COMMIT })));

    expect(body.skill.version).toBe(NEW_COMMIT);
    expect(await readFile(join(brainPath, "skills/trip-planner/SKILL.md"), "utf8")).toBe(NEW_SKILL);
  });

  it("takes the Skill off for the Assistant when the new version adds scripts, and says so", async () => {
    const { api, github, foreman, log } = await factory();
    await added(api);
    await api.aim("trip-planner", put({ factory: ["implementer"], assistant: true }));
    await api.enable("trip-planner", put({ enabled: true }));
    github.publish(TRIP, { "SKILL.md": TRIP_SKILL, "scripts/fares.py": "print('fares')\n" }, NEW_COMMIT);

    const checked = await json(api.checkUpdate("trip-planner", post({})));
    expect(checked.body.update.review.runsCode).toBe(true);
    expect(checked.body.update.changes).toEqual([
      { path: "reference/cities.md", change: "removed", runsCode: false, lines: [{ kind: "removed", text: "# Cities" }] },
      { path: "scripts/fares.py", change: "added", runsCode: true, lines: [{ kind: "added", text: "print('fares')" }] },
    ]);
    expect(checked.body.update.assistantOff).toMatch(/has scripts.*off for the Assistant/);

    const { body } = await json(api.approveUpdate("trip-planner", post({ commit: NEW_COMMIT })));

    expect(body.skill).toMatchObject({ enabled: true, runsCode: true, audience: { factory: ["implementer"], assistant: false } });
    expect(body.note).toMatch(/has scripts.*off for the Assistant/);
    expect((await log())[0]).toMatch(/^Update Skill trip-planner .* from version 1111111, and take it off for the Assistant: it has scripts now$/);
    expect(await foreman.skills.enabledFor("assistant")).toEqual([]);
    expect((await foreman.skills.enabledFor({ audiences: ["implementer"] })).map((skill) => skill.version)).toEqual([NEW_COMMIT]);
  });

  it("checks the new version against the same limits, and refuses one that renames the Skill", async () => {
    const { api, github, log } = await factory();
    await added(api);
    const before = await log();
    github.publish(TRIP, Object.fromEntries(Array.from({ length: 201 }, (_, i) => [i === 0 ? "SKILL.md" : `f${i}.md`, i === 0 ? TRIP_SKILL : "x\n"])), NEW_COMMIT);

    const tooMany = await json(api.checkUpdate("trip-planner", post({})));
    const tooManyApproved = await json(api.approveUpdate("trip-planner", post({ commit: NEW_COMMIT })));
    github.publish(TRIP, { "SKILL.md": TRIP_SKILL.replace("name: trip-planner", "name: journey-planner") }, "6666666fffffffffffffffffffffffffffffffff");
    const renamed = await json(api.checkUpdate("trip-planner", post({})));

    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error).toMatch(/201 files; a Skill may have at most 200/);
    expect(tooManyApproved.status).toBe(400);
    expect(renamed.status).toBe(400);
    expect(renamed.body.error).toMatch(/journey-planner.*keeps its name/);
    expect(await log()).toEqual(before);
  });

  it("refuses to approve without the reviewed commit, or the version it already has", async () => {
    const { api, log } = await factory();
    await added(api);
    const before = await log();

    const missing = await json(api.approveUpdate("trip-planner", post({})));
    const same = await json(api.approveUpdate("trip-planner", post({ commit: TRIP_COMMIT })));
    const unknown = await json(api.approveUpdate("nope", post({ commit: TRIP_COMMIT })));

    expect(missing.status).toBe(400);
    expect(missing.body.error).toMatch(/Check for update first/);
    expect(same.status).toBe(400);
    expect(same.body.error).toMatch(/already at version 1111111/);
    expect(unknown.status).toBe(404);
    expect(await log()).toEqual(before);
  });

  it("can't update a GitHub Skill from an upload", async () => {
    const { api } = await factory();
    await added(api);
    const upload = { files: [{ path: "SKILL.md", content: Buffer.from(TRIP_SKILL).toString("base64") }] };

    const { status, body } = await json(api.checkUpdate("trip-planner", post({ upload })));

    expect(status).toBe(400);
    expect(body.error).toMatch(/from GitHub.*Check for update/);
  });
});

describe("updating an uploaded Skill", () => {
  const base64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString("base64");
  const folder = (files: Record<string, string>) => ({ files: Object.entries(files).map(([path, content]) => ({ path, content: base64(content) })) });
  const NEW_SKILL = TRIP_SKILL.replace("day by day", "hour by hour");
  const put = (body: unknown) => new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  async function uploaded(api: ReturnType<typeof skillsApi>) {
    const upload = folder({ "trip-planner/SKILL.md": TRIP_SKILL, "trip-planner/reference/cities.md": "# Cities\n" });
    const hash = (await json(api.review(post({ upload })))).body.review.version;
    return (await json(api.add(post({ upload, hash })))).body.skill;
  }

  it("Upload new version shows the same comparison, and Approve update saves it, keeping whether it is enabled and who it's for", async () => {
    const { api, brainPath, log } = await factory();
    const old = await uploaded(api);
    await api.aim("trip-planner", put({ factory: ["reviewer"], assistant: false }));
    await api.enable("trip-planner", put({ enabled: true }));
    const upload = { zip: base64(zipArchive([{ name: "trip-planner/SKILL.md", content: NEW_SKILL }, { name: "trip-planner/reference/cities.md", content: "# Cities\n" }])) };
    const before = await log();

    const checked = await json(api.checkUpdate("trip-planner", post({ upload })));

    expect(checked.status).toBe(200);
    expect(checked.body.update).toMatchObject({ from: old.version, upToDate: false, unchanged: 1, review: { source: { kind: "upload" } } });
    expect(checked.body.update.changes).toEqual([
      {
        path: "SKILL.md",
        change: "changed",
        runsCode: false,
        lines: [
          { kind: "same", text: "---" },
          { kind: "same", text: "name: trip-planner" },
          { kind: "removed", text: "description: Plans a trip day by day. Use when the owner asks for an itinerary." },
          { kind: "added", text: "description: Plans a trip hour by hour. Use when the owner asks for an itinerary." },
          { kind: "same", text: "---" },
          { kind: "same", text: "" },
          { kind: "same", text: "# Trip planner" },
        ],
      },
    ]);
    expect(await log()).toEqual(before);

    const hash = checked.body.update.review.version;
    const { status, body } = await json(api.approveUpdate("trip-planner", post({ upload, hash })));

    expect(status).toBe(200);
    expect(body.skill).toMatchObject({
      version: hash,
      source: { kind: "upload", hash },
      description: "Plans a trip hour by hour. Use when the owner asks for an itinerary.",
      enabled: true,
      audience: { factory: ["reviewer"], assistant: false },
    });
    expect((await log())[0]).toBe(
      `Update Skill trip-planner (version ${hash.slice(0, 7)}, uploaded, content hash sha256:${hash}) from version ${old.version.slice(0, 7)}`,
    );
    expect(await readFile(join(brainPath, "skills/trip-planner/SKILL.md"), "utf8")).toBe(NEW_SKILL);
  });

  it("says when the upload is the version the library has", async () => {
    const { api } = await factory();
    await uploaded(api);

    const { body } = await json(api.checkUpdate("trip-planner", post({ upload: folder({ "SKILL.md": TRIP_SKILL, "reference/cities.md": "# Cities\n" }) })));

    expect(body.update).toMatchObject({ upToDate: true, changes: [], unchanged: 2 });
  });

  it("refuses to approve an upload with another content hash than the one checked, or none", async () => {
    const { api, log } = await factory();
    await uploaded(api);
    const before = await log();
    const upload = folder({ "SKILL.md": NEW_SKILL });

    const other = await json(api.approveUpdate("trip-planner", post({ upload, hash: "f".repeat(64) })));
    const none = await json(api.approveUpdate("trip-planner", post({ upload })));

    expect(other.status).toBe(400);
    expect(other.body.error).toMatch(/not the f{64} you reviewed/);
    expect(none.status).toBe(400);
    expect(none.body.error).toMatch(/Upload the new version first/);
    expect(await log()).toEqual(before);
  });

  it("refuses an upload with a link or a .. path, as adding does", async () => {
    const { api } = await factory();
    await uploaded(api);
    const upload = { zip: base64(zipArchive([{ name: "SKILL.md", content: NEW_SKILL }, { name: "../evil.md", content: "x" }])) };

    const { status, body } = await json(api.checkUpdate("trip-planner", post({ upload })));

    expect(status).toBe(400);
    expect(body.error).toMatch(/"\.\."/);
  });

  it("can't Check for update on an uploaded Skill", async () => {
    const { api } = await factory();
    await uploaded(api);

    const { status, body } = await json(api.checkUpdate("trip-planner", post({})));

    expect(status).toBe(400);
    expect(body.error).toMatch(/was uploaded: upload its new version/);
  });
});
