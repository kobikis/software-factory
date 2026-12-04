import { NextResponse } from "next/server";
import { onRequestedHost, OWNER_SESSION_COOKIE, ownerAuthPolicy, ownerSessionValue, sameSecret } from "@/server/owner-auth";

export const dynamic = "force-dynamic";

/** Only a path on this server, so the login can't send the owner elsewhere. */
function localPath(next: FormDataEntryValue | null): string {
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

/** Checks the owner token from the login form and, if it matches, sets the session cookie. */
export async function POST(request: Request): Promise<Response> {
  // The cookie must land on the host the browser asked for.
  const seeOther = (path: string) => NextResponse.redirect(onRequestedHost(path, request), 303);
  const form = await request.formData().catch(() => new FormData());
  const next = localPath(form.get("next"));
  const policy = ownerAuthPolicy(process.env);
  if (policy.mode === "open") return seeOther(next);
  const token = form.get("token");
  if (policy.mode === "refuse" || typeof token !== "string" || !sameSecret(token.trim(), policy.token)) {
    return seeOther(`/login?${new URLSearchParams({ error: "1", next })}`);
  }
  const response = seeOther(next);
  const https = new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
  response.cookies.set(OWNER_SESSION_COOKIE, ownerSessionValue(policy.token), {
    httpOnly: true,
    sameSite: "strict",
    secure: https,
    path: "/",
    maxAge: 60 * 60 * 24 * 90,
  });
  return response;
}
