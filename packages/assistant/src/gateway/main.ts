/**
 * The Assistant gateway's process (ADR-0004, amendment). The factory starts
 * it with `fork`, apart from both itself and the Assistant, and hands it the
 * Assistant's tokens as one JSON line on stdin (gateway-protocol.ts), never
 * in its env or on its command line. It answers over IPC with the loopback
 * port it listens on, and stops when the factory goes away. Over the same
 * IPC channel, which only the factory holds, the factory hands it each
 * GitHub write the owner approved (ADR-0015), the owner's MCP connections
 * whenever they change, and asks it to list a connection's tools (ADR-0017).
 */
import { checkMcpConnections, type FromGateway, type GatewayConfig, type GitHubWrite, type McpProposedCall } from "../gateway-protocol.ts";
import { startGateway } from "./gateway.ts";

if (!process.send) {
  console.error("The Assistant gateway runs as a child of the factory.");
  process.exit(1);
}
const send = (message: FromGateway) => process.send!(message);

function readConfig(): Promise<GatewayConfig> {
  return new Promise((resolve, reject) => {
    let text = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => (text += chunk));
    process.stdin.on("end", () => {
      try {
        resolve(parseConfig(JSON.parse(text)));
      } catch {
        // The config's text holds secrets: never in the reason.
        reject(new Error("The Assistant gateway got no config it could read on stdin."));
      }
    });
    process.stdin.on("error", reject);
  });
}

const text = (value: unknown): value is string => typeof value === "string" && value !== "";

function parseConfig(value: unknown): GatewayConfig {
  const { key, google, github, claude, anthropicApiBase, ollamaBase, mcp, mcpTestBase } = (value ?? {}) as Record<string, unknown>;
  if (!text(key)) throw new Error("no key");
  const config: { -readonly [K in keyof GatewayConfig]: GatewayConfig[K] } = { key };
  if (google !== undefined) {
    const { clientId, clientSecret, refreshToken, apiBase } = google as Record<string, unknown>;
    if (!text(clientId) || !text(clientSecret) || !text(refreshToken)) throw new Error("bad google");
    config.google = { clientId, clientSecret, refreshToken, ...(text(apiBase) && { apiBase }) };
  }
  if (github !== undefined) {
    const { token, notificationsToken, apiBase } = github as Record<string, unknown>;
    if (!text(token)) throw new Error("bad github");
    config.github = { token, ...(text(notificationsToken) && { notificationsToken }), ...(text(apiBase) && { apiBase }) };
  }
  if (claude !== undefined) {
    const { kind, value: credential } = claude as Record<string, unknown>;
    if ((kind !== "api-key" && kind !== "oauth-token") || !text(credential)) throw new Error("bad claude");
    config.claude = { kind, value: credential };
  }
  if (text(anthropicApiBase)) config.anthropicApiBase = anthropicApiBase;
  if (text(ollamaBase)) config.ollamaBase = ollamaBase;
  if (mcp !== undefined) config.mcp = checkMcpConnections(mcp);
  if (text(mcpTestBase)) config.mcpTestBase = mcpTestBase;
  return config;
}

// The factory went away: so does the gateway, and the tokens with it.
process.on("disconnect", () => process.exit(0));
try {
  const gateway = await startGateway(await readConfig(), {
    log: (line) => console.error(line),
    // A rotated OAuth refresh token goes back to the factory to keep, over the IPC channel only.
    onMcpRefreshTokenRenewed: (renewal) => send({ type: "McpRefreshTokenRenewed", ...renewal }),
    // A call that found a connection's credential refused or its sign-in expired: the factory marks the card at once.
    onMcpSignInRefused: (refused) => send({ type: "McpSignInRefused", ...refused }),
  });
  // The factory–gateway channel (ADR-0015): only the factory holds this IPC channel. It carries approved GitHub writes, the MCP connections and approved calls to their Ask tools (ADR-0017).
  process.on("message", (message: unknown) => {
    const { type, requestId, writeId, write, connections, name, callId, call } = (typeof message === "object" && message !== null ? message : {}) as Record<string, unknown>;
    if (typeof requestId !== "string") return;
    if (type === "McpSetConnections") {
      gateway.setMcpConnections(connections);
      send({ type: "McpConnectionsSet", requestId });
      return;
    }
    if (type === "McpListTools") {
      void gateway
        .listMcpTools(String(name))
        .catch(() => ({ ok: false as const, refusal: "unreachable" as const, reason: "The Assistant gateway couldn't list the MCP connection's tools." }))
        .then((result) => send({ type: "McpToolsListed", requestId, result }));
      return;
    }
    if (type === "McpApprovedCall") {
      // The gateway checks the call itself, field by field, and lists the tools again before anything reaches the server.
      void gateway
        .callApprovedMcpTool(String(callId), call as McpProposedCall)
        .catch(() => ({ ok: false as const, refusal: "server-error" as const, reason: "The Assistant gateway couldn't make the call." }))
        .then((result) => send({ type: "McpApprovedCallDone", requestId, result }));
      return;
    }
    if (type !== "GitHubWrite" || typeof writeId !== "string") return;
    // The gateway checks the write itself, field by field, before anything reaches GitHub.
    void gateway
      .writeGitHub(writeId, write as GitHubWrite)
      .catch(() => ({ ok: false as const, refusal: "upstream-failed" as const, reason: "The Assistant gateway couldn't make the write." }))
      .then((result) => send({ type: "GitHubWriteDone", requestId, result }));
  });
  send({ type: "GatewayReady", port: gateway.port });
} catch (error) {
  send({ type: "GatewayFailed", reason: error instanceof Error ? error.message : "The Assistant gateway couldn't start." });
  process.disconnect?.();
  process.exitCode = 1;
}
