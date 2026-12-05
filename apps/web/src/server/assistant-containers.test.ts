import { DockerAssistantContainers } from "@software-factory/assistant";
import { FakeAssistantContainers } from "@software-factory/assistant/fake-containers";
import { describe, expect, it } from "vitest";
import { assistantContainersFromEnv } from "./assistant-containers";

describe("where the Assistant's container runs", () => {
  it("is Docker, through the docker CLI, unless the test-only FACTORY_FAKE_DOCKER says otherwise", () => {
    expect(assistantContainersFromEnv({})).toBeInstanceOf(DockerAssistantContainers);
    expect(assistantContainersFromEnv({ FACTORY_FAKE_DOCKER: "" })).toBeInstanceOf(DockerAssistantContainers);
  });

  it("refuses to start, in Docker's own words, while the fake Docker is unreachable or has no image", async () => {
    await expect(assistantContainersFromEnv({ FACTORY_FAKE_DOCKER: "unreachable" }).prepare({ image: "software-factory-assistant" })).rejects.toThrow(
      "Docker isn't running, so the Assistant can't start in its container. Start Docker Desktop.",
    );
    await expect(assistantContainersFromEnv({ FACTORY_FAKE_DOCKER: "no-image" }).prepare({ image: "software-factory-assistant" })).rejects.toThrow(
      "The Assistant's image software-factory-assistant is missing, so the Assistant can't start in its container. Build it with `make assistant-image`.",
    );
  });

  it("runs no docker at all with the fake Docker ready", async () => {
    const containers = assistantContainersFromEnv({ FACTORY_FAKE_DOCKER: "ready" });

    expect(containers).toBeInstanceOf(FakeAssistantContainers);
    await expect(containers.prepare({ image: "software-factory-assistant" })).resolves.toBeUndefined();
  });
});
