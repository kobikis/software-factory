import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

/** Which factory agents a Factory skill is for (`{audience}`): one Brain commit. */
export async function PUT(request: Request, { params }: RouteContext<"/api/skills/factory/[name]/audience">): Promise<Response> {
  const { name } = await params;
  return skillsApi(() => getForeman().skills).aim(name, request);
}
