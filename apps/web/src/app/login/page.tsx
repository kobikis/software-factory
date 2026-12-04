export const dynamic = "force-dynamic";

/** The owner's login: the FACTORY_OWNER_TOKEN from the factory's env file. */
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  return (
    <main>
      <h1>Log in</h1>
      <p>Paste the owner token: FACTORY_OWNER_TOKEN from the factory&apos;s env file.</p>
      {error !== undefined && <p role="alert">That is not the owner token.</p>}
      <form method="post" action="/api/login">
        <input type="hidden" name="next" value={next ?? "/"} />
        <label>
          Owner token <input type="password" name="token" autoComplete="current-password" required />
        </label>
        <button type="submit">Log in</button>
      </form>
    </main>
  );
}
