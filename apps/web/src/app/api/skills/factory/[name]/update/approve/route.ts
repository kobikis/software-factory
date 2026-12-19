import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

/** Approve update (`{commit}` or `{upload, hash}`): one Brain commit, keeping whether the Skill is enabled and who it's for. */
export async function POST(request: Request, { params }: RouteContext<"/api/skills/factory/[name]/update/approve">): Promise<Response> {
  const { name } = await params;
  return skillsApi(() => getForeman().skills).approveUpdate(name, request);
}
