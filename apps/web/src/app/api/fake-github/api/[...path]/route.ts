import { getFakeGitHub } from "@/server/fake-github";
import { fakeGitHubAssistantOn } from "@/server/fake-github-flag";

export const dynamic = "force-dynamic";

// Test-only, with FACTORY_FAKE_GITHUB_ASSISTANT=1: GitHub's REST API as far as
// the Assistant reads it (and the gateway makes approved comments and issues,
// ADR-0015), under the same paths, for the Assistant gateway to
// reach on loopback (ASSISTANT_GITHUB_API_BASE). It can't log in, so it
// answers without the owner's session, like GitHub, to a token.

type Context = { params: Promise<{ path: string[] }> };

async function answer(request: Request, { params }: Context): Promise<Response> {
  if (!fakeGitHubAssistantOn()) return new Response(null, { status: 404 });
  const text = request.method === "GET" ? "" : await request.text();
  let sent: unknown;
  try {
    sent = text === "" ? undefined : JSON.parse(text);
  } catch {
    sent = undefined;
  }
  const { status, headers, body } = getFakeGitHub().handle({
    method: request.method,
    path: `/${(await params).path.join("/")}`,
    query: new URL(request.url).searchParams,
    authorization: request.headers.get("authorization"),
    ...(sent !== undefined && { body: sent }),
  });
  return Response.json(body, { status, headers: { ...headers, "cache-control": "no-store" } });
}

export const GET = answer;
export const PUT = answer;
export const POST = answer;
