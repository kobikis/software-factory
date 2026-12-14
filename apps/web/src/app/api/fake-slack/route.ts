import { getFakeSlack } from "@/server/slack";

export const dynamic = "force-dynamic";

// Test-only: exists when the server runs with FACTORY_FAKE_SLACK=1, so
// end-to-end tests can act and look on the Slack side as Slack would.

/**
 * What the Slack Surface has posted and the modals it opened, and the fake
 * bot's user id. A message posted to a user id shows in their DM channel, as
 * in Slack (UOWNER's is DOWNER).
 */
export function GET(): Response {
  const slack = getFakeSlack();
  if (!slack) return new Response(null, { status: 404 });
  return Response.json({ botUserId: slack.botUserId, messages: slack.messages(), modals: slack.modals() });
}

/** Delivers one Slack payload (an event envelope, a button click or a modal submission) to the Slack Surface. */
export async function POST(request: Request): Promise<Response> {
  const slack = getFakeSlack();
  if (!slack) return new Response(null, { status: 404 });
  await slack.receive((await request.json()) as Record<string, unknown>);
  return Response.json({ ok: true });
}
