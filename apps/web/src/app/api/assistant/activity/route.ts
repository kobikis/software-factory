import { getForeman } from "@/server/foreman";

export const dynamic = "force-dynamic";

/**
 * What the Assistant read (README "What the Assistant read"): its access log,
 * newest first, asked of the Assistant now (`foreman.assistantActivity`).
 * Entries only, never what a lookup read. Clearing it is the
 * `ClearAssistantActivity` command. Behind the owner's login like every
 * `/api/*` route.
 */
export async function GET(): Promise<Response> {
  try {
    return Response.json({ ok: true, entries: await getForeman().assistantActivity() });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 503 });
  }
}
