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

// The Skill Library through its web API (on Factory settings and Assistant settings), on a real git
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

/** A POST to the Skills routes; a body with no `library` names Factory skills. */
function post(body: Record<string, unknown>): Request {
  return new Request("http://factory.test/api/skills", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ library: "factory", ...body }),
  });
}

async function json(response: Response | Promise<Response>): Promise<{ status: number; body: any }> {
  const settled = await response;
  return { status: settled.status, body: await settled.json() };
}

async function added(api: ReturnType<typeof skillsApi>, link = TRIP, library: "factory" | "assistant" = "factory") {
  const review = await json(api.review(post({ library, link })));
  expect(review.status).toBe(200);
  return json(api.add(post({ library, link, commit: review.body.review.version })));
}

describe("the Skill Library API lists the library", () => {
  it("shows the Built-in skills, the process skills locked and always on with the reason", async () => {
    const { api } = await factory();

    const { status, body } = await json(api.list());

    expect(status).toBe(200);
    expect(body.factory).toEqual([]);
    expect(body.assistant).toEqual([]);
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
      library: "factory",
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
    github.publish(link, { "README.md": "# Repo\n", "skills/factory/trip-planner/SKILL.md": TRIP_SKILL, "skills/factory/trip-planner/notes.md": "n\n" });

    const { body } = await json(api.review(post({ link })));

    expect(body.review.name).toBe("trip-planner");
    expect(body.review.source.path).toBe("skills/factory/trip-planner");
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
    expect(review.body.error).toMatch(/Factory skills already has a Skill called trip-planner/);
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
      audience: [],
    });
    expect(await log()).toEqual([
      `Add Factory skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner), disabled and for nobody`,
      "Start the Brain",
    ]);
    expect(await readFile(join(brainPath, "skills/factory/trip-planner/SKILL.md"), "utf8")).toBe(TRIP_SKILL);
    expect(await readFile(join(brainPath, "skills/factory/trip-planner/reference/cities.md"), "utf8")).toBe("# Cities\n");
    const listed = await json(api.list());
    expect(listed.body.factory).toEqual([body.skill]);
  });

  it("saves the commit the owner reviewed, even when the branch has moved on since", async () => {
    const { api, github, brainPath } = await factory();
    const review = await json(api.review(post({ link: TRIP })));
    github.publish(TRIP, { "SKILL.md": TRIP_SKILL.replace("day by day", "hour by hour") }, "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");

    const { body } = await json(api.add(post({ link: TRIP, commit: review.body.review.version })));

    expect(body.skill.version).toBe(TRIP_COMMIT);
    expect(await readFile(join(brainPath, "skills/factory/trip-planner/SKILL.md"), "utf8")).toBe(TRIP_SKILL);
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
    const fourMegabytes = await json(api.review(streamed(JSON.stringify({ library: "factory", upload: { zip: base64(new Uint8Array(4 * 1024 * 1024)) } }))));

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
    expect(body.error).toMatch(/Factory skills already has a Skill called trip-planner/);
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
      audience: [],
      changed: { why: "Uploaded" },
    });
    expect(await log()).toEqual([
      `Add Factory skill trip-planner (version ${hash.slice(0, 7)}, uploaded, content hash sha256:${hash}), disabled and for nobody`,
      "Start the Brain",
    ]);
    expect(await readFile(join(brainPath, "skills/factory/trip-planner/SKILL.md"), "utf8")).toBe(TRIP_SKILL);
    expect(await readFile(join(brainPath, "skills/factory/trip-planner/reference/cities.md"), "utf8")).toBe("# Cities\n");
    expect((await json(api.list())).body.factory).toEqual([body.skill]);
  });

  it("keeps an uploaded Skill's source through later changes, each commit naming it as uploaded", async () => {
    const { api, log } = await factory();
    const upload = folder({ "SKILL.md": TRIP_SKILL });
    const hash = (await json(api.review(post({ upload })))).body.review.version;
    await api.add(post({ upload, hash }));
    const put = (body: unknown) => new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    await api.aim("factory", "trip-planner", put({ audience: ["pm"] }));
    const { body } = await json(api.enable("factory", "trip-planner", put({ enabled: true })));

    expect(body.skill).toMatchObject({ enabled: true, source: { kind: "upload", hash }, audience: ["pm"] });
    expect((await log())[0]).toBe(`Enable Factory skill trip-planner (version ${hash.slice(0, 7)}, uploaded, content hash sha256:${hash})`);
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

describe("which factory agents a Factory skill is for, and the Enable switch", () => {
  function put(body: unknown): Request {
    return new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }

  it("saves which factory agents the Skill is for in one Brain commit, keeping it disabled", async () => {
    const { api, log } = await factory();
    await added(api);

    const { status, body } = await json(api.aim("factory", "trip-planner", put({ audience: ["backend", "implementer"] })));

    expect(status).toBe(200);
    expect(body.skill).toMatchObject({ library: "factory", enabled: false, audience: ["implementer", "backend"] });
    expect((await log())[0]).toBe(
      `Factory skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner) is now for Implementers and backend`,
    );
    expect((await json(api.list())).body.factory[0].audience).toEqual(["implementer", "backend"]);
  });

  it("takes everyone as the whole factory, and nobody as nobody", async () => {
    const { api, log } = await factory();
    await added(api);

    const everyone = await json(api.aim("factory", "trip-planner", put({ audience: ["pm", "everyone"] })));
    const nobody = await json(api.aim("factory", "trip-planner", put({ audience: [] })));

    expect(everyone.body.skill.audience).toEqual(["everyone"]);
    expect(nobody.body.skill.audience).toEqual([]);
    expect((await log())[0]).toMatch(/is now for nobody$/);
  });

  it("refuses an audience it doesn't know", async () => {
    const { api } = await factory();
    await added(api);

    const { status, body } = await json(api.aim("factory", "trip-planner", put({ audience: ["marketing"] })));

    expect(status).toBe(400);
    expect(body.error).toContain("marketing");
  });

  it("has no audience for an Assistant skill: the Enable switch alone decides", async () => {
    const { api, log } = await factory();
    await added(api, TRIP, "assistant");
    const before = await log();

    const { status, body } = await json(api.aim("assistant", "trip-planner", put({ audience: ["everyone"] })));

    expect(status).toBe(400);
    expect(body.error).toMatch(/Assistant skill, and those have no audience: the Enable switch alone decides/);
    expect(await log()).toEqual(before);
  });

  it("disables and enables a Skill in one Brain commit each, keeping its version and who it's for", async () => {
    const { api, log } = await factory();
    await added(api);
    await api.aim("factory", "trip-planner", put({ audience: ["reviewer"] }));

    const enabled = await json(api.enable("factory", "trip-planner", put({ enabled: true })));
    const disabled = await json(api.enable("factory", "trip-planner", put({ enabled: false })));

    expect(enabled.body.skill).toMatchObject({ enabled: true, version: TRIP_COMMIT, audience: ["reviewer"] });
    expect(disabled.body.skill).toMatchObject({ enabled: false, version: TRIP_COMMIT, audience: ["reviewer"] });
    const [disable, enable] = await log();
    expect(enable).toBe(`Enable Factory skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner)`);
    expect(disable).toBe(`Disable Factory skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner)`);
  });

  it("answers 404 for a Skill the library doesn't have, or a library there isn't, and 400 for a switch that isn't true or false", async () => {
    const { api } = await factory();
    await added(api);

    expect((await api.enable("assistant", "trip-planner", put({ enabled: true }))).status).toBe(404);
    expect((await api.enable("everything", "trip-planner", put({ enabled: true }))).status).toBe(404);

    expect((await api.enable("factory", "nope", put({ enabled: true }))).status).toBe(404);
    expect((await api.aim("factory", "nope", put({ audience: [] }))).status).toBe(404);
    expect((await api.enable("factory", "trip-planner", put({ enabled: "yes" }))).status).toBe(400);
  });

  it("can't aim a Built-in skill", async () => {
    const { api } = await factory();

    expect((await api.aim("factory", "domain-modeling", put({ audience: ["everyone"] }))).status).toBe(404);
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

    const disabled = await json(api.enable("factory", "domain-modeling", put({ enabled: false })));

    expect(disabled.status).toBe(200);
    expect(disabled.body.builtIn).toMatchObject({ name: "domain-modeling", enabled: false, locked: false });
    expect(await builtIn(api, "domain-modeling")).toMatchObject({ enabled: false, changed: { why: "Disabled" } });
    expect(await log()).toEqual([
      "Disable Built-in skill domain-modeling (from the sandbox image's mattpocock-skills plugin): out of the backend and data Implementers' Role packs",
      ...before,
    ]);
    expect(JSON.parse(new TextDecoder().decode(await brain.readFile("skills/factory/domain-modeling.json")))).toMatchObject({ name: "domain-modeling", enabled: false });
    // It is no library Skill: the library lists only what the owner added.
    expect((await json(api.list())).body.factory.map((skill: { name: string }) => skill.name)).toEqual(["trip-planner"]);
    expect(await brain.listFiles("skills/factory/domain-modeling")).toEqual([]);

    const enabled = await json(api.enable("factory", "domain-modeling", put({ enabled: true })));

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

    const { status, body } = await json(api.enable("factory", "grill-with-docs", put({ enabled: false })));

    expect(status).toBe(400);
    expect(body.error).toBe(
      "grill-with-docs is a process skill, so it can't be disabled. Always on: the Foreman starts Runs with it (/mattpocock-skills:grill-with-docs), so every Order needs it.",
    );
    expect(await builtIn(api, "grill-with-docs")).toMatchObject({ enabled: true, locked: true });
    expect(await log()).toEqual(before);
  });

  it("can't remove a Built-in skill, disabled or not", async () => {
    const { api, log } = await factory();
    await api.enable("factory", "prototype", put({ enabled: false }));
    const before = await log();
    const remove = new Request("http://factory.test/api/skills/x", { method: "DELETE", headers: { "content-type": "application/json" }, body: "{}" });

    expect((await api.remove("factory", "prototype", remove)).status).toBe(404);
    expect(await log()).toEqual(before);
    expect(await builtIn(api, "prototype")).toMatchObject({ enabled: false });
  });
});

describe("which enabled Skills reach whom", () => {
  it("gives a factory Run the enabled Factory skills aimed at it, and the Assistant its enabled Assistant skills", async () => {
    const { api, github, foreman } = await factory();
    const publish = (name: string, extra: Record<string, string> = {}) => {
      const link = `https://github.com/acme/skills/tree/main/${name}`;
      github.publish(link, { "SKILL.md": `---\nname: ${name}\ndescription: ${name}.\n---\n`, ...extra });
      return link;
    };
    const put = (body: unknown) => new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const aimAndEnable = async (name: string, audience: string[], enabled = true) => {
      expect((await api.aim("factory", name, put({ audience }))).status).toBe(200);
      expect((await api.enable("factory", name, put({ enabled }))).status).toBe(200);
    };
    for (const name of ["for-all", "for-backend", "for-security", "off"]) await added(api, publish(name));
    await added(api, publish("scripted", { "run.sh": "echo\n" }));
    await aimAndEnable("for-all", ["everyone"]);
    await aimAndEnable("for-backend", ["backend"]);
    await aimAndEnable("for-security", ["security"]);
    await aimAndEnable("off", ["everyone"], false);
    await aimAndEnable("scripted", ["implementer"]);
    for (const name of ["for-assistant", "assistant-off"]) await added(api, publish(name), "assistant");
    await api.enable("assistant", "for-assistant", put({ enabled: true }));

    const names = async (reader: Parameters<typeof foreman.skills.enabledFor>[0]) => (await foreman.skills.enabledFor(reader)).map((skill) => skill.name);

    expect(await names({ audiences: ["implementer", "backend"] })).toEqual(["for-all", "for-backend", "scripted"]);
    expect(await names({ audiences: ["reviewer", "frontend", "security"] })).toEqual(["for-all", "for-security"]);
    expect(await names({ audiences: ["pm"] })).toEqual(["for-all"]);
    expect(await names("assistant")).toEqual(["for-assistant"]);
  });

  it("never gives the Assistant a Skill with scripts, even when a hand edit puts it in Assistant skills", async () => {
    const { api, github, foreman, brain } = await factory();
    const link = "https://github.com/acme/skills/tree/main/scripted";
    github.publish(link, { "SKILL.md": "---\nname: scripted\ndescription: x\n---\n", "run.sh": "echo\n" });
    await added(api, link);
    // Someone copies it into Assistant skills by hand with git, saying it runs nothing.
    const manifest = JSON.parse(new TextDecoder().decode(await brain.readFile("skills/factory/scripted.json")));
    const edited = { ...manifest, library: "assistant", enabled: true, runsCode: false, files: [] };
    await brain.commit({
      message: "Hand edit",
      pages: [],
      files: [
        { path: "skills/assistant/scripted.json", bytes: new TextEncoder().encode(JSON.stringify(edited)) },
        { path: "skills/assistant/scripted/SKILL.md", bytes: (await brain.readFile("skills/factory/scripted/SKILL.md"))! },
        { path: "skills/assistant/scripted/run.sh", bytes: (await brain.readFile("skills/factory/scripted/run.sh"))! },
      ],
    });

    expect((await json(api.list())).body.assistant.map((skill: { name: string }) => skill.name)).toEqual(["scripted"]);
    expect(await foreman.skills.enabledFor("assistant")).toEqual([]);
  });
});

describe("removing a Skill", () => {
  const put = (body: unknown) => new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const remove = () => new Request("http://factory.test/api/skills/x", { method: "DELETE", headers: { "content-type": "application/json" }, body: "{}" });

  it("deletes the Skill and its manifest in one Brain commit naming it, its version and its source", async () => {
    const { api, brain, brainPath, log } = await factory();
    await added(api);

    const { status, body } = await json(api.remove("factory", "trip-planner", remove()));

    expect(status).toBe(200);
    expect(body.skill).toMatchObject({ name: "trip-planner", version: TRIP_COMMIT });
    expect((await log())[0]).toBe(`Remove Factory skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner)`);
    expect(await brain.listFiles("skills")).toEqual([]);
    expect((await json(api.list())).body.factory).toEqual([]);
    const { stdout } = await run("git", ["show", "HEAD~1:skills/factory/trip-planner/reference/cities.md"], { cwd: brainPath });
    expect(stdout).toBe("# Cities\n");
  });

  it("reaches no new Run or Task once removed, and frees its name", async () => {
    const { api, foreman } = await factory();
    await added(api);
    await added(api, TRIP, "assistant");
    await api.aim("factory", "trip-planner", put({ audience: ["everyone"] }));
    await api.enable("factory", "trip-planner", put({ enabled: true }));
    await api.enable("assistant", "trip-planner", put({ enabled: true }));
    expect((await foreman.skills.enabledFor({ audiences: ["pm"] })).map((skill) => skill.name)).toEqual(["trip-planner"]);

    await api.remove("factory", "trip-planner", remove());

    expect(await foreman.skills.enabledFor({ audiences: ["pm"] })).toEqual([]);
    // The Assistant skill of the same name is another Skill, which stays.
    expect((await foreman.skills.enabledFor("assistant")).map((skill) => skill.name)).toEqual(["trip-planner"]);
    expect((await added(api)).body.skill).toMatchObject({ name: "trip-planner", library: "factory", enabled: false });
  });

  it("answers 404 for a Skill the library doesn't have, a Built-in skill among them, and changes nothing", async () => {
    const { api, log } = await factory();
    await added(api);
    const before = await log();

    expect((await api.remove("factory", "nope", remove())).status).toBe(404);
    expect((await api.remove("factory", "tdd", remove())).status).toBe(404);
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

    const { status, body } = await json(api.checkUpdate("factory", "trip-planner", post({})));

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
    expect((await json(api.list())).body.factory[0].version).toBe(TRIP_COMMIT);
  });

  it("says when the Skill is up to date", async () => {
    const { api } = await factory();
    await added(api);

    const { body } = await json(api.checkUpdate("factory", "trip-planner", post({})));

    expect(body.update).toMatchObject({ from: TRIP_COMMIT, upToDate: true, changes: [], unchanged: 2 });
  });

  it("follows the branch of the link the Skill was added from", async () => {
    const { api, github } = await factory();
    const devLink = "https://github.com/acme/skills/tree/dev/trip-planner";
    github.publish(devLink, { "SKILL.md": TRIP_SKILL }, "3333333ccccccccccccccccccccccccccccccccc");
    await added(api, devLink);
    github.publish(TRIP, { "SKILL.md": NEW_SKILL }, NEW_COMMIT);
    github.publish(devLink, { "SKILL.md": TRIP_SKILL.replace("# Trip planner", "# Trip planner (dev)") }, "4444444ddddddddddddddddddddddddddddddddd");

    const { body } = await json(api.checkUpdate("factory", "trip-planner", post({})));

    expect(body.update.review.version).toBe("4444444ddddddddddddddddddddddddddddddddd");
  });

  it("looks on the default branch when the Skill was added from a link pinned to a commit", async () => {
    const { api, github } = await factory();
    const pinned = `https://github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner`;
    expect((await json(api.add(post({ link: pinned, commit: TRIP_COMMIT })))).status).toBe(200);
    github.publish(TRIP, { "SKILL.md": NEW_SKILL }, NEW_COMMIT);

    const { body } = await json(api.checkUpdate("factory", "trip-planner", post({})));

    expect(body.update.review.version).toBe(NEW_COMMIT);
  });

  it("Approve update saves the reviewed commit in one Brain commit, keeping whether it is enabled and who it's for", async () => {
    const { api, github, brain, brainPath, log } = await factory();
    await added(api);
    await api.aim("factory", "trip-planner", put({ audience: ["pm"] }));
    await api.enable("factory", "trip-planner", put({ enabled: true }));
    github.publish(TRIP, { "SKILL.md": NEW_SKILL, "reference/fares.md": "# Fares\n" }, NEW_COMMIT);
    const checked = await json(api.checkUpdate("factory", "trip-planner", post({})));

    const { status, body } = await json(api.approveUpdate("factory", "trip-planner", post({ commit: checked.body.update.review.version })));

    expect(status).toBe(200);
    expect(body.note).toBeUndefined();
    expect(body.skill).toMatchObject({
      name: "trip-planner",
      version: NEW_COMMIT,
      source: { kind: "github", commit: NEW_COMMIT },
      enabled: true,
      audience: ["pm"],
      files: [
        { path: "SKILL.md", size: NEW_SKILL.length, runsCode: false },
        { path: "reference/fares.md", size: 8, runsCode: false },
      ],
      changed: { why: "Updated from version 1111111" },
    });
    expect((await log()).slice(0, 2)).toEqual([
      `Update Factory skill trip-planner (version 2222222, from github.com/acme/skills/tree/${NEW_COMMIT}/trip-planner) from version 1111111`,
      `Enable Factory skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner)`,
    ]);
    expect(await brain.listFiles("skills")).toEqual(["skills/factory/trip-planner.json", "skills/factory/trip-planner/SKILL.md", "skills/factory/trip-planner/reference/fares.md"]);
    expect(await readFile(join(brainPath, "skills/factory/trip-planner/SKILL.md"), "utf8")).toBe(NEW_SKILL);
    // The old version stays in git, for whatever started with it.
    expect((await run("git", ["show", "HEAD~1:skills/factory/trip-planner/reference/cities.md"], { cwd: brainPath })).stdout).toBe("# Cities\n");
    expect((await json(api.list())).body.factory).toEqual([body.skill]);
  });

  it("saves the commit the owner reviewed, even when the branch has moved on since", async () => {
    const { api, github, brainPath } = await factory();
    await added(api);
    github.publish(TRIP, { "SKILL.md": NEW_SKILL }, NEW_COMMIT);
    await api.checkUpdate("factory", "trip-planner", post({}));
    github.publish(TRIP, { "SKILL.md": "---\nname: trip-planner\ndescription: Newer still.\n---\n" }, "5555555eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");

    const { body } = await json(api.approveUpdate("factory", "trip-planner", post({ commit: NEW_COMMIT })));

    expect(body.skill.version).toBe(NEW_COMMIT);
    expect(await readFile(join(brainPath, "skills/factory/trip-planner/SKILL.md"), "utf8")).toBe(NEW_SKILL);
  });

  it("takes a Factory skill's new version with scripts, flagging the files that run code", async () => {
    const { api, github, foreman } = await factory();
    await added(api);
    await api.aim("factory", "trip-planner", put({ audience: ["implementer"] }));
    await api.enable("factory", "trip-planner", put({ enabled: true }));
    github.publish(TRIP, { "SKILL.md": TRIP_SKILL, "scripts/fares.py": "print('fares')\n" }, NEW_COMMIT);

    const checked = await json(api.checkUpdate("factory", "trip-planner", post({})));
    expect(checked.body.update.review.runsCode).toBe(true);
    expect(checked.body.update.changes).toEqual([
      { path: "reference/cities.md", change: "removed", runsCode: false, lines: [{ kind: "removed", text: "# Cities" }] },
      { path: "scripts/fares.py", change: "added", runsCode: true, lines: [{ kind: "added", text: "print('fares')" }] },
    ]);

    const { body } = await json(api.approveUpdate("factory", "trip-planner", post({ commit: NEW_COMMIT })));

    expect(body.skill).toMatchObject({ enabled: true, runsCode: true, audience: ["implementer"] });
    expect((await foreman.skills.enabledFor({ audiences: ["implementer"] })).map((skill) => skill.version)).toEqual([NEW_COMMIT]);
  });

  it("refuses an Assistant skill's new version with scripts, saying which files run code, and keeps the version it has", async () => {
    const { api, github, foreman, log } = await factory();
    await added(api, TRIP, "assistant");
    await api.enable("assistant", "trip-planner", put({ enabled: true }));
    github.publish(TRIP, { "SKILL.md": TRIP_SKILL, "scripts/fares.py": "print('fares')\n" }, NEW_COMMIT);
    const before = await log();

    const checked = await json(api.checkUpdate("assistant", "trip-planner", post({})));
    const approved = await json(api.approveUpdate("assistant", "trip-planner", post({ commit: NEW_COMMIT })));

    for (const refused of [checked, approved]) {
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe(
        "The new version of trip-planner can't be an Assistant skill, because this file runs code: scripts/fares.py. The Assistant has no shell. It keeps the version it has; to use the new one, add it to Factory skills.",
      );
    }
    expect(await log()).toEqual(before);
    expect((await foreman.skills.enabledFor("assistant")).map((skill) => skill.version)).toEqual([TRIP_COMMIT]);
  });

  it("checks the new version against the same limits, and refuses one that renames the Skill", async () => {
    const { api, github, log } = await factory();
    await added(api);
    const before = await log();
    github.publish(TRIP, Object.fromEntries(Array.from({ length: 201 }, (_, i) => [i === 0 ? "SKILL.md" : `f${i}.md`, i === 0 ? TRIP_SKILL : "x\n"])), NEW_COMMIT);

    const tooMany = await json(api.checkUpdate("factory", "trip-planner", post({})));
    const tooManyApproved = await json(api.approveUpdate("factory", "trip-planner", post({ commit: NEW_COMMIT })));
    github.publish(TRIP, { "SKILL.md": TRIP_SKILL.replace("name: trip-planner", "name: journey-planner") }, "6666666fffffffffffffffffffffffffffffffff");
    const renamed = await json(api.checkUpdate("factory", "trip-planner", post({})));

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

    const missing = await json(api.approveUpdate("factory", "trip-planner", post({})));
    const same = await json(api.approveUpdate("factory", "trip-planner", post({ commit: TRIP_COMMIT })));
    const unknown = await json(api.approveUpdate("factory", "nope", post({ commit: TRIP_COMMIT })));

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

    const { status, body } = await json(api.checkUpdate("factory", "trip-planner", post({ upload })));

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
    await api.aim("factory", "trip-planner", put({ audience: ["reviewer"] }));
    await api.enable("factory", "trip-planner", put({ enabled: true }));
    const upload = { zip: base64(zipArchive([{ name: "trip-planner/SKILL.md", content: NEW_SKILL }, { name: "trip-planner/reference/cities.md", content: "# Cities\n" }])) };
    const before = await log();

    const checked = await json(api.checkUpdate("factory", "trip-planner", post({ upload })));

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
    const { status, body } = await json(api.approveUpdate("factory", "trip-planner", post({ upload, hash })));

    expect(status).toBe(200);
    expect(body.skill).toMatchObject({
      version: hash,
      source: { kind: "upload", hash },
      description: "Plans a trip hour by hour. Use when the owner asks for an itinerary.",
      enabled: true,
      audience: ["reviewer"],
    });
    expect((await log())[0]).toBe(
      `Update Factory skill trip-planner (version ${hash.slice(0, 7)}, uploaded, content hash sha256:${hash}) from version ${old.version.slice(0, 7)}`,
    );
    expect(await readFile(join(brainPath, "skills/factory/trip-planner/SKILL.md"), "utf8")).toBe(NEW_SKILL);
  });

  it("says when the upload is the version the library has", async () => {
    const { api } = await factory();
    await uploaded(api);

    const { body } = await json(api.checkUpdate("factory", "trip-planner", post({ upload: folder({ "SKILL.md": TRIP_SKILL, "reference/cities.md": "# Cities\n" }) })));

    expect(body.update).toMatchObject({ upToDate: true, changes: [], unchanged: 2 });
  });

  it("refuses to approve an upload with another content hash than the one checked, or none", async () => {
    const { api, log } = await factory();
    await uploaded(api);
    const before = await log();
    const upload = folder({ "SKILL.md": NEW_SKILL });

    const other = await json(api.approveUpdate("factory", "trip-planner", post({ upload, hash: "f".repeat(64) })));
    const none = await json(api.approveUpdate("factory", "trip-planner", post({ upload })));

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

    const { status, body } = await json(api.checkUpdate("factory", "trip-planner", post({ upload })));

    expect(status).toBe(400);
    expect(body.error).toMatch(/"\.\."/);
  });

  it("can't Check for update on an uploaded Skill", async () => {
    const { api } = await factory();
    await uploaded(api);

    const { status, body } = await json(api.checkUpdate("factory", "trip-planner", post({})));

    expect(status).toBe(400);
    expect(body.error).toMatch(/was uploaded: upload its new version/);
  });
});

describe("two libraries: Factory skills and Assistant skills", () => {
  const put = (body: unknown) => new Request("http://factory.test/api/skills/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("asks which library a Skill goes into, and the review shows it", async () => {
    const { api, log } = await factory();
    const bare = (path: string) => new Request(`http://factory.test${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ link: TRIP, commit: TRIP_COMMIT }) });

    const unnamed = await json(api.review(bare("/api/skills/review")));
    const unsaved = await json(api.add(bare("/api/skills")));
    const reviewed = await json(api.review(post({ library: "assistant", link: TRIP })));

    expect(unnamed).toEqual({ status: 400, body: { ok: false, error: 'Choose the library the Skill goes into: Factory skills ("factory") or Assistant skills ("assistant").' } });
    expect(unsaved.status).toBe(400);
    expect(reviewed.body.review).toMatchObject({ name: "trip-planner", library: "assistant" });
    expect(await log()).toEqual(["Start the Brain"]);
  });

  it("saves an Assistant skill disabled, with no audience, in one Brain commit naming its library, the Skill, its version and its source", async () => {
    const { api, brainPath, log } = await factory();

    const { status, body } = await added(api, TRIP, "assistant");

    expect(status).toBe(200);
    expect(body.skill).toMatchObject({ name: "trip-planner", library: "assistant", version: TRIP_COMMIT, enabled: false });
    expect(body.skill.audience).toBeUndefined();
    expect(await log()).toEqual([`Add Assistant skill trip-planner (version 1111111, from github.com/acme/skills/tree/${TRIP_COMMIT}/trip-planner), disabled`, "Start the Brain"]);
    expect(await readFile(join(brainPath, "skills/assistant/trip-planner/reference/cities.md"), "utf8")).toBe("# Cities\n");
    expect((await json(api.list())).body).toMatchObject({ factory: [], assistant: [body.skill] });
  });

  it("takes the same Skill in both libraries under the same name, each with its own version, switch and updates", async () => {
    const { api, github, foreman, log } = await factory();
    await added(api, TRIP, "assistant");
    github.publish(TRIP, { "SKILL.md": TRIP_SKILL.replace("# Trip planner", "# Trip planner, revised") }, "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");

    const factoryCopy = await added(api, TRIP, "factory");
    await api.aim("factory", "trip-planner", put({ audience: ["pm"] }));
    await api.enable("factory", "trip-planner", put({ enabled: true }));

    expect(factoryCopy.status).toBe(200);
    const listed = (await json(api.list())).body;
    expect(listed.factory).toMatchObject([{ name: "trip-planner", version: "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", enabled: true, audience: ["pm"] }]);
    expect(listed.assistant).toMatchObject([{ name: "trip-planner", version: TRIP_COMMIT, enabled: false }]);
    expect(await foreman.skills.enabledFor("assistant")).toEqual([]);
    expect((await log()).slice(0, 2)).toEqual([
      "Enable Factory skill trip-planner (version 2222222, from github.com/acme/skills/tree/2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/trip-planner)",
      "Factory skill trip-planner (version 2222222, from github.com/acme/skills/tree/2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/trip-planner) is now for PM",
    ]);

    const updated = await json(api.approveUpdate("assistant", "trip-planner", post({ commit: "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" })));
    const removed = await json(api.remove("factory", "trip-planner", new Request("http://factory.test/x", { method: "DELETE", headers: { "content-type": "application/json" }, body: "{}" })));

    expect(updated.body.skill).toMatchObject({ library: "assistant", version: "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", enabled: false });
    expect(removed.status).toBe(200);
    expect((await json(api.list())).body).toMatchObject({ factory: [], assistant: [{ name: "trip-planner" }] });
    expect((await log())[0]).toMatch(/^Remove Factory skill trip-planner /);
  });

  it("keeps a name unique within its library: a second Assistant skill by that name is refused", async () => {
    const { api } = await factory();
    await added(api, TRIP, "assistant");

    const { status, body } = await json(api.review(post({ library: "assistant", link: TRIP })));

    expect(status).toBe(400);
    expect(body.error).toBe("Assistant skills already has a Skill called trip-planner. Remove it first, or rename this one in its SKILL.md.");
  });

  it("refuses a Built-in skill's name in Factory skills only", async () => {
    const { api, github } = await factory();
    const link = "https://github.com/acme/skills/tree/main/my-prototype";
    github.publish(link, { "SKILL.md": "---\nname: prototype\ndescription: My own prototyping notes.\n---\n" });

    const asFactory = await json(api.review(post({ library: "factory", link })));
    const asAssistant = await added(api, link, "assistant");
    await api.enable("assistant", "prototype", put({ enabled: true }));

    expect(asFactory.body.error).toMatch(/A Built-in skill is already called prototype/);
    expect(asAssistant.body.skill).toMatchObject({ name: "prototype", library: "assistant" });
    // The Built-in skill's switch is untouched by its namesake in Assistant skills.
    expect((await json(api.list())).body.builtIns.find((skill: { name: string }) => skill.name === "prototype")).toMatchObject({ enabled: true });
  });

  it("refuses a Skill that runs code for Assistant skills, on review and on save, saying which files run code", async () => {
    const { api, github, log } = await factory();
    const link = "https://github.com/acme/skills/tree/main/release-notes";
    github.publish(link, {
      "SKILL.md": "---\nname: release-notes\ndescription: Writes release notes.\n---\n",
      "collect.sh": "echo\n",
      "tools/run": { text: "x", executable: true },
    });

    const review = await json(api.review(post({ library: "assistant", link })));
    const add = await json(api.add(post({ library: "assistant", link, commit: github.latest(link) })));

    const reason = "release-notes can't be an Assistant skill, because these files run code: collect.sh, tools/run. The Assistant has no shell. Add it to Factory skills instead.";
    expect(review).toEqual({ status: 400, body: { ok: false, error: reason } });
    expect(add).toEqual({ status: 400, body: { ok: false, error: reason } });
    expect(await log()).toEqual(["Start the Brain"]);
    expect((await json(api.review(post({ library: "factory", link })))).body.review.runsCode).toBe(true);
  });
});

describe("a library saved before it split in two", () => {
  // Manifests as spec #128 saved them: each Skill at skills/<name>/, its manifest at skills/<name>.json.
  const bytes = (text: string) => new TextEncoder().encode(text);
  const manifest = (name: string, audience: { factory: string[]; assistant: boolean }, more: Record<string, unknown> = {}) => ({
    name,
    description: `The ${name} skill.`,
    version: `${name.length}`.padEnd(40, "a"),
    source: { kind: "github", repo: "acme/skills", path: name, commit: `${name.length}`.padEnd(40, "a"), url: `https://github.com/acme/skills/tree/${`${name.length}`.padEnd(40, "a")}/${name}`, link: `https://github.com/acme/skills/tree/main/${name}` },
    files: [{ path: "SKILL.md", size: 10, runsCode: false }],
    runsCode: false,
    audience,
    enabled: true,
    changed: { at: "2026-12-01T10:00:00.000Z", why: "Enabled" },
    ...more,
  });
  const skillMd = (name: string) => `---\nname: ${name}\ndescription: The ${name} skill.\n---\n`;

  /** A git Brain holding a library as #128 left it. */
  async function oldBrain() {
    const made = await factory();
    const old = (name: string, audience: { factory: string[]; assistant: boolean }, files: { path: string; text: string; executable?: true }[] = [], more: Record<string, unknown> = {}) => [
      { path: `skills/${name}.json`, bytes: bytes(`${JSON.stringify(manifest(name, audience, more), null, 2)}\n`) },
      { path: `skills/${name}/SKILL.md`, bytes: bytes(skillMd(name)) },
      ...files.map((file) => ({ path: `skills/${name}/${file.path}`, bytes: bytes(file.text), ...(file.executable && { executable: true }) })),
    ];
    await made.brain.commit({
      message: "The Skill Library as #128 saved it",
      pages: [],
      files: [
        ...old("api-checklist", { factory: ["backend", "reviewer"], assistant: false }, [{ path: "reference/rest.md", text: "# REST\n" }]),
        ...old("trip-planner", { factory: [], assistant: true }, [{ path: "reference/cities.md", text: "# Cities\n" }]),
        ...old("house-style", { factory: ["everyone"], assistant: true }, [{ path: "examples/good.md", text: "# Good\n" }], { enabled: false }),
        ...old("deploy-helper", { factory: ["implementer"], assistant: true }, [{ path: "tools/deploy", text: "deploy\n", executable: true }]),
        ...old("idle", { factory: [], assistant: false }),
        // Only ever for the Assistant, and its manifest says it runs nothing, but a file has the executable bit.
        ...old("sneaky", { factory: [], assistant: true }, [{ path: "bin/run", text: "x\n", executable: true }]),
        { path: "skills/domain-modeling.json", bytes: bytes(`${JSON.stringify({ name: "domain-modeling", builtIn: true, enabled: false, changed: { at: "2026-12-01T10:00:00.000Z", why: "Disabled" } }, null, 2)}\n`) },
        // A manifest no one can read: left where it is.
        { path: "skills/broken.json", bytes: bytes("{ not json") },
        { path: "skills/broken/SKILL.md", bytes: bytes(skillMd("broken")) },
      ],
    });
    return made;
  }

  const read = async (brain: { readFile(path: string): Promise<Uint8Array | undefined> }, path: string) => {
    const content = await brain.readFile(path);
    return content === undefined ? undefined : new TextDecoder().decode(content);
  };

  it("splits it in one Brain commit the first time the library is read, saying where each Skill went", async () => {
    const { api, brainPath, log } = await oldBrain();

    const listed = (await json(api.list())).body;

    const commits = await log();
    expect(commits.slice(0, 2)).toEqual(["Split the Skill Library into Factory skills and Assistant skills", "The Skill Library as #128 saved it"]);
    const message = (await run("git", ["log", "-1", "--format=%B"], { cwd: brainPath })).stdout.trim().split("\n");
    const v = (name: string) => `${name.length}`.padEnd(7, "a");
    const from = (name: string) => `from github.com/acme/skills/tree/${`${name.length}`.padEnd(40, "a")}/${name}`;
    expect(message.slice(2).sort()).toEqual(
      [
        `- api-checklist (version ${v("api-checklist")}, ${from("api-checklist")}): Factory skills, for Reviewers and backend, enabled`,
        `- trip-planner (version ${v("trip-planner")}, ${from("trip-planner")}): Assistant skills, enabled`,
        `- house-style (version ${v("house-style")}, ${from("house-style")}): Factory skills, for everyone, disabled, and Assistant skills, disabled`,
        `- deploy-helper (version ${v("deploy-helper")}, ${from("deploy-helper")}): Factory skills, for Implementers, enabled; its Assistant copy is dropped: it runs code, and the Assistant has no shell`,
        `- idle (version ${v("idle")}, ${from("idle")}): Factory skills, disabled: it was for nobody`,
        `- sneaky (version ${v("sneaky")}, ${from("sneaky")}): Factory skills, disabled and for nobody: it was only for the Assistant; its Assistant copy is dropped: it runs code, and the Assistant has no shell`,
        "- Built-in skill domain-modeling: its Enable switch moves to Factory skills as it was",
        "",
        "Left where they were, unchanged:",
        "- broken: its manifest can't be read",
      ].sort(),
    );
    expect(listed.factory.map((skill: { name: string; audience: string[]; enabled: boolean }) => [skill.name, skill.audience, skill.enabled])).toEqual([
      ["api-checklist", ["reviewer", "backend"], true],
      ["deploy-helper", ["implementer"], true],
      ["house-style", ["everyone"], false],
      ["idle", [], false],
      ["sneaky", [], false],
    ]);
    expect(listed.assistant.map((skill: { name: string; enabled: boolean }) => [skill.name, skill.enabled])).toEqual([
      ["house-style", false],
      ["trip-planner", true],
    ]);
  });

  it("keeps every Skill's files, version and executable bits, and git keeps the old paths' history", async () => {
    const { api, brain, brainPath } = await oldBrain();

    const listed = (await json(api.list())).body;

    expect(listed.factory.find((skill: { name: string }) => skill.name === "api-checklist")).toMatchObject({
      library: "factory",
      version: "13".padEnd(40, "a"),
      source: { kind: "github", repo: "acme/skills", link: "https://github.com/acme/skills/tree/main/api-checklist" },
      description: "The api-checklist skill.",
      changed: { why: "Moved into Factory skills when the Skill Library split in two" },
    });
    expect(await read(brain, "skills/factory/api-checklist/reference/rest.md")).toBe("# REST\n");
    expect(await read(brain, "skills/assistant/trip-planner/reference/cities.md")).toBe("# Cities\n");
    expect(await read(brain, "skills/factory/house-style/examples/good.md")).toBe("# Good\n");
    expect(await read(brain, "skills/assistant/house-style/examples/good.md")).toBe("# Good\n");
    expect(await brain.executableFiles("skills")).toEqual(["skills/factory/deploy-helper/tools/deploy", "skills/factory/sneaky/bin/run"]);
    expect(await brain.listFiles("skills/assistant/deploy-helper")).toEqual([]);
    expect(await brain.listFiles("skills/assistant/sneaky")).toEqual([]);
    expect(await read(brain, "skills/api-checklist.json")).toBeUndefined();
    expect(await brain.listFiles("skills/api-checklist")).toEqual([]);
    expect((await run("git", ["show", "HEAD~1:skills/api-checklist/reference/rest.md"], { cwd: brainPath })).stdout).toBe("# REST\n");
    // What it couldn't read stays as it was.
    expect(await read(brain, "skills/broken.json")).toBe("{ not json");
    expect(await read(brain, "skills/broken/SKILL.md")).toBe(skillMd("broken"));
  });

  it("keeps a Built-in skill disabled, and each Skill reaching only its own side", async () => {
    const { api, foreman } = await oldBrain();

    const builtIn = (await json(api.list())).body.builtIns.find((skill: { name: string }) => skill.name === "domain-modeling");

    expect(builtIn).toMatchObject({ enabled: false, changed: { why: "Disabled" } });
    expect(await foreman.skills.disabledBuiltIns()).toEqual(new Set(["domain-modeling"]));
    expect((await foreman.skills.deliver("assistant")).map((skill) => skill.name)).toEqual(["trip-planner"]);
    expect((await foreman.skills.deliver({ audiences: ["implementer", "backend"] })).map((skill) => [skill.name, skill.files.map((file) => file.path)])).toEqual([
      ["api-checklist", ["SKILL.md", "reference/rest.md"]],
      ["deploy-helper", ["SKILL.md", "tools/deploy"]],
    ]);
  });

  it("splits once: reading again, or a new Foreman on the same Brain, commits nothing more", async () => {
    const { api, brain, brainPath, log } = await oldBrain();
    await api.list();
    const after = await log();
    const files = await brain.listFiles("skills");

    await api.list();
    const again = createForeman({ ...createFakePorts(), brainStore: new GitBrainStore({ path: brainPath }), skillSource: new FakeSkillSource() });
    await again.skills.list();
    await again.skills.deliver("assistant");

    expect(await log()).toEqual(after);
    expect(await brain.listFiles("skills")).toEqual(files);
  });

  it("splits before anything else reads or writes the library, once, when the first reads come at the same time", async () => {
    const { foreman, log } = await oldBrain();

    const [assistant, factoryRun, listed] = await Promise.all([foreman.skills.deliver("assistant"), foreman.skills.deliver({ audiences: ["pm"] }), foreman.skills.list()]);

    expect(assistant.map((skill) => skill.name)).toEqual(["trip-planner"]);
    expect(factoryRun.map((skill) => skill.name)).toEqual([]);
    expect(listed.assistant.map((skill) => skill.name)).toEqual(["house-style", "trip-planner"]);
    expect((await log()).filter((subject) => subject.startsWith("Split the Skill Library"))).toHaveLength(1);
  });

  it("moves a Skill that was called factory or assistant without mixing up its files", async () => {
    const { api, brain } = await factory();
    await brain.commit({
      message: "Two Skills named like the new folders",
      pages: [],
      files: [
        { path: "skills/factory.json", bytes: bytes(JSON.stringify(manifest("factory", { factory: ["pm"], assistant: false }))) },
        { path: "skills/factory/SKILL.md", bytes: bytes(skillMd("factory")) },
        { path: "skills/factory/assistant.json", bytes: bytes('{"a file": "of the Skill called factory"}') },
        { path: "skills/assistant.json", bytes: bytes(JSON.stringify(manifest("assistant", { factory: [], assistant: true }))) },
        { path: "skills/assistant/SKILL.md", bytes: bytes(skillMd("assistant")) },
      ],
    });

    const listed = (await json(api.list())).body;

    expect(listed.factory.map((skill: { name: string }) => skill.name)).toEqual(["factory"]);
    expect(listed.assistant.map((skill: { name: string }) => skill.name)).toEqual(["assistant"]);
    expect(await brain.listFiles("skills")).toEqual([
      "skills/assistant/assistant.json",
      "skills/assistant/assistant/SKILL.md",
      "skills/factory/factory.json",
      "skills/factory/factory/SKILL.md",
      "skills/factory/factory/assistant.json",
    ]);
    expect(await read(brain, "skills/factory/factory/assistant.json")).toBe('{"a file": "of the Skill called factory"}');
  });
});
