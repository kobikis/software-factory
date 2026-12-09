/**
 * Request bodies and replies of the routes that take values from the owner's
 * browser (the Connections page's): JSON only, so another site's plain form
 * can't post to them, and replies in words, never repeating a value.
 */

/**
 * The request's JSON object, or the reply that refuses it. Any other content
 * type is refused (415). With `maxBytes`, a body bigger than that is refused
 * (413, saying `tooBig`) before it is all read, whatever size it says it is.
 */
export async function jsonBody(request: Request, limit?: { readonly maxBytes: number; readonly tooBig: string }): Promise<Record<string, unknown> | Response> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return Response.json({ ok: false, error: "Send JSON." }, { status: 415 });
  }
  try {
    const text = limit === undefined ? await request.text() : await cappedText(request, limit.maxBytes);
    if (text === undefined) return Response.json({ ok: false, error: limit!.tooBig }, { status: 413 });
    const body: unknown = JSON.parse(text);
    if (typeof body === "object" && body !== null && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // Falls through to the refusal.
  }
  return Response.json({ ok: false, error: "Send a JSON object." }, { status: 400 });
}

/** The body as text, or undefined once it is past `maxBytes`, reading no further. */
async function cappedText(request: Request, maxBytes: number): Promise<string | undefined> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return undefined;
  if (request.body === null) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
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
