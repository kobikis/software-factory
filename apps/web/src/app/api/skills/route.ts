import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

const api = skillsApi(() => getForeman().skills);

/** The Skill Library and the Built-in skills (Settings → Skills). */
export async function GET(): Promise<Response> {
  return api.list();
}

/** Saves a reviewed Skill (`{link, commit}`) at that commit, disabled and for nobody: one Brain commit. */
export async function POST(request: Request): Promise<Response> {
  return api.add(request);
}
