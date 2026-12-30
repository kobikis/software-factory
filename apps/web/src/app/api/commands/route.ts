import type { ForemanCommand } from "@software-factory/foreman";
import { getForeman } from "@/server/foreman";
import { jsonBody } from "@/server/json-request";

export const dynamic = "force-dynamic";

function changesAgentMode(command: unknown): boolean {
  const { type, settings } = (command ?? {}) as { type?: unknown; settings?: unknown };
  return type === "UpdateSettings" && typeof settings === "object" && settings !== null && "agentMode" in settings;
}

/** Forwards a command to the Foreman, which validates it, and returns its result. */
export async function POST(request: Request): Promise<Response> {
  const command = await jsonBody(request);
  if (command instanceof Response) return command;
  // The agent mode changes only through Factory settings → Agents, which checks real agents' needs first.
  // (The sandbox image is no Setting: the Foreman refuses it, ADR-0018.)
  if (changesAgentMode(command)) {
    return Response.json({ ok: false, error: "Change the agent mode on Factory settings → Agents." }, { status: 403 });
  }
  const result = await getForeman().execute(command as unknown as ForemanCommand);
  return Response.json(result, { status: result.ok ? 200 : 422 });
}
