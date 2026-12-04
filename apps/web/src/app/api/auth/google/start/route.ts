import { googleLoginContext } from "@/server/google-login-context";
import { startGoogleLogin } from "@/server/google-login-flow";

export const dynamic = "force-dynamic";

/** Sign in with Google: a fresh state, PKCE verifier and nonce, then Google's consent screen (README "Owner login"). */
export function GET(request: Request): Response {
  return startGoogleLogin(request, googleLoginContext());
}
