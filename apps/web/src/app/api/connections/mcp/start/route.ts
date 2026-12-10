import { jsonBody } from "@/server/json-request";
import { startMcpSignIn } from "@/server/mcp-oauth-routes";

export const dynamic = "force-dynamic";

/**
 * Starts an OAuth MCP connection's Connect (ADR-0017): answers `{ok, url}`
 * with the authorization server's consent page, and sets the attempt's
 * cookie, or `{ok: false, error}` saying why the factory can't sign in
 * there. JSON only, so another site's plain form can't start one.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return startMcpSignIn(request, body);
}
