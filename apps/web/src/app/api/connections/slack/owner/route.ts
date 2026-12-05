import { jsonBody, reply } from "@/server/json-request";
import { getSlackOwner } from "@/server/slack";

export const dynamic = "force-dynamic";

// The Slack card's owner (README "Slack"): the one Slack user the factory
// takes Assistant requests and changes from.

const starting = () => Response.json({ ok: false, error: "The factory is still starting. Try again in a moment." }, { status: 503 });

/** Sets the owner from `{owner}`, a Slack member id. Refused while the env file sets SLACK_OWNER_USER_ID (409). */
export async function PUT(request: Request): Promise<Response> {
  const owner = getSlackOwner();
  if (owner === undefined) return starting();
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  if (typeof body.owner !== "string" || body.owner.length > 64) return Response.json({ ok: false, error: "owner must be a Slack member ID." }, { status: 400 });
  return reply(await owner.set(body.owner));
}

/** Clears the owner: Slack then takes Assistant requests and changes from no one. */
export async function DELETE(): Promise<Response> {
  const owner = getSlackOwner();
  if (owner === undefined) return starting();
  return reply(await owner.clear());
}
