import { getForeman } from "@/server/foreman";
import { addAttachment } from "@/server/assistant-notes";

export const dynamic = "force-dynamic";

/** Adds a multipart `file` (and its `caption`) to a note, checked here first: at most 25 MB, of an accepted type its contents match. */
export async function POST(request: Request, { params }: { params: Promise<{ noteId: string }> }): Promise<Response> {
  const { noteId } = await params;
  return addAttachment(request, (asked) => getForeman().assistantNotes(asked), noteId);
}
