import type { ForemanEvent } from "./events.ts";
import type { McpConnectionView } from "./mcp-connections.ts";
import type { AssistantGitHubState, AssistantPort } from "./ports/index.ts";

/**
 * Asks the Assistant whether it reads the owner's GitHub and its
 * notifications, and tells every Surface: at start, when the factory asks
 * again (after it restarts the Assistant with new connections), and whenever
 * the Assistant says GitHub refused one of its tokens. Only its words cross
 * (ADR-0004), never a token. Until it answers, and if it can't, the state is
 * unknown; a failed second ask keeps what was known.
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

/**
 * The Assistant page's line about the owner's MCP connections, through which
 * it reaches everything else, Google's Gmail, Calendar and Drive among them
 * (ADR-0017, spec #225): the connections that are on, by name, and a hint
 * when there are none.
 */
export function assistantReachSummary(connections: readonly McpConnectionView[]): { status: string; hint?: string } {
  const on = connections.filter((connection) => connection.enabled && connection.tools.some((tool) => tool.switch !== "off"));
  // On a local model a Task uses none, but the model-free reads (spec #225) still go through them.
  if (connections.some((connection) => connection.localModel)) {
    return {
      status: on.length === 0 ? "MCP connections: none on, and none in a local model's Tasks" : `MCP connections: ${on.map((connection) => connection.name).join(", ")}, not in a local model's Tasks`,
      hint: "A Task on a local model uses no MCP connection. The heartbeat, the digest and a schedule's skip check still read mail and the calendar through them, without a model, while search_threads and list_events are On.",
    };
  }
  if (on.length === 0) {
    return {
      status: "MCP connections: none on",
      hint: "Add an MCP connection on the Assistant settings page, such as Google's Gmail or Calendar server, and set its tools On or Ask to reach mail, the calendar or other services.",
    };
  }
  return {
    status: `MCP connections: ${on.map((connection) => connection.name).join(", ")}`,
    hint: "Each tool runs only as its switch on the Assistant settings page says: On, or Ask for your approval of each call.",
  };
}
