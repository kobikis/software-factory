/** The request's JSON object, or the reply that refuses it. Only JSON is taken, so another site's plain form can't post here. */
export async function jsonBody(request: Request): Promise<Record<string, unknown> | Response> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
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

/** A result as the browser gets it: its words, with the status a refusal carries. */
export function reply(result: { readonly ok: boolean; readonly status?: number }): Response {
  const { status, ...rest } = result as { ok: boolean; status?: number };
  return Response.json(rest, { status: result.ok ? 200 : (status ?? 500) });
}
