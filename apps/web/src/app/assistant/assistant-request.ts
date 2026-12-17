/** What the Assistant page's routes answer: `{ok: true, …}`, or `{ok: false, error}` in words. */
export type AssistantReply<T extends object> = ({ readonly ok: true } & T) | { readonly ok: false; readonly error: string };

/**
 * Asks one of the Assistant page's routes (`/api/assistant/*`) for what the
 * Assistant keeps, never cached: a GET, or a JSON POST when there is a body
 * (a multipart one for FormData; a note's change says PATCH or DELETE),
 * so search words stay out of URLs and logs. The Memory, Activity and Notes
 * tabs' one way to the server.
 */
export async function askAssistant<T extends object>(path: string, body?: unknown, method?: "PATCH" | "DELETE"): Promise<AssistantReply<T>> {
  try {
    const form = body instanceof FormData;
    const response = await fetch(path, {
      cache: "no-store",
      ...(method !== undefined && { method }),
      ...(body !== undefined && { method: method ?? "POST", ...(!form && { headers: { "content-type": "application/json" } }), body: form ? body : JSON.stringify(body) }),
    });
    const reply = (await response.json()) as { ok?: unknown; error?: unknown };
    if (reply.ok === true) return reply as AssistantReply<T>;
    return { ok: false, error: typeof reply.error === "string" ? reply.error : "The factory couldn't ask the Assistant." };
  } catch {
    return { ok: false, error: "Couldn't reach the factory." };
  }
}
