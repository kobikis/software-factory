import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

/** The Enable switch (`{enabled}`): one Brain commit. */
export async function PUT(request: Request, { params }: RouteContext<"/api/skills/factory/[name]/enabled">): Promise<Response> {
  const { name } = await params;
  return skillsApi(() => getForeman().skills).enable(name, request);
}
