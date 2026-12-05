import { FAKE_GOOGLE_EXTRA_SCOPES, FAKE_GOOGLE_TAMPERS, getFakeGoogle, type FakeGoogle, type FakeGoogleTamper } from "@/server/fake-google";
import { fakeGoogleAssistantOn } from "@/server/fake-google-flag";
import { googleLoginConfig } from "@/server/google-login";

export const dynamic = "force-dynamic";

// Test-only: exists when the server runs with FACTORY_FAKE_GOOGLE_LOGIN=1 or
// FACTORY_FAKE_GOOGLE_ASSISTANT=1, so end-to-end tests can sign in "with
// Google", or connect Google for the Assistant, without Google. The test
// picks the account on this consent page; for the sign-in it may ask the fake
// to spoil the ID token, and for the Assistant it may untick scopes, grant
// broader ones on top, or cancel, to check each refusal.

function fakeGoogle(query: URLSearchParams): FakeGoogle | undefined {
  const login = googleLoginConfig(process.env);
  const assistant = fakeGoogleAssistantOn();
  if (login?.fake) {
    const google = getFakeGoogle(login);
    return assistant || !google.isAssistantRequest(query) ? google : undefined;
  }
  return assistant ? getFakeGoogle() : undefined;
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

/** Google's consent screen: choose an account (and, for the Assistant, what to grant). */
export function GET(request: Request): Response {
  const query = new URL(request.url).searchParams;
  const google = fakeGoogle(query);
  if (!google) return new Response(null, { status: 404 });
  if (google.isAssistantRequest(query)) return assistantConsent(google, query);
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

/** The Assistant's consent screen: the account, each requested scope to tick, and broader access granted before. */
function assistantConsent(google: FakeGoogle, query: URLSearchParams): Response {
  const error = google.assistantRequestError(query);
  if (error !== undefined) return refusedPage(error);
  const scopes = (query.get("scope") ?? "")
    .split(" ")
    .map((scope) => `<li><label><input name="scope" type="checkbox" value="${escapeHtml(scope)}" checked> ${escapeHtml(scope)}</label></li>`)
    .join("");
  const extras = FAKE_GOOGLE_EXTRA_SCOPES.map((scope) => `<option value="${scope}">${scope}</option>`).join("");
  return page(`<h1>Choose an account for the Assistant</h1>
<form method="post">
<input type="hidden" name="query" value="${escapeHtml(query.toString())}">
<p><label>Email <input name="email" type="email" required></label></p>
<fieldset><legend>Grant</legend><ul>${scopes}</ul></fieldset>
<p><label>Also granted before <select name="extra"><option value="">nothing</option>${extras}</select></label></p>
<p><button type="submit" name="decision" value="allow">Continue</button> <button type="submit" name="decision" value="deny" formnovalidate>Cancel</button></p>
</form>`);
}

/** The chosen account: back to the factory's callback with a code, as Google would. */
export async function POST(request: Request): Promise<Response> {
  const form = await request.formData();
  const query = new URLSearchParams(String(form.get("query") ?? ""));
  const google = fakeGoogle(query);
  if (!google) return new Response(null, { status: 404 });
  if (google.isAssistantRequest(query)) {
    const ticked = new Set(form.getAll("scope").map(String));
    const extra = String(form.get("extra") ?? "");
    const result = google.authorizeAssistant(query, {
      email: String(form.get("email") ?? ""),
      deny: form.get("decision") === "deny",
      withhold: (query.get("scope") ?? "").split(" ").filter((scope) => !ticked.has(scope)),
      ...((FAKE_GOOGLE_EXTRA_SCOPES as readonly string[]).includes(extra) && { extraScopes: [extra] }),
    });
    if ("error" in result) return refusedPage(result.error);
    return new Response(null, { status: 303, headers: { location: result.redirect } });
  }
  const tamper = String(form.get("tamper") ?? "");
  const result = google.authorize(query, {
    email: String(form.get("email") ?? ""),
    emailVerified: form.get("verified") === "on",
    ...((FAKE_GOOGLE_TAMPERS as readonly string[]).includes(tamper) && { tamper: tamper as FakeGoogleTamper }),
  });
  if ("error" in result) return refusedPage(result.error);
  return new Response(null, { status: 303, headers: { location: result.redirect } });
}
