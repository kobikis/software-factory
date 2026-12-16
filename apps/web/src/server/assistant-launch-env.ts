import type { Env } from "./connection-changes";
import { githubLaunchEnv } from "./github-assistant";
import { mcpLaunchEnv } from "./mcp-connections";

/**
 * The env the Assistant and its Assistant gateway are launched from: the
 * factory's connection env with each test-only fake's address dropped unless
 * the factory runs with that fake (githubLaunchEnv), so a stray value in the
 * env file can't send a real token anywhere but GitHub (or an MCP connection
 * anywhere but its own server, mcpLaunchEnv). The factory has no fake
 * Anthropic, so ASSISTANT_ANTHROPIC_API_BASE is always dropped, and the
 * retired Google for the Assistant's values (spec #225) go too: the
 * Assistant reaches Google only through MCP connections.
 */
export function assistantLaunchEnv(env: Env): Env {
  const { ASSISTANT_ANTHROPIC_API_BASE: _anthropicBase, ...rest } = githubLaunchEnv(mcpLaunchEnv(env));
  return Object.fromEntries(Object.entries(rest).filter(([name]) => !name.startsWith("ASSISTANT_GOOGLE_")));
}
