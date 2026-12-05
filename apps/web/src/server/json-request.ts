/**
 * Request bodies and replies of the routes that take values from the owner's
 * browser (the Connections page's): JSON only, so another site's plain form
 * can't post to them, and replies in words, never repeating a value.
 */

/** The request's JSON object, or the reply that refuses it. Any other content type is refused (415). */
export async function jsonBody(request: Request): Promise<Record<string, unknown> | Response> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return Response.json({ ok: false, error: "Send JSON." }, { status: 415 });
  }
  try {
    const body: unknown = await request.json();
    if (typeof body === "object" && body !== null && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // Falls through to the refusal.
  }
  return Response.json({ ok: false, error: "Send a JSON object." }, { status: 400 });
}

/** What a Connections route answers before the server has made what it changes: 503, in words. */
export function stillStarting(): Response {
  return Response.json({ ok: false, error: "The factory is still starting. Try again in a moment." }, { status: 503 });
}

/** A result as the browser gets it: its words, with the status a refusal carries. */
export function reply(result: { readonly ok: boolean; readonly status?: number }, refusedStatus = 500): Response {
  const { status, ...rest } = result as { ok: boolean; status?: number };
  return Response.json(rest, { status: result.ok ? 200 : (status ?? refusedStatus) });
}
