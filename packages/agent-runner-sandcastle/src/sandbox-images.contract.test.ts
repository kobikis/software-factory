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
 * Later tickets add a sample repo's short Dockerfile and the factory's last stage.
 */
const enabled = process.env.SF_SANDBOX_IMAGE_CONTRACT === "1";
const BUILD_MS = 25 * 60_000;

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
  });
}
