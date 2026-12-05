import { getForeman } from "@/server/foreman";
import { jsonBody } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** Never cached anywhere: each page is read from the Assistant and handed straight on. */
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * The page of the Assistant's memory the owner is viewing
 * (`foreman.assistantMemory`): JSON `{search?, limit?}` in, `{ok, entries,
 * total, paused}` out, or `{ok: false, error}`, like the activity route. A
 * POST, so search words stay out of URLs and logs. Reads only; forgetting
 * and pausing are commands. Behind the owner's login like every `/api/*` route.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) {
    body.headers.set("Cache-Control", "no-store");
    return body;
  }
  try {
    const page = await getForeman().assistantMemory({
      ...(typeof body.search === "string" && { search: body.search }),
      ...(typeof body.limit === "number" && { limit: body.limit }),
    });
    return Response.json({ ok: true, ...page }, { headers: NO_STORE });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 503, headers: NO_STORE });
  }
}
