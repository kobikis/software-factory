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
 * Target Repo's image is built. A later ticket adds the factory's last stage.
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
      },
      BUILD_MS,
    );
  });
}
