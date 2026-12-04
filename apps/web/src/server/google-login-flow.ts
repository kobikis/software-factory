import { NextResponse } from "next/server";
import {
  codeChallenge,
  googleLoginConfig,
  isAllowedEmail,
  LOGIN_ATTEMPT_MS,
  newLoginAttempt,
  openAttempt,
  sealAttempt,
  verifyIdToken,
  type GoogleLoginConfig,
} from "./google-login";
import type { GoogleLoginProvider } from "./google-provider";
import { isHttps, onRequestedHost, ownerAuthPolicy, returnPath, sameSecret, setOwnerSession } from "./owner-auth";

/**
 * The owner's Google sign-in, start and callback (README "Owner login"),
 * behind `/api/auth/google/start` and `/api/auth/google/callback`. Every
 * failure returns to `/login` with a neutral error and is logged by reason
 * only, never with the address, the code or a token.
 */

/** The sign-in attempt's cookie: state, PKCE verifier, nonce and return path, sealed. */
export const GOOGLE_LOGIN_COOKIE = "sf_google_login";
const ATTEMPT_COOKIE_PATH = "/api/auth/google";
const CALLBACK_PATH = "/api/auth/google/callback";

export interface GoogleLoginContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly provider: GoogleLoginProvider;
  /** Milliseconds since the epoch. */
  readonly now: () => number;
  /** One line per refused sign-in. */
  readonly log: (line: string) => void;
}

/** The `error` on `/login` after a refusal: the account itself (not allowed, or unverified), or anything else. */
export type GoogleLoginError = "google-account" | "google";

/** The origin the browser used, as it asked for it (Host header, and https behind `tailscale serve`). */
function requestOrigin(request: Request): string {
  const url = new URL(request.url);
  return `${isHttps(request) ? "https:" : url.protocol}//${request.headers.get("host") ?? url.host}`;
}

/** FACTORY_UI_URL's origin, when it is set and valid. */
function uiOrigin(env: GoogleLoginContext["env"]): string | undefined {
  const value = env.FACTORY_UI_URL?.trim();
  if (!value) return undefined;
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

function redirectUri(origin: string): string {
  return `${origin}${CALLBACK_PATH}`;
}

function seeOther(path: string, request: Request): NextResponse {
  return NextResponse.redirect(onRequestedHost(path, request), 303);
}

function backToLogin(request: Request, error: GoogleLoginError, next = "/"): NextResponse {
  return seeOther(`/login?${new URLSearchParams({ error, next })}`, request);
}

/** `GET /api/auth/google/start?next=…`: a fresh attempt, then off to Google's consent screen. */
export function startGoogleLogin(request: Request, context: GoogleLoginContext): NextResponse {
  const url = new URL(request.url);
  const next = returnPath(url.searchParams.get("next"));
  const config = googleLoginConfig(context.env);
  if (config === undefined) return seeOther(`/login?${new URLSearchParams({ next })}`, request);
  const policy = ownerAuthPolicy(context.env);
  if (policy.mode === "open") return seeOther(next, request);
  if (policy.mode === "refuse") return backToLogin(request, "google", next);

  // The callback comes back to FACTORY_UI_URL, so the attempt cookie must be set there.
  const origin = requestOrigin(request);
  const ui = uiOrigin(context.env);
  if (ui !== undefined && ui !== origin) {
    return NextResponse.redirect(`${ui}/api/auth/google/start?${new URLSearchParams({ next })}`, 303);
  }

  const attempt = newLoginAttempt(next, context.now());
  const google = new URL(context.provider.authorizationEndpoint(origin));
  google.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri(origin),
    response_type: "code",
    // Only who the owner is: no Google API access, so no access or refresh token worth keeping.
    scope: "openid email",
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge: codeChallenge(attempt.codeVerifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  const response = NextResponse.redirect(google, 303);
  // Lax, not Strict: Google's redirect back is a top-level cross-site navigation.
  response.cookies.set(GOOGLE_LOGIN_COOKIE, sealAttempt(attempt, policy.token), {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps(request),
    path: ATTEMPT_COOKIE_PATH,
    maxAge: LOGIN_ATTEMPT_MS / 1000,
  });
  return response;
}

/** `GET /api/auth/google/callback?code=…&state=…`: checks everything, then sets the owner's session. */
export async function finishGoogleLogin(request: Request, context: GoogleLoginContext): Promise<NextResponse> {
  const outcome = await checkCallback(request, context);
  let response: NextResponse;
  if (outcome.ok) {
    response = continueTo(outcome.next);
    setOwnerSession(response, request, outcome.ownerToken);
  } else {
    context.log(`Google sign-in refused: ${outcome.reason}`);
    response = backToLogin(request, outcome.error, outcome.next);
  }
  // The attempt is spent, whatever happened.
  response.cookies.set(GOOGLE_LOGIN_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: isHttps(request), path: ATTEMPT_COOKIE_PATH, maxAge: 0 });
  response.headers.set("cache-control", "no-store");
  // The callback's URL holds the code.
  response.headers.set("referrer-policy", "no-referrer");
  return response;
}

type CallbackOutcome =
  | { readonly ok: true; readonly next: string; readonly ownerToken: string }
  | { readonly ok: false; readonly reason: string; readonly error: GoogleLoginError; readonly next?: string };

async function checkCallback(request: Request, context: GoogleLoginContext): Promise<CallbackOutcome> {
  const refused = (reason: string, next?: string, error: GoogleLoginError = "google"): CallbackOutcome => ({
    ok: false,
    reason,
    error,
    ...(next !== undefined && { next }),
  });
  const config: GoogleLoginConfig | undefined = googleLoginConfig(context.env);
  if (config === undefined) return refused("not-configured");
  const policy = ownerAuthPolicy(context.env);
  if (policy.mode !== "token") return refused("no-owner-token");

  const params = new URL(request.url).searchParams;
  const opened = openAttempt(cookie(request, GOOGLE_LOGIN_COOKIE), policy.token, context.now());
  if (!opened.ok) return refused(opened.reason);
  const { attempt } = opened;
  const next = returnPath(attempt.next);
  const state = params.get("state");
  if (state === null || !sameSecret(state, attempt.state)) return refused("state-mismatch", next);
  if (params.has("error")) return refused("google-error", next);
  const code = params.get("code");
  if (!code) return refused("no-code", next);

  let idToken: string | undefined;
  try {
    idToken = await context.provider.exchangeCode({
      code,
      codeVerifier: attempt.codeVerifier,
      redirectUri: redirectUri(uiOrigin(context.env) ?? requestOrigin(request)),
      clientId: config.clientId,
      clientSecret: config.clientSecret,
    });
  } catch {
    idToken = undefined;
  }
  if (idToken === undefined) return refused("code-exchange-failed", next);

  let identity: Awaited<ReturnType<typeof verifyIdToken>>;
  try {
    identity = await verifyIdToken(idToken, {
      clientId: config.clientId,
      nonce: attempt.nonce,
      now: context.now(),
      key: (kid) => context.provider.signingKey(kid),
    });
  } catch {
    return refused("signing-keys-unavailable", next);
  }
  if (!identity.ok) return refused(`token-invalid (${identity.reason})`, next);
  // The same message for both, which never says who may sign in.
  if (!identity.emailVerified) return refused("unverified-email", next, "google-account");
  if (!isAllowedEmail(identity.email, config)) return refused("not-allowed", next, "google-account");
  return { ok: true, next, ownerToken: policy.token };
}

function cookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

/**
 * A page that moves on to `next` by itself. Not a redirect: that would carry
 * on Google's cross-site navigation, and the browser would hold back the
 * SameSite=Strict session cookie just set.
 */
function continueTo(next: string): NextResponse {
  const href = escapeHtml(next);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="0;url=${href}">
<title>Signed in · Software Factory</title>
</head>
<body>
<main><p>Signed in. <a href="${href}">Continue</a></p></main>
</body>
</html>
`;
  return new NextResponse(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
