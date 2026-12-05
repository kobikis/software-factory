import { finishGoogleAssistant } from "@/server/google-assistant-routes";

export const dynamic = "force-dynamic";

/** Google's redirect back: checks the attempt, the state, the code (with PKCE), the ID token and the scopes, then keeps the grant. */
export function GET(request: Request): Promise<Response> {
  return finishGoogleAssistant(request);
}
