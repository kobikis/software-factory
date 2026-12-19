import type { RunView } from "@software-factory/foreman";
import { clockTime, mcpCallText } from "@software-factory/foreman/client";
import { cn } from "@/lib/utils";

/**
 * A Run's MCP connections (ADR-0023): the connections and tools it had when
 * it started, each Ask tool marked, then its MCP calls as the sandbox
 * gateway reported them: the connection, the tool, its shortened arguments
 * and, unless the server answered, what came of it. Never a token or a result.
 */
export function RunMcp({ run, className }: { run: Pick<RunView, "mcpConnections" | "mcpCalls">; className?: string }) {
  const connections = run.mcpConnections ?? [];
  const calls = run.mcpCalls ?? [];
  if (connections.length === 0 && calls.length === 0) return null;
  return (
    <div className={cn("flex flex-col gap-1 text-xs text-muted-foreground", className)}>
      {connections.length > 0 && (
        <section aria-label="MCP connections" className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span>MCP connections:</span>
          <ul className="m-0 flex list-none flex-wrap gap-x-3 p-0">
            {connections.map((connection) => (
              <li key={connection.name}>
                <span className="font-mono text-foreground/85">{connection.name}</span> (
                {connection.tools.map((tool, index) => (
                  <span key={tool.name}>
                    {index > 0 && ", "}
                    <span className="font-mono">{tool.name}</span>
                    {tool.switch === "ask" && " · Ask"}
                  </span>
                ))}
                )
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="MCP calls">
        {calls.length === 0 ? (
          <p className="m-0">MCP calls: none yet.</p>
        ) : (
          <>
            <p className="m-0">MCP calls:</p>
            <ol className="m-0 list-none p-0 font-mono">
              {calls.map((call, index) => (
                <li key={index} className="grid grid-cols-[64px_minmax(0,1fr)] gap-3">
                  <time dateTime={call.at}>{clockTime(call.at, { seconds: true })}</time>
                  <span className="break-words text-foreground/85">
                    {call.connection} · {mcpCallText(call)}
                  </span>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
    </div>
  );
}
