import { claudeCredentialFromEnv } from "@software-factory/agent-runner-sandcastle";
import type { ClaudeAccountCheck } from "@software-factory/foreman";
import { checkClaudeAccount, fakeClaudeFetch, type ClaudeCredential } from "./claude-credential-check";
import type { Env } from "./connection-changes";

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface FactoryClaudeAccountCheckOptions {
  /**
   * The connection env as it is now (the env file's values with the Claude
   * for the factory card's key filled in), read at each check: the factory's
   * credential is the one a new Run would take.
   */
  readonly connectionEnv: () => Env;
  /** Where the check's one request goes: Claude, unless a test or FACTORY_FAKE_CLAUDE_CHECK stands in a fake. */
  readonly fetch?: Fetch;
}

/**
 * The Foreman's check before Resume lifts a Claude account hold: one minimal
 * request to Claude with the factory's current Claude credential (the env
 * file's ANTHROPIC_API_KEY, else its CLAUDE_CODE_OAUTH_TOKEN, else the Claude
 * for the factory card's key). The credential goes only into that request's
 * header: never into a log line, an event or the checkpoint.
 */
export function factoryClaudeAccountCheck(options: FactoryClaudeAccountCheckOptions): ClaudeAccountCheck {
  return {
    check() {
      const found = claudeCredentialFromEnv(options.connectionEnv());
      const credential: ClaudeCredential | undefined =
        found === undefined ? undefined : { kind: found.name === "ANTHROPIC_API_KEY" ? "api-key" : "oauth-token", value: found.value };
      return checkClaudeAccount(credential, options.fetch === undefined ? {} : { fetch: options.fetch });
    },
  };
}

/**
 * The factory's check as the server runs it. Real agents ask Claude, unless
 * FACTORY_FAKE_CLAUDE_CHECK=1 stands in the fake Claude. Canned agents always
 * ask the fake Claude: their Runs use no Claude credential, so a demo's
 * Resume reaches nothing.
 */
export function factoryClaudeAccountCheckFromEnv(env: Env, connectionEnv: () => Env): ClaudeAccountCheck {
  const fake = env.FACTORY_FAKE_CLAUDE_CHECK === "1" || env.FACTORY_AGENT_RUNNER !== "sandcastle";
  return factoryClaudeAccountCheck({ connectionEnv, ...(fake && { fetch: fakeClaudeFetch }) });
}
