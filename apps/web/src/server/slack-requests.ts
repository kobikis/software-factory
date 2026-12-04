import { SLACK_SET_IN_ENV, type SlackConnector } from "./slack-connector";
import { getSlackConnector } from "./slack";

/** The longest value a Slack field may hold; Slack's tokens are far shorter. */
const MAX_LENGTH = 512;

/**
 * The string fields of a Connections page request, or a Response saying
 * what's wrong. A value is never repeated back.
 */
export async function slackFields<K extends string>(
  request: Request,
  fields: readonly K[],
): Promise<{ values: Record<K, string> } | { response: Response }> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { response: Response.json({ ok: false, error: "Send the values as JSON." }, { status: 400 }) };
  }
  const values = {} as Record<K, string>;
  for (const field of fields) {
    const value = typeof body === "object" && body !== null ? (body as Record<string, unknown>)[field] : undefined;
    if (typeof value !== "string" || value.length > MAX_LENGTH) {
      return { response: Response.json({ ok: false, error: `${field} must be some text.` }, { status: 400 }) };
    }
    values[field] = value;
  }
  return { values };
}

/** The Slack connector, or a Response saying why Slack can't be changed from the page. */
export function slackConnectorOrResponse(): { connector: SlackConnector } | { response: Response } {
  const connector = getSlackConnector();
  if (connector !== undefined) return { connector };
  // FACTORY_FAKE_SLACK=1 attaches the fake Slack from the env, with no connector; otherwise the server is still starting.
  if (process.env.FACTORY_FAKE_SLACK === "1") return { response: Response.json({ ok: false, error: SLACK_SET_IN_ENV }, { status: 409 }) };
  return { response: Response.json({ ok: false, error: "The factory is still starting. Try again in a moment." }, { status: 503 }) };
}

/** An answer as a Response: 409 when the env file sets Slack, 422 for any other refusal. */
export function slackAnswer(answer: { ok: boolean; error?: string }): Response {
  const status = answer.ok ? 200 : answer.error === SLACK_SET_IN_ENV ? 409 : 422;
  return Response.json(answer, { status });
}
