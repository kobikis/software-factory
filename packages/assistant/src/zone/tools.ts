import { tool, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z, type ZodRawShape } from "zod";
import { NotConnectedError, type Connectors } from "./connectors.ts";
import { recall, type AssistantMemory } from "./memory.ts";
import type { WebPage } from "./web-fetch.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AssistantTool = SdkMcpToolDefinition<any>;

/** The in-process MCP server the Assistant's tools are served from; the model sees them as `mcp__assistant__<name>`. */
export const ASSISTANT_TOOL_SERVER = "assistant";

/**
 * The Assistant's tools that read untrusted content: the owner's mail,
 * calendar and Drive, and the web. A Task that used one is remembered as
 * "from external content", since what it read could have steered it.
 */
export const EXTERNAL_CONTENT_TOOLS: readonly string[] = ["web_fetch", "gmail_search", "calendar_events", "drive_search", "drive_read"];

export interface AssistantToolbox {
  readonly connectors: Connectors;
  readonly memory: AssistantMemory;
  /** Reads one public web page (`fetchPublicPage` over main.ts's transport). Without it, no `web_fetch` tool. */
  readonly web?: (url: string) => Promise<WebPage>;
}

/** A tool that only looks things up (ADR-0004), as the Agent SDK serves it. */
function lookupTool<Shape extends ZodRawShape>(
  name: string,
  description: string,
  shape: Shape,
  handler: Parameters<typeof tool<Shape>>[3],
): AssistantTool {
  const definition = tool(name, description, shape, handler, {
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  });
  // The SDK's tool list is typed loosely; each tool's own input type stays checked above.
  return definition as unknown as AssistantTool;
}

function json(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

/**
 * Runs a lookup; a failure comes back to the model as an error result rather
 * than ending the Task. A connector that isn't connected says so plainly, so
 * the model can tell the owner instead of reading it as "no results".
 */
async function lookup(run: () => Promise<unknown>) {
  try {
    return json(await run());
  } catch (error) {
    if (error instanceof NotConnectedError) return { content: [{ type: "text" as const, text: error.message }] };
    return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] };
  }
}

/**
 * The tools the Assistant's model may call beyond web research: read-only
 * lookups in the owner's Gmail, Calendar and Drive, and recall from its own
 * private memory. None of them sends, creates or changes anything.
 */
export function assistantTools({ connectors, memory, web }: AssistantToolbox): readonly AssistantTool[] {
  return [
    ...(web === undefined
      ? []
      : [
          lookupTool(
            "web_fetch",
            "Read one page on the public web (read-only) by its http(s) URL. Pages on this machine, the local network or the tailnet are refused.",
            { url: z.string().describe("The page's http or https URL.") },
            (args) => lookup(() => web(args.url)),
          ),
        ]),
    lookupTool(
      "gmail_search",
      "Search the owner's Gmail (read-only). Returns sender, subject, snippet and time of each match, newest first.",
      {
        query: z.string().optional().describe("Words to look for, in Gmail search syntax."),
        unread_only: z.boolean().optional(),
        since: z.string().optional().describe("ISO-8601: only mail received from then on."),
        limit: z.number().int().min(1).max(50).optional(),
      },
      (args) =>
        lookup(() =>
          connectors.mail.search({
            ...(args.query !== undefined && { text: args.query }),
            ...(args.unread_only !== undefined && { unreadOnly: args.unread_only }),
            ...(args.since !== undefined && { since: args.since }),
            ...(args.limit !== undefined && { limit: args.limit }),
          }),
        ),
    ),
    lookupTool(
      "calendar_events",
      "List the owner's calendar events that start between two times (read-only), soonest first.",
      { from: z.string().describe("ISO-8601 start of the range."), to: z.string().describe("ISO-8601 end of the range.") },
      (args) => lookup(() => connectors.calendar.events({ from: new Date(args.from).toISOString(), to: new Date(args.to).toISOString() })),
    ),
    lookupTool(
      "drive_search",
      "Search the owner's Google Drive by name or content (read-only), most recently changed first.",
      {
        query: z.string().optional(),
        modified_since: z.string().optional().describe("ISO-8601: only files changed from then on."),
        limit: z.number().int().min(1).max(50).optional(),
      },
      (args) =>
        lookup(() =>
          connectors.drive.search({
            ...(args.query !== undefined && { text: args.query }),
            ...(args.modified_since !== undefined && { modifiedSince: args.modified_since }),
            ...(args.limit !== undefined && { limit: args.limit }),
          }),
        ),
    ),
    lookupTool(
      "drive_read",
      "Read the text of one Drive file (read-only), by the id drive_search returned.",
      { file_id: z.string() },
      (args) => lookup(async () => ({ text: await connectors.drive.read(args.file_id) })),
    ),
    lookupTool(
      "memory_recall",
      "Recall the owner's earlier Assistant Tasks and their answers that match some words, best match first.",
      { query: z.string(), limit: z.number().int().min(1).max(20).optional() },
      (args) => lookup(() => recall(memory, args.query, args.limit)),
    ),
  ];
}
