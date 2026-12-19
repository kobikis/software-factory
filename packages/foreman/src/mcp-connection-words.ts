import type { McpConnectionStatus, McpToolDriftKind } from "./mcp-connections.ts";
import type { McpSignIn, McpToolSwitch } from "./mcp-protocol.ts";

/**
 * MCP connections for Factory Runs (ADR-0023) in the owner's words, for
 * every Surface. Plain values only: browser code imports them through the
 * client entry. Restored from spec #147, without the Assistant's parts.
 */

/** The longest header name the owner may give a token. */
export const MCP_HEADER_NAME_LIMIT = 64;

/** Each status as its card says it. */
export const MCP_CONNECTION_STATUS_LABELS: Readonly<Record<McpConnectionStatus, string>> = {
  connected: "Connected",
  "not-connected": "Not connected",
  "needs-attention": "Needs attention",
};

/** The ways a connection signs in, in the order the Add form offers them. */
export const MCP_SIGN_IN_METHODS: readonly McpSignIn[] = ["none", "header-token", "oauth"];

/** Each sign-in method, as the Add form offers it. */
export const MCP_SIGN_IN_LABELS: Readonly<Record<McpSignIn, string>> = {
  none: "None",
  "header-token": "Header token",
  oauth: "OAuth",
};

/** What a card says of an OAuth connection's sign-in, never a token: where it signed in, or that it hasn't. */
export function mcpOAuthText(oauth: { readonly signedIn: boolean; readonly issuer?: string }): string {
  if (!oauth.signedIn) return "Signs in with OAuth: press Connect to sign in at the server's consent page.";
  const at = oauth.issuer === undefined ? "" : ` at ${oauth.issuer.replace(/^https:\/\//, "").replace(/\/$/, "")}`;
  return `Signs in with OAuth${at}. The refresh token is kept in the Keychain; the factory refreshes access tokens itself.`;
}

/** What the factory says when the owner comes back from an OAuth consent page, by the callback's outcome. */
export const MCP_SIGN_IN_OUTCOME_MESSAGES: Readonly<Record<"connected" | "denied" | "expired" | "failed", string>> = {
  connected: "Signed in. The factory now lists the server's tools.",
  denied: "You didn't allow the factory to sign in.",
  expired: "That sign-in had expired or was already used. Press Connect to try again.",
  failed: "The sign-in didn't work. The card says why.",
};

/** A tool's switch positions, in the order its row shows them. */
export const MCP_TOOL_SWITCH_VALUES: readonly McpToolSwitch[] = ["off", "ask", "on"];

/** Each switch position, with what it does. */
export const MCP_TOOL_SWITCH_LABELS: Readonly<Record<McpToolSwitch, { readonly label: string; readonly hint: string }>> = {
  off: { label: "Off", hint: "Reaches nothing" },
  ask: { label: "Ask", hint: "You approve each call in the Inbox" },
  on: { label: "On", hint: "Runs as the agent works" },
};

/** How a tool drifted since the owner reviewed it, as its row's badge says it, with what it means. */
export const MCP_TOOL_DRIFT_LABELS: Readonly<Record<McpToolDriftKind, { readonly label: string; readonly note: string }>> = {
  changed: {
    label: "Changed",
    note: "The server changed this tool since you reviewed it, so no Run can use it until you mark it reviewed. Its switches stay as they were.",
  },
  new: { label: "New", note: "You haven't reviewed this tool yet: the server added it, or the connection was renamed or pointed at another URL. It can't be set Ask or On until you mark it reviewed." },
  gone: { label: "Gone", note: "The server no longer lists this tool, so no Run can use it. Forget it to take it off this list." },
};

/** What every card warns of. */
export const MCP_CONNECTION_WARNING =
  "On and Ask tools can receive anything the ticked agents read, including the repo's code: a tool's arguments could carry it. Choose each tool and agent role with that in mind.";

/** Which header a header-token connection's token goes in, as its card says it: never the token. */
export function mcpTokenHeaderText(header: string | undefined): string {
  return header === undefined ? "Authorization: Bearer …" : `${header}: …`;
}

/** One input of a tool, as its card lists it. */
export interface McpToolInput {
  readonly name: string;
  /** The JSON Schema type, or `any` when it names none. */
  readonly type: string;
  readonly required: boolean;
  readonly description?: string;
}

/** A tool's inputs, from its input schema's top-level properties, in the schema's order. */
export function mcpToolInputs(inputSchema: { readonly [key: string]: unknown }): McpToolInput[] {
  const { properties, required } = inputSchema as { properties?: unknown; required?: unknown };
  if (typeof properties !== "object" || properties === null || Array.isArray(properties)) return [];
  const needed = new Set(Array.isArray(required) ? required.filter((name): name is string => typeof name === "string") : []);
  return Object.entries(properties as Record<string, unknown>).map(([name, schema]) => {
    const { type, description } = (typeof schema === "object" && schema !== null ? schema : {}) as { type?: unknown; description?: unknown };
    const typeName = typeof type === "string" ? type : Array.isArray(type) ? type.filter((one) => typeof one === "string").join(" or ") : "any";
    return { name, type: typeName || "any", required: needed.has(name), ...(typeof description === "string" && description !== "" && { description }) };
  });
}
