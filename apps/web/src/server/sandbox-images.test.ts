import { DockerSandboxImages } from "@software-factory/agent-runner-sandcastle";
import { CANNED_BUILD_LOG, FAKE_BASE_IMAGE, FakeSandboxImages } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { FAKE_FAILING_BUILD_MS, sandboxImagesFromEnv } from "./sandbox-images";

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
});
