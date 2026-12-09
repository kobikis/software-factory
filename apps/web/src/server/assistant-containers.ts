import { ASSISTANT_IMAGE, DOCKER_NOT_RUNNING, DockerAssistantContainers, imageMissing, type AssistantContainers } from "@software-factory/assistant";
import { FakeAssistantContainers } from "@software-factory/assistant/fake-containers";

/** What the fake Docker says it can't do, for any other FACTORY_FAKE_DOCKER value: it never runs the Assistant. */
const FAKE_CANT_RUN =
  "The factory's Docker is the test-only fake (FACTORY_FAKE_DOCKER), which can't run the Assistant's container. Or choose “A process on this Mac” under Run the Assistant in, on the Assistant's model card (Assistant settings).";

/**
 * Where the Assistant's container runs when the owner chooses it (ADR-0004,
 * amendment): Docker, through the docker CLI. With FACTORY_FAKE_DOCKER, the
 * same test-only flag Factory settings → Agents reads, a stand-in that runs no
 * `docker` and starts nothing: `unreachable` and `no-image` refuse in
 * Docker's own words, and any other value (`ready` included) refuses too, so
 * a test server never claims the container while running something else.
 */
export function assistantContainersFromEnv(env: Readonly<Record<string, string | undefined>>): AssistantContainers {
  const fake = env.FACTORY_FAKE_DOCKER?.trim();
  if (fake === undefined || fake === "") return new DockerAssistantContainers();
  const problem = fake === "unreachable" ? DOCKER_NOT_RUNNING : fake === "no-image" ? imageMissing(ASSISTANT_IMAGE) : FAKE_CANT_RUN;
  return new FakeAssistantContainers({ problem: () => problem });
}
