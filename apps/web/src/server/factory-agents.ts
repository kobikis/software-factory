import { claudeCredentialFromEnv, claudeCredentialNotice, type ClaudeCredential, type SandcastleAgentRunner } from "@software-factory/agent-runner-sandcastle";
import { agentSdkSupervisorFromEnv, type AgentSdkSupervisor, type QueryFn, type SupervisorClaudeCredential } from "@software-factory/supervisor-agent-sdk";
import type { Env } from "./connection-changes";

export interface RealAgentsOptions {
  /** The env file's values. */
  readonly env: Env;
  /**
   * The connection env as it is now (the env file's values with the
   * connections' Keychain values filled in), read each time a Run starts:
   * how a key saved on Claude for the factory reaches the next Run.
   */
  readonly connectionEnv: () => Env;
  /** The factory's data folder, where the Supervisor keeps its private one. */
  readonly dataDir: string;
  /** Builds the agent runner on the credential source: the real one from the env file; tests stand in a recording sandbox. */
  readonly runner: (claudeCredential: () => ClaudeCredential | undefined) => SandcastleAgentRunner;
  /** The Agent SDK's `query` for the Supervisor; tests stand in a recording one. */
  readonly query?: QueryFn;
}

export interface RealAgents {
  readonly agentRunner: SandcastleAgentRunner;
  readonly supervisor: AgentSdkSupervisor;
  /** The line to log once at start: no credential yet, or a subscription token. Never a value. */
  readonly notice?: string;
}

/**
 * The coding agents and the Supervisor on the factory's Claude credential
 * (README "Connections"): the env file's ANTHROPIC_API_KEY, else its
 * CLAUDE_CODE_OAUTH_TOKEN, else the Claude for the factory card's key, else
 * none. Neither needs one to start: without one, real Runs are refused and
 * the Supervisor's assessments too, in words naming the card and the env
 * variable. Each Run takes the credential there is when it starts and keeps
 * it; the Supervisor assesses a Run on the credential that Run started with
 * (on the one there is now for a Run the runner doesn't know).
 */
export function realAgents(options: RealAgentsOptions): RealAgents {
  const current = () => claudeCredentialFromEnv(options.connectionEnv());
  const agentRunner = options.runner(current);
  const supervisor = agentSdkSupervisorFromEnv(
    options.env,
    options.dataDir,
    (runId) => supervisorCredential(agentRunner.claudeCredentialOf(runId) ?? current()),
    options.query,
  );
  const notice = claudeCredentialNotice(options.connectionEnv());
  return { agentRunner, supervisor, ...(notice !== undefined && { notice }) };
}

function supervisorCredential(credential: ClaudeCredential | undefined): SupervisorClaudeCredential | undefined {
  if (credential === undefined) return undefined;
  return { kind: credential.name === "ANTHROPIC_API_KEY" ? "api-key" : "oauth-token", value: credential.value };
}
