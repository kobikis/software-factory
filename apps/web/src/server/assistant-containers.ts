import { ASSISTANT_IMAGE, DOCKER_NOT_RUNNING, DockerAssistantContainers, imageMissing, type AssistantContainers } from "@software-factory/assistant";
import { FakeAssistantContainers } from "@software-factory/assistant/fake-containers";

/**
 * Where the Assistant's container runs when the owner chooses it (ADR-0004,
 * amendment): Docker, through the docker CLI. With FACTORY_FAKE_DOCKER, the
 * same test-only flag Settings → Agents reads, a stand-in that runs no
 * `docker` at all: `unreachable` and `no-image` refuse to start as Docker
 * would, in the same words; `ready` runs the Assistant's code as a local
 * process speaking its container's JSON lines, which isolates nothing and is
 * only for the end-to-end tests.
 */
export function assistantContainersFromEnv(env: Readonly<Record<string, string | undefined>>): AssistantContainers {
  switch (env.FACTORY_FAKE_DOCKER?.trim()) {
    case "unreachable":
      return new FakeAssistantContainers({ problem: () => DOCKER_NOT_RUNNING });
    case "no-image":
      return new FakeAssistantContainers({ problem: () => imageMissing(ASSISTANT_IMAGE) });
    case "ready":
      return new FakeAssistantContainers();
    default:
      return new DockerAssistantContainers();
  }
}
