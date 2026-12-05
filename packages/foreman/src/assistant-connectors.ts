import type { ForemanEvent } from "./events.ts";
import type { AssistantConnectorState, AssistantPort } from "./ports/index.ts";

/**
 * Asks the Assistant once whether it reads the owner's Gmail, Calendar and
 * Drive, and tells every Surface. Only the Assistant's own word for it
 * crosses (ADR-0004): connected, demo or not connected, never a credential.
 * Until it answers, and if it can't, the state is unknown.
 */
export function watchAssistantConnectors(host: { assistant: AssistantPort; now(): string; emit(event: ForemanEvent): Promise<void> }) {
  let state: AssistantConnectorState | undefined;
  host.assistant.connectors().then(
    async (connectors) => {
      state = connectors;
      await host.emit({ type: "AssistantConnectorsReported", at: host.now(), connectors });
    },
    (error: unknown) => console.error("The factory couldn't learn whether the Assistant's Google connectors are connected", error),
  );
  return {
    current: (): AssistantConnectorState | undefined => state,
  };
}

/** The Assistant page's line about Gmail, Calendar and Drive, and a hint when there's more to say. */
export function assistantConnectorsSummary(state: AssistantConnectorState | undefined): { status: string; hint?: string } {
  switch (state) {
    case "connected":
      return { status: "Gmail, Calendar, Drive: read-only" };
    case "demo":
      return { status: "Gmail, Calendar, Drive: demo data", hint: "Made-up mail, events and files (ASSISTANT_CONNECTORS=demo), read-only." };
    case "not-connected":
      return {
        status: "Gmail, Calendar, Drive: not connected",
        hint: "Give the Assistant its own Google access to use them: see the README, Assistant section.",
      };
    case undefined:
      return { status: "Gmail, Calendar, Drive: not known yet", hint: "The Assistant says once its process is up." };
  }
}
