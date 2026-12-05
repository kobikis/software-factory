import { getGoogleAssistantConnection } from "@/server/google-assistant-connection";
import { reply } from "../assistant-model/body";

export const dynamic = "force-dynamic";

/** Disconnects Google for the Assistant: revokes the grant with Google, deletes the token and restarts the Assistant. */
export async function DELETE(): Promise<Response> {
  return reply(await getGoogleAssistantConnection().disconnect());
}
