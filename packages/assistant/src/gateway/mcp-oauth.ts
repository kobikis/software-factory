/**
 * An OAuth MCP connection's sign-in at the Assistant gateway (ADR-0017). The
 * factory brokers the owner's consent and hands the gateway only the
 * refresh token and its client; the gateway trades them at the token
 * endpoint for access tokens for the connection's resource (the resource
 * indicator), keeps each in memory until shortly before it expires, and
 * signs in to the MCP server with it as a bearer token. The refresh token
 * never goes to the MCP server, and no token is ever logged.
 *
 * The token endpoint is reached the way the MCP server is: HTTPS on a
 * public address checked after DNS, connecting to the address checked,
 * following no redirect. A refresh the authorization server refuses (400
 * or 401) is `sign-in-expired`: the owner connects again. A server that
 * rotates refresh tokens hands the gateway a new one, which it uses from
 * then on and hands back to the factory (`onRenewed`) to keep.
 */
import type { GatewayMcpConnection, GatewayMcpOAuthCredential, McpRefusal } from "../gateway-protocol.ts";
import { checkedAddress, McpFailure, type McpTransport } from "./mcp-client.ts";

/** A refresh token the authorization server handed the gateway in place of `replaces`. Secrets both. */
export interface McpRefreshTokenRenewal {
  readonly name: string;
  readonly refreshToken: string;
  readonly replaces: string;
}

type Refused = { readonly ok: false; readonly refusal: McpRefusal; readonly reason: string };

/** How long before an access token expires the gateway stops using it. */
const EXPIRY_MARGIN_MS = 60_000;
/** How long an access token is used when the server doesn't say. */
const DEFAULT_LIFETIME_MS = 5 * 60_000;
/** The most of a token endpoint's answer the gateway reads. */
const MAX_TOKEN_ANSWER = 64_000;
/** The longest a refresh may take, within the connection's own time. */
const MAX_REFRESH_MS = 10_000;

const EXPIRED =
  "The MCP server's sign-in expired: its authorization server refused the Assistant's refresh token. Press Connect on its card to sign in again.";
const UNREACHABLE = "The Assistant gateway couldn't reach the MCP server's authorization server.";

/** One line of printable ASCII: a token that can go in a header. */
const headerSafe = (value: unknown, limit: number): value is string => typeof value === "string" && value.length <= limit && /^[\x21-\x7e]+$/.test(value);

/**
 * The client's proof at the token endpoint, added to a form and its
 * headers. Twin: clientProof in the foreman package's mcp-oauth.ts.
 */
export function clientProof(credential: GatewayMcpOAuthCredential, form: URLSearchParams): Record<string, string> {
  if (credential.clientAuth === "client_secret_basic") {
    const basic = Buffer.from(`${encodeURIComponent(credential.clientId)}:${encodeURIComponent(credential.clientSecret ?? "")}`).toString("base64");
    return { authorization: `Basic ${basic}` };
  }
  form.set("client_id", credential.clientId);
  if (credential.clientAuth === "client_secret_post") form.set("client_secret", credential.clientSecret ?? "");
  return {};
}

export interface McpSignInOptions {
  readonly transport: McpTransport;
  readonly now: () => number;
  /** Told of every refresh token the server rotated, for the factory to keep. */
  readonly onRenewed?: (renewal: McpRefreshTokenRenewal) => void;
}

export function createMcpSignIn(options: McpSignInOptions) {
  const { transport, now } = options;
  /** Each connection's access token, with the refresh token it came from. In memory only. */
  const access = new Map<string, { readonly refreshToken: string; readonly accessToken: string; readonly expiresAt: number }>();
  /** Refreshes under way, one per connection, so two requests never spend one refresh token twice. */
  const refreshing = new Map<string, Promise<string>>();
  /** Rotated refresh tokens: the old one (by connection) to the one that replaced it, so a set the factory sent before it heard keeps working. */
  const replaced = new Map<string, string>();

  /** The newest refresh token the gateway knows for `credential`. */
  function latest(name: string, credential: GatewayMcpOAuthCredential): GatewayMcpOAuthCredential {
    let refreshToken = credential.refreshToken;
    for (let hop = 0; hop < 100; hop++) {
      const next = replaced.get(`${name}\n${refreshToken}`);
      if (next === undefined) break;
      refreshToken = next;
    }
    return refreshToken === credential.refreshToken ? credential : { ...credential, refreshToken };
  }

  async function readText(body: AsyncIterable<Uint8Array | string>): Promise<string> {
    const decoder = new TextDecoder();
    let text = "";
    let size = 0;
    for await (const chunk of body) {
      size += chunk.length;
      if (size > MAX_TOKEN_ANSWER) throw new McpFailure("server-error", "The MCP server's authorization server answered with too much.");
      text += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    }
    return text;
  }

  /** Trades the refresh token for an access token at the token endpoint. Throws an McpFailure with the reason. */
  async function refresh(name: string, credential: GatewayMcpOAuthCredential, timeoutMs: number): Promise<string> {
    let address: string;
    try {
      address = await checkedAddress(credential.tokenEndpoint, transport);
    } catch (error) {
      if (error instanceof McpFailure && error.refusal === "refused-host") {
        throw new McpFailure("refused-host", "The MCP server's token endpoint must be HTTPS on the public internet, never this Mac, the local network, the tailnet or Docker.");
      }
      throw new McpFailure("unreachable", UNREACHABLE);
    }
    const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: credential.refreshToken, resource: credential.resource });
    const headers = { "content-type": "application/x-www-form-urlencoded", accept: "application/json", ...clientProof(credential, form) };
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), Math.min(timeoutMs, MAX_REFRESH_MS));
    let status: number;
    let text: string;
    try {
      const response = await transport.request({ method: "POST", url: credential.tokenEndpoint, address, headers, body: form.toString(), signal: abort.signal });
      status = response.status;
      text = await readText(response.body);
    } catch (error) {
      if (error instanceof McpFailure) throw error;
      throw abort.signal.aborted
        ? new McpFailure("timeout", "The MCP server's authorization server took too long to answer, so the Assistant gateway gave up.")
        : new McpFailure("unreachable", UNREACHABLE);
    } finally {
      clearTimeout(timer);
    }
    if (status === 400 || status === 401) throw new McpFailure("sign-in-expired", EXPIRED);
    if (status >= 300 && status < 400) throw new McpFailure("server-error", "The MCP server's authorization server answered with a redirect, which the Assistant gateway never follows.");
    if (status !== 200) throw new McpFailure("server-error", `The MCP server's authorization server answered ${status} to the Assistant's refresh.`);
    let json: Record<string, unknown> | undefined;
    try {
      const parsed = JSON.parse(text) as unknown;
      json = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
    } catch {
      json = undefined;
    }
    const accessToken = json?.access_token;
    const tokenType = json?.token_type;
    if (!headerSafe(accessToken, 8192) || (tokenType !== undefined && (typeof tokenType !== "string" || tokenType.toLowerCase() !== "bearer"))) {
      throw new McpFailure("server-error", "The MCP server's authorization server gave no bearer access token the Assistant gateway could use.");
    }
    const lifetime = typeof json?.expires_in === "number" && Number.isFinite(json.expires_in) && json.expires_in > 0 ? json.expires_in * 1000 : DEFAULT_LIFETIME_MS;
    let refreshToken = credential.refreshToken;
    const rotated = json?.refresh_token;
    if (headerSafe(rotated, 8192) && rotated !== credential.refreshToken) {
      replaced.set(`${name}\n${credential.refreshToken}`, rotated);
      refreshToken = rotated;
      options.onRenewed?.({ name, refreshToken: rotated, replaces: credential.refreshToken });
    }
    access.set(name, { refreshToken, accessToken, expiresAt: now() + lifetime });
    return accessToken;
  }

  /** An access token for the connection: the one held while it's good, else a fresh one. `fresh` when it was just handed out. */
  async function accessFor(name: string, credential: GatewayMcpOAuthCredential, timeoutMs: number): Promise<{ token: string; fresh: boolean }> {
    const held = access.get(name);
    if (held !== undefined && held.refreshToken === credential.refreshToken && held.expiresAt - EXPIRY_MARGIN_MS > now()) return { token: held.accessToken, fresh: false };
    const key = `${name}\n${credential.refreshToken}`;
    let pending = refreshing.get(key);
    if (pending === undefined) {
      pending = refresh(name, credential, timeoutMs).finally(() => refreshing.delete(key));
      refreshing.set(key, pending);
    }
    return { token: await pending, fresh: true };
  }

  return {
    /**
     * Runs `run` against the connection signed in: an OAuth connection as a
     * bearer access token (refreshing it when need be, and once more if the
     * server refuses one the gateway held), any other as it is.
     */
    async withSignIn<T extends { readonly ok: boolean }>(
      connection: GatewayMcpConnection,
      timeoutMs: number,
      run: (signedIn: GatewayMcpConnection) => Promise<T | Refused>,
    ): Promise<T | Refused> {
      if (connection.credential?.kind !== "oauth") return run(connection);
      const credential = latest(connection.name, connection.credential);
      const attempt = async (): Promise<{ result: T | Refused; fresh: boolean }> => {
        const { token, fresh } = await accessFor(connection.name, credential, timeoutMs);
        return { result: await run({ ...connection, credential: { kind: "header-token", token } }), fresh };
      };
      try {
        const first = await attempt();
        const refused = first.result as { ok: boolean; refusal?: McpRefusal };
        if (first.fresh || refused.ok || refused.refusal !== "server-refused") return first.result;
        // The server no longer takes the access token held: one fresh one, then whatever it says.
        access.delete(connection.name);
        return (await attempt()).result;
      } catch (error) {
        if (error instanceof McpFailure) return { ok: false, refusal: error.refusal, reason: error.message };
        return { ok: false, refusal: "unreachable", reason: UNREACHABLE };
      }
    },
  };
}
