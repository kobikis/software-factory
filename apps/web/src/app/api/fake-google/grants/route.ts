import { getFakeGoogle } from "@/server/fake-google";
import { fakeGoogleAssistantOn } from "@/server/fake-google-flag";

export const dynamic = "force-dynamic";

// Test-only, with FACTORY_FAKE_GOOGLE_ASSISTANT=1, behind the owner's login:
// the Assistant's grants at the fake Google (whose, and whether they still
// work, never a token), and a way to end them as the owner revoking access at
// Google, or Google ending a Testing grant after 7 days, would.

export function GET(): Response {
  if (!fakeGoogleAssistantOn()) return new Response(null, { status: 404 });
  return Response.json({ grants: getFakeGoogle().assistantGrants() });
}

/** `{spoil: "revoked" | "expired"}`: ends every live grant. */
export async function POST(request: Request): Promise<Response> {
  if (!fakeGoogleAssistantOn()) return new Response(null, { status: 404 });
  const { spoil } = (await request.json().catch(() => ({}))) as { spoil?: unknown };
  if (spoil !== "revoked" && spoil !== "expired") return Response.json({ ok: false, error: "spoil is revoked or expired." }, { status: 400 });
  return Response.json({ ok: true, spoiled: getFakeGoogle().spoilAssistantGrants(spoil) });
}
