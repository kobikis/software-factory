import {
  calendarListArguments,
  CALENDAR_MCP_LIST_TOOL,
  gmailSearchArguments,
  GMAIL_MCP_SEARCH_TOOL,
  MCP_READ_NOT_CONNECTED,
  type McpProposedCall,
  type McpReadResult,
} from "../gateway-protocol.ts";
import { ACCESS_QUERY_MAX, parseAccessEntry, type AccessEntry, type AccessMcpCall, type AccessSource, type AccessTool } from "../protocol.ts";
import { NotConnectedError } from "./not-connected.ts";
import { jsonlStore } from "./jsonl-store.ts";
import type { CalendarConnector, MailConnector, McpReads } from "./mcp-reads.ts";
import type { Lookups } from "./runtime.ts";

/** How long the access log keeps an entry. */
export const ACCESS_LOG_RETENTION_DAYS = 30;
const RETENTION_MS = ACCESS_LOG_RETENTION_DAYS * 86_400_000;
/** How often a write also deletes what is past retention; every read does. */
const PRUNE_EVERY_MS = 60 * 60_000;

/**
 * What the Assistant looked up, so the owner can check what it read to
 * answer each question: one entry per lookup, holding the lookup's shape and
 * never what came back (protocol.ts, `AccessEntry`). It lives in the
 * Assistant's own data folder; the factory sees it only by asking over the
 * protocol.
 */
export interface AccessLog {
  record(entry: AccessEntry): Promise<void>;
  /** Every entry still kept, newest first. */
  entries(): Promise<readonly AccessEntry[]>;
  /** Deletes every entry, and says how many there were. */
  clear(): Promise<number>;
}

/** Newest first; of two in the same millisecond, the one written later. */
function newestFirst(entries: readonly AccessEntry[]): AccessEntry[] {
  return entries.toReversed().sort((a, b) => b.at.localeCompare(a.at));
}

function kept(entries: readonly AccessEntry[], now: Date): AccessEntry[] {
  const oldest = now.getTime() - RETENTION_MS;
  return entries.filter((entry) => Date.parse(entry.at) >= oldest);
}

export class InMemoryAccessLog implements AccessLog {
  #entries: AccessEntry[] = [];
  readonly #now: () => Date;
  constructor(options: { now?: () => Date } = {}) {
    this.#now = options.now ?? (() => new Date());
  }
  async record(entry: AccessEntry): Promise<void> {
    this.#entries = [...kept(this.#entries, this.#now()), entry];
  }
  async entries(): Promise<readonly AccessEntry[]> {
    this.#entries = kept(this.#entries, this.#now());
    return newestFirst(this.#entries);
  }
  async clear(): Promise<number> {
    const removed = this.#entries.length;
    this.#entries = [];
    return removed;
  }
}

/**
 * The access log as append-only JSON lines in one file, readable by the
 * owner's user only. Entries past retention are deleted on every read and,
 * at most hourly, on a write; that and Clear are the only rewrites. Writes
 * happen one at a time, so a rewrite never loses an entry being appended
 * (jsonl-store.ts, which the memory shares).
 */
export class FileAccessLog implements AccessLog {
  readonly #file: string;
  readonly #now: () => Date;
  readonly #store = jsonlStore();
  #prunedAt = Number.NEGATIVE_INFINITY;

  constructor(file: string, options: { now?: () => Date } = {}) {
    this.#file = file;
    this.#now = options.now ?? (() => new Date());
  }

  record(entry: AccessEntry): Promise<void> {
    return this.#store.serially(async () => {
      if (this.#now().getTime() - this.#prunedAt >= PRUNE_EVERY_MS) await this.#prune();
      await this.#store.append(this.#file, entry);
    });
  }

  entries(): Promise<readonly AccessEntry[]> {
    return this.#store.serially(async () => newestFirst(await this.#prune()));
  }

  clear(): Promise<number> {
    return this.#store.serially(async () => {
      const removed = (await this.#read()).length;
      await this.#store.rewrite(this.#file, []);
      return removed;
    });
  }

  /** Deletes what is past retention, and returns what is left, oldest first. */
  async #prune(): Promise<AccessEntry[]> {
    const all = await this.#read();
    const left = kept(all, this.#now());
    if (left.length < all.length) await this.#store.rewrite(this.#file, left);
    this.#prunedAt = this.#now().getTime();
    return left;
  }

  #read(): Promise<AccessEntry[]> {
    return this.#store.read(this.#file, parseAccessEntry);
  }
}

/** What a run of lookups is for: an owner's Task, a heartbeat (its urgent check or its digest), or a schedule's skip check. */
export interface AccessContext {
  readonly source: AccessSource;
  readonly sourceId: string;
}

/** A query's words and filters, as given, in one line. */
export function describedQuery(...parts: readonly (string | false | undefined)[]): string {
  return parts
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .map((part) => part.trim())
    .join(" · ");
}

/**
 * Runs one lookup and records exactly one entry for it in `log`: the query
 * or URL as given and `count` of what came back (never what came back), or
 * why nothing did. What the lookup returns or throws is passed on unchanged;
 * a log that can't be written never fails the lookup.
 */
export async function watchedLookup<T>(
  log: AccessLog,
  context: AccessContext,
  tool: AccessTool,
  query: string,
  run: () => Promise<T>,
  count: (found: T) => number,
  now: () => Date = () => new Date(),
): Promise<T> {
  const record = (fields: Pick<AccessEntry, "results" | "outcome">) => recordLookup(log, context, tool, query, fields, now);
  let found: T;
  try {
    found = await run();
  } catch (error) {
    await record({ results: 0, outcome: error instanceof NotConnectedError ? "not-connected" : "failed" });
    throw error;
  }
  await record({ results: count(found) });
  return found;
}

/** Records one lookup's entry, its query cut short; a log that can't be written is reported, never thrown. */
function recordLookup(
  log: AccessLog,
  context: AccessContext,
  tool: AccessTool,
  query: string,
  fields: Pick<AccessEntry, "results" | "outcome" | "mcp">,
  now: () => Date,
): Promise<void> {
  return log
    .record({ at: now().toISOString(), ...context, tool, query: query.slice(0, ACCESS_QUERY_MAX), ...fields })
    .catch((error: unknown) => console.error(`The Assistant could not write its access log: ${error instanceof Error ? error.message : String(error)}`));
}

/**
 * A call to an Ask tool the owner approved for a Task, made by the Assistant
 * gateway on the factory's word (ADR-0017), recorded like the Assistant's own
 * calls: one `mcp_call` entry marked approved, with the arguments as the
 * query and whether it worked. Never its result.
 */
export function recordApprovedMcpCall(log: AccessLog, taskId: string, call: McpProposedCall, outcome: "succeeded" | "failed", now: () => Date): Promise<void> {
  return recordLookup(
    log,
    { source: "task", sourceId: taskId },
    "mcp_call",
    JSON.stringify(call.arguments),
    { ...(outcome === "succeeded" ? { results: 1 } : { results: 0, outcome: "failed" as const }), mcp: { connection: call.connection, tool: call.tool, approved: true } },
    now,
  );
}

/**
 * One call to an MCP connection's tool, recorded as one `mcp_call` entry: the
 * connection and tool, the arguments as the query, and whether it
 * worked (a refusal, or the tool saying it failed, is `failed`). Never its result.
 */
function watchedMcpCall(
  log: AccessLog,
  context: AccessContext,
  call: AccessMcpCall,
  args: { readonly [key: string]: unknown },
  run: () => ReturnType<NonNullable<Lookups["callMcp"]>>,
  now: () => Date,
): ReturnType<NonNullable<Lookups["callMcp"]>> {
  const query = JSON.stringify(args) ?? "{}";
  const record = (fields: Pick<AccessEntry, "results" | "outcome">) => recordLookup(log, context, "mcp_call", query, { ...fields, mcp: call }, now);
  return run().then(
    async (answer) => {
      await record(answer.isError ? { results: 0, outcome: "failed" } : { results: 1 });
      return answer;
    },
    async (error: unknown) => {
      await record({ results: 0, outcome: error instanceof NotConnectedError ? "not-connected" : "failed" });
      throw error;
    },
  );
}

/**
 * The model-free reads of the owner's mail and calendar (spec #225) as the
 * heartbeat, the digest and a skip check use them, watched: each call to a
 * connection's tool records one `mcp_call` entry for `context`, with the
 * connection and tool, the arguments sent as the query, and how many came
 * back or why none did (never what came back). A read that found no
 * connection to call records nothing, since nothing was called; one the
 * gateway never answered (it isn't running, or it refused) records the
 * call by its tool alone, not connected or failed. Off, Ask, no connection
 * or no gateway throws NotConnectedError, so the source counts as not
 * connected; any other refusal is a failure.
 */
export function watchMcpReads(
  reads: McpReads,
  log: AccessLog,
  context: AccessContext,
  now: () => Date = () => new Date(),
): { readonly mail: MailConnector; readonly calendar: CalendarConnector } {
  async function watched<T>(
    tool: string,
    args: { readonly [key: string]: unknown },
    read: () => Promise<McpReadResult<T>>,
  ): Promise<readonly T[]> {
    let result: McpReadResult<T>;
    try {
      result = await read();
    } catch (error) {
      // The gateway never answered (it isn't running, or it refused the read): the call, by its tool, with no connection.
      await recordLookup(
        log,
        context,
        "mcp_call",
        JSON.stringify(args),
        { results: 0, outcome: error instanceof NotConnectedError ? "not-connected" : "failed", mcp: { tool } },
        now,
      );
      throw error;
    }
    const notConnected = !result.ok && MCP_READ_NOT_CONNECTED.includes(result.refusal);
    if (result.connection !== undefined) {
      await recordLookup(
        log,
        context,
        "mcp_call",
        JSON.stringify(result.arguments),
        { ...(result.ok ? { results: result.items.length } : { results: 0, outcome: notConnected ? ("not-connected" as const) : ("failed" as const) }), mcp: { connection: result.connection, tool: result.tool } },
        now,
      );
    }
    if (result.ok) return result.items;
    throw notConnected ? new NotConnectedError(result.reason, "") : new Error(result.reason);
  }
  return {
    mail: { search: (query) => watched(GMAIL_MCP_SEARCH_TOOL, gmailSearchArguments(query), () => reads.mail(query)) },
    calendar: { events: (range) => watched(CALENDAR_MCP_LIST_TOOL, calendarListArguments(range), () => reads.calendar(range)) },
  };
}

/**
 * `lookups`, watched: each call (a GitHub search, issue or PR read, file read or CI report, a GitHub notifications listing, a web page, a memory recall, a web search the runtime ran,
 * a call to an MCP connection's tool)
 * records exactly one entry in `log` for `context` (`watchedLookup`).
 */
export function watchLookups(lookups: Lookups, log: AccessLog, context: AccessContext, now: () => Date = () => new Date()): Lookups {
  const watched = <T>(tool: AccessTool, query: string, run: () => Promise<T>, count: (found: T) => number) =>
    watchedLookup(log, context, tool, query, run, count, now);
  const described = describedQuery;
  const length = (found: readonly unknown[]) => found.length;
  const one = () => 1;
  const web = lookups.web;
  const github = lookups.github;
  const githubNotifications = lookups.githubNotifications;
  const callMcp = lookups.callMcp;
  return {
    ...(callMcp !== undefined && {
      callMcp: (connection: string, tool: string, args: { readonly [key: string]: unknown }) =>
        watchedMcpCall(log, context, { connection, tool }, args, () => callMcp(connection, tool, args), now),
    }),
    ...(githubNotifications !== undefined && {
      githubNotifications: {
        unread: (limit?: number) =>
          watched("github_notifications", described("unread", limit !== undefined && `limit ${limit}`), () => githubNotifications.unread(limit), length),
      },
    }),
    ...(github !== undefined && {
      github: {
        search: (query) =>
          watched(
            "github_search",
            described(query.text, query.kind, query.state, query.limit !== undefined && `limit ${query.limit}`),
            () => github.search(query),
            length,
          ),
        read: (ref) => watched("github_read", `${ref.repo}#${ref.number}`, () => github.read(ref), one),
        file: (query) =>
          watched(
            "github_file",
            described(query.path === undefined ? query.repo : `${query.repo}:${query.path}`, query.ref !== undefined && `ref ${query.ref}`),
            () => github.file(query),
            (found) => (found.kind === "folder" ? found.entries.length : 1),
          ),
        ci: (query) =>
          watched(
            "github_ci",
            described(query.repo, query.pr !== undefined && `PR #${query.pr}`, query.ref !== undefined && `ref ${query.ref}`),
            () => github.ci(query),
            ({ checkRuns, workflowRuns, statuses }) =>
              [checkRuns, workflowRuns, statuses].reduce((sum, part) => sum + ("total" in part ? part.total : 0), 0),
          ),
      },
    }),
    ...(lookups.orderStatus !== undefined && {
      orderStatus: (orderId?: string) => watched("order_status", orderId ?? "latest open Order", () => lookups.orderStatus!(orderId), one),
    }),
    recall: (query, limit) => watched("memory_recall", described(query, limit !== undefined && `limit ${limit}`), () => lookups.recall(query, limit), length),
    ...(lookups.recallNotes !== undefined && { recallNotes: (query: string) => watched("note_recall", query, () => lookups.recallNotes!(query), length) }),
    ...(web !== undefined && { web: (url: string) => watched("web_fetch", url, () => web(url), one) }),
    searchedWeb: ({ query, results, failed }) => {
      void recordLookup(log, context, "web_search", query, failed ? { results: 0, outcome: "failed" } : { results }, now);
    },
  };
}
