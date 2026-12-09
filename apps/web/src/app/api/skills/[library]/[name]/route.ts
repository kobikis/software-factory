import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

/** Removes a Skill from its library (`{}`): one Brain commit, so git keeps it. */
export async function DELETE(request: Request, { params }: RouteContext<"/api/skills/[library]/[name]">): Promise<Response> {
  const { library, name } = await params;
  return skillsApi(() => getForeman().skills).remove(library, name, request);
}
