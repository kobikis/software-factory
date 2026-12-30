import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shortFormProblem } from "@software-factory/foreman";
import { finishCheckHookScript } from "@software-factory/foreman/finish-check-hook-script";
import { BASE_CONTEXT_HOOK, BENCHMARK_IMAGE_REPOSITORIES, DockerSandboxImages } from "./sandbox-images.ts";

/** Built at run time, so no secret-shaped literal sits in the source. */
const PLANTED = {
  ANTHROPIC_API_KEY: ["sk-ant-api03-", "PLANTED-BUILD-KEY"].join(""),
  CLAUDE_CODE_OAUTH_TOKEN: ["sk-ant-oat01-", "PLANTED-BUILD-TOKEN"].join(""),
  GH_TOKEN: ["ghp_", "PLANTEDBUILDTOKEN"].join(""),
  SLACK_BOT_TOKEN: ["xoxb-", "PLANTED-BUILD"].join(""),
  FACTORY_OWNER_TOKEN: ["owner-", "PLANTED-BUILD"].join(""),
};

const DOCKERFILE = "FROM node:22-bookworm\nARG AGENT_UID=1000\nARG AGENT_GID=1000\nRUN echo hello\n";
/** The finish-check hook the Base image's context gets in these tests. */
const HOOK = "// The finish-check hook.\n";

/**
 * A fake `docker` command: a shell script that records each call's
 * arguments, environment and build context under `dir/calls`, says an image
 * exists when `dir/images` has a file for it, makes one on a build, fails a
 * build while `dir/fail-build` exists (printing 80 numbered lines), and hangs
 * while `dir/hang` does. A build also records the Docker config folder it was
 * given, and while `dir/leave-helper` exists fails at once but leaves a
 * process of its own holding its output open. `image ls` lists a repository's images and `image
 * rm` removes one, unless `dir/in-use` has a file for it (a container uses
 * it). Nothing runs real Docker.
 */
function fakeDocker() {
  const dir = mkdtempSync(join(tmpdir(), "sf-fake-docker-"));
  mkdirSync(join(dir, "calls"));
  mkdirSync(join(dir, "images"));
  mkdirSync(join(dir, "in-use"));
  const command = join(dir, "docker");
  writeFileSync(
    command,
    [
      "#!/bin/sh",
      `dir='${dir}'`,
      'n=$(ls "$dir/calls" | grep -c args)',
      'printf "%s\\n" "$@" > "$dir/calls/$n.args"',
      'env > "$dir/calls/$n.env"',
      'for last; do :; done',
      'key=$(printf %s "$last" | tr ":/" "__")',
      'if [ "$1" = image ] && [ "$2" = ls ]; then for f in $(ls "$dir/images"); do t=$(printf %s "$f" | sed "s/_/:/"); case "$t" in "$last":*) echo "$t";; esac; done; exit 0; fi',
      'if [ "$1" = image ] && [ "$2" = rm ]; then',
      '  if [ -f "$dir/in-use/$key" ]; then echo "Error response from daemon: conflict: unable to remove repository reference \"$last\" (must force) - container 0123abc is using its referenced image" >&2; exit 1; fi',
      '  rm -f "$dir/images/$key"; echo "Untagged: $last"; exit 0',
      "fi",
      'if [ "$1" = image ]; then [ -f "$dir/images/$key" ] && echo "sha256:$(cat "$dir/images/$key")" && exit 0; echo "Error: No such image: $last" >&2; exit 1; fi',
      'if [ "$1" = build ]; then',
      '  ls -A "$last" > "$dir/calls/$n.context"',
      '  cp "$last/Dockerfile" "$dir/calls/$n.dockerfile"',
      '  cp -R "$last" "$dir/calls/$n.ctx"',
      '  if [ -n "$DOCKER_CONFIG" ]; then echo "$DOCKER_CONFIG" > "$dir/calls/$n.configdir"; mkdir "$dir/calls/$n.config"; for f in config.json contexts; do [ -e "$DOCKER_CONFIG/$f" ] && cp -RL "$DOCKER_CONFIG/$f" "$dir/calls/$n.config/$f"; done; fi',
      '  [ -f "$dir/hang" ] && exec sleep 30',
      '  if [ -f "$dir/leave-helper" ]; then echo "ERROR: DeadlineExceeded"; sleep 20 & exit 1; fi',
      '  if [ -f "$dir/fail-build" ]; then i=1; while [ $i -le 80 ]; do echo "#$i step $i"; i=$((i+1)); done; exit 1; fi',
      '  tag=""; prev=""; for arg; do [ "$prev" = -t ] && tag=$arg; prev=$arg; done',
      '  echo "#1 building $tag"; echo "#2 DONE" >&2',
      '  echo "id$n" > "$dir/images/$(printf %s "$tag" | tr ":/" "__")"',
      "  exit 0",
      "fi",
      "exit 2",
    ].join("\n"),
  );
  chmodSync(command, 0o755);
  const calls = () =>
    readdirSync(join(dir, "calls"))
      .filter((name) => name.endsWith(".args"))
      .sort((a, b) => Number.parseInt(a) - Number.parseInt(b))
      .map((name) => {
        const n = name.slice(0, -".args".length);
        const context = join(dir, "calls", `${n}.context`);
        const dockerfile = join(dir, "calls", `${n}.dockerfile`);
        const configDir = join(dir, "calls", `${n}.configdir`);
        return {
          /** The build context as docker was given it, kept whole. */
          contextDir: join(dir, "calls", `${n}.ctx`),
          /** Where the Docker config folder it was given was, and a copy of its config.json and contexts. */
          configDir: existsSync(configDir) ? readFileSync(configDir, "utf8").trim() : undefined,
          configCopy: join(dir, "calls", `${n}.config`),
          dockerfile: existsSync(dockerfile) ? readFileSync(dockerfile, "utf8") : undefined,
          args: readFileSync(join(dir, "calls", name), "utf8").trimEnd().split("\n"),
          env: readFileSync(join(dir, "calls", `${n}.env`), "utf8"),
          context: existsSync(context) ? readFileSync(context, "utf8").trimEnd().split("\n") : undefined,
        };
      });
  return {
    command,
    calls,
    builds: () => calls().filter((call) => call.args[0] === "build"),
    failBuilds: () => writeFileSync(join(dir, "fail-build"), ""),
    hang: () => writeFileSync(join(dir, "hang"), ""),
    /** A build fails, but a process it started (a login helper that never answers) keeps its output open. */
    leaveHelper: () => writeFileSync(join(dir, "leave-helper"), ""),
    /** Makes an image with this tag exist, as another build of it would have, with `id` as its id. */
    hasImage: (tag: string, id: string) => writeFileSync(join(dir, "images", tag.replace(/[:/]/g, "_")), `${id}\n`),
    /** The tags of the images there are now. */
    tags: () => readdirSync(join(dir, "images")).map((name) => name.replace("_", ":")).sort(),
    /** A container uses the image with this tag, so docker won't remove it. */
    inUse: (tag: string) => writeFileSync(join(dir, "in-use", tag.replace(/[:/]/g, "_")), ""),
  };
}

function images(docker: ReturnType<typeof fakeDocker>, timeoutMs?: number) {
  const root = mkdtempSync(join(tmpdir(), "sf-images-"));
  const dockerfile = join(root, "Dockerfile");
  writeFileSync(dockerfile, DOCKERFILE);
  const dataDir = join(root, "data");
  const adapter = new DockerSandboxImages({
    dataDir,
    dockerfile,
    docker: docker.command,
    agentUser: { uid: 501, gid: 20 },
    env: { PATH: process.env.PATH, HOME: "/Users/owner", DOCKER_HOST: "unix:///Users/owner/.docker/run/docker.sock", ...PLANTED },
    // A hook of its own, so the tags pinned below don't follow the real hook's source.
    finishCheckHook: () => HOOK,
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
  return { adapter, dockerfile, dataDir };
}

const TAG = /^software-factory-sandbox:[0-9a-f]{12}$/;

describe("DockerSandboxImages, the Base image", () => {
  it("is tagged by a hash of its definition and the agent's uid and gid", async () => {
    const docker = fakeDocker();
    const one = images(docker);
    const tag = await one.adapter.baseImage();
    expect(tag).toMatch(TAG);
    expect(await images(docker).adapter.baseImage()).toBe(tag);

    writeFileSync(one.dockerfile, `${DOCKERFILE}RUN echo changed\n`);
    expect(await one.adapter.baseImage()).not.toBe(tag);
    const otherUser = new DockerSandboxImages({ dataDir: one.dataDir, dockerfile: images(docker).dockerfile, docker: docker.command, agentUser: { uid: 502, gid: 20 } });
    expect(await otherUser.baseImage()).not.toBe(tag);
  });

  it("is tagged by the finish-check hook it gets too, so a change to the hook's source builds a new one", async () => {
    const docker = fakeDocker();
    const { dockerfile, dataDir } = images(docker);
    const adapter = (hook?: string) =>
      new DockerSandboxImages({ dataDir, dockerfile, docker: docker.command, agentUser: { uid: 501, gid: 20 }, ...(hook !== undefined && { finishCheckHook: () => hook }) });

    // By default, bundled from the Foreman's own source: no checked-in copy.
    const bundled = await adapter().baseImage();

    expect(await adapter(finishCheckHookScript()).baseImage()).toBe(bundled);
    expect(await adapter(`${finishCheckHookScript()}// changed\n`).baseImage()).not.toBe(bundled);
  });

  it("builds it with BuildKit, the agent's uid and gid, from a context holding only the Dockerfile and the finish-check hook, when no image has its hash", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);
    const tag = await adapter.baseImage();

    expect(await adapter.builtBase()).toBeUndefined();
    expect(await adapter.ensureBase()).toEqual({ ok: true, image: tag });

    const [build] = docker.builds();
    expect(build!.args.slice(0, 9)).toEqual(["build", "--progress=plain", "-t", tag, "--build-arg", "AGENT_UID=501", "--build-arg", "AGENT_GID=20", "-f"]);
    expect(build!.context).toEqual(["Dockerfile", BASE_CONTEXT_HOOK]);
    expect(readFileSync(join(build!.contextDir, BASE_CONTEXT_HOOK), "utf8")).toBe(HOOK);
    expect(build!.env).toMatch(/^DOCKER_BUILDKIT=1$/m);
    expect(build!.env).toMatch(/^DOCKER_HOST=unix:\/\/\/Users\/owner\/\.docker\/run\/docker\.sock$/m);
    expect(await adapter.builtBase()).toBe(tag);
  });

  it("reuses an image with its hash: no build", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);
    await adapter.ensureBase();

    expect(await adapter.ensureBase()).toEqual({ ok: true, image: await adapter.baseImage() });

    expect(docker.builds()).toHaveLength(1);
  });

  it("builds one at a time: a second ask waits for the first build, then finds its image", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);

    const [first, second] = await Promise.all([adapter.ensureBase(), adapter.ensureBase()]);

    expect(first.ok && second.ok).toBe(true);
    expect(docker.calls().map((call) => call.args[0])).toEqual(["image", "build", "image"]);
  });

  it("gives docker an environment with none of the factory's secrets", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);

    await adapter.ensureBase();

    expect(docker.calls().length).toBeGreaterThan(0);
    for (const call of docker.calls()) {
      for (const [name, value] of Object.entries(PLANTED)) {
        expect(call.env).not.toContain(value);
        expect(call.env).not.toMatch(new RegExp(`^${name}=`, "m"));
        expect(call.args.join(" ")).not.toContain(value);
      }
    }
  });

  it("keeps the last build's log under the data folder", async () => {
    const docker = fakeDocker();
    const { adapter, dataDir } = images(docker);

    await adapter.ensureBase();

    const log = readFileSync(join(dataDir, "sandbox-images", "base.log"), "utf8");
    expect(log).toContain(`#1 building ${await adapter.baseImage()}`);
    expect(log).toContain("#2 DONE");
  });

  it("reports a failed build with the last 60 lines of its log", async () => {
    const docker = fakeDocker();
    docker.failBuilds();
    const { adapter, dataDir } = images(docker);

    const result = await adapter.ensureBase();

    expect(result).toMatchObject({ ok: false, image: await adapter.baseImage(), error: "docker build exited with code 1." });
    const tail = result.ok ? [] : result.logTail.split("\n");
    expect(tail).toHaveLength(60);
    expect(tail[0]).toBe("#21 step 21");
    expect(tail.at(-1)).toBe("#80 step 80");
    expect(readFileSync(join(dataDir, "sandbox-images", "base.log"), "utf8")).toContain("#1 step 1\n");
    expect(await adapter.builtBase()).toBeUndefined();
  });

  it("stops a build past its time limit, which counts as failed", async () => {
    const docker = fakeDocker();
    docker.hang();
    const { adapter } = images(docker, 300);

    const result = await adapter.ensureBase();

    expect(result).toMatchObject({ ok: false, timedOut: true, error: "The build ran past its time limit (under a minute) and was stopped." });
  });

  it("reports a failed build at once when a process docker started still holds its output open", async () => {
    const docker = fakeDocker();
    docker.leaveHelper();
    const { adapter } = images(docker);

    const result = await adapter.ensureBase();

    expect(result).toMatchObject({ ok: false, error: "docker build exited with code 1.", logTail: "ERROR: DeadlineExceeded" });
  }, 10_000);

  describe("without the owner's Docker login helper, which waits for ever on a locked Mac", () => {
    /** An adapter whose owner's Docker config folder holds `files`; DOCKER_CONFIG names it, or HOME does (`.docker`). */
    function withDockerConfig(files: Record<string, string>, from: "HOME" | "DOCKER_CONFIG" = "HOME") {
      const docker = fakeDocker();
      const home = mkdtempSync(join(tmpdir(), "sf-docker-home-"));
      const ownersDir = join(home, ".docker");
      mkdirSync(join(ownersDir, "contexts"), { recursive: true });
      writeFileSync(join(ownersDir, "contexts", "meta.json"), "the owner's context");
      for (const [name, content] of Object.entries(files)) writeFileSync(join(ownersDir, name), content);
      const { dockerfile, dataDir } = images(docker);
      const env = { PATH: process.env.PATH, ...(from === "HOME" ? { HOME: home } : { HOME: "/Users/nobody", DOCKER_CONFIG: ownersDir }) };
      const adapter = new DockerSandboxImages({ dataDir, dockerfile, docker: docker.command, agentUser: { uid: 501, gid: 20 }, env, finishCheckHook: () => HOOK });
      return { docker, adapter, ownersDir };
    }

    it.each(["HOME", "DOCKER_CONFIG"] as const)("gives a build the owner's Docker settings but no login helper (config folder from %s)", async (from) => {
      const config = JSON.stringify({ auths: { "ghcr.io": {} }, credsStore: "desktop", credHelpers: { "gcr.io": "gcloud" }, currentContext: "desktop-linux", proxies: { default: { httpProxy: "http://proxy:3128" } } });
      const { docker, adapter, ownersDir } = withDockerConfig({ "config.json": config }, from);

      expect(await adapter.ensureBase()).toMatchObject({ ok: true });

      const [build] = docker.builds();
      expect(build?.configDir).not.toBe(ownersDir);
      expect(JSON.parse(readFileSync(join(build!.configCopy, "config.json"), "utf8"))).toEqual({
        auths: { "ghcr.io": {} },
        currentContext: "desktop-linux",
        proxies: { default: { httpProxy: "http://proxy:3128" } },
      });
      expect(readFileSync(join(build!.configCopy, "contexts", "meta.json"), "utf8")).toBe("the owner's context");
      // The owner's own folder is left as it was, and the build's is gone.
      expect(readFileSync(join(ownersDir, "config.json"), "utf8")).toBe(config);
      expect(readFileSync(join(ownersDir, "contexts", "meta.json"), "utf8")).toBe("the owner's context");
      expect(existsSync(build!.configDir!)).toBe(false);
    });

    it.each([
      ["no config.json", {}],
      ["a config.json that isn't JSON", { "config.json": "{" }],
      ["a helper and no logins", { "config.json": '{"credsStore":"desktop"}' }],
    ])("names a login that is empty with %s, or docker would pick the Mac's Keychain helper itself", async (_, files) => {
      const { docker, adapter } = withDockerConfig(files as Record<string, string>);

      expect(await adapter.ensureBase()).toMatchObject({ ok: true });

      expect(JSON.parse(readFileSync(join(docker.builds()[0]!.configCopy, "config.json"), "utf8"))).toEqual({ auths: { "https://index.docker.io/v1/": {} } });
    });

    it("keeps a login written in config.json itself, in a file only the factory's user can read", async () => {
      const auths = { "ghcr.io": { auth: Buffer.from("someone:not-a-real-login").toString("base64") } };
      const { docker, adapter } = withDockerConfig({ "config.json": JSON.stringify({ auths }) });

      await adapter.ensureBase();

      const copy = join(docker.builds()[0]!.configCopy, "config.json");
      expect(JSON.parse(readFileSync(copy, "utf8"))).toEqual({ auths });
      expect(statSync(copy).mode & 0o077).toBe(0);
    });
  });

  it("reports docker that won't start as a failed build", async () => {
    const { adapter } = images({ ...fakeDocker(), command: join(tmpdir(), "no-such-docker-command") });

    const result = await adapter.ensureBase();

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toContain("couldn't run docker");
    // Not the Dockerfile's doing: Onboarding's check tries it again rather than send the agent back.
    expect(result).toMatchObject({ notStarted: true });
  });
});

const REPO = "kobikis/turncall";
const REPO_DOCKERFILE = "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\nRUN apt-get update && apt-get install -y --no-install-recommends redis-server\n";
const REPO_TAG = /^sandcastle:kobikis-turncall-[0-9a-f]{12}$/;
/** The factory's own first line of every Repo image's Dockerfile, then a blank line, so no repo line can be read as a parser directive. */
const FACTORY_SYNTAX = "# syntax=docker/dockerfile:1\n\n";

describe("DockerSandboxImages, a Target Repo's image", () => {
  /** The adapter with its Base image built, as the Foreman has it before any repo build. */
  async function withBase(docker = fakeDocker()) {
    const made = images(docker);
    const base = (await made.adapter.ensureBase()) as { image: string };
    return { ...made, docker, base: base.image, request: { targetRepo: REPO, dockerfile: REPO_DOCKERFILE, baseImage: base.image } };
  }

  it("is built from the Dockerfile alone, on the Base image (FACTORY_BASE_IMAGE), tagged sandcastle:<owner>-<name>-<hash>", async () => {
    const { adapter, docker, base, request } = await withBase();

    expect(await adapter.builtRepo(request)).toBeUndefined();
    const result = await adapter.ensureRepo(request);

    expect(result).toEqual({ ok: true, image: expect.stringMatching(REPO_TAG) });
    const build = docker.builds().at(-1)!;
    const tag = result.ok ? result.image : "";
    expect(build.args).toEqual([
      "build", "--progress=plain", "-t", tag,
      "--build-arg", "AGENT_UID=501", "--build-arg", "AGENT_GID=20",
      "--build-arg", `FACTORY_BASE_IMAGE=${base}`,
      "-f", expect.stringMatching(/Dockerfile$/), expect.any(String),
    ]);
    expect(build.context).toEqual(["Dockerfile"]);
    expect(build.dockerfile!.startsWith(`${FACTORY_SYNTAX}${REPO_DOCKERFILE}`)).toBe(true);
    expect(build.env).toMatch(/^DOCKER_BUILDKIT=1$/m);
    expect(await adapter.builtRepo(request)).toBe(tag);
  });

  it("ends with the factory's last stage: setuid and setgid bits stripped, the hook and managed settings checked against the Base image's, user agent", async () => {
    const { adapter, docker, base, request } = await withBase();

    await adapter.ensureRepo(request);

    const built = docker.builds().at(-1)!.dockerfile!;
    const added = built.slice(FACTORY_SYNTAX.length + REPO_DOCKERFILE.length).split("\n");
    const instructions = added.filter((line) => /^[A-Z]+ /.test(line));
    expect(instructions.map((line) => line.split(" ")[0])).toEqual(["LABEL", "USER", "ENV", "ARG", "ARG", "RUN", "RUN", "USER"]);
    expect(instructions[1]).toBe("USER root");
    // What changes how node, claude and the shells start is the Base image's again (it sets none of them), before any check runs.
    expect(instructions[2]).toBe("ENV NODE_OPTIONS= LD_PRELOAD= LD_AUDIT= BASH_ENV=");
    expect(instructions[5]).toBe("RUN find / -xdev -perm /6000 -type f -exec chmod a-s {} + \\");
    expect(added).toContain('  && test -z "$(find / -xdev -perm /6000 -type f)"');
    // Checked against the Base image it was built on, mounted for the one step and never copied in.
    expect(instructions[6]).toBe(`RUN --mount=type=bind,from=${base},source=/,target=/tmp/factory-base \\`);
    // claude, codex, node, setpriv and tini: where PATH finds them now, and their SHA-256, as the Base image recorded them.
    expect(built).toContain("done < /tmp/factory-base/opt/factory/commands");
    expect(built).toContain('[ "$(command -v "$name")" = "$path" ]');
    expect(built).toContain("test ! -e /etc/ld.so.preload");
    expect(built).toContain("for path in /opt/factory /opt/factory/finish-check.mjs /etc/claude-code /etc/claude-code/managed-settings.json; do");
    expect(built).toContain("sha256sum");
    expect(built).toContain('test "$(id -u agent):$(id -g agent)" = "$AGENT_UID:$AGENT_GID"');
    expect(built.endsWith("USER ${AGENT_UID}:${AGENT_GID}\n")).toBe(true);
  });

  it("starts the last stage on a line of its own after a Dockerfile with no final newline", async () => {
    const { adapter, docker, request } = await withBase();

    await adapter.ensureRepo({ ...request, dockerfile: REPO_DOCKERFILE.trimEnd() });

    expect(docker.builds().at(-1)!.dockerfile).toContain("redis-server\n\n# --- The Software Factory's last stage");
  });

  it("refuses a Dockerfile in the old full-template form without building it, saying why", async () => {
    const { adapter, docker, request } = await withBase();
    const builds = docker.builds().length;

    const result = await adapter.ensureRepo({ ...request, dockerfile: "FROM node:22-bookworm\nRUN echo hi\n" });

    expect(result).toEqual({
      ok: false,
      image: "sandcastle:kobikis-turncall",
      error: "Its .sandcastle/Dockerfile isn't in the short form: its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE.",
      logTail: "",
    });
    expect(docker.builds()).toHaveLength(builds);
  });

  it("knows the short form: one stage, FROM the Base image's build arg after ARG FACTORY_BASE_IMAGE, and no parser directive", async () => {
    const short = [
      "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n",
      "# Our toolchain.\n\nARG PYTHON=3.12\nARG FACTORY_BASE_IMAGE\r\nfrom $FACTORY_BASE_IMAGE AS tools\r\nUSER root\n",
      "ARG FACTORY_BASE_IMAGE=node:22-bookworm\nFROM ${FACTORY_BASE_IMAGE}\n",
      // A comment that isn't key=value is only a comment.
      "# Python 3.12 = what the tests need\nARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n",
      "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\nRUN apt-get update \\\n  && apt-get install -y --no-install-recommends python3-venv\n",
    ];
    const refused: [string, string][] = [
      ["FROM node:22-bookworm\nARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n", "its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE"],
      ["FROM ${FACTORY_BASE_IMAGE}\n", "its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE"],
      ["ARG FACTORY_BASE_IMAGE\nRUN echo hi\nFROM ${FACTORY_BASE_IMAGE}\n", "its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE"],
      ["ARG FACTORY_BASE_IMAGE\nFROM --platform=linux/amd64 ${FACTORY_BASE_IMAGE}\n", "its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE"],
      ["ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}-slim\n", "its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE"],
      ["# Nothing but a comment\n", "its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE"],
      // A parser directive would choose BuildKit's frontend, or how the file is read, before the factory's last stage.
      ["# syntax=docker/dockerfile:1\nARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n", "it has a parser directive (# syntax=docker/dockerfile:1): the factory chooses how the file is read"],
      ["#syntax=example.com/frontend\nARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n", "it has a parser directive (#syntax=example.com/frontend): the factory chooses how the file is read"],
      ["# escape=`\nARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n", "it has a parser directive (# escape=`): the factory chooses how the file is read"],
      ["# Toolchain\n\n# check=skip=all\nARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n", "it has a parser directive (# check=skip=all): the factory chooses how the file is read"],
      // One stage only: a later stage could copy the hook and settings back and make another agent.
      [
        "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE} AS tools\nRUN echo hi\nFROM ${FACTORY_BASE_IMAGE}\nCOPY --from=tools /opt/factory /opt/factory\n",
        "it has more than one FROM: the short form is one stage, on the base image",
      ],
      ["ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\nRUN echo hi\nFR\\\nOM debian:bookworm\n", "it has more than one FROM: the short form is one stage, on the base image"],
      ["ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n  from debian:bookworm\n", "it has more than one FROM: the short form is one stage, on the base image"],
    ];
    const { adapter, request } = await withBase();

    for (const dockerfile of short) expect(shortFormProblem(dockerfile), dockerfile).toBeUndefined();
    for (const dockerfile of short) expect(await adapter.ensureRepo({ ...request, dockerfile }), dockerfile).toMatchObject({ ok: true });
    for (const [dockerfile, why] of refused) expect(shortFormProblem(dockerfile), dockerfile).toBe(why);
    for (const [dockerfile, why] of refused) {
      expect(await adapter.ensureRepo({ ...request, dockerfile }), dockerfile).toMatchObject({ ok: false, error: `Its .sandcastle/Dockerfile isn't in the short form: ${why}.` });
    }
  });

  it("puts the factory's own syntax line first, so BuildKit reads every repo's file the same way", async () => {
    const { adapter, docker, request } = await withBase();

    await adapter.ensureRepo(request);

    expect(docker.builds().at(-1)!.dockerfile!.startsWith(`${FACTORY_SYNTAX}${REPO_DOCKERFILE}`)).toBe(true);
  });

  it("reuses an image with its tag; a changed Dockerfile or a new Base image id is a new tag", async () => {
    const { adapter, docker, base, request } = await withBase();
    const first = await adapter.ensureRepo(request);
    expect(await adapter.ensureRepo(request)).toEqual(first);
    expect(docker.builds()).toHaveLength(2);

    const changed = await adapter.ensureRepo({ ...request, dockerfile: `${REPO_DOCKERFILE}RUN true\n` });
    expect(changed.ok && first.ok && changed.image !== first.image).toBe(true);

    // The Base image built again under the same tag has a new id: the repo's tag changes with it.
    docker.hasImage(base, "rebuilt");
    const rebased = await adapter.ensureRepo(request);
    expect(rebased.ok && first.ok && rebased.image !== first.image).toBe(true);
    expect(docker.builds()).toHaveLength(4);
  });

  it("names a Local repo's image and log after its name", async () => {
    const { adapter, dataDir, request } = await withBase();

    const result = await adapter.ensureRepo({ ...request, targetRepo: "local/Tools/Offline" });

    expect(result).toEqual({ ok: true, image: expect.stringMatching(/^sandcastle:local-tools-offline-[0-9a-f]{12}$/) });
    expect(existsSync(join(dataDir, "sandbox-images", "local-tools-offline.log"))).toBe(true);
  });

  it("goes through the same one-at-a-time queue as the Base image", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);
    const baseImage = await adapter.baseImage();

    await Promise.all([adapter.ensureBase(), adapter.ensureRepo({ targetRepo: REPO, dockerfile: REPO_DOCKERFILE, baseImage })]);

    expect(docker.calls().map((call) => call.args[0])).toEqual(["image", "build", "image", "image", "build"]);
  });

  it("keeps the repo's last build log, and reports a failed build with its last 60 lines", async () => {
    const { adapter, docker, dataDir, request } = await withBase();
    docker.failBuilds();

    const result = await adapter.ensureRepo(request);

    expect(result).toMatchObject({ ok: false, image: expect.stringMatching(REPO_TAG), error: "docker build exited with code 1." });
    expect(result.ok ? [] : result.logTail.split("\n")).toHaveLength(60);
    expect(adapter.repoLogPath(REPO)).toBe(join(dataDir, "sandbox-images", "kobikis-turncall.log"));
    expect(readFileSync(adapter.repoLogPath(REPO), "utf8")).toContain("#1 step 1\n");
    expect(await adapter.builtRepo(request)).toBeUndefined();
  });

  it("gives docker an environment with none of the factory's secrets", async () => {
    const { adapter, docker, request } = await withBase();

    await adapter.ensureRepo(request);

    for (const call of docker.calls()) {
      for (const value of Object.values(PLANTED)) {
        expect(call.env).not.toContain(value);
        expect(call.args.join(" ")).not.toContain(value);
      }
    }
  });

  it("fails without building when the Base image isn't there", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);

    const result = await adapter.ensureRepo({ targetRepo: REPO, dockerfile: REPO_DOCKERFILE, baseImage: await adapter.baseImage() });

    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("base image"), notStarted: true });
    expect(docker.builds()).toEqual([]);
  });
});

describe("DockerSandboxImages, cleaning up old images", () => {
  const tag = (hex: string) => `sandcastle:kobikis-turncall-${hex.repeat(12)}`;

  it("removes the repo's images but the ones kept, and no other repo's, even one whose name starts the same", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);
    for (const [image, id] of [
      [tag("a"), "a"], [tag("b"), "b"], [tag("c"), "c"],
      [`sandcastle:kobikis-turncall-two-${"d".repeat(12)}`, "d"],
      ["sandcastle:kobikis-other-eeeeeeeeeeee", "e"],
      ["sandcastle:kobikis-turncall", "f"],
    ] as const) docker.hasImage(image, id);

    await adapter.pruneImages({ targetRepo: REPO, keep: [tag("c"), tag("b")] });

    expect(docker.tags()).toEqual([
      "sandcastle:kobikis-other-eeeeeeeeeeee",
      "sandcastle:kobikis-turncall",
      `sandcastle:kobikis-turncall-two-${"d".repeat(12)}`,
      tag("b"),
      tag("c"),
    ].sort());
    expect(docker.calls().filter((call) => call.args[1] === "rm").map((call) => call.args)).toEqual([["image", "rm", tag("a")]]);
  });

  it("leaves the images the Foreman says a Run or a test run still uses, though no container holds them now", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);
    for (const hex of ["a", "b", "c", "d"]) docker.hasImage(tag(hex), hex);

    await adapter.pruneImages({ targetRepo: REPO, keep: [tag("d"), tag("c")], inUse: [tag("a")] });

    expect(docker.tags()).toEqual([tag("a"), tag("c"), tag("d")]);
  });

  it("removes the Base image's older tags, never one it didn't tag by hash", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);
    for (const image of ["software-factory-sandbox:111111111111", "software-factory-sandbox:222222222222", "software-factory-sandbox:333333333333", "software-factory-sandbox:latest"]) {
      docker.hasImage(image, "x");
    }

    await adapter.pruneImages({ keep: ["software-factory-sandbox:333333333333", "software-factory-sandbox:222222222222"] });

    expect(docker.tags()).toEqual(["software-factory-sandbox:222222222222", "software-factory-sandbox:333333333333", "software-factory-sandbox:latest"]);
  });

  it("leaves an image a container still uses, and goes on", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);
    for (const hex of ["a", "b", "c"]) docker.hasImage(tag(hex), hex);
    docker.inUse(tag("a"));

    await expect(adapter.pruneImages({ targetRepo: REPO, keep: [tag("c")] })).resolves.toBeUndefined();

    expect(docker.tags()).toEqual([tag("a"), tag("c")]);
  });

  it("goes through the build queue, after the build before it", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);

    await Promise.all([adapter.ensureBase(), adapter.pruneImages({ keep: [] })]);

    // It finds the image the build made, and (kept by nothing here) removes it.
    expect(docker.calls().map((call) => call.args.slice(0, 2).join(" "))).toEqual(["image inspect", "build --progress=plain", "image ls", "image rm"]);
  });

  it("gives docker an environment with none of the factory's secrets", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);
    docker.hasImage(tag("a"), "a");

    await adapter.pruneImages({ targetRepo: REPO, keep: [] });

    for (const call of docker.calls()) {
      for (const value of Object.values(PLANTED)) expect(call.env).not.toContain(value);
    }
  });
});

describe("DockerSandboxImages, Rebuild and the last build log", () => {
  async function withBase() {
    const docker = fakeDocker();
    const made = images(docker);
    const base = (await made.adapter.ensureBase()) as { image: string };
    return { ...made, docker, request: { targetRepo: REPO, dockerfile: REPO_DOCKERFILE, baseImage: base.image } };
  }

  it("Rebuild builds a new tag (its revision is in the hash) without the layer cache, and leaves the image it replaces", async () => {
    const { adapter, docker, request } = await withBase();
    const first = await adapter.ensureRepo(request);
    const image = first.ok ? first.image : "";
    const before = docker.calls().find((call) => call.args[0] === "build" && call.args.includes(image));
    expect(before?.args).not.toContain("--no-cache");

    const revised = { ...request, revision: "2026-12-11T11:30:00.000Z" };
    const rebuilt = await adapter.ensureRepo(revised, { rebuild: true });

    expect(rebuilt).toEqual({ ok: true, image: expect.stringMatching(REPO_TAG) });
    const tag = rebuilt.ok ? rebuilt.image : "";
    expect(tag).not.toBe(image);
    const build = docker.builds().at(-1)!;
    expect(build.args.slice(0, 4)).toEqual(["build", "--progress=plain", "-t", tag]);
    expect(build.args).toContain("--no-cache");
    // The image a waiting Run may still need is left for the clean-up, which the Foreman tells what is in use.
    expect(docker.calls().filter((call) => call.args[1] === "rm")).toEqual([]);
    expect(await adapter.builtRepo(request)).toBe(image);
    expect(await adapter.builtRepo(revised)).toBe(tag);
  });

  it("builds Onboarding's proof under its own tag and log, which the repo's tag, log and clean-up never touch, and removes it after", async () => {
    const { adapter, docker, dataDir, request } = await withBase();
    const repo = await adapter.ensureRepo(request);

    const proof = await adapter.ensureRepo(request, { onboarding: true });

    expect(proof).toEqual({ ok: true, image: expect.stringMatching(/^sandcastle-onboarding:kobikis-turncall-[0-9a-f]{12}$/) });
    const image = proof.ok ? proof.image : "";
    expect(image.slice(image.indexOf(":"))).toBe((repo.ok ? repo.image : "").slice("sandcastle".length));
    expect(readFileSync(join(dataDir, "sandbox-images", "onboarding", "kobikis-turncall.log"), "utf8")).toContain(`#1 building ${image}`);
    expect(await adapter.buildLog(REPO)).toContain(`#1 building ${repo.ok ? repo.image : ""}`);

    await adapter.pruneImages({ targetRepo: REPO, keep: [] });
    expect(docker.tags()).toContain(image);

    await adapter.removeImage(image);
    expect(docker.tags()).not.toContain(image);
    expect(docker.calls().at(-1)!.args).toEqual(["image", "rm", image]);
  });

  it("keeps the last build log of each image to read: the base's and each repo's, none before a build", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);
    expect(await adapter.buildLog()).toBeUndefined();
    expect(await adapter.buildLog(REPO)).toBeUndefined();

    const base = (await adapter.ensureBase()) as { image: string };
    await adapter.ensureRepo({ targetRepo: REPO, dockerfile: REPO_DOCKERFILE, baseImage: base.image });

    expect(await adapter.buildLog()).toContain(`#1 building ${base.image}`);
    expect(await adapter.buildLog(REPO)).toMatch(/#1 building sandcastle:kobikis-turncall-/);
  });
});

describe("DockerSandboxImages, a repo image built warm (the Run Recipe's Warm step)", () => {
  /** The adapter with its Base image built under a known id, so a tag can be pinned. */
  async function withBase(docker = fakeDocker()) {
    const made = images(docker);
    const base = (await made.adapter.ensureBase()) as { image: string };
    docker.hasImage(base.image, "pinned-base-id");
    return { ...made, docker, base: base.image, request: { targetRepo: REPO, dockerfile: REPO_DOCKERFILE, baseImage: base.image } };
  }
  const WARM = {
    script: "uv sync --frozen\npg_ctl start -w && createdb app_template && alembic upgrade head && pg_ctl stop -w",
    inputs: [
      { path: "migrations/0001_init.py", content: "CREATE TABLE calls ();\n" },
      { path: "pyproject.toml", content: "[project]\nname = 'turncall'\n" },
      { path: "uv.lock", content: "version = 1\n" },
    ],
  };

  /** A file in a build's context as docker was given it, or undefined. */
  function contextFile(build: { contextDir: string }, path: string): string | undefined {
    const file = join(build.contextDir, path);
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  }
  function contextFiles(dir: string, prefix = ""): string[] {
    return readdirSync(join(dir, prefix), { withFileTypes: true })
      .flatMap((entry) => (entry.isDirectory() ? contextFiles(dir, join(prefix, entry.name)) : [join(prefix, entry.name)]))
      .sort();
  }

  it("without a Warm step, is tagged exactly as before Warm existed", async () => {
    const { adapter, request } = await withBase();
    // Pinned: the hash has nothing of Warm without one. (It moved once, when the Base image's tag took in the finish-check hook.)
    expect(await adapter.repoImage(request)).toBe("sandcastle:kobikis-turncall-18aa4a6bb328");
  });

  it("is a new tag when an input's content changes, and the same tag when nothing does", async () => {
    const { adapter, request } = await withBase();
    const cold = await adapter.repoImage(request);
    const warm = await adapter.repoImage({ ...request, warm: WARM });
    expect(warm).toMatch(REPO_TAG);
    expect(warm).not.toBe(cold);
    expect(await adapter.repoImage({ ...request, warm: { ...WARM, inputs: [...WARM.inputs] } })).toBe(warm);

    const lockChanged = { ...WARM, inputs: WARM.inputs.map((input) => (input.path === "uv.lock" ? { ...input, content: "version = 2\n" } : input)) };
    expect(await adapter.repoImage({ ...request, warm: lockChanged })).not.toBe(warm);
    const migrationAdded = { ...WARM, inputs: [...WARM.inputs, { path: "migrations/0002_more.py", content: "ALTER TABLE calls;\n" }] };
    expect(await adapter.repoImage({ ...request, warm: migrationAdded })).not.toBe(warm);
    expect(await adapter.repoImage({ ...request, warm: { ...WARM, script: "uv sync" } })).not.toBe(warm);
  });

  it("copies only the listed inputs into the build and runs Warm after the repo's toolchain, as agent, before the factory's last stage", async () => {
    const { adapter, docker, request } = await withBase();

    const result = await adapter.ensureRepo({ ...request, warm: WARM });

    expect(result).toEqual({ ok: true, image: expect.stringMatching(REPO_TAG) });
    const build = docker.builds().at(-1)!;
    expect(contextFiles(build.contextDir)).toEqual(["Dockerfile", "warm-inputs/migrations/0001_init.py", "warm-inputs/pyproject.toml", "warm-inputs/uv.lock", "warm.sh"]);
    expect(contextFile(build, "warm-inputs/uv.lock")).toBe("version = 1\n");
    expect(contextFile(build, "warm.sh")).toBe(`${WARM.script}\n`);

    const built = build.dockerfile!;
    expect(built.startsWith(`${FACTORY_SYNTAX}${REPO_DOCKERFILE}`)).toBe(true);
    const warmAt = built.indexOf('LABEL software-factory.warm="1"');
    const lastStageAt = built.indexOf("# --- The Software Factory's last stage");
    expect(warmAt).toBeGreaterThan(FACTORY_SYNTAX.length + REPO_DOCKERFILE.length - 1);
    expect(lastStageAt).toBeGreaterThan(warmAt);
    const warmInstructions = built.slice(warmAt, lastStageAt).split("\n").filter((line) => /^[A-Z]+ /.test(line));
    expect(warmInstructions).toEqual([
      'LABEL software-factory.warm="1"',
      "ARG AGENT_UID",
      "ARG AGENT_GID",
      "COPY --chown=${AGENT_UID}:${AGENT_GID} warm-inputs/ /home/agent/warm/",
      "USER ${AGENT_UID}:${AGENT_GID}",
      "RUN --mount=type=bind,source=warm.sh,target=/tmp/factory-warm.sh cd /home/agent/warm && sh -e /tmp/factory-warm.sh",
    ]);
  });

  it("refuses an input outside the repo without building", async () => {
    const { adapter, docker, request } = await withBase();
    const builds = docker.builds().length;

    const result = await adapter.ensureRepo({ ...request, warm: { ...WARM, inputs: [{ path: "../secrets/env", content: "x" }] } });

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toContain("../secrets/env");
    expect(docker.builds()).toHaveLength(builds);
  });

  it("reports a failing Warm as a failed build with its log's tail", async () => {
    const { adapter, docker, request } = await withBase();
    docker.failBuilds();

    const result = await adapter.ensureRepo({ ...request, warm: WARM });

    expect(result).toMatchObject({ ok: false, error: "docker build exited with code 1." });
    expect(result.ok ? "" : result.logTail).toContain("#80 step 80");
  });
});

describe("DockerSandboxImages with repositories of its own (a Benchmark's)", () => {
  const LIVE = ["software-factory-sandbox:111111111111", "sandcastle:kobikis-example-app-111111111111", "sandcastle-onboarding:kobikis-example-app-111111111111"];

  it("builds, finds and cleans up its own images, and never the live factory's for the same repo", async () => {
    const docker = fakeDocker();
    const { dockerfile, dataDir } = images(docker);
    for (const image of LIVE) docker.hasImage(image, "live");
    const adapter = new DockerSandboxImages({ dataDir, dockerfile, docker: docker.command, agentUser: { uid: 501, gid: 20 }, env: { PATH: process.env.PATH, HOME: "/Users/owner" }, finishCheckHook: () => HOOK, repositories: BENCHMARK_IMAGE_REPOSITORIES });

    const base = await adapter.ensureBase();
    const request = { targetRepo: "kobikis/example-app", dockerfile: "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n", baseImage: base.image };
    const repo = await adapter.ensureRepo(request);
    const proof = await adapter.ensureRepo(request, { onboarding: true });

    expect([base, repo, proof].map((built) => [built.ok, built.image.split(":")[0]])).toEqual([
      [true, "software-factory-benchmark"],
      [true, "sandcastle-benchmark"],
      [true, "sandcastle-benchmark-onboarding"],
    ]);
    expect(await adapter.builtRepo(request)).toBe(repo.image);

    await adapter.pruneImages({ keep: [] });
    await adapter.pruneImages({ targetRepo: "kobikis/example-app", keep: [] });

    expect(docker.tags()).toEqual([...LIVE, proof.image].sort());
  });
});
