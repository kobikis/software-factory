import type { ForemanEvent } from "./events.ts";
import type { AssistantConnectorState, AssistantGitHubState, AssistantPort } from "./ports/index.ts";

/**
 * Asks the Assistant whether it reads the owner's Gmail, Calendar and Drive,
 * and tells every Surface: once when the factory starts, again when the
 * factory asks (after it restarts the Assistant with new connections), and
 * whenever the Assistant says its state changed (Google refused its token).
 * Only the Assistant's own word for it crosses (ADR-0004), never a
 * credential. Until it answers, and if it can't, the state is unknown; a
 * failed second ask keeps what was known.
 */
export function watchAssistantConnectors(host: { assistant: AssistantPort; now(): string; emit(event: ForemanEvent): Promise<void> }) {
  let state: AssistantConnectorState | undefined;

  async function take(connectors: AssistantConnectorState): Promise<void> {
    if (connectors === state) return;
    state = connectors;
    await host.emit({ type: "AssistantConnectorsReported", at: host.now(), connectors });
  }

  async function ask(): Promise<AssistantConnectorState | undefined> {
    try {
      await take(await host.assistant.connectors());
    } catch (error) {
      console.error("The factory couldn't learn whether the Assistant's Google connectors are connected", error);
    }
    return state;
  }

  host.assistant.onConnectorsChanged((connectors) => {
    take(connectors).catch((error: unknown) => console.error("The factory couldn't tell the Surfaces about the Assistant's connectors", error));
  });
  void ask();

  return {
    current: (): AssistantConnectorState | undefined => state,
    /** Asks the Assistant again, e.g. once it has restarted with new connections. */
    refresh: ask,
  };
}

/**
 * Asks the Assistant whether it reads the owner's GitHub and its
 * notifications, and tells every Surface, just as for its Google connectors:
 * at start, when the factory asks again, and whenever the Assistant says
 * GitHub refused one of its tokens. Only its words cross, never a token.
 */
export function watchAssistantGitHub(host: { assistant: AssistantPort; now(): string; emit(event: ForemanEvent): Promise<void> }) {
  let state: AssistantGitHubState | undefined;

  async function take(github: AssistantGitHubState): Promise<void> {
    if (state !== undefined && state.github === github.github && state.notifications === github.notifications) return;
    state = { github: github.github, notifications: github.notifications };
    await host.emit({ type: "AssistantGitHubReported", at: host.now(), github: state });
  }

  /** Counts what the Assistant said by itself, so an answer asked for before it can't undo it. */
  let pushed = 0;

  async function ask(): Promise<AssistantGitHubState | undefined> {
    const before = pushed;
    try {
      const answer = await host.assistant.github();
      if (pushed === before) await take(answer);
    } catch (error) {
      console.error("The factory couldn't learn whether the Assistant reads GitHub", error);
    }
    return state;
  }

  host.assistant.onGitHubChanged((github) => {
    pushed += 1;
    take(github).catch((error: unknown) => console.error("The factory couldn't tell the Surfaces about the Assistant's GitHub", error));
  });
  void ask();

  return {
    current: (): AssistantGitHubState | undefined => state,
    refresh: ask,
  };
}

/** Where the owner connects Google for the Assistant, in words. */
const CONNECTIONS_PAGE = "the Connections page (Settings → Connections)";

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
        hint: `Connect Google for the Assistant on ${CONNECTIONS_PAGE} to use them.`,
      };
    case "refused":
      return {
        status: "Gmail, Calendar, Drive: Google refused access",
        hint: `Google refused the Assistant's token: the grant was revoked or has expired. Reconnect it on ${CONNECTIONS_PAGE}.`,
      };
    case undefined:
      return { status: "Gmail, Calendar, Drive: not known yet", hint: "The Assistant says once its process is up." };
  }
}
