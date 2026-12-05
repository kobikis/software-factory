import type { ForemanCommand } from "@software-factory/foreman";
import { getForeman } from "@/server/foreman";

export const dynamic = "force-dynamic";

/** Forwards a command to the Foreman, which validates it, and returns its result. */
export async function POST(request: Request): Promise<Response> {
  let command: unknown;
  try {
    command = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Commands must be JSON." }, { status: 400 });
  }
  const result = await getForeman().execute(command as ForemanCommand);
  return Response.json(result, { status: result.ok ? 200 : 422 });
}
