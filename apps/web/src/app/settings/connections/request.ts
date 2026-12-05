/** What the factory's connection routes answer: `{ok, …}`, or `{ok: false, error}` (apps/web/src/server/json-request.ts). */
export type ConnectionReply<T extends object = Record<string, never>> =
  ({ readonly ok: true; readonly message?: string } & Partial<T>) | ({ readonly ok: false; readonly error: string } & Partial<T>);

/**
 * Sends a card's request to its connection route, as JSON when it has a
 * body, and gives back the factory's answer, or an answer saying it didn't
 * answer. The cards' one way to the server.
 */
export async function connectionRequest<T extends object = Record<string, never>>(
  method: "PUT" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<ConnectionReply<T>> {
  try {
    const response = await fetch(path, {
      method,
      ...(body !== undefined && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    return (await response.json()) as ConnectionReply<T>;
  } catch {
    return {
      ok: false,
      error: "The factory didn't answer. Is it still running?",
    } as ConnectionReply<T>;
  }
}
