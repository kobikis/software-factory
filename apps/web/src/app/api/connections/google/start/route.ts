import { startGoogleAssistant } from "@/server/google-assistant-routes";
import { jsonBody } from "../../assistant-model/body";

export const dynamic = "force-dynamic";

/**
 * Starts Connect Google for the Assistant: answers `{ok, url}` with Google's
 * consent screen, and sets the attempt's cookie. JSON only, so another site's
 * plain form can't start one.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return startGoogleAssistant(request);
}
