import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

const api = skillsApi(() => getForeman().skills);

/** Factory skills and the Built-in skills. */
export async function GET(): Promise<Response> {
  return api.list();
}

/** Saves a reviewed Skill (`{link, commit}` or `{upload, hash}`) into Factory skills, disabled and for nobody: one Brain commit. */
export async function POST(request: Request): Promise<Response> {
  return api.add(request);
}
