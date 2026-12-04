import type { ForemanCommand } from "@software-factory/foreman";
import { getForeman } from "@/server/foreman";

export const dynamic = "force-dynamic";

/**
 * Commands only the server sends: a connection's state is what the server's
 * connectors found, so a browser can't set it (README "Connections").
 */
const SERVER_ONLY_COMMANDS: ReadonlySet<unknown> = new Set(["SetConnectionState"]);

/** Forwards a command to the Foreman, which validates it, and returns its result. */
export async function POST(request: Request): Promise<Response> {
  let command: unknown;
  try {
    command = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Commands must be JSON." }, { status: 400 });
  }
  if (typeof command === "object" && command !== null && SERVER_ONLY_COMMANDS.has((command as { type?: unknown }).type)) {
    return Response.json({ ok: false, error: "Only the factory's server records a connection's state." }, { status: 403 });
  }
  const result = await getForeman().execute(command as ForemanCommand);
  return Response.json(result, { status: result.ok ? 200 : 422 });
}
