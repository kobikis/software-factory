import { factCommandReply, parseFactCommand } from "@software-factory/foreman";
import { getForeman } from "@/server/foreman";
import { jsonBody } from "@/server/json-request";

export const dynamic = "force-dynamic";

/**
 * A fact command typed in the Assistant chat (`remember <fact>`, `facts`,
 * `forget fact <n>`), done as Slack and Telegram do it, with no Task: JSON
 * `{text}` in, `{ok, reply}` out. Anything else is refused (400): the chat
 * sends it as a Task.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  const command = typeof body.text === "string" ? parseFactCommand(body.text) : undefined;
  if (command === undefined) return Response.json({ ok: false, error: "That isn't a fact command." }, { status: 400 });
  const foreman = getForeman();
  const reply = await factCommandReply((asked) => foreman.assistantFacts(asked), command);
  return Response.json({ ok: true, reply }, { headers: { "Cache-Control": "no-store" } });
}
