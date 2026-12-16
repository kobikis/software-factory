import { getForeman } from "@/server/foreman";
import { noteReply } from "@/server/assistant-notes";
import { jsonBody } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** A new note from the Notes tab (ADR-0021: only the owner saves one): JSON `{title, body}` in, `{ok, note}` out; files go to its attachments route. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  if (typeof body.title !== "string" || typeof body.body !== "string") return Response.json({ ok: false, error: "Send a title and a body." }, { status: 400 });
  return noteReply(() => getForeman().assistantNotes({ type: "CreateNote", title: body.title as string, body: body.body as string }));
}
