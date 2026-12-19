import { DockerSandboxImages } from "@software-factory/agent-runner-sandcastle";
import { CANNED_BUILD_LOG, CANNED_REPO_BUILD_LOG, FAKE_BASE_IMAGE, FakeSandboxImages } from "@software-factory/foreman/fakes";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FAKE_FAILING_BUILD_MS, FAKE_REPO_BUILD_MS, sandboxImagesFromEnv } from "./sandbox-images";

// Which SandboxImages the server's Foreman gets (ADR-0018): real agents build with docker, pretend
// agents use the fake, which the e2e tests set up with FACTORY_FAKE_SANDBOX_BUILD.

describe("the server's sandbox images", () => {
  it("are built with docker for real agents, their logs under the data folder", () => {
    const images = sandboxImagesFromEnv({ FACTORY_AGENT_RUNNER: "sandcastle" }, "/data");
    expect(images).toBeInstanceOf(DockerSandboxImages);
    expect((images as DockerSandboxImages).logsDir).toBe("/data/sandbox-images");
  });

  it("are the fake's for pretend agents, the base image already built", async () => {
    const images = sandboxImagesFromEnv({}, "/data");
    expect(images).toBeInstanceOf(FakeSandboxImages);
    expect(await images.builtBase()).toBe(FAKE_BASE_IMAGE);
  });

  it("fail the first build with FACTORY_FAKE_SANDBOX_BUILD=fail-once, after a moment, then build on Retry", async () => {
    vi.useFakeTimers();
    try {
      const images = sandboxImagesFromEnv({ FACTORY_FAKE_SANDBOX_BUILD: "fail-once" }, "/data");
      expect(await images.builtBase()).toBeUndefined();
      const first = images.ensureBase();
      await vi.advanceTimersByTimeAsync(FAKE_FAILING_BUILD_MS);
      expect(await first).toMatchObject({ ok: false, logTail: CANNED_BUILD_LOG });
      expect(await images.ensureBase()).toEqual({ ok: true, image: FAKE_BASE_IMAGE });
    } finally {
      vi.useRealTimers();
    }
  });

  it("fail the first Repo image build with FACTORY_FAKE_SANDBOX_BUILD=fail-repo-once, and take a moment over each later one", async () => {
    vi.useFakeTimers();
    try {
      const images = sandboxImagesFromEnv({ FACTORY_FAKE_SANDBOX_BUILD: "fail-repo-once" }, "/data");
      const request = { targetRepo: "kobikis/example-app", dockerfile: "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n", baseImage: FAKE_BASE_IMAGE };
      const first = images.ensureRepo(request);
      await vi.advanceTimersByTimeAsync(FAKE_FAILING_BUILD_MS);
      expect(await first).toMatchObject({ ok: false, logTail: CANNED_REPO_BUILD_LOG });

      let second: unknown;
      void images.ensureRepo(request).then((result) => (second = result));
      await vi.advanceTimersByTimeAsync(FAKE_REPO_BUILD_MS - 1);
      expect(second).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(second).toMatchObject({ ok: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("hold the base image's build with FACTORY_FAKE_SANDBOX_BUILD=hold until the hold file exists, so a test decides when the work in flight ends", async () => {
    const release = join(mkdtempSync(join(tmpdir(), "sf-hold-build-")), "release");
    const images = sandboxImagesFromEnv({ FACTORY_FAKE_SANDBOX_BUILD: "hold", FACTORY_FAKE_SANDBOX_HOLD_FILE: release }, "/data");
    expect(await images.builtBase()).toBeUndefined();

    let result: unknown;
    void images.ensureBase().then((built) => (result = built));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(result).toBeUndefined();

    writeFileSync(release, "");
    await expect.poll(() => result, { timeout: 2_000 }).toEqual({ ok: true, image: FAKE_BASE_IMAGE });
    expect(await images.builtBase()).toBe(FAKE_BASE_IMAGE);
  });
});
