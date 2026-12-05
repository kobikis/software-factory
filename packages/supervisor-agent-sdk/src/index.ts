import { join } from "node:path";
import { AgentSdkSupervisor, type QueryFn, type SupervisorClaudeCredential } from "./agent-sdk-supervisor.ts";

export { AgentSdkSupervisor, NO_SUPERVISOR_CREDENTIAL } from "./agent-sdk-supervisor.ts";
export type { AgentSdkSupervisorConfig, QueryFn, SupervisorClaudeCredential } from "./agent-sdk-supervisor.ts";

/**
 * The real Supervisor model, on the factory's Claude credential as the agent
 * runner uses it. By default the env file's: ANTHROPIC_API_KEY (preferred
 * when both are set), else CLAUDE_CODE_OAUTH_TOKEN. The factory passes
 * `claude` instead, asked at each assessment for the Run assessed, so a key
 * saved on the Claude for the factory card is used without a restart. It
 * starts without any credential; each assessment is then refused in words
 * that say what to do. It keeps its private folder under the factory's data
 * folder.
 */
export function agentSdkSupervisorFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  factoryDataDir: string,
  claude: (runId: string) => SupervisorClaudeCredential | undefined = () => supervisorCredential(env),
  query?: QueryFn,
): AgentSdkSupervisor {
  return new AgentSdkSupervisor({
    dataDir: join(factoryDataDir, "supervisor"),
    claude,
    path: env.PATH ?? "/usr/bin:/bin",
    ...(query !== undefined && { query }),
  });
}

/** The env file's Claude credential, as the Supervisor names its kinds: the API key wins. */
function supervisorCredential(env: Readonly<Record<string, string | undefined>>): SupervisorClaudeCredential | undefined {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (apiKey) return { kind: "api-key", value: apiKey };
  const oauthToken = env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  return oauthToken ? { kind: "oauth-token", value: oauthToken } : undefined;
}
