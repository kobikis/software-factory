import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const dynamic = "force-dynamic";

/** The owner's login: the FACTORY_OWNER_TOKEN from the factory's env file. A centred card, outside the app shell. */
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  const refused = error !== undefined;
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
            <p className="m-0 text-sm text-muted-foreground">
              Paste the owner token: <code className="font-mono text-xs text-foreground">FACTORY_OWNER_TOKEN</code> from the factory&apos;s env
              file.
            </p>
          </div>
          {refused && (
            <p
              role="alert"
              id="login-error"
              className="m-0 flex items-center gap-2 rounded-lg border border-failed/40 bg-failed/10 px-3 py-2 text-sm text-failed"
            >
              <CircleAlert aria-hidden className="size-4 shrink-0" />
              That is not the owner token.
            </p>
          )}
          <form method="post" action="/api/login" className="flex flex-col gap-4">
            <input type="hidden" name="next" value={next ?? "/"} />
            <Label>
              Owner token
              <Input
                type="password"
                name="token"
                autoComplete="current-password"
                required
                autoFocus
                aria-invalid={refused || undefined}
                aria-describedby={refused ? "login-error" : undefined}
              />
            </Label>
            <Button type="submit" className="w-full">
              Log in
            </Button>
          </form>
        </section>
      </div>
    </main>
  );
}
