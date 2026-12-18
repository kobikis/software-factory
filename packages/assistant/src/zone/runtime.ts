import { join } from "node:path";
import type { AttachmentKind, AttachmentMimeType, TaskCost, TaskEarlierTurns, TaskMcpConnection, TaskProgress, TaskSkills, TaskTrackedSeries } from "../protocol.ts";
import type { GitHubConnector } from "./github-connector.ts";
import type { GitHubNotificationsConnector } from "./github-notifications.ts";
import type { McpCaller } from "./mcp-gateway.ts";
import type { RememberedTask } from "./memory.ts";
import type { WebPage } from "../web-fetch.ts";

/**
 * What the model may look things up in for one Task: the owner's GitHub
 * (read-only), its MCP connections' tools, its own memory, and the public web. Each
 * Task gets its own, so the access log knows which Task every lookup was for.
 */
export interface Lookups {
  /** The owner's GitHub, read-only. Without it, no GitHub tools. */
  readonly github?: GitHubConnector | undefined;
  /** The owner's GitHub notifications, read-only. Without them, no `github_notifications` tool. */
  readonly githubNotifications?: GitHubNotificationsConnector | undefined;
  /** The remembered Tasks that best match some words (memory.ts, `recall`). */
  readonly recall: (query: string, limit?: number) => Promise<readonly RememberedTask[]>;
  /**
   * The owner's Assistant notes that best match some words, in titles, bodies,
   * captions and attachment file names: at most 5, best match first (notes.ts, `recallNotes`). Read
   * only: nothing a Task reaches creates, changes or deletes a note
   * (ADR-0021). Without it, no `note_recall` tool.
   */
  readonly recallNotes?: ((query: string) => Promise<readonly RecalledNote[]>) | undefined;
  /**
   * An Order's status as the factory tells it (spec #175): the Order with this
   * id (or its first characters), or the latest open one. Text only; it asks
   * the factory, which only reads. Without it, no `order_status` tool.
   */
  readonly orderStatus?: ((orderId?: string) => Promise<string>) | undefined;
  /**
   * The owner's MCP connections this Task may use, each with its pinned On
   * tools, as the factory sent them with the Task (ADR-0017). Only the Claude
   * runtime offers them (tools.ts, `mcpTools`). Without them, no MCP tools.
   */
  readonly mcpTools?: readonly TaskMcpConnection[] | undefined;
  /**
   * Calls one of those tools through the Assistant gateway's `/mcp/<name>`
   * route (mcp-gateway.ts), which checks it again. Watched by the access log
   * and marking the Task as having read external content.
   */
  readonly callMcp?: McpCaller | undefined;
  /**
   * Proposes a call to one of the Task's Ask tools to the owner (ADR-0017):
   * the connection, the tool and the exact arguments, carried by the Task's
   * report as an outbound action. Nothing is called. Returns what the model
   * is told: that it went to the owner and won't run now, or why it wasn't
   * proposed (arguments over 3,000 characters as JSON, or not an Ask tool of
   * the Task's).
   */
  readonly proposeMcp?: ((connection: string, tool: string, args: { readonly [key: string]: unknown }) => string) | undefined;
  /** Reads one public web page (`fetchPublicPage` over main.ts's transport). Without it, no `web_fetch` tool. */
  readonly web?: ((url: string) => Promise<WebPage>) | undefined;
  /**
   * Tells the Task it read untrusted content (GitHub, an MCP tool's answer or
   * the web), so what it remembers of the Task is marked as coming from
   * external content. Its lookups and `web` already say so when used; a
   * runtime calls this for what doesn't go through them, such as web search.
   */
  readonly readExternal?: (() => void) | undefined;
  /**
   * Tells the Task a web search its runtime ran itself (Claude Code's
   * WebSearch) is done: the query, and how many hits came back or that it
   * failed. The access log records it like the other lookups.
   */
  readonly searchedWeb?: ((search: WebSearchDone) => void) | undefined;
  /**
   * The Skills the owner gave it for this Task, as a read-only plugin: it
   * loads one when it fits, and may read files there and nowhere else.
   * Without them, no Skills and no files at all.
   */
  readonly skills?: TaskSkills | undefined;
  /**
   * Tells the Task its model loaded one of `skills`, by name, with the Skill
   * tool: the Task's Skills used. A runtime calls it for each load.
   */
  readonly loadedSkill?: ((name: string) => void) | undefined;
  /**
   * An earlier Task of the Task's conversation read the owner's private data,
   * which its context now holds (ADR-0017): the Task starts as having read it,
   * so its closing MCP On tools, and the local model's web, are closed from
   * the start (private-reads.ts).
   */
  readonly privateBefore?: true | undefined;
  /**
   * The owner's facts and standing instructions, in their order (facts.ts):
   * not a lookup but the end of the system prompt, after the factory's own
   * rules (`factsPrompt`). Not a private read (ADR-0017).
   */
  readonly facts?: readonly string[] | undefined;
  /**
   * Tells the Task what it is doing as it works (task-steps.ts): each tool
   * call as a step, by its name and arguments, never its result, or the
   * checklist the model keeps (TodoWrite). A runtime calls it as it goes.
   */
  readonly progressed?: ((progress: TaskProgress) => void) | undefined;
  /** Tells the Task it made TASK_LOOKUP_CAP lookups and its next call was refused. A runtime calls it at most once. */
  readonly stoppedLooking?: (() => void) | undefined;
  /**
   * Tells the Task that a call to one of this MCP connection's On tools was
   * refused because the Task had read private data (private-reads.ts): the
   * factory adds a line under the answer saying it was skipped (#257).
   */
  readonly skippedMcp?: ((connection: string) => void) | undefined;
  /**
   * Set on a schedule's run only (spec #261), empty when it tracks nothing
   * yet: the values the schedule tracks, with their latest points. Not a
   * lookup: the runtime adds TRACKED_INSTRUCTIONS and `trackedPrompt` to the
   * system prompt (tracked.ts). Without it, neither.
   */
  readonly tracked?: readonly TaskTrackedSeries[] | undefined;
}

/**
 * An Attachment as a runtime gets it: one of the Task's own (the owner sent
 * it with the request), or one on a recalled note. The model sees an image
 * itself; of audio or video, only the name and the caption, so those never
 * reach a model.
 */
export interface TaskAttachment {
  /** The file's original name. */
  readonly name: string;
  readonly mimeType: AttachmentMimeType;
  readonly kind: AttachmentKind;
  /** The owner's words about it; may be empty. */
  readonly caption: string;
  /** The file itself. A recalled note's audio or video comes without it: no model gets those. */
  readonly bytes?: Uint8Array | undefined;
}

/** A note `note_recall` found: its title, its text, and its Attachments, each image with its bytes. */
export interface RecalledNote {
  readonly title: string;
  readonly body: string;
  readonly attachments: readonly TaskAttachment[];
  /** A list holding an item a Task added (spec #273): its words may come from untrusted content, so the Task that recalls it reads external content. Never shown to the model. */
  readonly external?: true;
}

/** One line per Attachment, as the model reads them: its name, kind and caption. */
export function attachmentLines(attachments: readonly TaskAttachment[]): string {
  return attachments.map(({ name, kind, caption }) => `- ${name} (${kind})${caption === "" ? "" : `: ${caption}`}`).join("\n");
}

/** What the model is told of the Task's Attachments, after the request: each one's name, kind and caption. */
export function withAttachments(text: string, attachments: readonly TaskAttachment[]): string {
  if (attachments.length === 0) return text;
  return `${text}\n\nThe owner attached (you see images; of audio or video, only the name and caption):\n${attachmentLines(attachments)}`;
}

/** Only the images: what a model that sees images gets the bytes of. */
export const imagesOf = (attachments: readonly TaskAttachment[]): (TaskAttachment & { readonly bytes: Uint8Array })[] =>
  attachments.filter((attachment): attachment is TaskAttachment & { readonly bytes: Uint8Array } => attachment.kind === "image" && attachment.bytes !== undefined);

/** A web search the runtime ran: its query, and how many hits came back, or that it failed. */
export interface WebSearchDone {
  readonly query: string;
  readonly results: number;
  readonly failed?: true;
}

/** Claude Code's config folder for the Assistant (its CLAUDE_CONFIG_DIR), in the Assistant's data folder. */
export function claudeConfigDir(dataDir: string): string {
  return join(dataDir, "claude");
}

/**
 * Where Claude Code keeps session transcripts under that folder. The
 * Assistant keeps none now (`persistSession: false`); Forget everything
 * deletes any an earlier version left, since they hold what Tasks read.
 */
export function claudeTranscripts(dataDir: string): string {
  return join(claudeConfigDir(dataDir), "projects");
}

/**
 * The model behind the Assistant. It does read-only research: it may look
 * things up, but has no shell, no files and nothing that sends, creates or
 * changes anything (ADR-0004).
 */
export interface AssistantRuntime {
  /**
   * Researches the owner's request and returns the answer for the owner,
   * looking things up only through `lookups`. Reports the Task's Cost so far,
   * in total, as it learns it. Throws with a reason the owner can read when
   * the Task can't be done. `attachments` are the files the owner sent with
   * the request: the model sees each image, and only the name and caption of
   * audio or video. `earlier` are the earlier turns of the conversation the
   * request continues: the model reads them before it (conversation.ts).
   */
  research(text: string, reportCost: (cost: TaskCost) => void, lookups: Lookups, attachments?: readonly TaskAttachment[], earlier?: TaskEarlierTurns): Promise<string>;
}
