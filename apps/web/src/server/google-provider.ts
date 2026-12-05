import type { GoogleAssistantProvider, GoogleTokenGrant } from "./google-assistant";

/**
 * Google's endpoints for the owner's sign-in (README "Owner login"): the
 * authorization page, the token endpoint and the signing keys (JWKS). The
 * real adapter talks to Google; `FakeGoogle` (fake-google.ts) stands in for
 * it in the end-to-end tests.
 */
export interface GoogleLoginProvider {
  /** Where to send the owner's browser to sign in. `origin` is the factory's own, which only the fake needs. */
  authorizationEndpoint(origin: string): string;
  /** Trades the authorization code for an ID token, or `undefined` when Google refuses (a reused code, a wrong verifier…). */
  exchangeCode(exchange: CodeExchange): Promise<string | undefined>;
  /** Google's published signing key with this key id, if there is one. */
  signingKey(kid: string): Promise<JsonWebKey | undefined>;
}

export interface CodeExchange {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly clientSecret: string;
}

export const GOOGLE_AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URI = "https://www.googleapis.com/oauth2/v3/certs";
export const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

/** Keys are cached as long as Google's Cache-Control says, or this long without one. */
const DEFAULT_KEYS_MAX_AGE_MS = 60 * 60 * 1000;
/** An unknown key id refetches the keys (Google rotates them), but no more often than this. */
const MIN_REFETCH_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The real Google. Only the ID token is read from the token response: the access token is dropped, and no refresh token is asked for. */
export class RealGoogle implements GoogleLoginProvider {
  readonly #fetch: Fetch;
  readonly #now: () => number;
  #keys: { readonly byKid: ReadonlyMap<string, JsonWebKey>; readonly fetchedAt: number; readonly expiresAt: number } | undefined;
  #pending: Promise<void> | undefined;

  constructor(options: { fetch?: Fetch; now?: () => number } = {}) {
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#now = options.now ?? Date.now;
  }

  authorizationEndpoint(): string {
    return GOOGLE_AUTHORIZATION_ENDPOINT;
  }

  async exchangeCode(exchange: CodeExchange): Promise<string | undefined> {
    const response = await this.#fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: exchange.code,
        code_verifier: exchange.codeVerifier,
        redirect_uri: exchange.redirectUri,
        client_id: exchange.clientId,
        client_secret: exchange.clientSecret,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const body = (await response.json().catch(() => undefined)) as { id_token?: unknown } | undefined;
    return typeof body?.id_token === "string" ? body.id_token : undefined;
  }

  async signingKey(kid: string): Promise<JsonWebKey | undefined> {
    const now = this.#now();
    const keys = this.#keys;
    const stale = keys === undefined || now >= keys.expiresAt;
    const unknownButMayRefetch = keys !== undefined && !keys.byKid.has(kid) && now - keys.fetchedAt >= MIN_REFETCH_MS;
    if (stale || unknownButMayRefetch) await this.#refresh();
    return this.#keys?.byKid.get(kid);
  }

  async #refresh(): Promise<void> {
    // Concurrent sign-ins share one fetch.
    this.#pending ??= this.#load().finally(() => (this.#pending = undefined));
    await this.#pending;
  }

  async #load(): Promise<void> {
    const response = await this.#fetch(GOOGLE_JWKS_URI, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`Google's signing keys: HTTP ${response.status}`);
    const body = (await response.json()) as { keys?: unknown };
    const byKid = new Map<string, JsonWebKey>();
    for (const key of Array.isArray(body.keys) ? body.keys : []) {
      const jwk = key as JsonWebKey & { kid?: unknown };
      if (typeof jwk.kid === "string" && jwk.kty === "RSA" && (jwk.use === undefined || jwk.use === "sig")) byKid.set(jwk.kid, jwk);
    }
    const maxAge = /max-age=(\d+)/.exec(response.headers.get("cache-control") ?? "")?.[1];
    const fetchedAt = this.#now();
    this.#keys = { byKid, fetchedAt, expiresAt: fetchedAt + (maxAge === undefined ? DEFAULT_KEYS_MAX_AGE_MS : Number(maxAge) * 1000) };
  }
}

/**
 * The real Google for the Assistant's grant (README "Connections"): the same
 * consent screen, token endpoint and signing keys as the sign-in, plus the
 * revoke endpoint. Unlike the sign-in it keeps the refresh token, which the
 * caller hands only to the Assistant's process.
 */
export class RealGoogleAssistant implements GoogleAssistantProvider {
  readonly #fetch: Fetch;
  readonly #keys: RealGoogle;

  constructor(options: { fetch?: Fetch; now?: () => number } = {}) {
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#keys = new RealGoogle({ fetch: this.#fetch, ...(options.now !== undefined && { now: options.now }) });
  }

  authorizationEndpoint(): string {
    return GOOGLE_AUTHORIZATION_ENDPOINT;
  }

  async redeemCode(exchange: CodeExchange): Promise<GoogleTokenGrant | undefined> {
    const response = await this.#fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: exchange.code,
        code_verifier: exchange.codeVerifier,
        redirect_uri: exchange.redirectUri,
        client_id: exchange.clientId,
        client_secret: exchange.clientSecret,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const body = (await response.json().catch(() => undefined)) as Record<string, unknown> | undefined;
    if (body === undefined || typeof body.scope !== "string") return undefined;
    const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
    const [refreshToken, accessToken, idToken] = [text(body.refresh_token), text(body.access_token), text(body.id_token)];
    return {
      ...(refreshToken !== undefined && { refreshToken }),
      ...(accessToken !== undefined && { accessToken }),
      scope: body.scope,
      ...(idToken !== undefined && { idToken }),
    };
  }

  signingKey(kid: string): Promise<JsonWebKey | undefined> {
    return this.#keys.signingKey(kid);
  }

  async revoke(token: string): Promise<"revoked" | "unknown-token" | "failed"> {
    try {
      // The token goes in the body: a URL ends up in logs.
      const response = await this.#fetch(GOOGLE_REVOKE_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.ok) return "revoked";
      // Google answers 400 invalid_token for a token it no longer knows: revoked or expired already.
      return response.status === 400 ? "unknown-token" : "failed";
    } catch {
      return "failed";
    }
  }
}
