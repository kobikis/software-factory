import { finishMcpSignIn } from "@/server/mcp-oauth-routes";

export const dynamic = "force-dynamic";

/** The authorization server's redirect back: checks the attempt and the state, trades the code (with PKCE) and keeps the refresh token. */
export function GET(request: Request): Promise<Response> {
  return finishMcpSignIn(request);
}
