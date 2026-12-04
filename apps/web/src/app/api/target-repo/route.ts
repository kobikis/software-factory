import { getForeman } from "@/server/foreman";

export const dynamic = "force-dynamic";

/**
 * What a typed Target Repo (`?input=`) would resolve to if an Order started
 * on it now, or why it would be refused (`foreman.previewTargetRepo`). Reads
 * only. Behind the owner's login like every `/api/*` route.
 */
export async function GET(request: Request): Promise<Response> {
  const input = new URL(request.url).searchParams.get("input") ?? "";
  return Response.json(await getForeman().previewTargetRepo(input));
}
