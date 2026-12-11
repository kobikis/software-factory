import { claudeCredentialFromEnv, DockerSandboxImages } from "@software-factory/agent-runner-sandcastle";
import type { RunningAgentMode } from "@software-factory/foreman";
import { runningAgentMode } from "./agent-mode";
import { createAgentModeChanges, dockerFromEnv, serviceControllerFromEnv, type AgentModeChanges } from "./agent-mode-changes";
import { connectionEnv } from "./connection-env";
import { factoryDataDirFromEnv } from "./data-dir";
import { getForeman } from "./foreman";

// One per server, on globalThis like the Foreman.
const holder = globalThis as typeof globalThis & { __softwareFactoryAgentModeChanges?: AgentModeChanges };

/**
 * Factory settings → Agents' server side, on the docker CLI (or FACTORY_FAKE_DOCKER)
 * and the always-on service (or FACTORY_FAKE_SERVICE=1). A Claude credential
 * counts from the connection env: the env file's, else the Claude for the
 * factory card's.
 */
export function getAgentModeChanges(): AgentModeChanges {
  holder.__softwareFactoryAgentModeChanges ??= createAgentModeChanges({
    foreman: getForeman(),
    docker: dockerFromEnv(process.env),
    service: serviceControllerFromEnv(process.env),
    running: runningAgentMode,
    // The tag only, from the factory's own definition: nothing is built here.
    baseImage: () => new DockerSandboxImages({ dataDir: factoryDataDirFromEnv(process.env) }).baseImage(),
    hasClaudeCredential: () => claudeCredentialFromEnv(connectionEnv()) !== undefined,
  });
  return holder.__softwareFactoryAgentModeChanges;
}

/** What the Agents section needs from the server besides the saved Settings: how the factory runs now, and whether it can restart itself. */
export interface AgentModeView {
  readonly running: RunningAgentMode;
  readonly underService: boolean;
}

export function agentModeView(): AgentModeView {
  const { mode, sources, imageOverride } = runningAgentMode();
  return { running: { mode, sources, ...(imageOverride !== undefined && { imageOverride }) }, underService: serviceControllerFromEnv(process.env).underService };
}
