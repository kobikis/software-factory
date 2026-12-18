import { getForeman } from "@/server/foreman";
import { noteReply } from "@/server/assistant-notes";
import { jsonBody } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** A new, empty list from the Notes tab's New list (spec #273): JSON `{title}` in, `{ok, note}` out. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  if (typeof body.title !== "string") return Response.json({ ok: false, error: "Give the list a name." }, { status: 400 });
  const title = body.title;
  return noteReply(async () => ({ note: await getForeman().assistantLists.create(title) }));
}
