import { NextResponse } from "next/server";
import { onRequestedHost, ownerAuthPolicy, returnPath, sameSecret, setOwnerSession } from "@/server/owner-auth";

export const dynamic = "force-dynamic";

/** Checks the owner token from the login form and, if it matches, sets the session cookie. */
export async function POST(request: Request): Promise<Response> {
  // The cookie must land on the host the browser asked for.
  const seeOther = (path: string) => NextResponse.redirect(onRequestedHost(path, request), 303);
  const form = await request.formData().catch(() => new FormData());
  const next = returnPath(form.get("next"));
  const policy = ownerAuthPolicy(process.env);
  if (policy.mode === "open") return seeOther(next);
  const token = form.get("token");
  if (policy.mode === "refuse" || typeof token !== "string" || !sameSecret(token.trim(), policy.token)) {
    return seeOther(`/login?${new URLSearchParams({ error: "token", next })}`);
  }
  const response = seeOther(next);
  setOwnerSession(response, request, policy.token);
  return response;
}
