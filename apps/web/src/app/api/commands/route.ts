import type { ForemanCommand } from "@software-factory/foreman";
import { chatAttachmentProblem } from "@/server/chat-attachments";
import { getForeman } from "@/server/foreman";

export const dynamic = "force-dynamic";

function changesAgentMode(command: unknown): boolean {
  const { type, settings } = (command ?? {}) as { type?: unknown; settings?: unknown };
  return type === "UpdateSettings" && typeof settings === "object" && settings !== null && "agentMode" in settings;
}

/** Forwards a command to the Foreman, which validates it, and returns its result. */
export async function POST(request: Request): Promise<Response> {
  let command: unknown;
  try {
    command = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Commands must be JSON." }, { status: 400 });
  }
  // The agent mode changes only through Factory settings → Agents, which checks real agents' needs first.
  // (The sandbox image is no Setting: the Foreman refuses it, ADR-0018.)
  if (changesAgentMode(command)) {
    return Response.json({ ok: false, error: "Change the agent mode on Factory settings → Agents." }, { status: 403 });
  }
  const refused = chatAttachmentProblem(command);
  if (refused !== undefined) return Response.json({ ok: false, error: refused.error }, { status: refused.status });
  const result = await getForeman().execute(command as ForemanCommand);
  return Response.json(result, { status: result.ok ? 200 : 422 });
}
