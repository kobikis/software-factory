import { tool, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z, type ZodRawShape } from "zod";
import { mcpResultText } from "../gateway-protocol.ts";
import { lookupsWhere, mcpServerToolName } from "../protocol.ts";
import { NotConnectedError } from "./not-connected.ts";
import { imagesOf, type Lookups } from "./runtime.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AssistantTool = SdkMcpToolDefinition<any>;

/** The in-process MCP server the Assistant's tools are served from; the model sees them as `mcp__assistant__<name>`. */
export const ASSISTANT_TOOL_SERVER = "assistant";

/**
 * The Assistant's own tools that read untrusted content (protocol.ts,
 * LOOKUP_TOOLS): the owner's GitHub, and the web. A Task
 * that used one is remembered as "from external content", since what it
 * read could have steered it.
 */
export const EXTERNAL_CONTENT_TOOLS: readonly string[] = lookupsWhere((kind) => kind.external && kind.runtime !== true && kind.mcp !== true);

/** What the tools look things up in: one Task's lookups, which the access log watches (access-log.ts). */
export type AssistantToolbox = Lookups;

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
 * lookups in the owner's GitHub, an Order's status
 * from the factory, and recall from its own private memory. None of them
 * sends, creates or changes anything.
 */
export function assistantTools({ github, githubNotifications, recall, recallNotes, web, orderStatus }: AssistantToolbox): readonly AssistantTool[] {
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
    ...(github === undefined
      ? []
      : [
          lookupTool(
            "github_search",
            "Search the owner's GitHub issues and pull requests (read-only) with GitHub's search syntax, e.g. `repo:owner/name is:open`. Returns repo, number, title, state, author and link, most recently updated first.",
            {
              query: z.string().describe("Words and GitHub search qualifiers, e.g. `repo:owner/name author:login label:bug`."),
              kind: z.enum(["issue", "pr"]).optional().describe("Only issues, or only pull requests; both when left out."),
              state: z.enum(["open", "closed"]).optional(),
              limit: z.number().int().min(1).max(50).optional(),
            },
            (args) =>
              lookup(() =>
                github.search({
                  text: args.query,
                  ...(args.kind !== undefined && { kind: args.kind }),
                  ...(args.state !== undefined && { state: args.state }),
                  ...(args.limit !== undefined && { limit: args.limit }),
                }),
              ),
          ),
          lookupTool(
            "github_read",
            "Read one of the owner's GitHub issues or pull requests (read-only): title, state, author, body and its latest comments, and for a pull request its branch, reviews, a summary of its checks naming each failed one, and its changed files by name. Long text is cut short.",
            {
              repo: z.string().describe("The repo, as owner/name."),
              number: z.number().int().min(1).describe("The issue or pull request number."),
            },
            (args) => lookup(() => github.read({ repo: args.repo, number: args.number })),
          ),
          lookupTool(
            "github_file",
            "Read a text file, or list a folder, in one of the owner's GitHub repos (read-only), on its default branch or at a branch, tag or commit. Long files are cut short; binary files and files over 1 MB are refused.",
            {
              repo: z.string().describe("The repo, as owner/name."),
              path: z.string().optional().describe("A file or folder path, e.g. `src/index.ts`; the top folder when left out."),
              ref: z.string().optional().describe("A branch, tag or commit; the default branch when left out."),
            },
            (args) =>
              lookup(() => github.file({ repo: args.repo, ...(args.path !== undefined && { path: args.path }), ...(args.ref !== undefined && { ref: args.ref }) })),
          ),
          lookupTool(
            "github_ci",
            "Report CI for a pull request or a branch in one of the owner's GitHub repos (read-only): its check runs, workflow runs and commit statuses, the overall result (failure, pending, success or none) and each failed one's name and link.",
            {
              repo: z.string().describe("The repo, as owner/name."),
              pr: z.number().int().min(1).optional().describe("A pull request number: its latest commit."),
              ref: z.string().optional().describe("A branch, tag or commit, instead of a pull request; the default branch when neither is given."),
            },
            (args) => lookup(() => github.ci({ repo: args.repo, ...(args.pr !== undefined && { pr: args.pr }), ...(args.ref !== undefined && { ref: args.ref }) })),
          ),
        ]),
    ...(githubNotifications === undefined
      ? []
      : [
          lookupTool(
            "github_notifications",
            "List the owner's unread GitHub notifications (read-only): why each reached them (review_requested, mention, assign, comment…), the repo, the title and a link, newest first. It never marks anything read.",
            { limit: z.number().int().min(1).max(50).optional() },
            (args) => lookup(() => githubNotifications.unread(args.limit)),
          ),
        ]),
    ...(orderStatus === undefined
      ? []
      : [
          lookupTool(
            "order_status",
            "Read the status of one of the owner's factory Orders (read-only): what works now, what waits on the owner (with how long and where to answer), and which Tickets come next and what each waits for. Give an Order's id, or its first 8 characters; leave it out for the latest open Order. It can't decide or change anything.",
            { order_id: z.string().optional().describe("The Order's id, or its first characters; the latest open Order when left out.") },
            async (args) => {
              try {
                return { content: [{ type: "text" as const, text: await orderStatus(args.order_id) }] };
              } catch (error) {
                return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] };
              }
            },
          ),
        ]),
    lookupTool(
      "memory_recall",
      "Recall the owner's earlier Assistant Tasks and their answers that match some words, best match first.",
      { query: z.string(), limit: z.number().int().min(1).max(20).optional() },
      (args) => lookup(() => recall(args.query, args.limit)),
    ),
    ...(recallNotes === undefined
      ? []
      : [
          lookupTool(
            "note_recall",
            "Find the owner's own notes that match some words, in their titles, text, and attachments' captions and file names: at most 5, best match first. Each comes with its title, its text, and each attachment's name, kind (image, audio or video) and caption; each image comes after them, in order.",
            { query: z.string().describe("Words to look for.") },
            // The notes as text, then each image as image content; audio and video only by name and caption.
            async (args) => {
              let found: Awaited<ReturnType<typeof recallNotes>> = [];
              const answer = await lookup(async () => {
                found = await recallNotes(args.query);
                return found.map(({ title, body, attachments }) => ({ title, body, attachments: attachments.map(({ name, kind, caption }) => ({ name, kind, caption })) }));
              });
              const images = imagesOf(found.flatMap((note) => note.attachments));
              return { ...answer, content: [...answer.content, ...images.map(({ mimeType, bytes }) => ({ type: "image" as const, data: Buffer.from(bytes).toString("base64"), mimeType }))] };
            },
          ),
        ]),
  ];
}

export { MCP_RESULT_LIMIT, mcpResultText } from "../gateway-protocol.ts";

/**
 * A pinned input schema as the Agent SDK serves it: a Zod object that takes
 * any arguments (the server checks its own), carrying the pinned JSON
 * Schema as its metadata, which is what tools/list hands the model, word for
 * word. An `id` would register the schema globally in Zod, so it is left out.
 */
function pinnedSchema(inputSchema: { readonly [key: string]: unknown }) {
  const { id: _id, ...schema } = inputSchema;
  return z.looseObject({}).meta(schema as Record<string, unknown>);
}

/**
 * The Task's MCP tools (ADR-0017): each pinned On and Ask tool of each connection
 * the factory sent with the Task, as `<connection>__<tool>` on the
 * Assistant's own server (the model sees `mcp__assistant__<connection>__<tool>`),
 * with the pinned description and input schema. A call goes to the
 * Assistant gateway's `/mcp/<name>` route through `callMcp`; its answer is
 * text only and capped (`mcpResultText`). An Ask tool's call never gets
 * here: canUseTool turns it into a proposal (agent-sdk-runtime.ts), and its
 * handler refuses rather than call anything. Only the Claude runtime offers
 * them: never the local model, never a heartbeat.
 */
export function mcpTools({ mcpTools: connections, callMcp }: AssistantToolbox): readonly AssistantTool[] {
  if (connections === undefined || callMcp === undefined) return [];
  return connections.flatMap((connection) =>
    connection.tools.map((pinned): AssistantTool => ({
      name: mcpServerToolName(connection.name, pinned.name),
      description: pinned.description ?? "",
      inputSchema: pinnedSchema(pinned.inputSchema) as never,
      annotations: { openWorldHint: true },
      handler: async (args: Record<string, unknown>) => {
        if (pinned.switch === "ask") {
          return { isError: true, content: [{ type: "text" as const, text: `${pinned.name} on ${connection.name} runs only once the owner approves a call to it, and never from here.` }] };
        }
        try {
          const answer = await callMcp(connection.name, pinned.name, args ?? {});
          return { ...(answer.isError && { isError: true }), content: [{ type: "text" as const, text: mcpResultText(answer) }] };
        } catch (error) {
          if (error instanceof NotConnectedError) return { content: [{ type: "text" as const, text: error.message }] };
          return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] };
        }
      },
    })),
  );
}
