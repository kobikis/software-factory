import { getForeman } from "@/server/foreman";
import { attachmentResponse, noteReply } from "@/server/assistant-notes";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ noteId: string; attachmentId: string }> };

/** The file's bytes with its MIME type, whole or the range asked for (so audio and video can seek). */
export async function GET(request: Request, { params }: Context): Promise<Response> {
  const { noteId, attachmentId } = await params;
  return attachmentResponse(request, (asked) => getForeman().assistantNotes(asked), noteId, attachmentId);
}

/** Removes the file from its note and deletes it. */
export async function DELETE(_request: Request, { params }: Context): Promise<Response> {
  const { noteId, attachmentId } = await params;
  return noteReply(() => getForeman().assistantNotes({ type: "RemoveNoteAttachment", noteId, attachmentId }));
}
