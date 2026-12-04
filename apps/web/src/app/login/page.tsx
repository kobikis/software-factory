import { CircleAlert } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { googleLoginConfig } from "@/server/google-login";
import { returnPath } from "@/server/owner-auth";

export const dynamic = "force-dynamic";

/** What went wrong, by the `error` the login routes send back. Neutral: never who may sign in. */
const GOOGLE_ERRORS: Readonly<Record<string, string>> = {
  "google-account": "This Google account can't sign in to this factory.",
  google: "Signing in with Google didn't work. Try again.",
};
const TOKEN_ERROR = "That is not the owner token.";

/**
 * The owner's login, a centred card outside the app shell: Sign in with
 * Google when it is configured (README "Owner login"), with the owner token
 * (FACTORY_OWNER_TOKEN) as the fallback, or the token alone.
 */
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; with?: string }> }) {
  const { next: requested, error, with: method } = await searchParams;
  const next = returnPath(requested);
  const google = googleLoginConfig(process.env) !== undefined;
  const googleError = error === undefined ? undefined : GOOGLE_ERRORS[error];
  const tokenRefused = error !== undefined && googleError === undefined;
  const showToken = !google || method === "token" || tokenRefused;
  const message = showToken ? (tokenRefused ? TOKEN_ERROR : undefined) : googleError;
  const withToken = `/login?${new URLSearchParams({ with: "token", next })}`;
  const withGoogle = `/login?${new URLSearchParams({ next })}`;
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="flex w-full max-w-[380px] flex-col gap-6">
        <div className="flex items-center justify-center gap-2.5">
          <span aria-hidden className="flex size-[26px] items-center justify-center rounded-[7px] bg-primary text-primary-foreground">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 21V10l6 4V10l6 4V6l6 4v11z" />
            </svg>
          </span>
          <span className="text-base font-semibold">Software Factory</span>
        </div>
        <section aria-labelledby="login-heading" className="flex flex-col gap-5 rounded-xl border border-border-subtle bg-card p-6">
          <div className="flex flex-col gap-1.5">
            <h1 id="login-heading" className="m-0 text-xl font-semibold">
              Log in
            </h1>
            {showToken ? (
              <p className="m-0 text-sm text-muted-foreground">
                Paste the owner token: <code className="font-mono text-xs text-foreground">FACTORY_OWNER_TOKEN</code> from the factory&apos;s env
                file.
              </p>
            ) : (
              <p className="m-0 text-sm text-muted-foreground">Sign in with a Google account this factory&apos;s owner has allowed.</p>
            )}
          </div>
          {message !== undefined && (
            <p
              role="alert"
              id="login-error"
              className="m-0 flex items-center gap-2 rounded-lg border border-failed/40 bg-failed/10 px-3 py-2 text-sm text-failed"
            >
              <CircleAlert aria-hidden className="size-4 shrink-0" />
              {message}
            </p>
          )}
          {showToken ? (
            <form method="post" action="/api/login" className="flex flex-col gap-4">
              <input type="hidden" name="next" value={next} />
              <Label>
                Owner token
                <Input
                  type="password"
                  name="token"
                  autoComplete="current-password"
                  required
                  autoFocus
                  aria-invalid={tokenRefused || undefined}
                  aria-describedby={tokenRefused ? "login-error" : undefined}
                />
              </Label>
              <Button type="submit" className="w-full">
                Log in
              </Button>
            </form>
          ) : (
            <form method="get" action="/api/auth/google/start">
              <input type="hidden" name="next" value={next} />
              <Button type="submit" className="w-full" autoFocus aria-describedby={message !== undefined ? "login-error" : undefined}>
                Sign in with Google
              </Button>
            </form>
          )}
          {google && (
            <p className="m-0 text-center text-sm">
              <Link href={showToken ? withGoogle : withToken} className="text-link underline-offset-4 hover:underline">
                {showToken ? "Sign in with Google instead" : "Use the owner token instead"}
              </Link>
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
