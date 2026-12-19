import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

const api = skillsApi(() => getForeman().skills);

/** Factory skills, Assistant skills and the Built-in skills (Factory settings shows the Factory and Built-in ones). */
export async function GET(): Promise<Response> {
  return api.list();
}

/** Saves a reviewed Skill (`{library, link, commit}` or `{library, upload, hash}`) into its library, disabled: one Brain commit. */
export async function POST(request: Request): Promise<Response> {
  return api.add(request);
}
