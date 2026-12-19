import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

/** Check for update (`{}`) or Upload new version (`{upload}`): the new version and what changes, saving nothing. */
export async function POST(request: Request, { params }: RouteContext<"/api/skills/factory/[name]/update">): Promise<Response> {
  const { name } = await params;
  return skillsApi(() => getForeman().skills).checkUpdate(name, request);
}
