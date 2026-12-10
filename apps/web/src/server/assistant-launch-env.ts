import type { Env } from "./connection-changes";
import { githubLaunchEnv } from "./github-assistant";
import { googleLaunchEnv } from "./google-assistant";
import { mcpLaunchEnv } from "./mcp-connections";

/**
 * The env the Assistant and its Assistant gateway are launched from: the
 * factory's connection env with each test-only fake's address dropped unless
 * the factory runs with that fake (googleLaunchEnv, githubLaunchEnv), so a
 * stray value in the env file can't send a real token anywhere but Google or
 * GitHub (or an MCP connection anywhere but its own server, mcpLaunchEnv). The factory has no fake Anthropic, so ASSISTANT_ANTHROPIC_API_BASE
 * is always dropped.
 */
export function assistantLaunchEnv(env: Env): Env {
  const { ASSISTANT_ANTHROPIC_API_BASE: _anthropicBase, ...rest } = googleLaunchEnv(githubLaunchEnv(mcpLaunchEnv(env)));
  return rest;
}
