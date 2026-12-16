import { createHash, randomBytes } from "node:crypto";
import type { McpOAuthClientAuth } from "./ports/assistant.ts";
import type { HostResolver, OAuthHttp, OAuthHttpResponse } from "./ports/index.ts";
import { hostNameIsPublic, isPublicAddress } from "./public-address.ts";
import { errorText } from "./text.ts";

/**
 * An MCP connection's OAuth sign-in (ADR-0017), as MCP's authorization spec
 * has a client do it, with the factory as the broker (ADR-0004): it reads
 * the MCP server's protected-resource metadata (RFC 9728), then its
 * authorization server's metadata (RFC 8414, or OpenID Connect discovery),
 * registers itself as a client when the server offers dynamic registration
 * (RFC 7591), sends the owner's browser to consent with PKCE (S256) and the
 * resource indicator (RFC 8707), and trades the code for a refresh token.
 * It keeps nothing of the access token it is handed: only the Assistant
 * gateway uses tokens, and never the factory.
 *
 * Every URL it reaches is HTTPS with every address its name resolves to on
 * the public internet, and it follows no redirect: a server's metadata
 * can't point the factory at this Mac, the LAN or the tailnet.
 */

/** What the protocol functions need: HTTPS and DNS. */
export interface OAuthDeps {
  readonly http: OAuthHttp;
  readonly resolver: HostResolver;
}

/** Why a step of the sign-in failed, in words for the owner. Never a token or a secret. */
export class OAuthProblem extends Error {}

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

/** What the factory names itself when it registers a client. */
const CLIENT_NAME = "Software Factory Assistant";
/** The most of one answer the factory reads as JSON. */
const MAX_JSON = 256_000;

/** A random value for state and the PKCE verifier: 256 bits, base64url. */
export function randomValue(): string {
  return randomBytes(32).toString("base64url");
}

/** The PKCE S256 challenge for a verifier. */
export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** A URL's host, for the owner's words. */
function hostOf(url: string): string {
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

/** One request to `url`, after checking it is HTTPS and every address its name resolves to is public; the answer, or why not. */
async function send(deps: OAuthDeps, method: "GET" | "POST", url: string, headers: Record<string, string>, body?: string): Promise<OAuthHttpResponse> {
  const parsed = httpsUrl(url);
  if (parsed === undefined) throw new OAuthProblem(`The sign-in metadata pointed at ${hostOf(url)}, which isn't HTTPS on the public internet, so the factory didn't go there.`);
  let addresses: readonly string[];
  try {
    addresses = /^[\d.]+$/.test(parsed.hostname) ? [parsed.hostname] : await deps.resolver.resolve(parsed.hostname);
  } catch {
    addresses = [];
  }
  if (addresses.length === 0) throw new OAuthProblem(`The factory couldn't find ${parsed.host}.`);
  const refused = addresses.find((address) => !isPublicAddress(address));
  if (refused !== undefined) throw new OAuthProblem(`${parsed.host} resolves to ${refused}, which isn't on the public internet, so the factory didn't go there.`);
  try {
    return await deps.http.request({ method, url, address: addresses[0]!, headers: { accept: "application/json", ...headers }, ...(body !== undefined && { body }) });
  } catch (error) {
    throw new OAuthProblem(`The factory couldn't reach ${parsed.host}: ${errorText(error)}`);
  }
}

/** The JSON object in an answer, if it is one. */
function jsonObject(response: OAuthHttpResponse): Record<string, unknown> | undefined {
  if (response.body.length > MAX_JSON) return undefined;
  try {
    const value = JSON.parse(response.body) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The first of `urls` that answers 200 with a JSON object passing `take`, in order; why none did when none does. */
async function firstMetadata<T>(deps: OAuthDeps, urls: readonly string[], take: (json: Record<string, unknown>, url: string) => T | undefined): Promise<T | undefined> {
  for (const url of urls) {
    const response = await send(deps, "GET", url, {});
    if (response.status !== 200) continue;
    const json = jsonObject(response);
    const taken = json === undefined ? undefined : take(json, url);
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
const sameIssuer = (a: string, b: string) => a.replace(/\/$/, "") === b.replace(/\/$/, "");

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);

/**
 * Reads where to sign in to the MCP server at `serverUrl`: its
 * protected-resource metadata, then its authorization server's. Throws an
 * OAuthProblem with the reason when the server offers no OAuth the factory
 * can use.
 */
export async function discoverOAuth(deps: OAuthDeps, serverUrl: string): Promise<OAuthDiscovery> {
  const server = new URL(serverUrl);
  const resourceMetadata = await firstMetadata(deps, protectedResourceUrls(server), (json) => {
    const servers = strings(json.authorization_servers);
    return servers.length === 0 ? undefined : { json, servers };
  });
  if (resourceMetadata === undefined) {
    throw new OAuthProblem(
      `${server.host} publishes no OAuth metadata (/.well-known/oauth-protected-resource), so it can't be connected with OAuth. Try a header token, or no sign-in.`,
    );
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
  if (issuer === undefined) throw new OAuthProblem(`${server.host} names an authorization server that isn't HTTPS on the public internet (${hostOf(issuerText)}).`);

  const metadata = await firstMetadata(deps, authorizationServerUrls(issuer), (json) => (typeof json.issuer === "string" && sameIssuer(json.issuer, issuerText) ? json : undefined));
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

/** Registers the factory as a public client with `redirectUri`, by dynamic client registration. */
export async function registerClient(deps: OAuthDeps, discovery: OAuthDiscovery, redirectUri: string): Promise<OAuthClient> {
  const endpoint = discovery.registrationEndpoint;
  const host = hostOf(discovery.issuer);
  if (endpoint === undefined) throw new OAuthProblem(`${host} doesn't register clients by itself.`);
  const response = await send(
    deps,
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
  const json = jsonObject(response);
  if (response.status !== 200 && response.status !== 201) {
    const why = said(json?.error_description) || said(json?.error);
    throw new OAuthProblem(`${host} refused to register the factory as a client (${response.status}${why === "" ? "" : `: ${why}`}).`);
  }
  const clientId = json?.client_id;
  const clientSecret = json?.client_secret;
  if (!keepable(clientId, 1024) || (clientSecret !== undefined && !keepable(clientSecret, 1024))) {
    throw new OAuthProblem(`${host}'s client registration wasn't one the factory could keep.`);
  }
  const named = json?.token_endpoint_auth_method;
  const clientAuth: McpOAuthClientAuth =
    clientSecret === undefined ? "none" : named === "client_secret_post" ? "client_secret_post" : "client_secret_basic";
  return { clientId, ...(typeof clientSecret === "string" && clientAuth !== "none" && { clientSecret }), clientAuth };
}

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

/** Google's authorization server, which Google's own MCP servers (Gmail, Calendar, Drive) name. */
const GOOGLE_ISSUER = "https://accounts.google.com";

/**
 * The client's proof at the token endpoint, added to a form and its
 * headers: its id in the form for a public client, its secret in a Basic
 * header or the form. Twin: clientProof in the assistant package's
 * gateway/mcp-oauth.ts.
 */
export function clientProof(client: OAuthClient, form: URLSearchParams): Record<string, string> {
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
 * attempt's PKCE verifier and the resource indicator: the refresh token,
 * and nothing else (the access token is dropped). Throws an OAuthProblem
 * when the server refuses or gives no refresh token.
 */
export async function redeemCode(
  deps: OAuthDeps,
  discovery: Pick<OAuthDiscovery, "tokenEndpoint" | "resource" | "issuer">,
  client: OAuthClient,
  exchange: { readonly code: string; readonly redirectUri: string; readonly verifier: string },
): Promise<string> {
  const form = new URLSearchParams({ grant_type: "authorization_code", code: exchange.code, redirect_uri: exchange.redirectUri, code_verifier: exchange.verifier, resource: discovery.resource });
  const headers = { "content-type": "application/x-www-form-urlencoded", ...clientProof(client, form) };
  const response = await send(deps, "POST", discovery.tokenEndpoint, headers, form.toString());
  const json = jsonObject(response);
  const host = hostOf(discovery.issuer);
  if (response.status !== 200) {
    const why = said(json?.error_description) || said(json?.error);
    throw new OAuthProblem(`${host} refused to hand over the sign-in (${response.status}${why === "" ? "" : `: ${why}`}).`);
  }
  const refreshToken = json?.refresh_token;
  if (refreshToken === undefined) {
    throw new OAuthProblem(`${host} gave no refresh token, so the Assistant couldn't stay signed in. The server may need the offline_access scope allowed for this client.`);
  }
  if (!keepable(refreshToken, 8192)) throw new OAuthProblem(`${host} gave a refresh token the factory couldn't keep in the Keychain.`);
  return refreshToken;
}
