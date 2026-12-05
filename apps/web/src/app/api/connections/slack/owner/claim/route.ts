import { jsonBody, reply } from "@/server/json-request";
import { getSlackOwner } from "@/server/slack";

export const dynamic = "force-dynamic";

// Claiming Slack's owner from Slack (README "Slack"): the Slack card starts a
// claim and shows its one-time code, and whoever DMs the bot `claim <code>`
// becomes the owner. This answer is the only place the code ever appears.

const starting = () => Response.json({ ok: false, error: "The factory is still starting. Try again in a moment." }, { status: 503 });

/**
 * Starts a claim, cancelling any earlier one, and answers its code and when
 * it expires. With an owner set, only with `{replace: true}` (409 with
 * `confirm` otherwise); refused while the env file sets SLACK_OWNER_USER_ID (409).
 */
export async function POST(request: Request): Promise<Response> {
  const owner = getSlackOwner();
  if (owner === undefined) return starting();
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  if (body.replace !== undefined && typeof body.replace !== "boolean") return Response.json({ ok: false, error: "replace is true or false." }, { status: 400 });
  const start = await owner.startClaim({ replace: body.replace === true });
  // Never cached anywhere on the way: it carries the code.
  const response = reply(start);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/** Cancels the claim in progress, if any: its code stops working. */
export async function DELETE(): Promise<Response> {
  const owner = getSlackOwner();
  if (owner === undefined) return starting();
  return reply(await owner.cancelClaim());
}
