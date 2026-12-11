import { getForeman } from "@/server/foreman";

export const dynamic = "force-dynamic";

/**
 * A Target Repo's sandbox image (`?repo=owner/name`) as its page shows it
 * (`foreman.sandboxImage`): the page reads it again on each SandboxImageChanged.
 * Reads only. Behind the owner's login like every `/api/*` route.
 */
export async function GET(request: Request): Promise<Response> {
  const repo = new URL(request.url).searchParams.get("repo")?.trim() ?? "";
  if (repo === "") return Response.json({ error: "Name the Target Repo: ?repo=owner/name." }, { status: 400 });
  return Response.json(await getForeman().sandboxImage(repo));
}
