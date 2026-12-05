import { slackAnswer, slackConnectorOrResponse, slackFields } from "@/server/slack-requests";

export const dynamic = "force-dynamic";

/** Checks a bot token and an app token with Slack, and lists the channels the bot is in. Stores nothing. */
export async function POST(request: Request): Promise<Response> {
  const found = slackConnectorOrResponse();
  if ("response" in found) return found.response;
  const fields = await slackFields(request, ["botToken", "appToken"] as const);
  if ("response" in fields) return fields.response;
  return slackAnswer(await found.connector.check(fields.values));
}
