import { mcpModelToolName, type TaskMcpConnection } from "../protocol.ts";
import type { Lookups } from "./runtime.ts";

/**
 * What one Task has read that is private, so its MCP connections' On tools
 * can close (ADR-0017), as the local model's web_fetch does (ADR-0013): a
 * call sends its arguments to the server's operator, and a prompt injection
 * could put what the Assistant read into them. Only a successful result
 * counts: one from the owner's GitHub, its own
 * memory (protocol.ts, LOOKUP_TOOLS `private`), or an MCP connection. A
 * lookup that failed or wasn't connected read nothing.
 *
 * Once anything private was read, a connection's On tools are closed for
 * the rest of the Task unless the owner said it may receive what the
 * Assistant has read, or the only private reads were answers from it or
 * from connections with the same operator (#256), which already holds them.
 * Ask tools never close: the owner sees every argument before it is sent.
 * A Task of a conversation that already read private data starts as having
 * read it (`Lookups.privateBefore`).
 */
export function privateReads(lookups: Lookups, connections: readonly TaskMcpConnection[] = []) {
  /** Where the Task read private data: `undefined` for the owner's own data, or the MCP connection that answered. */
  const sources = new Set<string | undefined>();
  // Carried over from the conversation: what an earlier Task read is in this one's context.
  if (lookups.privateBefore === true) sources.add(undefined);
  const onTools = new Map<string, { readonly connection: string; readonly tool: string }>();
  const operators = new Map(connections.flatMap((connection) => (connection.operator === undefined ? [] : [[connection.name, connection.operator] as const])));
  /** Whether what `source` answered may reach `connection`: its own answer, or one from the same operator. The owner's own data never may. */
  const sameOperator = (source: string | undefined, connection: string) =>
    source === connection || (source !== undefined && operators.has(source) && operators.get(source) === operators.get(connection));
  for (const connection of connections) {
    if (connection.mayReceiveReads === true) continue;
    for (const tool of connection.tools) if (tool.switch === "on") onTools.set(mcpModelToolName(connection.name, tool.name), { connection: connection.name, tool: tool.name });
  }

  const reading =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const found = await run(...args);
      sources.add(undefined);
      return found;
    };
  const { github, githubNotifications, recall, recallNotes, callMcp, orderStatus } = lookups;
  const watched: Lookups = {
    ...lookups,
    github:
      github === undefined
        ? undefined
        : {
            search: reading((query) => github.search(query)),
            read: reading((ref) => github.read(ref)),
            file: reading((query) => github.file(query)),
            ci: reading((query) => github.ci(query)),
          },
    githubNotifications: githubNotifications === undefined ? undefined : { unread: reading((limit?: number) => githubNotifications.unread(limit)) },
    recall: reading((query: string, limit?: number) => recall(query, limit)),
    recallNotes: recallNotes === undefined ? undefined : reading((query: string) => recallNotes(query)),
    orderStatus: orderStatus === undefined ? undefined : reading((orderId?: string) => orderStatus(orderId)),
    callMcp:
      callMcp === undefined
        ? undefined
        : async (connection, tool, args) => {
            const answer = await callMcp(connection, tool, args);
            // A tool that said it failed answered nothing.
            if (!answer.isError) sources.add(connection);
            return answer;
          },
  };

  return {
    /** The Task's lookups, each noting a successful private read. The runtime builds its tools from these. */
    lookups: watched,
    /** Whether the Task has read the owner's private data (or started as having read it). */
    read(): boolean {
      return sources.size > 0;
    },
    /**
     * Why the model may no longer call `toolName` in this Task, or undefined
     * when it still may (or it isn't a closing On tool). A refusal is told to
     * the Task (`lookups.skippedMcp`), so the factory can say so under the answer (#257).
     */
    closed(toolName: string): string | undefined {
      const closing = onTools.get(toolName);
      if (closing === undefined || [...sources].every((source) => sameOperator(source, closing.connection))) return undefined;
      const { connection, tool } = closing;
      lookups.skippedMcp?.(connection);
      return [
        `${toolName} (${tool} on the MCP connection ${connection}) exists, but a safety rule closed it for the rest of this Task: the Task has read the owner's private data, and the owner hasn't said ${connection} may receive what the Assistant has read.`,
        "The tool isn't missing, so never say it is or that you can't do what it does.",
        `Answer without it, and say in your answer that ${connection} was skipped and that the owner can allow it on the ${connection} card in Assistant settings with "May receive what the Assistant has read".`,
      ].join(" ");
    },
  };
}
