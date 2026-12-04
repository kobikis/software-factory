import { join } from "node:path";
import { AgentSdkSupervisor } from "./agent-sdk-supervisor.ts";

export { AgentSdkSupervisor } from "./agent-sdk-supervisor.ts";
export type { AgentSdkSupervisorConfig, QueryFn } from "./agent-sdk-supervisor.ts";

/**
 * The real Supervisor model, on the factory's Claude subscription
 * (CLAUDE_CODE_OAUTH_TOKEN, as the agent runner uses), keeping its private
 * folder under the factory's data folder.
 */
export function agentSdkSupervisorFromEnv(env: Readonly<Record<string, string | undefined>>, factoryDataDir: string): AgentSdkSupervisor {
  const oauthToken = env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  if (!oauthToken) throw new Error("The Supervisor needs CLAUDE_CODE_OAUTH_TOKEN in the env file, like the agent runner.");
  return new AgentSdkSupervisor({ dataDir: join(factoryDataDir, "supervisor"), oauthToken, path: env.PATH ?? "/usr/bin:/bin" });
}
