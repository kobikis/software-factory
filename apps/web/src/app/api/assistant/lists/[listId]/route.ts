import { getForeman } from "@/server/foreman";
import { listChangeOf } from "@/server/assistant-lists";
import { noteReply } from "@/server/assistant-notes";
import { jsonBody } from "@/server/json-request";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ listId: string }> };

/** One change to a list from the Notes tab (JSON `{change}`: tick, add, edit, move, remove or clear); `{ok, note}` with the list as saved. */
export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  const [{ listId }, body] = await Promise.all([params, jsonBody(request)]);
  if (body instanceof Response) return body;
  const change = listChangeOf(body.change);
  if (change === undefined) return Response.json({ ok: false, error: "That isn't a change to a list." }, { status: 400 });
  return noteReply(async () => ({ note: await getForeman().assistantLists.change(listId, change) }));
}

/** Deletes a list: every Surface asks the owner to confirm first. */
export async function DELETE(_request: Request, { params }: Context): Promise<Response> {
  const { listId } = await params;
  return noteReply(async () => ({ deleted: await getForeman().assistantLists.delete(listId) }));
}
