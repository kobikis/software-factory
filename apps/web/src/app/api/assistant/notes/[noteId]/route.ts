import { getForeman } from "@/server/foreman";
import { noteReply } from "@/server/assistant-notes";
import { jsonBody } from "@/server/json-request";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ noteId: string }> };

/** One note, as the zone has it now. */
export async function GET(_request: Request, { params }: Context): Promise<Response> {
  const { noteId } = await params;
  return noteReply(() => getForeman().assistantNotes({ type: "GetNote", noteId }));
}

/** Changes a note's title, body and captions (JSON `{title?, body?, captions?}`, captions by attachment id); what is left out stays. */
export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  const [{ noteId }, body] = await Promise.all([params, jsonBody(request)]);
  if (body instanceof Response) return body;
  const { title, body: text, captions } = body;
  const given = typeof captions === "object" && captions !== null && !Array.isArray(captions) ? Object.fromEntries(Object.entries(captions).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : undefined;
  return noteReply(() =>
    getForeman().assistantNotes({ type: "UpdateNote", noteId, ...(typeof title === "string" && { title }), ...(typeof text === "string" && { body: text }), ...(given && { captions: given }) }),
  );
}

/** Deletes a note and its files: the Notes tab asks the owner to confirm first. */
export async function DELETE(_request: Request, { params }: Context): Promise<Response> {
  const { noteId } = await params;
  return noteReply(() => getForeman().assistantNotes({ type: "DeleteNote", noteId }));
}
