/**
 * An MCP connection's name (ADR-0017), the one rule for this package:
 * lowercase letters, digits and single hyphens, at most 16 characters, so
 * its tools' combined names (`mcp__assistant__<connection>__<tool>`) fit the
 * model. A leaf module, importing nothing, so ports and checks can share it
 * without a cycle. Twin: isMcpConnectionName and MCP_CONNECTION_NAME_LIMIT
 * in the assistant package's gateway-protocol.ts (held equal by that
 * package's mcp-twins.test.ts).
 */

/** The longest connection name, so its tools' combined names fit the model. */
export const MCP_CONNECTION_NAME_LIMIT = 16;

/** The shape of a connection's name, unanchored, for a pattern that holds one (a secret's name). */
export const MCP_CONNECTION_NAME_PATTERN = "[a-z0-9]+(?:-[a-z0-9]+)*";

/** The shape alone, whatever the length: lowercase letters, digits and single hyphens. */
export const MCP_CONNECTION_NAME = new RegExp(`^${MCP_CONNECTION_NAME_PATTERN}$`);

/** Whether `value` is a name the factory could have given a connection: its shape and length. */
export function isMcpConnectionName(value: unknown): value is string {
  return typeof value === "string" && value.length <= MCP_CONNECTION_NAME_LIMIT && MCP_CONNECTION_NAME.test(value);
}
