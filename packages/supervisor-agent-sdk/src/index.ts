import { join } from "node:path";
import { AgentSdkSupervisor, type SupervisorClaudeCredential } from "./agent-sdk-supervisor.ts";

export { AgentSdkSupervisor } from "./agent-sdk-supervisor.ts";
export type { AgentSdkSupervisorConfig, QueryFn, SupervisorClaudeCredential } from "./agent-sdk-supervisor.ts";

/**
 * The real Supervisor model, on the factory's Claude credential as the agent
 * runner uses it: ANTHROPIC_API_KEY (recommended, and preferred when both are
 * set), else CLAUDE_CODE_OAUTH_TOKEN. It keeps its private folder under the
 * factory's data folder.
 */
export function agentSdkSupervisorFromEnv(env: Readonly<Record<string, string | undefined>>, factoryDataDir: string): AgentSdkSupervisor {
  return new AgentSdkSupervisor({ dataDir: join(factoryDataDir, "supervisor"), claude: supervisorCredential(env), path: env.PATH ?? "/usr/bin:/bin" });
}

function supervisorCredential(env: Readonly<Record<string, string | undefined>>): SupervisorClaudeCredential {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (apiKey) return { kind: "api-key", value: apiKey };
  const oauthToken = env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  if (oauthToken) return { kind: "oauth-token", value: oauthToken };
  throw new Error(
    "The Supervisor needs a Claude credential in the env file, like the agent runner: ANTHROPIC_API_KEY (an Anthropic API key, recommended) " +
      "or CLAUDE_CODE_OAUTH_TOKEN (a Claude subscription token, personal use only).",
  );
}
