import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DockerSandboxImages } from "./sandbox-images.ts";

/** Built at run time, so no secret-shaped literal sits in the source. */
const PLANTED = {
  ANTHROPIC_API_KEY: ["sk-ant-api03-", "PLANTED-BUILD-KEY"].join(""),
  CLAUDE_CODE_OAUTH_TOKEN: ["sk-ant-oat01-", "PLANTED-BUILD-TOKEN"].join(""),
  GH_TOKEN: ["ghp_", "PLANTEDBUILDTOKEN"].join(""),
  SLACK_BOT_TOKEN: ["xoxb-", "PLANTED-BUILD"].join(""),
  FACTORY_OWNER_TOKEN: ["owner-", "PLANTED-BUILD"].join(""),
};

const DOCKERFILE = "FROM node:22-bookworm\nARG AGENT_UID=1000\nARG AGENT_GID=1000\nRUN echo hello\n";

/**
 * A fake `docker` command: a shell script that records each call's
 * arguments, environment and build context under `dir/calls`, says an image
 * exists when `dir/images` has a file for it, makes one on a build, fails a
 * build while `dir/fail-build` exists (printing 80 numbered lines), and hangs
 * while `dir/hang` does. Nothing runs real Docker.
 */
function fakeDocker() {
  const dir = mkdtempSync(join(tmpdir(), "sf-fake-docker-"));
  mkdirSync(join(dir, "calls"));
  mkdirSync(join(dir, "images"));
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
      'if [ "$1" = image ]; then [ -f "$dir/images/$key" ] && echo sha256:abc && exit 0; echo "Error: No such image: $last" >&2; exit 1; fi',
      'if [ "$1" = build ]; then',
      '  ls -A "$last" > "$dir/calls/$n.context"',
      '  [ -f "$dir/hang" ] && exec sleep 30',
      '  if [ -f "$dir/fail-build" ]; then i=1; while [ $i -le 80 ]; do echo "#$i step $i"; i=$((i+1)); done; exit 1; fi',
      '  tag=""; prev=""; for arg; do [ "$prev" = -t ] && tag=$arg; prev=$arg; done',
      '  echo "#1 building $tag"; echo "#2 DONE" >&2',
      '  touch "$dir/images/$(printf %s "$tag" | tr ":/" "__")"',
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
        return {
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

  it("builds it with BuildKit, the agent's uid and gid, from a context holding only the Dockerfile, when no image has its hash", async () => {
    const docker = fakeDocker();
    const { adapter } = images(docker);
    const tag = await adapter.baseImage();

    expect(await adapter.builtBase()).toBeUndefined();
    expect(await adapter.ensureBase()).toEqual({ ok: true, image: tag });

    const [build] = docker.builds();
    expect(build!.args.slice(0, 9)).toEqual(["build", "--progress=plain", "-t", tag, "--build-arg", "AGENT_UID=501", "--build-arg", "AGENT_GID=20", "-f"]);
    expect(build!.context).toEqual(["Dockerfile"]);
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

  it("reports docker that won't start as a failed build", async () => {
    const { adapter } = images({ ...fakeDocker(), command: join(tmpdir(), "no-such-docker-command") });

    const result = await adapter.ensureBase();

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toContain("couldn't run docker");
  });
});
