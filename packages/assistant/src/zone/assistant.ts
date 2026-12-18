import { holdChatAttachments } from "./chat-attachments.ts";
import { mcpArgumentsProblem, type McpProposedCall } from "../gateway-protocol.ts";
import {
  isFactRequest,
  isNoteRequest,
  parseToAssistant,
  type AccessLogRequestMessage,
  type AssistantFact,
  type FactRequestMessage,
  type CountUnreadMailMessage,
  type FromAssistant,
  type HeartbeatMessage,
  type MemoryRequestMessage,
  type NoteRequestMessage,
  type StartTaskMessage,
  type TaskCost,
  type TaskProgress,
} from "../protocol.ts";
import { checkWatches } from "./watch-checks.ts";
import { InMemoryAccessLog, recordApprovedMcpCall, watchLookups, watchMcpReads, type AccessContext, type AccessLog } from "./access-log.ts";
import { NO_GITHUB, type GitHubConnector } from "./github-connector.ts";
import type { GitHubNotificationsConnector } from "./github-notifications.ts";
import { withoutAnswerBlocks } from "./answer-blocks.ts";
import type { AssistantFacts } from "./facts.ts";
import { heartbeat } from "./heartbeat.ts";
import { listMemory, recall, type AssistantMemory } from "./memory.ts";
import { listNotes, recallNotes, type AssistantNotes } from "./notes.ts";
import { MCP_GATEWAY_DOWN, type McpCaller } from "./mcp-gateway.ts";
import { privateReads } from "./private-reads.ts";
import { MCP_READS_GATEWAY_DOWN, type McpReads } from "./mcp-reads.ts";
import { createOutbox, noConnectorPerformer, type ActionPerformer } from "./outbound.ts";
import type { AssistantRuntime, Lookups } from "./runtime.ts";
import type { WebPage } from "../web-fetch.ts";

/** A skip check counts at most this many unread messages: enough to tell some from none. */
const MAIL_COUNT_LIMIT = 50;

export interface AssistantOptions {
  readonly runtime: AssistantRuntime;
  readonly memory: AssistantMemory;
  /** The owner's Assistant notes, apart from the memory. Without them, note requests fail and there is no `note_recall`. */
  readonly notes?: AssistantNotes;
  /** The owner's facts and standing instructions (facts.ts), sent with every Task. Without them, fact requests fail and Tasks get none. */
  readonly facts?: AssistantFacts;
  /** Where a Task's chat attachments are kept while it runs, each Task's in its own folder, deleted when it ends. Without it they are held in memory only. */
  readonly chatAttachmentsDir?: string;
  /** The owner's GitHub, read-only. By default it isn't connected. */
  readonly github?: GitHubConnector;
  /**
   * The owner's GitHub notifications, read-only: what the model lists with
   * github_notifications and the heartbeat reads for review requests and
   * mentions. Left out while GitHub isn't connected at all.
   */
  readonly githubNotifications?: GitHubNotificationsConnector;
  /** Reads one public web page. Without it, the model has no `web_fetch`. */
  readonly web?: (url: string) => Promise<WebPage>;
  /**
   * Calls an MCP connection's tool through the Assistant gateway (ADR-0017),
   * for the tools the factory sends with a Task. By default every call says
   * the gateway is down: nothing reaches a server any other way.
   */
  readonly mcp?: McpCaller;
  /**
   * The model-free reads of the owner's mail and calendar (spec #225), for
   * the heartbeat, the digest and a schedule's skip check: through the
   * owner's MCP connections to Google's Gmail and Calendar servers, by the
   * gateway. By default the gateway is down, and neither is connected.
   */
  readonly mcpReads?: McpReads;
  /** Where every lookup is recorded, shape only (access-log.ts). By default, in memory. */
  readonly accessLog?: AccessLog;
  readonly now: () => Date;
  /** Sends a message back to the factory. */
  readonly send: (message: FromAssistant) => void;
  /** Carries out actions the owner approved. By default none can be: the connectors are read-only. */
  readonly performer?: ActionPerformer;
  /** How long `order_status` waits for the factory's answer. By default 15 seconds. */
  readonly orderStatusTimeoutMs?: number;
}

/** How long `order_status` waits for the factory's answer by default. */
const ORDER_STATUS_TIMEOUT_MS = 15_000;

/**
 * A Task's lookups that call `readExternal` whenever the Task reads untrusted
 * content: the owner's GitHub, a web page or an MCP tool's answer (and, through
 * `readExternal`, anything a runtime reads otherwise, such as web search).
 * Its own memory is external only where what it recalls was: a recalled Task
 * marked "from external content" carries the mark to this one. Each call
 * still goes through `lookups`, so the access log watches it as before.
 */
function readingExternal(lookups: Lookups, readExternal: () => void): Lookups {
  const { web, recall, recallNotes, searchedWeb, github, githubNotifications, callMcp } = lookups;
  const reading =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      readExternal();
      return run(...args);
    };
  return {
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
    web: web === undefined ? undefined : reading((url: string) => web(url)),
    // What an MCP server answers was written by a third party.
    callMcp: callMcp === undefined ? undefined : reading((connection: string, tool: string, args: { readonly [key: string]: unknown }) => callMcp(connection, tool, args)),
    searchedWeb(search) {
      readExternal();
      searchedWeb?.(search);
    },
    async recall(query, limit) {
      const tasks = await recall(query, limit);
      if (tasks.some((task) => task.external === true)) readExternal();
      return tasks;
    },
    // A note is the owner's own words (ADR-0021), but a list item a Task added may have come from mail or a web page (spec #273).
    ...(recallNotes !== undefined && {
      async recallNotes(query: string) {
        const notes = await recallNotes(query);
        if (notes.some((note) => note.external === true)) readExternal();
        return notes;
      },
    }),
    readExternal,
  };
}

/**
 * A Task's proposals of calls to its Ask tools (ADR-0017): `propose` checks
 * the call is to a tool the factory gave the Task at Ask and that its
 * arguments fit one proposal, keeps it with its exact arguments, and says
 * what the model is told. Nothing is called.
 */
function mcpProposals(task: StartTaskMessage) {
  const calls: McpProposedCall[] = [];
  return {
    calls,
    propose(connection: string, tool: string, args: { readonly [key: string]: unknown }): string {
      const asks = task.mcp?.find((candidate) => candidate.name === connection)?.tools.some((candidate) => candidate.name === tool && candidate.switch === "ask");
      if (asks !== true) return `${tool} on ${connection} isn't a tool this Task may propose a call to, so nothing was proposed.`;
      const problem = mcpArgumentsProblem(args);
      if (problem !== undefined) return problem;
      calls.push({ connection, tool, arguments: JSON.parse(JSON.stringify(args)) as McpProposedCall["arguments"] });
      return [
        `The call to ${tool} on ${connection} was proposed to the owner for approval, with exactly these arguments. It won't run now, and you won't see its result.`,
        "Don't call it again: say in your answer that it waits for the owner's approval in their Inbox.",
      ].join(" ");
    },
  };
}

/**
 * The Assistant inside its own trust zone (ADR-0004). It takes Tasks from the
 * factory, does read-only research on them, remembers them privately and
 * reports back the answer and the Cost. On each heartbeat it checks the
 * owner's mail and calendar (through their MCP connections) and GitHub for
 * the digest and for anything urgent. Every lookup it makes goes in its access log, which the factory may read (entries only,
 * never contents) or clear. Anything it would do outside itself, and any
 * Order it would start, goes back as a proposal for the owner; an action is
 * carried out only once the owner approves it. Anything else the factory
 * sends is refused.
 */
export function createAssistant({
  runtime,
  memory,
  notes,
  facts,
  chatAttachmentsDir,
  github = NO_GITHUB,
  githubNotifications,
  web,
  mcp = MCP_GATEWAY_DOWN,
  mcpReads = MCP_READS_GATEWAY_DOWN,
  accessLog = new InMemoryAccessLog(),
  now,
  send,
  performer = noConnectorPerformer,
  orderStatusTimeoutMs = ORDER_STATUS_TIMEOUT_MS,
}: AssistantOptions) {
  const outbox = createOutbox(send, performer);
  const lookups: Lookups = {
    github,
    githubNotifications,
    recall: (query, limit) => recall(memory, query, limit),
    ...(notes !== undefined && { recallNotes: (query: string) => recallNotes(notes, query) }),
    web,
    callMcp: mcp,
  };
  const watched = (context: AccessContext, extra: Partial<Lookups> = {}) => watchLookups({ ...lookups, ...extra }, accessLog, context, now);

  // The factory's answers to order_status, by request id: text only (protocol.ts, OrderStatusAnswered).
  const statusAsks = new Map<string, (text: string) => void>();
  let statusAskCount = 0;
  /** A Task's `order_status`: asks the factory, which only reads, and waits for its text. */
  const orderStatusFor =
    (taskId: string) =>
    (orderId?: string): Promise<string> => {
      statusAskCount += 1;
      const requestId = `${taskId}:status:${statusAskCount}`;
      return new Promise<string>((resolve) => {
        const timer = setTimeout(() => {
          statusAsks.delete(requestId);
          resolve("The factory didn't answer with the Order's status in time.");
        }, orderStatusTimeoutMs);
        statusAsks.set(requestId, (text) => {
          clearTimeout(timer);
          statusAsks.delete(requestId);
          resolve(text);
        });
        const wanted = orderId?.trim();
        send({ type: "OrderStatusAsked", taskId, requestId, ...(wanted !== undefined && wanted !== "" && { orderId: wanted }) });
      });
    };

  // One heartbeat at a time: each reads what earlier ones reported before it remembers its own, so overlapping
  // heartbeats (the factory doesn't wait for one before the next) would report the same urgent news twice.
  let heartbeats: Promise<void> = Promise.resolve();
  function onHeartbeat(message: HeartbeatMessage): Promise<void> {
    heartbeats = heartbeats.then(() => beat(message));
    return heartbeats;
  }

  async function beat(message: HeartbeatMessage): Promise<void> {
    try {
      const forHeartbeat = watched({ source: "heartbeat", sourceId: message.heartbeatId });
      const forDigest = watched({ source: "digest", sourceId: message.heartbeatId });
      // Mail and the calendar through the owner's MCP connections to Google (spec #225).
      const connectors = watchMcpReads(mcpReads, accessLog, { source: "heartbeat", sourceId: message.heartbeatId }, now);
      const outcome = await heartbeat(message, {
        connectors,
        digestConnectors: watchMcpReads(mcpReads, accessLog, { source: "digest", sourceId: message.heartbeatId }, now),
        githubNotifications: forHeartbeat.githubNotifications,
        digestGitHubNotifications: forDigest.githubNotifications,
        memory,
      });
      // The owner's watches (spec #262): checked with no model, through the same reads as the heartbeat.
      const watchFindings =
        message.watches === undefined || message.watches.length === 0
          ? undefined
          : await checkWatches(message.watches, { ...connectors, githubNotifications: forHeartbeat.githubNotifications }, new Date(message.at));
      send({ type: "HeartbeatReported", heartbeatId: message.heartbeatId, ...outcome, ...(watchFindings && { watched: watchFindings }) });
    } catch (error) {
      send({ type: "HeartbeatFailed", heartbeatId: message.heartbeatId, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Reads or clears the access log for the factory: entries only, never what a lookup read. */
  async function onAccessLog({ type, requestId }: AccessLogRequestMessage): Promise<void> {
    try {
      if (type === "ReadAccessLog") send({ type: "AccessLogRead", requestId, entries: await accessLog.entries() });
      else send({ type: "AccessLogCleared", requestId, removed: await accessLog.clear() });
    } catch (error) {
      send({ type: "AccessLogFailed", requestId, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  /**
   * A schedule's skip check: unread mail from a sender and/or with some words, counted without the model,
   * through the owner's Gmail MCP connection (spec #225). It is in the access log too: one search_threads
   * call for the schedule, with how many matched. Not connected, it fails, and the factory lets the run go ahead.
   */
  async function onCount(message: CountUnreadMailMessage): Promise<void> {
    try {
      const { mail } = watchMcpReads(mcpReads, accessLog, { source: "schedule", sourceId: message.countId }, now);
      const unread = await mail.search({
        unreadOnly: true,
        limit: MAIL_COUNT_LIMIT,
        ...(message.from !== undefined && { from: message.from }),
        ...(message.matching !== undefined && { text: message.matching }),
      });
      send({ type: "UnreadMailCounted", countId: message.countId, count: unread.filter((found) => found.unread).length });
    } catch (error) {
      send({ type: "UnreadMailCountFailed", countId: message.countId, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  /** The owner reviews the memory: a page of it, or forgetting, or pausing. Only what was asked for goes back. */
  async function onMemory(message: MemoryRequestMessage): Promise<void> {
    const { requestId } = message;
    try {
      if (message.type === "ListMemory") {
        const page = await listMemory(memory, message);
        send({ type: "MemoryListed", requestId, ...page, paused: await memory.paused() });
        return;
      }
      let forgotten = 0;
      if (message.type === "ForgetMemory") forgotten = await memory.forget(message.entryId);
      // Forget everything forgets the owner's facts too; Pause memory doesn't touch them.
      if (message.type === "ForgetAllMemory") forgotten = (await memory.forgetAll()) + ((await facts?.clear()) ?? 0);
      if (message.type === "PauseMemory") await memory.setPaused(message.paused);
      send({ type: "MemoryChanged", requestId, forgotten, paused: await memory.paused() });
    } catch (error) {
      send({ type: "MemoryRequestFailed", requestId, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  /**
   * The owner works on their notes (ADR-0021): outside any Task, and only from
   * the factory. Forget and Pause memory never reach here.
   */
  async function onNotes(message: NoteRequestMessage): Promise<void> {
    const { requestId } = message;
    try {
      if (notes === undefined) throw new Error("The Assistant keeps no notes here.");
      const noteStore = notes;
      switch (message.type) {
        case "ListNotes":
          return send({ type: "NotesListed", requestId, ...(await listNotes(noteStore, message)) });
        case "GetNote":
          return send({ type: "NoteAnswered", requestId, note: await noteStore.get(message.noteId) });
        case "CreateNote":
          return send({ type: "NoteAnswered", requestId, note: await noteStore.create(message) });
        case "UpdateNote": {
          const { title, body, captions } = message;
          const note = await noteStore.update(message.noteId, { ...(title !== undefined && { title }), ...(body !== undefined && { body }), ...(captions !== undefined && { captions }) });
          return send({ type: "NoteAnswered", requestId, note });
        }
        case "AddNoteAttachment": {
          const bytes = Buffer.from(message.data, "base64");
          return send({ type: "NoteAnswered", requestId, note: await noteStore.attach(message.noteId, { name: message.name, mimeType: message.mimeType, bytes }) });
        }
        case "RemoveNoteAttachment":
          return send({ type: "NoteAnswered", requestId, note: await noteStore.detach(message.noteId, message.attachmentId) });
        case "DeleteNote":
          return send({ type: "NoteDeleted", requestId, deleted: await noteStore.delete(message.noteId) });
        case "ListLists": {
          const lists = await noteStore.lists();
          return send({ type: "NotesListed", requestId, notes: lists, total: lists.length });
        }
        case "SaveList":
          return send({ type: "NoteAnswered", requestId, note: await noteStore.saveList(message) });
        case "ReadNoteAttachment": {
          const { attachment, bytes } = await noteStore.readAttachment(message.noteId, message.attachmentId);
          return send({ type: "NoteAttachmentRead", requestId, attachment, data: Buffer.from(bytes).toString("base64") });
        }
      }
    } catch (error) {
      send({ type: "NoteRequestFailed", requestId, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  /** The owner works on their facts, outside any Task and only from the factory: each request is answered with the whole list. */
  async function onFacts(message: FactRequestMessage): Promise<void> {
    const { requestId } = message;
    try {
      if (facts === undefined) throw new Error("The Assistant keeps no facts here.");
      let fact: AssistantFact | undefined;
      if (message.type === "AddFact") fact = await facts.add(message.text);
      if (message.type === "UpdateFact") fact = await facts.update(message.factId, message.text);
      if (message.type === "MoveFact") fact = await facts.move(message.factId, message.to);
      if (message.type === "DeleteFact") fact = await facts.remove(message.factId);
      send({ type: "FactsAnswered", requestId, facts: await facts.list(), ...(fact !== undefined && { factId: fact.id }) });
    } catch (error) {
      send({ type: "FactRequestFailed", requestId, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  /** The owner's facts for a Task's system prompt; none when they can't be read (the Task still runs, and the log says why). */
  async function factsForTask(): Promise<readonly string[]> {
    try {
      return (await facts?.list())?.map((fact) => fact.text) ?? [];
    } catch (error) {
      console.error("The Assistant couldn't read the owner's facts", error);
      return [];
    }
  }

  /** Says so to a message the zone couldn't read that waits for an answer, so the factory doesn't wait for one forever. */
  function notUnderstood(message: unknown): void {
    if (typeof message !== "object" || message === null) return;
    const { requestId, type } = message as Record<string, unknown>;
    if (typeof requestId !== "string" || requestId === "") return;
    send({ type: "RequestNotUnderstood", requestId, ...(typeof type === "string" && { requestType: type.slice(0, 100) }) });
  }

  return {
    /** Handles one message from the factory. Messages cross a process boundary, so nothing about them is trusted. */
    async handle(message: unknown): Promise<void> {
      const task = parseToAssistant(message);
      if (!task) return notUnderstood(message);
      if (task.type === "OrderStatusAnswered") return void statusAsks.get(task.requestId)?.(task.text);
      if (task.type === "Heartbeat") return onHeartbeat(task);
      if (task.type === "DecideAction") return outbox.decide(task);
      if (task.type === "RecordApprovedMcpCall") return recordApprovedMcpCall(accessLog, task.taskId, task.call, task.outcome, now);
      if (task.type === "CountUnreadMail") return onCount(task);
      if (task.type === "ReadAccessLog" || task.type === "ClearAccessLog") return onAccessLog(task);
      if (isNoteRequest(task)) return onNotes(task);
      if (isFactRequest(task)) return onFacts(task);
      if (task.type !== "StartTask") return onMemory(task);
      const at = now().toISOString();
      let cost: TaskCost | undefined;
      const reportCost = (latest: TaskCost) => {
        cost = latest;
        send({ type: "CostReported", taskId: task.taskId, cost: latest });
      };
      // An answer of the conversation's that was written after reading untrusted content is in this Task's context too.
      let external = task.earlier?.external === true || task.earlier?.turns.some((turn) => turn.external === true) === true;
      const readExternal = () => {
        external = true;
      };
      const privateBefore = task.earlier?.readPrivate === true ? { privateBefore: true as const } : {};
      // Whether the Task made its lookups and a further call was refused (task-steps.ts).
      // Set from the runtime's callback, so TypeScript can't see it change.
      let stoppedLooking = false as boolean;
      // The Task's Skills the model loaded, each once, in the order it first did.
      const skillsUsed = new Set<string>();
      // The MCP connections whose On tools were refused after a private read, each once.
      const skipped = new Set<string>();
      const proposals = mcpProposals(task);
      let files: Awaited<ReturnType<typeof holdChatAttachments>>;
      try {
        files = await holdChatAttachments(chatAttachmentsDir, task.taskId, task.attachments ?? []);
      } catch (error) {
        // The error names the Assistant's data path: it goes to the log, not to the chat.
        console.error("The Assistant couldn't keep a Task's attached files", error);
        return send({ type: "Failed", taskId: task.taskId, reason: "Couldn't keep the attached files." });
      }
      // A refused file starts no research: the owner is told why, and can send it again.
      if ("refused" in files) return send({ type: "Failed", taskId: task.taskId, reason: files.refused });
      let outcome: { result: string } | { failure: string };
      // Noting whether the Task reads the owner's private data, for its conversation's later turns (ADR-0017).
      const reads = privateReads({
        ...readingExternal(watched({ source: "task", sourceId: task.taskId }, { orderStatus: orderStatusFor(task.taskId) }), readExternal),
        ...privateBefore,
      });
      let remembered = false;
      try {
        // Watched by the access log, and marking the Task as having read external content when it reads GitHub, an MCP tool's answer or the web.
        const lookups = {
          ...reads.lookups,
          ...privateBefore,
          ...(task.skills !== undefined && task.skills.skills.length > 0 && { skills: task.skills, loadedSkill: (name: string) => void skillsUsed.add(name) }),
          // The pinned On and Ask tools of the owner's MCP connections, as the factory sent them with this Task.
          ...(task.mcp !== undefined && { mcpTools: task.mcp, proposeMcp: proposals.propose, skippedMcp: (connection: string) => void skipped.add(connection) }),
          // A schedule's run: the values it tracks so far (spec #261).
          ...(task.tracked !== undefined && { tracked: task.tracked }),
          // What it is doing as it works: names and arguments only, never what it found.
          progressed: (progress: TaskProgress) => send({ type: "Progressed", taskId: task.taskId, ...progress }),
          stoppedLooking: () => {
            stoppedLooking = true;
          },
          facts: await factsForTask(),
        };
        const research = await runtime.research(task.text, reportCost, lookups, files.attachments, task.earlier);
        outcome = { result: outbox.propose(task.taskId, research, proposals.calls) };
      } catch (error) {
        outcome = { failure: error instanceof Error ? error.message : String(error) };
        // The model was told its calls went to the owner: they still do.
        outbox.propose(task.taskId, "", proposals.calls);
      } finally {
        // The files were for the research alone: they go however it ended. Memory keeps only their names.
        await files.discard();
      }
      try {
        // While the owner has paused memory, the Task is answered and not remembered.
        if (!(await memory.paused())) {
          remembered = true;
          // Memory keeps the answer as the owner saw it: without the facts it proposed or its to-do lines, which the factory takes out.
          const kept = "result" in outcome ? { result: withoutAnswerBlocks(outcome.result) } : outcome;
          await memory.remember({ taskId: task.taskId, text: task.text, at, ...kept, ...(cost && { cost }), ...(external ? { external: true as const } : {}), ...(files.names.length > 0 && { attachments: files.names }) });
        }
      } catch (error) {
        // The owner still gets the answer.
        console.error("The Assistant could not write its memory", error);
      }
      const used = {
        ...(skillsUsed.size > 0 ? { skillsUsed: [...skillsUsed] } : {}),
        ...(skipped.size > 0 ? { skippedConnections: [...skipped] } : {}),
        ...(stoppedLooking ? { stoppedLooking: true as const } : {}),
      };
      const said = {
        ...(reads.read() && { private: true as const }),
        ...(external && { external: true as const }),
        ...(!remembered && { unremembered: true as const }),
      };
      const read = Object.keys(said).length > 0 ? { read: said } : {};
      send(
        "result" in outcome
          ? { type: "Answered", taskId: task.taskId, result: outcome.result, ...used, ...read }
          : { type: "Failed", taskId: task.taskId, reason: outcome.failure, ...used, ...read },
      );
    },
  };
}
