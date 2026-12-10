/**
 * Calls to an MCP connection's Ask tools (ADR-0017) as the factory checks and
 * shows them: the connection, the tool and the exact arguments, as the
 * Assistant gateway would make the call. Plain values only, so a browser
 * bundle can use them too.
 *
 * Twins: MCP_ARGUMENTS_LIMIT, checkMcpCall and mcpArgumentsText each have a
 * twin in the assistant package's gateway-protocol.ts (MCP_ARGUMENTS_LIMIT,
 * checkMcpProposedCall, mcpArgumentsText), and mcpActionOf one in its
 * zone/outbound.ts (mcpAction). Neither side can import the other. Change
 * both together.
 */
import type { AssistantMcpCall, AssistantOutboundAction } from "./ports/index.ts";

/**
 * The longest a proposed call's arguments may be, as JSON: short enough to
 * show whole in one Slack or Telegram message beside its fields. A longer
 * one is refused, never cut.
 */
export const MCP_ARGUMENTS_LIMIT = 3000;

/** A connection's name as the factory makes it, at most 16 characters. Twin: mcpConnectionNameProblem in mcp-connections.ts. */
const CONNECTION = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONNECTION_LIMIT = 16;
/** A tool's name as MCP allows it: one word of printable text, at most 128 characters. */
const TOOL = /^[\x21-\x7e]{1,128}$/;

/**
 * A call as the gateway would make it, checked field by field, or nothing:
 * a connection's name, a tool's name, and arguments that are a JSON object of
 * at most MCP_ARGUMENTS_LIMIT characters. Never trimmed or cut, so what the
 * owner approves is what is sent.
 */
export function checkMcpCall(value: unknown): AssistantMcpCall | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { connection, tool, arguments: args } = value as Record<string, unknown>;
  if (typeof connection !== "string" || connection.length > CONNECTION_LIMIT || !CONNECTION.test(connection)) return undefined;
  if (typeof tool !== "string" || !TOOL.test(tool)) return undefined;
  if (typeof args !== "object" || args === null || Array.isArray(args)) return undefined;
  let json: string;
  try {
    json = JSON.stringify(args);
  } catch {
    return undefined;
  }
  if (json.length > MCP_ARGUMENTS_LIMIT) return undefined;
  return { connection, tool, arguments: JSON.parse(json) as AssistantMcpCall["arguments"] };
}

/** A call's arguments as the owner reads them: JSON, pretty-printed, whole. */
export function mcpArgumentsText(args: AssistantMcpCall["arguments"]): string {
  return JSON.stringify(args, null, 2);
}

/**
 * A call as the owner sees it, from its checked fields: they decide the
 * target, the one line and the text (the arguments), whatever else the
 * Assistant's report says.
 */
export function mcpActionOf(call: AssistantMcpCall): AssistantOutboundAction {
  return { kind: "send", target: `MCP connection ${call.connection}`, summary: `Call ${call.tool} on ${call.connection}`, body: mcpArgumentsText(call.arguments), mcp: call };
}
