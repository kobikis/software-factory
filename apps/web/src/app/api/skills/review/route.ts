import { getForeman } from "@/server/foreman";
import { skillsApi } from "@/server/skills";

export const dynamic = "force-dynamic";

/** Fetches a Skill from a GitHub link (`{link}`) and checks it for the review screen, saving nothing. */
export async function POST(request: Request): Promise<Response> {
  return skillsApi(() => getForeman().skills).review(request);
}
