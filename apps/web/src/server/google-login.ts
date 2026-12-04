import { createHash, createHmac, createPublicKey, randomBytes, verify } from "node:crypto";
import { sameSecret } from "./owner-auth";

/**
 * Signing the owner in with Google (README "Owner login"): the pure checks.
 * Which accounts may sign in, the one-time state, PKCE verifier and nonce of
 * a sign-in attempt, and the ID token's signature and claims. Google's own
 * endpoints sit behind the `GoogleLoginProvider` port in google-provider.ts.
 *
 * Separate from the Assistant's Google connection (ADR-0004): its own client,
 * only `openid email`, and no Google token is kept after sign-in.
 */

export interface GoogleLoginConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  /** Lower-cased, trimmed addresses from FACTORY_ALLOWED_EMAILS. */
  readonly allowedEmails: ReadonlySet<string>;
  /** FACTORY_FAKE_GOOGLE_LOGIN=1: the test-only fake Google (end-to-end tests). */
  readonly fake: boolean;
}

/** Google sign-in's settings, or `undefined` when it is off: it needs the client's id and secret and a non-empty allow-list. */
export function googleLoginConfig(env: Readonly<Record<string, string | undefined>>): GoogleLoginConfig | undefined {
  const clientId = env.GOOGLE_LOGIN_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.GOOGLE_LOGIN_CLIENT_SECRET?.trim() ?? "";
  const allowedEmails = new Set(
    (env.FACTORY_ALLOWED_EMAILS ?? "")
      .split(",")
      .map(normalizeEmail)
      .filter((email) => email !== ""),
  );
  if (clientId === "" || clientSecret === "" || allowedEmails.size === 0) return undefined;
  return { clientId, clientSecret, allowedEmails, fake: env.FACTORY_FAKE_GOOGLE_LOGIN === "1" };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Whether this address is on the allow-list. */
export function isAllowedEmail(email: string, config: GoogleLoginConfig): boolean {
  const normalized = normalizeEmail(email);
  return normalized !== "" && config.allowedEmails.has(normalized);
}

/** The issuers Google signs ID tokens as. */
export const GOOGLE_ISSUERS: readonly string[] = ["https://accounts.google.com", "accounts.google.com"];

/** Why an ID token was refused, as logged (never the token itself). */
export type IdTokenRefusal =
  | "malformed"
  | "unsupported-algorithm"
  | "unknown-key"
  | "bad-signature"
  | "wrong-issuer"
  | "wrong-audience"
  | "expired"
  | "issued-in-future"
  | "wrong-nonce"
  | "no-email";

export type IdTokenResult =
  | { readonly ok: true; readonly email: string; readonly emailVerified: boolean }
  | { readonly ok: false; readonly reason: IdTokenRefusal };

export interface IdTokenExpectations {
  readonly clientId: string;
  /** The nonce this sign-in attempt sent to Google. */
  readonly nonce: string;
  /** Milliseconds since the epoch. */
  readonly now: number;
  /** Google's published signing key with this key id (its JWKS), if any. */
  readonly key: (kid: string) => Promise<JsonWebKey | undefined>;
}

/** Google's clock and ours may differ a little: how far in the future `iat` may be. */
const CLOCK_SKEW_SECONDS = 300;

/**
 * Verifies an ID token from Google's token endpoint: an RS256 signature by
 * one of Google's published keys, then `iss`, `aud` (and `azp` when there
 * are several audiences), `exp`, `iat` and `nonce`. Returns the address and
 * whether Google verified it; the allow-list is a separate step.
 */
export async function verifyIdToken(idToken: string, expected: IdTokenExpectations): Promise<IdTokenResult> {
  const parts = idToken.split(".");
  if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]*$/.test(part))) return refuse("malformed");
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  const header = decodeJson(encodedHeader);
  const payload = decodeJson(encodedPayload);
  if (header === undefined || payload === undefined) return refuse("malformed");

  if (header.alg !== "RS256") return refuse("unsupported-algorithm");
  const jwk = typeof header.kid === "string" ? await expected.key(header.kid) : undefined;
  if (jwk === undefined || (jwk.kty !== undefined && jwk.kty !== "RSA")) return refuse("unknown-key");
  let signed: boolean;
  try {
    signed = verify(
      "RSA-SHA256",
      Buffer.from(`${encodedHeader}.${encodedPayload}`),
      createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(encodedSignature, "base64url"),
    );
  } catch {
    signed = false;
  }
  if (!signed) return refuse("bad-signature");

  if (typeof payload.iss !== "string" || !GOOGLE_ISSUERS.includes(payload.iss)) return refuse("wrong-issuer");
  if (!isForClient(payload, expected.clientId)) return refuse("wrong-audience");
  const nowSeconds = expected.now / 1000;
  if (typeof payload.exp !== "number" || payload.exp <= nowSeconds) return refuse("expired");
  if (typeof payload.iat === "number" && payload.iat > nowSeconds + CLOCK_SKEW_SECONDS) return refuse("issued-in-future");
  if (typeof payload.nonce !== "string" || !sameSecret(payload.nonce, expected.nonce)) return refuse("wrong-nonce");
  if (typeof payload.email !== "string" || payload.email.trim() === "") return refuse("no-email");
  return { ok: true, email: payload.email, emailVerified: payload.email_verified === true || payload.email_verified === "true" };
}

function refuse(reason: IdTokenRefusal): IdTokenResult {
  return { ok: false, reason };
}

function decodeJson(part: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** `aud` is this client; with several audiences, this client must also be the authorized party (`azp`). */
function isForClient(payload: Record<string, unknown>, clientId: string): boolean {
  if (typeof payload.aud === "string") return payload.aud === clientId && (payload.azp === undefined || payload.azp === clientId);
  if (Array.isArray(payload.aud)) return payload.aud.includes(clientId) && payload.azp === clientId;
  return false;
}

/** How long a sign-in attempt (Google's consent screen and back) may take. */
export const LOGIN_ATTEMPT_MS = 10 * 60 * 1000;

/** One sign-in attempt: kept in the browser's attempt cookie between the start and Google's callback. */
export interface LoginAttempt {
  readonly state: string;
  readonly codeVerifier: string;
  readonly nonce: string;
  /** The page the owner was going to (already checked by `returnPath`). */
  readonly next: string;
  /** Milliseconds since the epoch. */
  readonly expiresAt: number;
}

/** A fresh attempt: 256 random bits each for the state, the PKCE verifier and the nonce. */
export function newLoginAttempt(next: string, now: number): LoginAttempt {
  const random = () => randomBytes(32).toString("base64url");
  return { state: random(), codeVerifier: random(), nonce: random(), next, expiresAt: now + LOGIN_ATTEMPT_MS };
}

/** PKCE's S256 code challenge for a verifier. */
export function codeChallenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier).digest("base64url");
}

/** The attempt cookie's key, derived from the owner token like the session cookie. */
function attemptKey(ownerToken: string): Buffer {
  return createHmac("sha256", ownerToken).update("software-factory google login attempt v1").digest();
}

function attemptMac(payload: string, ownerToken: string): string {
  return createHmac("sha256", attemptKey(ownerToken)).update(payload).digest("base64url");
}

/**
 * The attempt as a cookie value, signed so it can't be changed or made up.
 * Only the browser that holds it sees it, and it is spent at the callback.
 */
export function sealAttempt(attempt: LoginAttempt, ownerToken: string): string {
  const payload = Buffer.from(JSON.stringify(attempt)).toString("base64url");
  return `${payload}.${attemptMac(payload, ownerToken)}`;
}

export type OpenedAttempt =
  | { readonly ok: true; readonly attempt: LoginAttempt }
  | { readonly ok: false; readonly reason: "no-attempt" | "attempt-expired" };

/** The attempt from its cookie, if this server sealed it, it is intact and it hasn't expired. */
export function openAttempt(sealed: string | undefined, ownerToken: string, now: number): OpenedAttempt {
  const [payload, mac, ...rest] = (sealed ?? "").split(".");
  if (payload === undefined || payload === "" || mac === undefined || rest.length > 0) return { ok: false, reason: "no-attempt" };
  if (!sameSecret(mac, attemptMac(payload, ownerToken))) return { ok: false, reason: "no-attempt" };
  const attempt = decodeJson(payload);
  if (
    attempt === undefined ||
    typeof attempt.state !== "string" ||
    typeof attempt.codeVerifier !== "string" ||
    typeof attempt.nonce !== "string" ||
    typeof attempt.next !== "string" ||
    typeof attempt.expiresAt !== "number"
  ) {
    return { ok: false, reason: "no-attempt" };
  }
  if (attempt.expiresAt < now) return { ok: false, reason: "attempt-expired" };
  return { ok: true, attempt: attempt as unknown as LoginAttempt };
}
