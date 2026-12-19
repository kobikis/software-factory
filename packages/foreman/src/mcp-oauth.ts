import { createHash, randomBytes } from "node:crypto";
import type { McpOAuthClientAuth, McpRefusal } from "./mcp-protocol.ts";
import type { McpHttpRequest, McpTransport } from "./ports/mcp-transport.ts";
import { hostNameIsPublic, isPublicAddress } from "./public-address.ts";
import { errorText } from "./text.ts";

/**
 * An MCP connection's OAuth sign-in (ADR-0023), as MCP's authorization spec
 * has a client do it, with the factory as the broker (ADR-0004). Restored
 * from spec #147, where the factory signed in and the Assistant gateway
 * refreshed; both are the factory's now.
 *
 * Connect: it reads the MCP server's protected-resource metadata (RFC
 * 9728), then its authorization server's metadata (RFC 8414, or OpenID
 * Connect discovery), registers itself as a client when the server offers
 * dynamic registration (RFC 7591), sends the owner's browser to consent
 * with PKCE (S256) and the resource indicator (RFC 8707), and trades the
 * code for a refresh token. Afterwards it trades the refresh token for
 * access tokens as the MCP client needs them, keeping a rotated one.
 *
 * Every URL it reaches is HTTPS with every address its name resolves to on
 * the public internet, through the MCP client's own network (the
 * `McpTransport` port), and it follows no redirect: a server's metadata
 * can't point the factory at this Mac, the LAN or the tailnet. No token,
 * code, verifier or secret is ever in its words.
 */

/** Why a step of the sign-in failed, in words for the owner. Never a token or a secret. */
export class OAuthProblem extends Error {
  readonly refusal: McpRefusal;
  constructor(message: string, refusal: McpRefusal = "server-error") {
    super(message);
    this.refusal = refusal;
  }
}

/** Where to sign in to an MCP server, as its metadata says. */
export interface OAuthDiscovery {
  /** The MCP server's resource identifier: the resource indicator every token is asked for. */
  readonly resource: string;
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint?: string;
  /** The scopes to ask for: the MCP server's, and `offline_access` when the authorization server knows it (for a refresh token). */
  readonly scopes: readonly string[];
  /** How the token endpoint lets a client with a secret prove itself, as its metadata says. */
  readonly authMethods: readonly string[];
}

/** A client of the authorization server: registered by the factory, or pasted by the owner. Secret but for its id. */
export interface OAuthClient {
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly clientAuth: McpOAuthClientAuth;
}

/** What redeeming a refresh token needs: the client, and where and for what it signs in. Secret. */
export interface OAuthRefresh extends OAuthClient {
  readonly refreshToken: string;
  readonly tokenEndpoint: string;
  readonly resource: string;
}

/** An access token, how long it lasts, and the refresh token the server rotated to, if it did. Secret. */
export interface OAuthAccess {
  readonly accessToken: string;
  readonly expiresInMs: number;
  readonly refreshToken?: string;
}

/** What the factory names itself when it registers a client. */
const CLIENT_NAME = "Software Factory";
/** The most of one answer the factory reads. */
const MAX_ANSWER = 256_000;
/** How long one request may take. */
const REQUEST_TIMEOUT_MS = 20_000;
/** How long an access token is used when the server doesn't say. */
const DEFAULT_LIFETIME_MS = 5 * 60_000;

export const MCP_SIGN_IN_EXPIRED =
  "The MCP server's sign-in expired: its authorization server refused the factory's refresh token. Press Connect on its card to sign in again.";

/** A random value for state and the PKCE verifier: 256 bits, base64url. */
export function randomValue(): string {
  return randomBytes(32).toString("base64url");
}

/** The PKCE S256 challenge for a verifier. */
export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** A URL's host, for the owner's words. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 80);
  }
}

/** Whatever a server said, as one short line of plain text. */
function said(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200) : "";
}

/** `value` as an https URL a client may reach by its text (no credentials, no fragment, a host that could be public), or nothing. */
function httpsUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 2000) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.hash !== "" || !hostNameIsPublic(url.hostname)) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

interface Answer {
  readonly status: number;
  readonly body: string;
}

/** One request to `url`, after checking it is HTTPS and every address its name resolves to is public; the answer, or why not. */
async function send(transport: McpTransport, method: McpHttpRequest["method"], url: string, headers: Record<string, string>, body?: string): Promise<Answer> {
  const parsed = httpsUrl(url);
  if (parsed === undefined) throw new OAuthProblem(`The sign-in metadata pointed at ${hostOf(url)}, which isn't HTTPS on the public internet, so the factory didn't go there.`, "refused-host");
  let addresses: readonly string[];
  try {
    addresses = /^[\d.]+$/.test(parsed.hostname) ? [parsed.hostname] : await transport.resolve(parsed.hostname);
  } catch {
    addresses = [];
  }
  if (addresses.length === 0) throw new OAuthProblem(`The factory couldn't find ${parsed.host}.`, "unreachable");
  const refused = addresses.find((address) => !isPublicAddress(address));
  if (refused !== undefined) throw new OAuthProblem(`${parsed.host} resolves to ${refused}, which isn't on the public internet, so the factory didn't go there.`, "refused-host");
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await transport.request({
      method,
      url,
      address: addresses[0]!,
      headers: { accept: "application/json", "user-agent": "software-factory", ...headers },
      ...(body !== undefined && { body }),
      signal: abort.signal,
    });
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of response.body) {
      text += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      if (text.length > MAX_ANSWER) throw new OAuthProblem(`${parsed.host} answered with too much.`);
    }
    return { status: response.status, body: text };
  } catch (error) {
    if (error instanceof OAuthProblem) throw error;
    if (abort.signal.aborted) throw new OAuthProblem(`${parsed.host} took too long to answer, so the factory gave up.`, "timeout");
    throw new OAuthProblem(`The factory couldn't reach ${parsed.host}: ${errorText(error)}`, "unreachable");
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

/** The JSON object in an answer, if it is one. */
function jsonObject(answer: Answer): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(answer.body) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The first of `urls` that answers 200 with a JSON object passing `take`, in order. */
async function firstMetadata<T>(transport: McpTransport, urls: readonly string[], take: (json: Record<string, unknown>) => T | undefined): Promise<T | undefined> {
  for (const url of urls) {
    const answer = await send(transport, "GET", url, {});
    if (answer.status !== 200) continue;
    const json = jsonObject(answer);
    const taken = json === undefined ? undefined : take(json);
    if (taken !== undefined) return taken;
  }
  return undefined;
}

/** Where RFC 9728 puts a resource's metadata: under its path first, then at the root. */
function protectedResourceUrls(resource: URL): string[] {
  const path = resource.pathname.replace(/\/$/, "");
  const root = `${resource.origin}/.well-known/oauth-protected-resource`;
  return path === "" ? [root] : [`${root}${path}`, root];
}

/** Where an issuer's metadata may be: RFC 8414 first, then OpenID Connect discovery, as MCP's authorization spec lists them. */
function authorizationServerUrls(issuer: URL): string[] {
  const path = issuer.pathname.replace(/\/$/, "");
  if (path === "") return [`${issuer.origin}/.well-known/oauth-authorization-server`, `${issuer.origin}/.well-known/openid-configuration`];
  return [
    `${issuer.origin}/.well-known/oauth-authorization-server${path}`,
    `${issuer.origin}/.well-known/openid-configuration${path}`,
    `${issuer.origin}${path}/.well-known/openid-configuration`,
  ];
}

/** An issuer as compared: without a trailing slash. */
export const sameIssuer = (a: string, b: string) => a.replace(/\/$/, "") === b.replace(/\/$/, "");

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);

/**
 * Reads where to sign in to the MCP server at `serverUrl`: its
 * protected-resource metadata, then its authorization server's. Throws an
 * OAuthProblem with the reason when the server offers no OAuth the factory
 * can use.
 */
export async function discoverOAuth(transport: McpTransport, serverUrl: string): Promise<OAuthDiscovery> {
  const server = new URL(serverUrl);
  const resourceMetadata = await firstMetadata(transport, protectedResourceUrls(server), (json) => {
    const servers = strings(json.authorization_servers);
    return servers.length === 0 ? undefined : { json, servers };
  });
  if (resourceMetadata === undefined) {
    throw new OAuthProblem(`${server.host} publishes no OAuth metadata (/.well-known/oauth-protected-resource), so it can't be connected with OAuth. Try a header token, or no sign-in.`);
  }
  const named = resourceMetadata.json.resource;
  let resource = serverUrl;
  if (named !== undefined) {
    const parsed = httpsUrl(named);
    if (parsed === undefined || parsed.origin !== server.origin) {
      throw new OAuthProblem(`${server.host}'s sign-in metadata names another server as its resource, so the factory won't sign in with it.`);
    }
    resource = named as string;
  }
  const issuerText = resourceMetadata.servers[0]!;
  const issuer = httpsUrl(issuerText);
  if (issuer === undefined) throw new OAuthProblem(`${server.host} names an authorization server that isn't HTTPS on the public internet (${hostOf(issuerText)}).`, "refused-host");

  const metadata = await firstMetadata(transport, authorizationServerUrls(issuer), (json) => (typeof json.issuer === "string" && sameIssuer(json.issuer, issuerText) ? json : undefined));
  if (metadata === undefined) throw new OAuthProblem(`${issuer.host} publishes no authorization server metadata the factory could read, so it can't sign in there.`);
  const authorizationEndpoint = httpsUrl(metadata.authorization_endpoint);
  const tokenEndpoint = httpsUrl(metadata.token_endpoint);
  if (authorizationEndpoint === undefined || tokenEndpoint === undefined) {
    throw new OAuthProblem(`${issuer.host}'s metadata names no HTTPS authorization and token endpoints, so the factory can't sign in there.`);
  }
  if (!strings(metadata.code_challenge_methods_supported).includes("S256")) {
    throw new OAuthProblem(`${issuer.host} doesn't offer PKCE (S256), which MCP's sign-in needs, so the factory won't sign in there.`);
  }
  const registration = metadata.registration_endpoint === undefined ? undefined : httpsUrl(metadata.registration_endpoint);
  const asked = strings(resourceMetadata.json.scopes_supported).filter((scope) => /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(scope));
  const scopes = strings(metadata.scopes_supported).includes("offline_access") && !asked.includes("offline_access") ? [...asked, "offline_access"] : asked;
  return {
    resource,
    issuer: issuerText,
    authorizationEndpoint: authorizationEndpoint.toString(),
    tokenEndpoint: tokenEndpoint.toString(),
    ...(registration !== undefined && { registrationEndpoint: registration.toString() }),
    scopes,
    authMethods: metadata.token_endpoint_auth_methods_supported === undefined ? ["client_secret_basic"] : strings(metadata.token_endpoint_auth_methods_supported),
  };
}

/** How a client the owner pasted proves itself: as a public client without a secret, else the way the server prefers (Basic first). */
export function pastedClientAuth(hasSecret: boolean, discovery: OAuthDiscovery): McpOAuthClientAuth {
  if (!hasSecret) return "none";
  return discovery.authMethods.includes("client_secret_basic") || !discovery.authMethods.includes("client_secret_post") ? "client_secret_basic" : "client_secret_post";
}

/** One line of printable ASCII without a space at either end: what the Keychain keeps. */
const keepable = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length <= limit && /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(value);

/** One line of printable ASCII without spaces: a token that can go in a header. */
const headerSafe = (value: unknown, limit: number): value is string => typeof value === "string" && value.length <= limit && /^[\x21-\x7e]+$/.test(value);

/** Registers the factory as a public client with `redirectUri`, by dynamic client registration. */
export async function registerClient(transport: McpTransport, discovery: OAuthDiscovery, redirectUri: string): Promise<OAuthClient> {
  const endpoint = discovery.registrationEndpoint;
  const host = hostOf(discovery.issuer);
  if (endpoint === undefined) throw new OAuthProblem(`${host} doesn't register clients by itself.`);
  const answer = await send(
    transport,
    "POST",
    endpoint,
    { "content-type": "application/json" },
    JSON.stringify({
      client_name: CLIENT_NAME,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...(discovery.scopes.length > 0 && { scope: discovery.scopes.join(" ") }),
    }),
  );
  const json = jsonObject(answer);
  if (answer.status !== 200 && answer.status !== 201) {
    const why = said(json?.error_description) || said(json?.error);
    throw new OAuthProblem(`${host} refused to register the factory as a client (${answer.status}${why === "" ? "" : `: ${why}`}).`);
  }
  const clientId = json?.client_id;
  const clientSecret = json?.client_secret;
  if (!keepable(clientId, 1024) || (clientSecret !== undefined && !keepable(clientSecret, 1024))) {
    throw new OAuthProblem(`${host}'s client registration wasn't one the factory could keep.`);
  }
  const named = json?.token_endpoint_auth_method;
  const clientAuth: McpOAuthClientAuth = clientSecret === undefined ? "none" : named === "client_secret_post" ? "client_secret_post" : "client_secret_basic";
  return { clientId, ...(typeof clientSecret === "string" && clientAuth !== "none" && { clientSecret }), clientAuth };
}

/** Google's authorization server, which Google's own MCP servers (Gmail, Calendar, Drive) name. */
const GOOGLE_ISSUER = "https://accounts.google.com";

/** Where to send the owner's browser to consent: the authorization endpoint with PKCE, state and the resource indicator. */
export function authorizationUrl(discovery: OAuthDiscovery, client: OAuthClient, attempt: { readonly redirectUri: string; readonly state: string; readonly verifier: string }): string {
  const url = new URL(discovery.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", client.clientId);
  url.searchParams.set("redirect_uri", attempt.redirectUri);
  url.searchParams.set("state", attempt.state);
  url.searchParams.set("code_challenge", codeChallenge(attempt.verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("resource", discovery.resource);
  if (discovery.scopes.length > 0) url.searchParams.set("scope", discovery.scopes.join(" "));
  if (sameIssuer(discovery.issuer, GOOGLE_ISSUER)) {
    // Google knows no offline_access scope: it hands out a refresh token only
    // for access_type=offline, and on a later sign-in only with fresh consent.
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
  }
  return url.toString();
}

/** The client's proof at the token endpoint, added to a form and its headers: its id in the form for a public client, its secret in a Basic header or the form. */
function clientProof(client: OAuthClient, form: URLSearchParams): Record<string, string> {
  if (client.clientAuth === "client_secret_basic") {
    const basic = Buffer.from(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret ?? "")}`).toString("base64");
    return { authorization: `Basic ${basic}` };
  }
  form.set("client_id", client.clientId);
  if (client.clientAuth === "client_secret_post") form.set("client_secret", client.clientSecret ?? "");
  return {};
}

/**
 * Trades the authorization code for tokens at the token endpoint, with the
 * attempt's PKCE verifier and the resource indicator: the refresh token, and
 * the access token handed with it. Throws an OAuthProblem when the server
 * refuses or gives no refresh token.
 */
export async function redeemCode(
  transport: McpTransport,
  discovery: Pick<OAuthDiscovery, "tokenEndpoint" | "resource" | "issuer">,
  client: OAuthClient,
  exchange: { readonly code: string; readonly redirectUri: string; readonly verifier: string },
): Promise<{ readonly refreshToken: string; readonly access?: OAuthAccess }> {
  const form = new URLSearchParams({ grant_type: "authorization_code", code: exchange.code, redirect_uri: exchange.redirectUri, code_verifier: exchange.verifier, resource: discovery.resource });
  const headers = { "content-type": "application/x-www-form-urlencoded", ...clientProof(client, form) };
  const answer = await send(transport, "POST", discovery.tokenEndpoint, headers, form.toString());
  const json = jsonObject(answer);
  const host = hostOf(discovery.issuer);
  if (answer.status !== 200) {
    const why = said(json?.error_description) || said(json?.error);
    throw new OAuthProblem(`${host} refused to hand over the sign-in (${answer.status}${why === "" ? "" : `: ${why}`}).`);
  }
  const refreshToken = json?.refresh_token;
  if (refreshToken === undefined) {
    throw new OAuthProblem(`${host} gave no refresh token, so the factory couldn't stay signed in. The server may need the offline_access scope allowed for this client.`);
  }
  if (!keepable(refreshToken, 8192)) throw new OAuthProblem(`${host} gave a refresh token the factory couldn't keep in the Keychain.`);
  const access = accessOf(json);
  return { refreshToken, ...(access !== undefined && { access }) };
}

/** The bearer access token in a token endpoint's answer, and how long it lasts, if there is one. */
function accessOf(json: Record<string, unknown> | undefined): OAuthAccess | undefined {
  const accessToken = json?.access_token;
  const tokenType = json?.token_type;
  if (!headerSafe(accessToken, 8192) || (tokenType !== undefined && (typeof tokenType !== "string" || tokenType.toLowerCase() !== "bearer"))) return undefined;
  const expiresIn = json?.expires_in;
  return { accessToken, expiresInMs: typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : DEFAULT_LIFETIME_MS };
}

/**
 * Trades the refresh token for an access token for the connection's
 * resource, with the refresh token the server rotated to, if it did. A
 * refresh the authorization server refuses (400 or 401) is
 * `sign-in-expired`: the owner connects again.
 */
export async function refreshAccess(transport: McpTransport, refresh: OAuthRefresh): Promise<OAuthAccess> {
  const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh.refreshToken, resource: refresh.resource });
  const headers = { "content-type": "application/x-www-form-urlencoded", ...clientProof(refresh, form) };
  let answer: Answer;
  try {
    answer = await send(transport, "POST", refresh.tokenEndpoint, headers, form.toString());
  } catch (error) {
    if (error instanceof OAuthProblem && error.refusal === "refused-host") {
      throw new OAuthProblem("The MCP server's token endpoint must be HTTPS on the public internet, never this Mac, the local network, the tailnet or Docker.", "refused-host");
    }
    throw error;
  }
  if (answer.status === 400 || answer.status === 401) throw new OAuthProblem(MCP_SIGN_IN_EXPIRED, "sign-in-expired");
  if (answer.status >= 300 && answer.status < 400) throw new OAuthProblem("The MCP server's authorization server answered with a redirect, which the factory never follows.");
  if (answer.status !== 200) throw new OAuthProblem(`The MCP server's authorization server answered ${answer.status} to the factory's refresh.`);
  const json = jsonObject(answer);
  const access = accessOf(json);
  if (access === undefined) throw new OAuthProblem("The MCP server's authorization server gave no bearer access token the factory could use.");
  const rotated = json?.refresh_token;
  return keepable(rotated, 8192) && rotated !== refresh.refreshToken ? { ...access, refreshToken: rotated } : access;
}
