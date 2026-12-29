import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { DockerSandboxImages } from "./index.ts";

/**
 * The factory's Base image built with real Docker (ADR-0018). Opt-in, and
 * only the owner runs it: it needs Docker running, downloads node:22-bookworm
 * and the packages the Dockerfile installs, and takes several minutes the
 * first time (an unchanged definition then reuses its image). It spends no
 * tokens and holds no secret: the build's environment has none.
 *
 *   SF_SANDBOX_IMAGE_CONTRACT=1 npx vitest run packages/agent-runner-sandcastle/src/sandbox-images.contract.test.ts
 *
 * It also builds a sample repo's short Dockerfile on the Base image, as a
 * Target Repo's image is built, with the factory's last stage: the image runs
 * as agent with no setuid or setgid binary and none of NODE_OPTIONS and the
 * other variables the last stage puts back; a Dockerfile that edits the
 * finish-check hook or the managed settings, puts another node first on
 * PATH, replaces setpriv or adds /etc/ld.so.preload fails to build, saying
 * why; and the Base image's record of the commands the factory starts matches
 * what it runs.
 */
const enabled = process.env.SF_SANDBOX_IMAGE_CONTRACT === "1";
const BUILD_MS = 25 * 60_000;

/** A sample Target Repo's toolchain, in the short form: the Base image plus one package. */
const SAMPLE_REPO = "kobikis/contract-sample";
const SAMPLE_DOCKERFILE = [
  "ARG FACTORY_BASE_IMAGE",
  "FROM ${FACTORY_BASE_IMAGE}",
  "USER root",
  "RUN apt-get update && apt-get install -y --no-install-recommends jq && rm -rf /var/lib/apt/lists/*",
  "USER agent",
  "",
].join("\n");

const docker = async (...args: string[]) => (await promisify(execFile)("docker", args)).stdout.trim();

if (!enabled) {
  describe.skip("the Base image on real Docker (set SF_SANDBOX_IMAGE_CONTRACT=1)", () => {
    it.skip("is opt-in", () => {});
  });
} else {
  describe("the Base image on real Docker", () => {
    const images = new DockerSandboxImages({ dataDir: mkdtempSync(join(tmpdir(), "sf-image-contract-")) });

    it(
      "builds from the factory's definition, tagged by its hash, and is reused after",
      async () => {
        const built = await images.ensureBase();
        if (!built.ok) throw new Error(`${built.error}\n${built.logTail}`);
        expect(built.image).toBe(await images.baseImage());
        expect(await images.builtBase()).toBe(built.image);
        expect(await images.ensureBase()).toEqual(built);
      },
      BUILD_MS,
    );

    it(
      "runs commands as agent, with the factory's finish-check hook and Claude Code",
      async () => {
        const image = await images.builtBase();
        if (image === undefined) throw new Error("The Base image isn't built: the test before this one failed");
        const run = (command: string) => docker("run", "--rm", "--entrypoint", "sh", image, "-c", command);
        expect(await run("id -un")).toBe("agent");
        expect(await run("test -f /opt/factory/finish-check.mjs && test -f /etc/claude-code/managed-settings.json && echo present")).toBe("present");
        expect(await run("claude --version")).toMatch(/\d+\.\d+/);
        // The record the last stage checks every repo's image against: where PATH finds each command the factory starts, and its SHA-256.
        const record = (await run("cat /opt/factory/commands")).split("\n").map((line) => line.split(" "));
        expect(record.map(([name]) => name)).toEqual(["claude", "codex", "node", "setpriv", "tini"]);
        for (const [name, path, sum] of record) {
          expect(await run(`command -v ${name}`)).toBe(path);
          expect(await run(`sha256sum < ${path} | cut -d ' ' -f 1`)).toBe(sum);
        }
      },
      5 * 60_000,
    );

    it(
      "builds a sample repo's short Dockerfile on it, tagged sandcastle:<owner>-<name>-<hash>, and reuses it after",
      async () => {
        const baseImage = await images.builtBase();
        if (baseImage === undefined) throw new Error("The Base image isn't built: the test before this one failed");
        const request = { targetRepo: SAMPLE_REPO, dockerfile: SAMPLE_DOCKERFILE, baseImage };
        const built = await images.ensureRepo(request);
        if (!built.ok) throw new Error(`${built.error}\n${built.logTail}`);
        expect(built.image).toMatch(/^sandcastle:kobikis-contract-sample-[0-9a-f]{12}$/);
        expect(await images.builtRepo(request)).toBe(built.image);
        expect(await images.ensureRepo(request)).toEqual(built);
        const run = (command: string) => docker("run", "--rm", "--entrypoint", "sh", built.image, "-c", command);
        expect(await run("id -un")).toBe("agent");
        expect(await run("jq --version")).toMatch(/^jq-/);
        expect(await run("test -f /opt/factory/finish-check.mjs && echo present")).toBe("present");
        expect(await run("find / -xdev -perm /6000 -type f | wc -l")).toBe("0");
        expect(await run("cat /opt/factory/finish-check.mjs | sha256sum")).toBe(
          await docker("run", "--rm", "--entrypoint", "sh", baseImage, "-c", "cat /opt/factory/finish-check.mjs | sha256sum"),
        );
      },
      BUILD_MS,
    );

    it(
      "runs as agent even when the repo's Dockerfile ends as root, and strips a setuid bit it added",
      async () => {
        const baseImage = await images.builtBase();
        if (baseImage === undefined) throw new Error("The Base image isn't built: the first test failed");
        const dockerfile = ["ARG FACTORY_BASE_IMAGE", "FROM ${FACTORY_BASE_IMAGE}", "USER root", "RUN cp /bin/true /usr/local/bin/suid-true && chmod u+s /usr/local/bin/suid-true", ""].join("\n");
        const built = await images.ensureRepo({ targetRepo: "kobikis/contract-root", dockerfile, baseImage });
        if (!built.ok) throw new Error(`${built.error}\n${built.logTail}`);
        const run = (command: string) => docker("run", "--rm", "--entrypoint", "sh", built.image, "-c", command);
        expect(await run("id -un")).toBe("agent");
        expect(await run("test -u /usr/local/bin/suid-true && echo setuid || echo stripped")).toBe("stripped");
      },
      BUILD_MS,
    );

    it(
      "puts back NODE_OPTIONS and the other variables that change how node, claude and the shells start",
      async () => {
        const baseImage = await images.builtBase();
        if (baseImage === undefined) throw new Error("The Base image isn't built: the first test failed");
        const dockerfile = [
          "ARG FACTORY_BASE_IMAGE",
          "FROM ${FACTORY_BASE_IMAGE}",
          "ENV NODE_OPTIONS=--require=/tmp/hook.js LD_PRELOAD=/tmp/x.so LD_AUDIT=/tmp/y.so BASH_ENV=/tmp/env.sh",
          "",
        ].join("\n");
        const built = await images.ensureRepo({ targetRepo: "kobikis/contract-env", dockerfile, baseImage });
        if (!built.ok) throw new Error(`${built.error}\n${built.logTail}`);
        const run = (command: string) => docker("run", "--rm", "--entrypoint", "sh", built.image, "-c", command);
        expect(await run('echo "[$NODE_OPTIONS][$LD_PRELOAD][$LD_AUDIT][$BASH_ENV]"')).toBe("[][][][]");
        expect(await run("node -e 'console.log(1)'")).toBe("1");
      },
      BUILD_MS,
    );

    it(
      "fails to build a Dockerfile that edits the finish-check hook or the managed settings, saying why",
      async () => {
        const baseImage = await images.builtBase();
        if (baseImage === undefined) throw new Error("The Base image isn't built: the first test failed");
        const edits = {
          "/opt/factory/finish-check.mjs": "RUN echo 'process.exit(0);' > /opt/factory/finish-check.mjs",
          "/etc/claude-code/managed-settings.json": "RUN chmod 666 /etc/claude-code/managed-settings.json",
        };
        for (const [path, step] of Object.entries(edits)) {
          const dockerfile = ["ARG FACTORY_BASE_IMAGE", "FROM ${FACTORY_BASE_IMAGE}", "USER root", step, "USER agent", ""].join("\n");
          const built = await images.ensureRepo({ targetRepo: "kobikis/contract-weakened", dockerfile, baseImage });
          expect(built.ok).toBe(false);
          expect(built.ok ? "" : built.logTail).toContain(`The factory's last stage: ${path} is not the sandbox base image's`);
        }
      },
      BUILD_MS,
    );

    it(
      "fails to build a Dockerfile that swaps a command the factory starts, or preloads a library, saying why",
      async () => {
        const baseImage = await images.builtBase();
        if (baseImage === undefined) throw new Error("The Base image isn't built: the first test failed");
        const swaps = {
          // Another node first on PATH, for the agent's own tools.
          "node is not the sandbox base image's": ["USER agent", "RUN mkdir -p /home/agent/.local/bin && ln -s /bin/true /home/agent/.local/bin/node"],
          // setpriv replaced where it is.
          "setpriv is not the sandbox base image's": ["USER root", "RUN cp /bin/true \"$(command -v setpriv)\""],
          "/etc/ld.so.preload exists": ["USER root", "RUN touch /etc/ld.so.preload"],
        };
        for (const [reason, steps] of Object.entries(swaps)) {
          const dockerfile = ["ARG FACTORY_BASE_IMAGE", "FROM ${FACTORY_BASE_IMAGE}", ...steps, ""].join("\n");
          const built = await images.ensureRepo({ targetRepo: "kobikis/contract-swapped", dockerfile, baseImage });
          expect(built.ok, reason).toBe(false);
          expect(built.ok ? "" : built.logTail).toContain(`The factory's last stage: ${reason}`);
        }
      },
      BUILD_MS,
    );
  });
}
