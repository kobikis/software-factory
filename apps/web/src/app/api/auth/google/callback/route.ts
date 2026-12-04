import { googleLoginContext } from "@/server/google-login-context";
import { finishGoogleLogin } from "@/server/google-login-flow";

export const dynamic = "force-dynamic";

/** Google's redirect back: checks the state, the code, the ID token and the allow-list, then sets the owner's session. */
export function GET(request: Request): Promise<Response> {
  return finishGoogleLogin(request, googleLoginContext());
}
