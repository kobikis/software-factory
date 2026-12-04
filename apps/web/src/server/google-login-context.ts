import { getFakeGoogle } from "./fake-google";
import { googleLoginConfig } from "./google-login";
import type { GoogleLoginContext } from "./google-login-flow";
import { RealGoogle, type GoogleLoginProvider } from "./google-provider";

// One real Google adapter per process, so its signing-key cache is shared (like the Foreman, on globalThis).
const holder = globalThis as typeof globalThis & { __softwareFactoryRealGoogle?: RealGoogle };

/** The sign-in's Google: the fake one with FACTORY_FAKE_GOOGLE_LOGIN=1 (end-to-end tests), otherwise Google itself. */
function provider(env: NodeJS.ProcessEnv): GoogleLoginProvider {
  const config = googleLoginConfig(env);
  if (config?.fake) return getFakeGoogle(config);
  holder.__softwareFactoryRealGoogle ??= new RealGoogle();
  return holder.__softwareFactoryRealGoogle;
}

/** The Google sign-in routes' context, from the server's environment. */
export function googleLoginContext(): GoogleLoginContext {
  return { env: process.env, provider: provider(process.env), now: Date.now, log: (line) => console.warn(line) };
}
