import { DockerAssistantContainers } from "@software-factory/assistant";
import { describe, expect, it } from "vitest";
import { assistantContainersFromEnv } from "./assistant-containers";

const IMAGE = { image: "software-factory-assistant" };

describe("where the Assistant's container runs", () => {
  it("is Docker, through the docker CLI, unless the test-only FACTORY_FAKE_DOCKER says otherwise", () => {
    expect(assistantContainersFromEnv({})).toBeInstanceOf(DockerAssistantContainers);
    expect(assistantContainersFromEnv({ FACTORY_FAKE_DOCKER: "" })).toBeInstanceOf(DockerAssistantContainers);
  });

  it("refuses to start, in Docker's own words, while the fake Docker is unreachable or has no image", async () => {
    await expect(assistantContainersFromEnv({ FACTORY_FAKE_DOCKER: "unreachable" }).prepare(IMAGE)).rejects.toThrow(
      "Docker isn't running, so the Assistant can't start in its container. Start Docker Desktop.",
    );
    await expect(assistantContainersFromEnv({ FACTORY_FAKE_DOCKER: "no-image" }).prepare(IMAGE)).rejects.toThrow(
      "The Assistant's image software-factory-assistant is missing, so the Assistant can't start in its container. Build it with `make assistant-image`.",
    );
  });

  it("never runs the Assistant with the fake Docker, even ready: a test server can't claim the container while running something else", async () => {
    for (const fake of ["ready", "anything"]) {
      const containers = assistantContainersFromEnv({ FACTORY_FAKE_DOCKER: fake });
      expect(containers).not.toBeInstanceOf(DockerAssistantContainers);
      await expect(containers.prepare(IMAGE)).rejects.toThrow("The factory's Docker is the test-only fake (FACTORY_FAKE_DOCKER), which can't run the Assistant's container.");
    }
  });
});
