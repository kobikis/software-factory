import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The factory's side of the Assistant (ADR-0004): it starts the Assistant's
 * process, and beside it the Assistant gateway that holds its tokens, and
 * talks to it through the Foreman's Assistant port. The Assistant's own code
 * is in ../zone and the gateway's in ../gateway; neither imports the factory.
 */
export { assistantContainerEnv, assistantIsolationFromEnv, assistantProcessEnv, checkAssistantDataDir, ProcessAssistant } from "./process-assistant.ts";
export type { AssistantIsolation, AssistantRunning, ProcessAssistantOptions } from "./process-assistant.ts";
export {
  ASSISTANT_CONTAINER_NAMES,
  ASSISTANT_IMAGE,
  assistantContainerNames,
  assistantContainerSpec,
  ContainerUnavailable,
  DOCKER_NOT_RUNNING,
  DockerAssistantContainers,
  dockerRunArgs,
  imageMissing,
} from "./assistant-container.ts";
export type { AssistantContainerNames, AssistantContainers, AssistantContainerSpec } from "./assistant-container.ts";
export { GATEWAY_HELD_VARIABLES, gatewayConfigFromEnv } from "./process-gateway.ts";
export type { GatewayAccess, GatewayHolds } from "./process-gateway.ts";
export type { AssistantConnectorReason, AssistantRuntimeName } from "../protocol.ts";
export { GOOGLE_IDENTITY_SCOPES, GOOGLE_READ_ONLY_SCOPES } from "../google-scopes.ts";
export { assistantSettingsFromEnv } from "../assistant-settings.ts";
export { githubOAuthScopes, githubRequestHeaders } from "../gateway-protocol.ts";

/** Where the Assistant keeps its private data: ASSISTANT_DATA_DIR, or ~/.local/share/software-factory/assistant. */
export function assistantDataDirFromEnv(env: Readonly<Record<string, string | undefined>>): string {
  return env.ASSISTANT_DATA_DIR?.trim() || join(homedir(), ".local", "share", "software-factory", "assistant");
}
