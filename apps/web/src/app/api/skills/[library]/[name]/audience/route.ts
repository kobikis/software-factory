import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

/** Which factory agents a Factory skill is for (`{audience}`): one Brain commit. Assistant skills have none. */
export async function PUT(request: Request, { params }: RouteContext<"/api/skills/[library]/[name]/audience">): Promise<Response> {
  const { library, name } = await params;
  return skillsApi(() => getForeman().skills).aim(library, name, request);
}
