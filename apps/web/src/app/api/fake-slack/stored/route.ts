import { getConnectionSecrets } from "@/server/connection-secrets";

export const dynamic = "force-dynamic";

// Test-only: exists when the server runs on the fake Slack workspace with
// connection secrets in memory (FACTORY_FAKE_SLACK_WORKSPACE=1,
// FACTORY_CONNECTION_SECRETS=memory), so end-to-end tests can see which of
// Slack's values are stored. It says only whether each is there, never a value.

const SLACK_SECRETS = ["slack-bot", "slack-app", "slack-channel"] as const;

export async function GET(): Promise<Response> {
  if (process.env.FACTORY_FAKE_SLACK_WORKSPACE !== "1" || process.env.FACTORY_CONNECTION_SECRETS !== "memory") {
    return new Response(null, { status: 404 });
  }
  const secrets = getConnectionSecrets();
  const stored = await Promise.all(SLACK_SECRETS.map(async (name) => [name, (await secrets.read(name)) !== undefined] as const));
  return Response.json(Object.fromEntries(stored));
}
