import { NOTE_PAGE_LIMIT } from "@software-factory/assistant/protocol";
import { getForeman } from "@/server/foreman";
import { noteReply } from "@/server/assistant-notes";
import { jsonBody } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** The owner's notes (JSON `{search?, limit?}`): newest first, or best match first for a search. A POST, so search words stay out of URLs and logs. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  const limit = typeof body.limit === "number" && Number.isSafeInteger(body.limit) ? Math.min(Math.max(body.limit, 1), NOTE_PAGE_LIMIT) : NOTE_PAGE_LIMIT;
  return noteReply(() => getForeman().assistantNotes({ type: "ListNotes", limit, ...(typeof body.search === "string" && body.search.trim() !== "" && { search: body.search.trim() }) }));
}
