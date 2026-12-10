/**
 * A fake OAuth authorization server for an MCP connection (ADR-0017), as
 * MCP's authorization spec has a server publish one, so no test reaches a
 * real one: the MCP server's protected-resource metadata
 * (`/.well-known/oauth-protected-resource…`), the authorization server's
 * metadata (`/.well-known/oauth-authorization-server`), dynamic client
 * registration (`/register`), a consent page (`/authorize`, with Allow and
 * Deny), and the token endpoint (`/token`: authorization codes with PKCE
 * S256 and the resource indicator, and refresh tokens).
 *
 * The Foreman's tests reach it through `FakeOAuthHttp`; the Assistant
 * gateway's tests and the end-to-end tests through the fake MCP server,
 * which asks it whether an access token is good. Its issuer is
 * `https://<host>` of the request unless a test names another.
 *
 * A test can turn registration off (`register`), have refresh tokens rotate
 * (`rotate`), expire every grant (`expire`), add a client by hand
 * (`addClient`), and see what reached the token endpoint (`tokenRequests`,
 * never a token).
 */
import { createHash, randomBytes } from "node:crypto";
import type { OAuthHttp, OAuthHttpRequest, OAuthHttpResponse } from "../ports/oauth-http.ts";

export interface FakeOAuthRequest {
  readonly method: string;
  /** The URL as the client meant it: `https://<host><path>?<query>`. */
  readonly url: string;
  /** Header names in lowercase. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: string;
}

export interface FakeOAuthAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type FakeOAuthClientAuth = "none" | "client_secret_basic" | "client_secret_post";

interface Client {
  readonly secret?: string;
  readonly redirectUris: readonly string[];
  readonly auth: FakeOAuthClientAuth;
}

interface Code {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly resource: string;
}

/** What reached the token endpoint: never a token, a code or a secret. */
export interface FakeOAuthTokenRequest {
  readonly grantType: string;
  readonly resource?: string;
  readonly clientId?: string;
  /** How the client proved itself. */
  readonly clientAuth: FakeOAuthClientAuth;
  /** Whether a PKCE verifier came with a code. */
  readonly codeVerifier: boolean;
  /** What the endpoint answered. */
  readonly status: number;
}

/** What the owner's browser asked the consent page for. */
export interface FakeOAuthAuthorization {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly resource?: string;
  readonly codeChallengeMethod?: string;
  readonly scope?: string;
}

const token = (kind: string) => `fake-${kind}-${randomBytes(18).toString("base64url")}`;
const challengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

export class FakeOAuthServer {
  /** Offer dynamic client registration (`registration_endpoint`). */
  register = true;
  /** Hand out a new refresh token at every refresh (and stop taking the old one), as OAuth 2.1 servers do for public clients. */
  rotate = false;
  /** The authorization server the protected-resource metadata names; `https://<host>` of the request when unset. */
  issuer: string | undefined;
  /** The scopes the MCP server says it takes. */
  scopes: readonly string[] = ["notes:read", "notes:write"];
  /** Publish no protected-resource metadata, as a server without OAuth. */
  noMetadata = false;
  /** Leave S256 out of the methods it offers, as a server without PKCE. */
  noPkce = false;
  /** Give no refresh token for a code. */
  noRefreshToken = false;
  readonly tokenRequests: FakeOAuthTokenRequest[] = [];
  readonly authorizations: FakeOAuthAuthorization[] = [];
  /** Every client registration's redirect URIs, in order. */
  readonly registrations: (readonly string[])[] = [];
  readonly #clients = new Map<string, Client>();
  readonly #codes = new Map<string, Code>();
  readonly #refreshTokens = new Map<string, { clientId: string; resource: string }>();
  readonly #accessTokens = new Map<string, { resource: string }>();
  #nextClient = 1;

  /** A client the owner registered by hand with the authorization server, for a server without registration. */
  addClient(clientId: string, options: { secret?: string; redirectUris: readonly string[]; auth?: FakeOAuthClientAuth }): void {
    this.#clients.set(clientId, {
      ...(options.secret !== undefined && { secret: options.secret }),
      redirectUris: options.redirectUris,
      auth: options.auth ?? (options.secret === undefined ? "none" : "client_secret_basic"),
    });
  }

  /** Every grant ends: refresh and access tokens alike are refused from now on, as when the owner's sign-in expires. */
  expire(): void {
    this.#refreshTokens.clear();
    this.#accessTokens.clear();
  }

  /** Only access tokens stop working: a refresh gets a new one. */
  expireAccessTokens(): void {
    this.#accessTokens.clear();
  }

  /** Whether `authorization` (an Authorization header) carries an access token this server handed out. */
  accepts(authorization: string | undefined): boolean {
    const match = /^Bearer (\S+)$/i.exec(authorization ?? "");
    return match !== null && this.#accessTokens.has(match[1]!);
  }

  /** How many refresh tokens it would take now. */
  get liveRefreshTokens(): number {
    return this.#refreshTokens.size;
  }

  /**
   * The owner's browser at the consent page and pressing Allow (or Deny):
   * the query the authorization server sends the browser back to the
   * redirect URI with. Throws when the page refused the request.
   */
  consent(authorizationUrl: string, decision: "allow" | "deny" = "allow"): URLSearchParams {
    const page = this.handle({ method: "GET", url: authorizationUrl, headers: {}, body: "" });
    if (page === undefined || page.status !== 200) throw new Error(`The consent page refused: ${page?.body ?? "not found"}`);
    const decide = new URL(authorizationUrl);
    decide.pathname = decide.pathname.replace(/\/authorize$/, "/decide");
    decide.searchParams.set("decision", decision);
    const back = this.handle({ method: "GET", url: decide.toString(), headers: {}, body: "" });
    const location = back?.headers.location;
    if (location === undefined) throw new Error("The consent page sent the browser nowhere.");
    return new URL(location).searchParams;
  }

  /** The answer to an OAuth request, or nothing when `request` isn't one of its paths (an MCP request, say). */
  handle(request: FakeOAuthRequest): FakeOAuthAnswer | undefined {
    const url = new URL(request.url);
    const issuer = (this.issuer ?? url.origin).replace(/\/$/, "");
    const path = url.pathname;
    if (request.method === "GET" && path.startsWith("/.well-known/oauth-protected-resource")) {
      if (this.noMetadata) return json(404, { error: "not_found" });
      const resourcePath = path.slice("/.well-known/oauth-protected-resource".length);
      return json(200, {
        resource: `${url.origin}${resourcePath}`,
        authorization_servers: [issuer],
        scopes_supported: this.scopes,
        bearer_methods_supported: ["header"],
      });
    }
    if (request.method === "GET" && path === "/.well-known/oauth-authorization-server") {
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        ...(this.register && { registration_endpoint: `${issuer}/register` }),
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: this.noPkce ? ["plain"] : ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
        scopes_supported: [...this.scopes, "offline_access"],
      });
    }
    if (request.method === "POST" && path === "/register") return this.#registerClient(request);
    if (request.method === "GET" && path.endsWith("/authorize")) return this.#consentPage(url);
    if (request.method === "GET" && path.endsWith("/decide")) return this.#decide(url);
    if (request.method === "POST" && path === "/token") return this.#token(request);
    return undefined;
  }

  #registerClient(request: FakeOAuthRequest): FakeOAuthAnswer {
    if (!this.register) return json(404, { error: "not_found" });
    let asked: Record<string, unknown>;
    try {
      asked = JSON.parse(request.body) as Record<string, unknown>;
    } catch {
      return json(400, { error: "invalid_client_metadata" });
    }
    const uris = asked.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || !uris.every((uri) => typeof uri === "string")) {
      return json(400, { error: "invalid_redirect_uri", error_description: "redirect_uris is required" });
    }
    const auth = (["none", "client_secret_basic", "client_secret_post"] as const).find((known) => known === asked.token_endpoint_auth_method) ?? "client_secret_basic";
    const clientId = `fake-client-${this.#nextClient++}`;
    const secret = auth === "none" ? undefined : token("client-secret");
    this.#clients.set(clientId, { ...(secret !== undefined && { secret }), redirectUris: uris as string[], auth });
    this.registrations.push(uris as string[]);
    return json(201, {
      client_id: clientId,
      ...(secret !== undefined && { client_secret: secret }),
      redirect_uris: uris,
      token_endpoint_auth_method: auth,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
  }

  /** Whether the authorization request is one it would show a consent page for; why not when it isn't. */
  #authorizationProblem(query: URLSearchParams): string | undefined {
    const client = this.#clients.get(query.get("client_id") ?? "");
    if (client === undefined) return "unknown client";
    if (!client.redirectUris.includes(query.get("redirect_uri") ?? "")) return "redirect_uri not registered";
    if (query.get("response_type") !== "code") return "response_type must be code";
    if (query.get("code_challenge_method") !== "S256" || !query.get("code_challenge")) return "PKCE S256 required";
    if (!query.get("resource")) return "resource required";
    if (!query.get("state")) return "state required";
    return undefined;
  }

  #consentPage(url: URL): FakeOAuthAnswer {
    const query = url.searchParams;
    const problem = this.#authorizationProblem(query);
    if (problem !== undefined) return { status: 400, headers: { "content-type": "text/plain" }, body: problem };
    this.authorizations.push({
      clientId: query.get("client_id")!,
      redirectUri: query.get("redirect_uri")!,
      ...(query.get("resource") !== null && { resource: query.get("resource")! }),
      ...(query.get("code_challenge_method") !== null && { codeChallengeMethod: query.get("code_challenge_method")! }),
      ...(query.get("scope") !== null && { scope: query.get("scope")! }),
    });
    const link = (decision: string) => {
      const next = new URLSearchParams(query);
      next.set("decision", decision);
      return `decide?${next.toString().replace(/&/g, "&amp;")}`;
    };
    const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Fake sign-in</title></head>
<body>
<main>
<h1>Let the Software Factory's Assistant use your notes?</h1>
<p><a href="${link("allow")}">Allow</a> <a href="${link("deny")}">Deny</a></p>
</main>
</body>
</html>
`;
    return { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: html };
  }

  #decide(url: URL): FakeOAuthAnswer {
    const query = url.searchParams;
    const problem = this.#authorizationProblem(query);
    if (problem !== undefined) return { status: 400, headers: { "content-type": "text/plain" }, body: problem };
    const back = new URL(query.get("redirect_uri")!);
    if (query.get("decision") === "allow") {
      const code = token("code");
      this.#codes.set(code, { clientId: query.get("client_id")!, redirectUri: query.get("redirect_uri")!, challenge: query.get("code_challenge")!, resource: query.get("resource")! });
      back.searchParams.set("code", code);
    } else {
      back.searchParams.set("error", "access_denied");
    }
    back.searchParams.set("state", query.get("state")!);
    back.searchParams.set("iss", (this.issuer ?? url.origin).replace(/\/$/, ""));
    return { status: 302, headers: { location: back.toString() }, body: "" };
  }

  #token(request: FakeOAuthRequest): FakeOAuthAnswer {
    const form = new URLSearchParams(request.body);
    const grantType = form.get("grant_type") ?? "";
    const resource = form.get("resource") ?? undefined;
    // The client: a Basic header, or its id (and secret) in the form.
    let clientId = form.get("client_id") ?? undefined;
    let secret = form.get("client_secret") ?? undefined;
    let clientAuth: FakeOAuthClientAuth = secret === undefined ? "none" : "client_secret_post";
    const basic = /^Basic (\S+)$/i.exec(request.headers.authorization ?? "");
    if (basic !== null) {
      const [id = "", key = ""] = Buffer.from(basic[1]!, "base64").toString("utf8").split(":");
      clientId = decodeURIComponent(id);
      secret = decodeURIComponent(key);
      clientAuth = "client_secret_basic";
    }
    const answer = (status: number, body: Record<string, unknown>) => {
      this.tokenRequests.push({
        grantType,
        ...(resource !== undefined && { resource }),
        ...(clientId !== undefined && { clientId }),
        clientAuth,
        codeVerifier: form.has("code_verifier"),
        status,
      });
      return json(status, body);
    };
    const client = this.#clients.get(clientId ?? "");
    if (client === undefined || client.auth !== clientAuth || client.secret !== secret) return answer(401, { error: "invalid_client" });

    if (grantType === "authorization_code") {
      const code = this.#codes.get(form.get("code") ?? "");
      this.#codes.delete(form.get("code") ?? "");
      if (code === undefined || code.clientId !== clientId || code.redirectUri !== form.get("redirect_uri")) return answer(400, { error: "invalid_grant" });
      if (challengeOf(form.get("code_verifier") ?? "") !== code.challenge) return answer(400, { error: "invalid_grant", error_description: "PKCE verification failed" });
      if (resource !== code.resource) return answer(400, { error: "invalid_target" });
      return answer(200, this.#grant(clientId!, code.resource, !this.noRefreshToken));
    }
    if (grantType === "refresh_token") {
      const refresh = form.get("refresh_token") ?? "";
      const held = this.#refreshTokens.get(refresh);
      if (held === undefined || held.clientId !== clientId) return answer(400, { error: "invalid_grant" });
      if (resource !== undefined && resource !== held.resource) return answer(400, { error: "invalid_target" });
      if (this.rotate) this.#refreshTokens.delete(refresh);
      return answer(200, this.#grant(clientId!, held.resource, this.rotate));
    }
    return answer(400, { error: "unsupported_grant_type" });
  }

  #grant(clientId: string, resource: string, withRefresh: boolean): Record<string, unknown> {
    const access = token("access");
    this.#accessTokens.set(access, { resource });
    const refresh = withRefresh ? token("refresh") : undefined;
    if (refresh !== undefined) this.#refreshTokens.set(refresh, { clientId, resource });
    return { access_token: access, token_type: "Bearer", expires_in: 3600, ...(refresh !== undefined && { refresh_token: refresh }) };
  }
}

function json(status: number, body: unknown): FakeOAuthAnswer {
  return { status, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: JSON.stringify(body) };
}

/**
 * The Foreman's OAuth HTTPS as a fake: every request goes to one fake
 * authorization server (whatever its host), and the browser goes where the
 * URL says. It keeps each request's method and URL (never a body).
 */
export class FakeOAuthHttp implements OAuthHttp {
  readonly server: FakeOAuthServer;
  /** Every request, as `METHOD url`, in order. */
  readonly seen: string[] = [];
  /** Every address a request was pinned to, in order. */
  readonly addresses: string[] = [];
  constructor(server = new FakeOAuthServer()) {
    this.server = server;
  }
  async request(request: OAuthHttpRequest): Promise<OAuthHttpResponse> {
    this.seen.push(`${request.method} ${request.url}`);
    this.addresses.push(request.address);
    const answer = this.server.handle({ method: request.method, url: request.url, headers: request.headers, body: request.body ?? "" });
    return answer ?? { status: 404, headers: { "content-type": "text/plain" }, body: "not found" };
  }
  browserUrl(url: string): string {
    return url;
  }
}
