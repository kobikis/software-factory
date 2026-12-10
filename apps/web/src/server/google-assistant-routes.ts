import { SETTINGS_PAGES } from "@software-factory/foreman/client";
import { NextResponse } from "next/server";
import { GOOGLE_ASSISTANT_ATTEMPT_COOKIE, GOOGLE_ASSISTANT_ATTEMPT_COOKIE_PATH, GOOGLE_ASSISTANT_ATTEMPT_MS } from "./google-assistant";
import { getGoogleAssistantConnection } from "./google-assistant-connection";
import { isHttps } from "./owner-auth";

/**
 * The Google card's routes (README "Connections"): start and callback of
 * Connect Google. The attempt's state, PKCE verifier and nonce stay in the
 * server's memory; the browser holds only the attempt's id, in a cookie
 * scoped to these routes, which the callback spends.
 */

/** The origin the browser used, as it asked for it (its Host header; https behind `tailscale serve`). */
export function requestOrigin(request: Request): string {
  const url = new URL(request.url);
  return `${isHttps(request) ? "https:" : url.protocol}//${request.headers.get("host") ?? url.host}`;
}

/** A cookie's value as the browser sent it. */
export function cookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

/** `POST /api/connections/google/start`: a fresh attempt, and Google's consent screen for the browser to go to. */
export async function startGoogleAssistant(request: Request): Promise<Response> {
  const started = await getGoogleAssistantConnection().start(requestOrigin(request));
  if (!started.ok) return NextResponse.json({ ok: false, error: started.error }, { status: started.status });
  const response = NextResponse.json({ ok: true, url: started.url });
  // Lax, not Strict: Google's redirect back is a top-level cross-site navigation.
  response.cookies.set(GOOGLE_ASSISTANT_ATTEMPT_COOKIE, started.attemptId, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps(request),
    path: GOOGLE_ASSISTANT_ATTEMPT_COOKIE_PATH,
    maxAge: GOOGLE_ASSISTANT_ATTEMPT_MS / 1000,
  });
  response.headers.set("cache-control", "no-store");
  return response;
}

/**
 * `GET /api/connections/google/callback?code=…&state=…`: open without the
 * owner's session, which a cross-site redirect doesn't carry. Only the
 * browser that started the attempt holds its id, and only its state and its
 * PKCE verifier redeem the code.
 */
export async function finishGoogleAssistant(request: Request): Promise<Response> {
  const result = await getGoogleAssistantConnection().finish({
    query: new URL(request.url).searchParams,
    attemptId: cookie(request, GOOGLE_ASSISTANT_ATTEMPT_COOKIE),
  });
  const back = new URLSearchParams({ google: result.outcome });
  if (result.extra !== undefined && result.extra.length > 0) back.set("extra", result.extra.join(" "));
  const response = continueTo(`${SETTINGS_PAGES.assistant.path}?${back}`);
  response.cookies.set(GOOGLE_ASSISTANT_ATTEMPT_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps(request),
    path: GOOGLE_ASSISTANT_ATTEMPT_COOKIE_PATH,
    maxAge: 0,
  });
  response.headers.set("cache-control", "no-store");
  // The callback's URL holds the code.
  response.headers.set("referrer-policy", "no-referrer");
  return response;
}

/**
 * A page that moves on to Assistant settings (the Google card) by itself. Not a redirect:
 * that would carry on Google's cross-site navigation, and the browser would
 * hold back the owner's SameSite=Strict session cookie.
 */
export function continueTo(path: string): NextResponse {
  const href = path.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="0;url=${href}">
<title>Back to Assistant settings · Software Factory</title>
</head>
<body>
<main><p><a href="${href}">Back to Assistant settings</a></p></main>
</body>
</html>
`;
  return new NextResponse(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
}
