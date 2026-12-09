import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

/** The Enable switch (`{enabled}`): one Brain commit. */
export async function PUT(request: Request, { params }: RouteContext<"/api/skills/[library]/[name]/enabled">): Promise<Response> {
  const { library, name } = await params;
  return skillsApi(() => getForeman().skills).enable(library, name, request);
}
