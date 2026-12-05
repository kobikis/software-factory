import { getForeman } from "@/server/foreman";

export const dynamic = "force-dynamic";

/** Never cached anywhere: each page is read from the Assistant and handed straight on. */
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * The page of the Assistant's memory the owner is viewing
 * (`foreman.assistantMemory`): JSON `{search?, limit?}` in, `{entries,
 * total, paused}` out. A POST, so search words stay out of URLs and logs.
 * Reads only; forgetting and pausing are commands. Behind the owner's login
 * like every `/api/*` route.
 */
export async function POST(request: Request): Promise<Response> {
  let body: { search?: unknown; limit?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Send JSON." }, { status: 400, headers: NO_STORE });
  }
  try {
    const page = await getForeman().assistantMemory({
      ...(typeof body.search === "string" && { search: body.search }),
      ...(typeof body.limit === "number" && { limit: body.limit }),
    });
    return Response.json(page, { headers: NO_STORE });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502, headers: NO_STORE });
  }
}
