import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

/** Removes a Factory skill (`{}`): one Brain commit, so git keeps it. */
export async function DELETE(request: Request, { params }: RouteContext<"/api/skills/factory/[name]">): Promise<Response> {
  const { name } = await params;
  return skillsApi(() => getForeman().skills).remove(name, request);
}
