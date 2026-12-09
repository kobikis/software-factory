import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

/** Who a Skill is for (`{factory, assistant}`): one Brain commit. */
export async function PUT(request: Request, { params }: RouteContext<"/api/skills/[name]/audience">): Promise<Response> {
  const { name } = await params;
  return skillsApi(() => getForeman().skills).aim(name, request);
}
