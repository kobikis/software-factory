import { getForeman } from "@/server/foreman";
import { noteReply } from "@/server/assistant-notes";
import { jsonBody } from "@/server/json-request";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ factId: string }> };

/** Changes a fact's words (JSON `{text}`) or moves it to a place in the list (`{to}`, 0 the first): `{ok, facts, factId}` out. */
export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  const [{ factId }, body] = await Promise.all([params, jsonBody(request)]);
  if (body instanceof Response) return body;
  const { text, to } = body;
  if (typeof text === "string") return noteReply(() => getForeman().assistantFacts({ type: "UpdateFact", factId, text }));
  if (typeof to === "number" && Number.isSafeInteger(to) && to >= 0) return noteReply(() => getForeman().assistantFacts({ type: "MoveFact", factId, to }));
  return Response.json({ ok: false, error: "Send the fact's new text, or the place to move it to." }, { status: 400 });
}

/** Deletes a fact. */
export async function DELETE(_request: Request, { params }: Context): Promise<Response> {
  const { factId } = await params;
  return noteReply(() => getForeman().assistantFacts({ type: "DeleteFact", factId }));
}
