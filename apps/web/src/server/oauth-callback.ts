import { NextResponse } from "next/server";
import { isHttps } from "./owner-auth";

/**
 * What an OAuth sign-in's start and callback routes share (an MCP
 * connection's Connect, ADR-0017): the origin the browser used, its cookies,
 * and a page that moves on by itself after the authorization server's
 * cross-site redirect back.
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

/**
 * A page that moves on to Assistant settings by itself. Not a redirect:
 * that would carry on the authorization server's cross-site navigation, and
 * the browser would hold back the owner's SameSite=Strict session cookie.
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
