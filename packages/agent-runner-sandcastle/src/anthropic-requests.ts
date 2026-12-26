/**
 * What a sandbox may ask Anthropic's API for (ADR-0012). Anthropic's servers
 * can search, fetch and connect to other servers for a request, so the
 * gateway forwards only what Claude Code needs, and nothing that has them
 * reach another server.
 */

/**
 * Whether Anthropic's API is asked for one of the few things Claude Code
 * needs to work. The rest stays shut: batches (requests inside a request),
 * files, agents and sessions that Anthropic runs with web tools of their own,
 * and the account's own MCP connectors.
 */
export function isClaudeCodeCall(method: string, path: string): boolean {
  const pathname = path.split("?", 1)[0]!;
  if (method === "POST") return pathname === "/v1/messages" || pathname === "/v1/messages/count_tokens";
  return (method === "GET" || method === "HEAD") && /^\/v1\/models(\/[A-Za-z0-9_-]+)?$/.test(pathname);
}

/** Why a request `isClaudeCodeCall` turns down is refused. */
export const NOT_A_CLAUDE_CODE_CALL = "only Claude Code's messages, token counts and models are forwarded";

export interface AnthropicRequestRules {
  /** Whether Anthropic's own web search (`web_search_<version>`), which Claude Code's WebSearch uses, is allowed. */
  readonly webSearch: boolean;
}

/** Fields that hold a JSON schema, or examples of a tool's input: the repo's or the tool's words, which Anthropic only reads. */
const ONLY_READ = new Set(["input_schema", "input_examples", "output_config", "output_format"]);

const MCP_SERVERS = "MCP servers are refused";
const SERVER_TOOLS = "server tools are refused";
const BY_URL = "images and documents by URL are refused";

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Why a Messages request would have Anthropic's servers reach another server,
 * or undefined. Server tools come in several versions, inside code execution,
 * behind an MCP connector, for a fallback model, and (since tools can change
 * mid-conversation) in a later message, so it reads the whole request, all
 * but what a tool was called with and what is only read:
 * - every tool in a `tools` list, wherever it is, and every tool a message
 *   adds or defines, is the agent's own, which runs in its sandbox (no `type`,
 *   or `custom`; every tool Anthropic defines has another), or web search
 *   where `rules` allow it;
 * - there is no `mcp_servers`;
 * - no image or document is given by URL, which Anthropic would fetch.
 */
export function reachesOtherServers(value: unknown, rules: AnthropicRequestRules): string | undefined {
  const allowed = (tool: unknown) =>
    isObject(tool) && (tool.type === undefined || tool.type === "custom" || (rules.webSearch && typeof tool.type === "string" && /^web_search_\d+$/.test(tool.type)));
  // A reference names a tool that is checked where it is defined, and a definition is checked below.
  const addable = (tool: unknown) => allowed(tool) || (isObject(tool) && (tool.type === "tool_reference" || tool.type === "tool_definition"));

  const why = (part: unknown): string | undefined => {
    if (Array.isArray(part)) return firstOf(part, why);
    if (!isObject(part)) return undefined;
    if (Object.hasOwn(part, "mcp_servers")) return MCP_SERVERS;
    if (Object.hasOwn(part, "tools") && !(Array.isArray(part.tools) && part.tools.every(allowed))) return SERVER_TOOLS;
    if (part.type === "tool_addition" && !addable(part.tool)) return SERVER_TOOLS;
    if (part.type === "tool_definition" && !allowed(part.definition)) return SERVER_TOOLS;
    if (isObject(part.source) && (part.source.type === "url" || Object.hasOwn(part.source, "url"))) return BY_URL;
    const calls = typeof part.type === "string" && part.type.endsWith("tool_use");
    return firstOf(Object.entries(part), ([field, inner]) => (ONLY_READ.has(field) || (calls && field === "input") ? undefined : why(inner)));
  };
  return why(value);
}

function firstOf<T>(values: readonly T[], why: (value: T) => string | undefined): string | undefined {
  for (const value of values) {
    const found = why(value);
    if (found !== undefined) return found;
  }
  return undefined;
}
