import { randomBytes } from "node:crypto";

const holder = globalThis as typeof globalThis & { __softwareFactoryBrainMcpToken?: string };

/**
 * The bearer token agents present to the Brain's MCP server at `/api/mcp`.
 * It is not the owner token: a fresh one is made at every server start and
 * handed to Claude Code in each Run's `--mcp-config`, and it opens the
 * read-only MCP server and nothing else. FACTORY_MCP_TOKEN fixes it, for
 * end-to-end tests that call the MCP server as an agent would.
 */
export function brainMcpToken(): string {
  holder.__softwareFactoryBrainMcpToken ??= process.env.FACTORY_MCP_TOKEN?.trim() || randomBytes(32).toString("hex");
  return holder.__softwareFactoryBrainMcpToken;
}
