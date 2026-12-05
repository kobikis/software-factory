import { getFakeGoogle } from "@/server/fake-google";

export const dynamic = "force-dynamic";

// Test-only, with FACTORY_FAKE_GOOGLE_ASSISTANT=1: Google's token refresh and
// its read-only Gmail, Calendar and Drive APIs, under the same paths, for the
// Assistant's process to reach on loopback (ASSISTANT_GOOGLE_API_BASE). It
// can't log in, so these answer without the owner's session, like Google.

function on(): boolean {
  return process.env.FACTORY_FAKE_GOOGLE_ASSISTANT === "1";
}

type Context = { params: Promise<{ path: string[] }> };

/** The token endpoint: refreshes the Assistant's access token, or refuses a revoked or expired grant. */
export async function POST(request: Request, { params }: Context): Promise<Response> {
  if (!on() || (await params).path.join("/") !== "token") return new Response(null, { status: 404 });
  const { status, body } = getFakeGoogle().refreshAccessToken(new URLSearchParams(await request.text()));
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** Gmail, Calendar and Drive, read-only, for a bearer access token of a live grant. */
export async function GET(request: Request, { params }: Context): Promise<Response> {
  if (!on()) return new Response(null, { status: 404 });
  const { status, body } = getFakeGoogle().readApi((await params).path.join("/"), new URL(request.url).searchParams, request.headers.get("authorization"));
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
