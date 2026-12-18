import { getForeman } from "@/server/foreman";
import { noteReply } from "@/server/assistant-notes";
import { jsonBody } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** The owner's facts (spec #266, #260), in order, read from the Assistant's zone: `{ok, facts}`. */
export async function GET(): Promise<Response> {
  return noteReply(() => getForeman().assistantFacts({ type: "ListFacts" }));
}

/** A new fact from the Memory section: JSON `{text}` in, `{ok, facts, factId}` out, or the zone's reason why not. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  if (typeof body.text !== "string") return Response.json({ ok: false, error: "Send the fact's text." }, { status: 400 });
  const text = body.text;
  return noteReply(() => getForeman().assistantFacts({ type: "AddFact", text }));
}
