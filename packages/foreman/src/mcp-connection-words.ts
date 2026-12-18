import type { ConnectionView } from "./connections.ts";
import type { McpConnectionStatus, McpConnectionView, McpToolDriftKind } from "./mcp-connections.ts";
import type { McpSignIn, McpToolSwitch } from "./ports/assistant.ts";

/**
 * MCP connections (ADR-0017) in the owner's words, for every Surface. Plain
 * values only: browser code imports them through the client entry.
 */

/** Each status as its card says it. */
export const MCP_CONNECTION_STATUS_LABELS: Readonly<Record<McpConnectionStatus, string>> = {
  connected: "Connected",
  "not-connected": "Not connected",
  "needs-attention": "Needs attention",
  off: "Off",
};

/** The ways a connection signs in, in the order the Add form offers them. */
export const MCP_SIGN_IN_METHODS: readonly McpSignIn[] = ["none", "header-token", "oauth"];

/** A tool's switch positions, in the order its row shows them. */
export const MCP_TOOL_SWITCH_VALUES: readonly McpToolSwitch[] = ["off", "ask", "on"];

/** Each switch position, with what it does. */
export const MCP_TOOL_SWITCH_LABELS: Readonly<Record<McpToolSwitch, { readonly label: string; readonly hint: string }>> = {
  off: { label: "Off", hint: "Reaches nothing" },
  ask: { label: "Ask", hint: "You approve each call" },
  on: { label: "On", hint: "Runs without asking" },
};

/** How a tool drifted since the owner saw it, as its row's badge says it, with what it means. */
export const MCP_TOOL_DRIFT_LABELS: Readonly<Record<McpToolDriftKind, { readonly label: string; readonly note: string }>> = {
  changed: {
    label: "Changed",
    note: "The server changed this tool since you pinned it, so the Assistant can't use it until you review it. Keeping its switch pins what the server lists now.",
  },
  new: { label: "New", note: "The server added this tool since you first saw its list. It arrived Off." },
  gone: { label: "Gone", note: "The server no longer lists this tool, so the Assistant can't use it. Turning it off (or forgetting it, if it was Off) takes it off this list." },
};

/** Each sign-in method, as the Add form offers it. */
export const MCP_SIGN_IN_LABELS: Readonly<Record<McpSignIn, string>> = {
  none: "None",
  "header-token": "Header token",
  oauth: "OAuth",
};

/** What a card says of an OAuth connection's sign-in, never a token: where it signed in, or that it hasn't. */
export function mcpOAuthText(oauth: { readonly signedIn: boolean; readonly issuer?: string }): string {
  if (!oauth.signedIn) return "Signs in with OAuth: press Connect to sign in at the server's consent page.";
  const at = oauth.issuer === undefined ? "" : ` at ${oauth.issuer.replace(/^https:\/\//, "")}`;
  return `Signs in with OAuth${at}. The refresh token is kept in the Keychain; the Assistant gateway refreshes access tokens itself.`;
}

/** What the factory says when the owner comes back from an OAuth consent page, by the callback's outcome. */
export const MCP_SIGN_IN_OUTCOME_MESSAGES: Readonly<Record<"connected" | "denied" | "expired" | "failed", string>> = {
  connected: "Signed in. The Assistant gateway now lists the server's tools.",
  denied: "You didn't allow the Assistant to sign in.",
  expired: "That sign-in had expired or was already used. Press Connect to try again.",
  failed: "The sign-in didn't work. The card says why.",
};

/** Which header a header-token connection's token goes in, as its card says it: never the token. */
export function mcpTokenHeaderText(header: string | undefined): string {
  return header === undefined ? "Authorization: Bearer …" : `${header}: …`;
}

/** What a card says while the Assistant runs on a local model. */
export const MCP_LOCAL_MODEL_NOTE =
  "Not in Tasks on a local model: the Assistant runs on Ollama, which never gets MCP tools. The heartbeat, the digest and a schedule's skip check still call search_threads and list_events here, without a model, while they're On.";

/** Whether the Assistant runs on a local model, as its model card says: then a Task uses no MCP connection (the model-free reads still do). */
export function assistantRunsOnLocalModel(connections: readonly ConnectionView[]): boolean {
  return connections.some((connection) => connection.name === "assistant-model" && connection.details.runtime === "ollama");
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

/**
 * What a card says of the other connections with its operator (#256), whose
 * reads don't close its On tools after a private read, nor its reads theirs.
 * Undefined when no other connection shares it.
 */
export function mcpSameOperatorNote(connection: Pick<McpConnectionView, "name" | "operator">, all: readonly Pick<McpConnectionView, "name" | "operator">[]): string | undefined {
  const others = all.filter((other) => other.name !== connection.name && other.operator === connection.operator).map((other) => other.name);
  if (others.length === 0) return undefined;
  if (others.length === 1) return `Same operator as ${others[0]} (${connection.operator}): reads from either don't close the other.`;
  const names = `${others.slice(0, -1).join(", ")} and ${others.at(-1)}`;
  return `Same operator as ${names} (${connection.operator}): reads from any of them don't close the others.`;
}

/**
 * The line every Surface adds under a Task's answer for each MCP connection
 * whose On tools the Assistant was refused after a private read (#257): the
 * factory's words, never the model's.
 */
export function mcpSkippedText(connection: string): string {
  return `Skipped ${connection}: a safety rule closed it after this Task read private data. Allow it on the ${connection} card in Assistant settings (May receive what the Assistant has read).`;
}
