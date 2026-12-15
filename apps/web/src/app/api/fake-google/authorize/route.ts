import { FAKE_GOOGLE_TAMPERS, getFakeGoogle, type FakeGoogle, type FakeGoogleTamper } from "@/server/fake-google";
import { googleLoginConfig } from "@/server/google-login";

export const dynamic = "force-dynamic";

// Test-only: exists when the server runs with FACTORY_FAKE_GOOGLE_LOGIN=1,
// so end-to-end tests can sign in "with Google" without Google. The test
// picks the account on this consent page, and may ask the fake to spoil the
// ID token, to check each refusal.

function fakeGoogle(): FakeGoogle | undefined {
  const login = googleLoginConfig(process.env);
  return login?.fake ? getFakeGoogle(login) : undefined;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(body: string, status = 200): Response {
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Fake Google sign-in</title></head>
<body><main>${body}</main></body>
</html>
`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

const refusedPage = (error: string) => page(`<h1>Fake Google refused the request</h1><p role="alert">${escapeHtml(error)}</p>`, 400);

/** Google's consent screen: choose an account. */
export function GET(request: Request): Response {
  const query = new URL(request.url).searchParams;
  const google = fakeGoogle();
  if (!google) return new Response(null, { status: 404 });
  const error = google.requestError(query);
  if (error !== undefined) return refusedPage(error);
  const tampers = FAKE_GOOGLE_TAMPERS.map((tamper) => `<option value="${tamper}">${tamper}</option>`).join("");
  return page(`<h1>Choose an account</h1>
<form method="post">
<input type="hidden" name="query" value="${escapeHtml(query.toString())}">
<p><label>Email <input name="email" type="email" required></label></p>
<p><label><input name="verified" type="checkbox" checked> Google has verified this address</label></p>
<p><label>Spoil the ID token <select name="tamper"><option value="">no</option>${tampers}</select></label></p>
<p><button type="submit">Continue</button></p>
</form>`);
}

/** The chosen account: back to the factory's callback with a code, as Google would. */
export async function POST(request: Request): Promise<Response> {
  const form = await request.formData();
  const query = new URLSearchParams(String(form.get("query") ?? ""));
  const google = fakeGoogle();
  if (!google) return new Response(null, { status: 404 });
  const tamper = String(form.get("tamper") ?? "");
  const result = google.authorize(query, {
    email: String(form.get("email") ?? ""),
    emailVerified: form.get("verified") === "on",
    ...((FAKE_GOOGLE_TAMPERS as readonly string[]).includes(tamper) && { tamper: tamper as FakeGoogleTamper }),
  });
  if ("error" in result) return refusedPage(result.error);
  return new Response(null, { status: 303, headers: { location: result.redirect } });
}
