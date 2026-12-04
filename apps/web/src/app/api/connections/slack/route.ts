import { slackAnswer, slackConnectorOrResponse, slackFields } from "@/server/slack-requests";

export const dynamic = "force-dynamic";

// The Connections page's Slack card (README "Connections"). The tokens come
// here only: never into a command, an event, a URL or a log line.

/** Connects Slack: checks the tokens and channel with Slack, starts the Slack Surface, and stores them. */
export async function POST(request: Request): Promise<Response> {
  const found = slackConnectorOrResponse();
  if ("response" in found) return found.response;
  const fields = await slackFields(request, ["botToken", "appToken", "channel"] as const);
  if ("response" in fields) return fields.response;
  return slackAnswer(await found.connector.connect(fields.values));
}

/** Disconnects Slack: stops the Slack Surface and deletes the stored values. */
export async function DELETE(): Promise<Response> {
  const found = slackConnectorOrResponse();
  if ("response" in found) return found.response;
  return slackAnswer(await found.connector.disconnect());
}
