import { listCommandReply, parseListCommand } from "@software-factory/foreman";
import { getForeman } from "@/server/foreman";
import { jsonBody } from "@/server/json-request";

export const dynamic = "force-dynamic";

/**
 * A list command typed in the Assistant chat (`list groceries: milk, eggs`,
 * `list phones bub`, `lists`, spec #273), done as Slack and Telegram do it,
 * with no Task: JSON `{text}` in, `{ok, reply, confirmDelete?}` out
 * (`list delete …` deletes nothing until the owner confirms). Anything else
 * is refused (400): the chat sends it as a Task.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  const command = typeof body.text === "string" ? parseListCommand(body.text) : undefined;
  if (command === undefined) return Response.json({ ok: false, error: "That isn't a list command." }, { status: 400 });
  const { text, confirmDelete } = await listCommandReply(getForeman().assistantLists, command);
  return Response.json({ ok: true, reply: text, ...(confirmDelete && { confirmDelete }) }, { headers: { "Cache-Control": "no-store" } });
}
