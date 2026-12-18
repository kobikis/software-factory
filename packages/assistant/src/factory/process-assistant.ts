import type {
  AssistantGitHubWrite,
  AssistantGitHubWriteRequest,
  AssistantAccessEntry,
  AssistantHeartbeatReport,
  AssistantHeartbeatRequest,
  AssistantActionDecision,
  AssistantActionOutcome,
  AssistantConnectorState,
  AssistantGitHubState,
  AssistantMailQuery,
  AssistantMemoryChange,
  AssistantMemoryChangeOutcome,
  AssistantMemoryEntry,
  AssistantMemoryPage,
  AssistantMemoryQuery,
  AssistantNoteAnswer,
  AssistantNoteRequest,
  AssistantFact,
  AssistantFactRequest,
  AssistantFactsAnswer,
  AssistantMcpCallRequest,
  AssistantMcpConnection,
  AssistantMcpRefreshTokenRenewal,
  AssistantMcpSignInRefused,
  AssistantMcpToolsResult,
  AssistantPort,
  AssistantReport,
  AssistantTaskRequest,
} from "@software-factory/foreman";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isAssistantModelName, isTaskBudgetUsd, type AssistantModelName } from "../assistant-settings.ts";
import { ollamaModelProblem } from "../local-model.ts";
import {
  CHAT_ATTACHMENTS_MAX_COUNT,
  FACT_MAX_LENGTH,
  FACTS_MAX,
  MEMORY_PAGE_LIMIT,
  NoteRefusal,
  parseAccessEntry,
  type AssistantRuntimeName,
  type FromAssistant,
  type MemoryEntry,
} from "../protocol.ts";
import {
  checkMcpConnections,
  checkMcpToolDefinition,
  GATEWAY_CONTAINER_URL,
  GITHUB_NOT_CONNECTED,
  isGitHubLink,
  MCP_SIGN_IN_REFUSALS,
  mcpResultText,
  type FromGateway,
  type GatewayMcpConnection,
  type GitHubWriteResult,
  type McpApprovedCallRefusal,
  type McpApprovedCallResult,
  type McpRefusal,
  type McpToolsReport,
} from "../gateway-protocol.ts";
import { ASSISTANT_IMAGE, assistantContainerSpec, ContainerUnavailable, DockerAssistantContainers, STALE_IMAGE, type AssistantContainers } from "./assistant-container.ts";
import {
  GATEWAY_HELD_VARIABLES,
  gatewayConfigFromEnv,
  gatewayHoldsFromEnv,
  mcpTestBaseFromEnv,
  newGatewayKey,
  startGatewayProcess,
  type GatewayAccess,
  type GatewayHolds,
} from "./process-gateway.ts";
import { defaultSkillsDir, pruneSkillsPlugins, writeSkillsPlugin } from "./skills-plugin.ts";
import { containerZone, forkedZone, type AssistantZone } from "./zone-channel.ts";
import { zoneCode } from "./zone-code.ts";

/**
 * The Assistant process's entry point, a file beside this one. Worked out
 * from this module's own path rather than `new URL(…, import.meta.url)`,
 * which a bundler turns into an asset.
 */
function entryPoint(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "zone", "main.ts");
}

/** Variables the Assistant needs to run at all. Everything else it gets is its own `ASSISTANT_*` settings. */
const BASE_VARIABLES = ["PATH", "LANG", "TZ"];

/** Variables only the factory sets: the data folder, where the Assistant runs and talks, and where the Assistant gateway is and what it holds. */
const FACTORY_SET_VARIABLES = [
  "ASSISTANT_DATA_DIR",
  "ASSISTANT_ISOLATION",
  "ASSISTANT_CHANNEL",
  "ASSISTANT_GATEWAY_URL",
  "ASSISTANT_GATEWAY_KEY",
  "ASSISTANT_GATEWAY_GITHUB",
  "ASSISTANT_GATEWAY_GITHUB_NOTIFICATIONS",
  "ASSISTANT_GATEWAY_CLAUDE",
  "ASSISTANT_GATEWAY_OLLAMA",
];

/** An action proposed by a process that has since stopped: its successor never held it. */
const LOST_ACTION = "The Assistant restarted since it proposed this, so it no longer holds the action.";

/** How long the factory waits for the gateway to say what came of an approved GitHub write, by default. */
const GITHUB_WRITE_TIMEOUT_MS = 60_000;
/** What the owner is told when no answer came in time: GitHub may still have taken the write. */
const GITHUB_WRITE_NO_ANSWER = "No answer from GitHub yet; it may still have posted. Check GitHub.";

/** How long the factory waits for the gateway to list a connection's tools: the gateway's own 30 seconds, and some. */
const MCP_LIST_TIMEOUT_MS = 45_000;
const MCP_REFUSALS: readonly McpRefusal[] = ["no-connection", "connection-off", "refused-host", "server-refused", "sign-in-expired", "unreachable", "timeout", "server-error"];

/** Tool names from the gateway's drift report: only names a listed tool could have. */
function driftNames(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string" && checkMcpToolDefinition({ name, inputSchema: {} }) !== undefined) : [];
}

/** What the gateway said of a listing, taken field by field: only tool definitions, the names of tools changed, new and gone, and a known reason in words cross. */
function mcpToolsOutcome(result: McpToolsReport | undefined): AssistantMcpToolsResult {
  if (result === undefined) return { ok: false, refusal: "gateway-down", reason: "The Assistant gateway stopped before it listed the tools." };
  if (result.ok === true && Array.isArray(result.tools)) {
    const drift = (typeof result.drift === "object" && result.drift !== null ? result.drift : {}) as Record<string, unknown>;
    return {
      ok: true,
      tools: result.tools.flatMap((tool) => checkMcpToolDefinition(tool) ?? []),
      drift: { changed: driftNames(drift.changed), new: driftNames(drift.new), gone: driftNames(drift.gone) },
    };
  }
  const refusal = MCP_REFUSALS.find((known) => result.ok === false && known === result.refusal);
  if (refusal === undefined) return { ok: false, refusal: "server-error", reason: "The Assistant gateway's answer about the tools wasn't one it gives." };
  return { ok: false, refusal, reason: String((result as { reason?: unknown }).reason ?? "").slice(0, 500) };
}

/** How long the factory waits for the gateway to make an approved MCP call: its listing and its call, 30 seconds each, and some. */
const MCP_CALL_TIMEOUT_MS = 75_000;
/** Refusals after which the gateway tried to reach the server for the call (or its listing): the call counts as made, and failed. */
const MCP_CALL_TRIED: readonly McpApprovedCallRefusal[] = ["server-refused", "unreachable", "timeout", "server-error"];

/**
 * What the gateway said of an approved MCP call, for the owner: the tool's
 * answer as text, capped like an On tool's (`mcpResultText`), or the reason in
 * words. `tried` says whether it reached for the server, for the activity entry.
 */
function mcpCallOutcome(result: McpApprovedCallResult | undefined, connection: string): { outcome: AssistantActionOutcome; tried?: "succeeded" | "failed" } {
  if (result === undefined) {
    return { outcome: { performed: false, unknown: true, detail: `The Assistant gateway stopped before it said what came of the call. Check ${connection} before asking again.` } };
  }
  if (result.ok === true && Array.isArray(result.content)) {
    const content = result.content.flatMap((part): { type: string; text?: string }[] =>
      typeof part === "object" && part !== null && typeof part.type === "string" ? [part.type === "text" && typeof part.text === "string" ? { type: "text", text: part.text } : { type: part.type }] : [],
    );
    const text = mcpResultText({ isError: result.isError === true, content: content as never });
    if (result.isError === true) return { outcome: { performed: false, detail: `The tool said it failed:\n${text}` }, tried: "failed" };
    return { outcome: { performed: true, detail: text.trim() === "" ? "The tool answered with nothing." : text }, tried: "succeeded" };
  }
  const reason = result.ok === false && typeof result.reason === "string" ? result.reason.slice(0, 500) : "The Assistant gateway's answer about the call wasn't one it gives.";
  const tried = result.ok === false && MCP_CALL_TRIED.includes(result.refusal);
  return { outcome: { performed: false, detail: reason }, ...(tried && { tried: "failed" as const }) };
}

/** What the gateway said of an approved GitHub write, for the owner: only a github.com link or a reason in words crosses. */
function githubWriteOutcome(result: GitHubWriteResult | undefined, write: AssistantGitHubWrite): AssistantActionOutcome {
  if (result === undefined) {
    return { performed: false, unknown: true, detail: "The Assistant gateway stopped before it said what came of the write. Check GitHub before asking again." };
  }
  if (result.ok === true && isGitHubLink(result.url)) {
    const detail = write.op === "comment" ? `Posted the comment on ${write.repo}#${write.number}.` : `Opened the issue on ${write.repo}.`;
    return { performed: true, detail, url: result.url };
  }
  const reason = result.ok === false && typeof result.reason === "string" ? result.reason : "The Assistant gateway's answer about the write wasn't one it gives.";
  return { performed: false, detail: reason.slice(0, 500) };
}

/**
 * The environment the Assistant's process starts with: its own `ASSISTANT_*`
 * settings, and nothing of the factory's (no tokens, no Brain, no Target
 * Repos, no Docker). Its own tokens (GitHub's, Claude's) stay with its
 * Assistant gateway: it gets only the gateway's address and key, and in
 * words what the gateway holds. The factory's env file can hold all of
 * these, so this is where they part.
 */
export function assistantProcessEnv(env: Readonly<Record<string, string | undefined>>, dataDir: string, gateway?: GatewayAccess): Record<string, string> {
  const withheld = new Set<string>([...GATEWAY_HELD_VARIABLES, ...FACTORY_SET_VARIABLES]);
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || withheld.has(name)) continue;
    if (BASE_VARIABLES.includes(name) || name.startsWith("ASSISTANT_")) result[name] = value;
  }
  result.ASSISTANT_DATA_DIR = dataDir;
  if (gateway?.url !== undefined && gateway.key !== undefined) {
    result.ASSISTANT_GATEWAY_URL = gateway.url;
    result.ASSISTANT_GATEWAY_KEY = gateway.key;
  }
  if (gateway?.holds.github) result.ASSISTANT_GATEWAY_GITHUB = "1";
  if (gateway?.holds.githubNotifications) result.ASSISTANT_GATEWAY_GITHUB_NOTIFICATIONS = "1";
  if (gateway?.holds.claude !== undefined) result.ASSISTANT_GATEWAY_CLAUDE = gateway.holds.claude;
  if (gateway?.holds.ollama) result.ASSISTANT_GATEWAY_OLLAMA = "1";
  return result;
}

/** Where the Assistant runs: its Docker container, or a process on the Mac. */
export type AssistantIsolation = "docker" | "process";

/** Where the Assistant runs, as ASSISTANT_ISOLATION says: its Docker container only when chosen, a process on the Mac otherwise. */
export function assistantIsolationFromEnv(env: Readonly<Record<string, string | undefined>>): AssistantIsolation {
  return env.ASSISTANT_ISOLATION?.trim() === "docker" ? "docker" : "process";
}

/**
 * The env of the Assistant's container: what a process on the Mac would get,
 * but the gateway at the relay's address, without its key (which comes on
 * stdin) and without the Mac's PATH (the image has its own), and the word
 * that it talks over JSON lines.
 */
export function assistantContainerEnv(env: Readonly<Record<string, string | undefined>>, dataDir: string, gateway?: GatewayAccess): Record<string, string> {
  const result = assistantProcessEnv(env, dataDir, gateway?.url === undefined ? gateway : { ...gateway, url: GATEWAY_CONTAINER_URL });
  delete result.PATH;
  delete result.ASSISTANT_GATEWAY_KEY;
  return { ...result, ASSISTANT_CHANNEL: "stdio" };
}

function within(dir: string, parent: string): boolean {
  const path = relative(parent, dir);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

/**
 * Why the Assistant can't keep its data in `dataDir`, if it can't: the folder
 * must not overlap any folder the factory uses (the Brain, the Target Repo
 * clones), either way round.
 */
export function checkAssistantDataDir(dataDir: string, forbiddenDirs: readonly string[]): string | undefined {
  const data = resolve(dataDir);
  for (const dir of forbiddenDirs.map((forbidden) => resolve(forbidden))) {
    if (within(data, dir) || within(dir, data)) {
      return `The Assistant's data folder ${data} overlaps ${dir}, which the factory uses. Its memory must stay out of the Brain and the Target Repos.`;
    }
  }
  return undefined;
}

/**
 * Why the factory can't write the Assistant's Skills in `skillsDir`, if it
 * can't: the folder must not overlap the Assistant's data folder, which it
 * writes, or any folder the factory uses, either way round.
 */
export function checkAssistantSkillsDir(skillsDir: string, forbiddenDirs: readonly string[]): string | undefined {
  const skills = resolve(skillsDir);
  for (const dir of forbiddenDirs.map((forbidden) => resolve(forbidden))) {
    if (within(skills, dir) || within(dir, skills)) {
      return `The Assistant's Skills folder ${skills} overlaps ${dir}. It must stay apart from the Assistant's own data and from the folders the factory uses.`;
    }
  }
  return undefined;
}

export interface ProcessAssistantOptions {
  /** The Assistant's private folder: its workspace, its memory and its Claude config. */
  readonly dataDir: string;
  /**
   * Where the factory writes each Task's Skills for the Assistant to read,
   * read-only (in its container, a read-only mount): `<dataDir>-skills` by
   * default. Never inside the data folder or a folder the factory uses.
   */
  readonly skillsDir?: string;
  /** Folders the factory uses (the Brain, the Target Repo clones) that the data folder must stay out of. */
  readonly forbiddenDirs: readonly string[];
  /**
   * The factory's environment, or how to get it each time the process starts (so a
   * connection changed since is picked up). Only the Assistant's own `ASSISTANT_*` settings pass to it,
   * and its tokens only to its Assistant gateway.
   */
  readonly env: Readonly<Record<string, string | undefined>> | (() => Readonly<Record<string, string | undefined>>);
  /** How long to wait for the gateway to say what came of an approved GitHub write before telling the owner none came yet (tests). */
  readonly githubWriteTimeoutMs?: number;
  /** How long to wait for the gateway to say what came of an approved MCP call (tests). */
  readonly mcpCallTimeoutMs?: number;
  /** How long to wait for the Assistant to answer one of the owner's note requests (tests). */
  readonly noteRequestTimeoutMs?: number;
  /** How the Assistant's Docker container starts (ASSISTANT_ISOLATION=docker): Docker by default, a fake in tests. */
  readonly containers?: AssistantContainers;
  /** The Assistant's image (software-factory-assistant by default). */
  readonly image?: string;
}

interface Running {
  /** The Assistant (a process on the Mac, or its container), once its gateway (if it needs one) is up. */
  child?: AssistantZone;
  /** Its Assistant gateway's process, when it holds anything for the Assistant. */
  gateway?: ChildProcess;
  /** What its gateway holds, in words. */
  gatewayHolds?: GatewayHolds;
  /** Approved GitHub writes handed to the gateway, waiting to hear what came of them, by request. */
  readonly githubWrites: Map<string, (result: GitHubWriteResult | undefined) => void>;
  /** MCP tool listings asked of the gateway, waiting for its answer, by request. */
  readonly mcpListings: Map<string, (result: McpToolsReport | undefined) => void>;
  /** Approved calls to MCP tools handed to the gateway, waiting to hear what came of them, by request. */
  readonly mcpCalls: Map<string, (result: McpApprovedCallResult | undefined) => void>;
  /** The MCP connection set the gateway holds: what its start-up line or the last IPC message carried. */
  mcpSent?: readonly GatewayMcpConnection[];
  /** The gateway stopped while the Assistant ran: the next Task or heartbeat starts both again. */
  gatewayStopped?: boolean;
  readonly ready: Promise<{ pid: number; cwd: string }>;
  info?: { pid: number; cwd: string };
  /** Why its Tasks fail when it stops; set when the factory stops it on purpose. */
  stopReason?: string;
  /** Its container started from an image older than the factory's code: what the card says while it runs. */
  staleImage?: string;
  /** What this process was asked and hasn't answered yet: each process keeps its own, so one stopping never touches another's. */
  readonly reporters: Map<string, (report: AssistantReport) => Promise<void>>;
  readonly heartbeatReporters: Map<string, (report: AssistantHeartbeatReport) => Promise<void>>;
  /** Decisions sent to the process, waiting to hear what came of them. */
  readonly decisions: Map<string, (outcome: AssistantActionOutcome) => void>;
  /** Access-log requests sent to the process, waiting for its answer. */
  readonly accessRequests: Map<string, { resolve(answer: AccessLogAnswer): void; reject(error: Error): void }>;
  /** Skip-check counts sent to the process, waiting for the number. */
  readonly counts: Map<string, { resolve(count: number): void; reject(error: Error): void }>;
  /** Memory requests sent to the process, waiting for its answer: kept only until it comes. */
  readonly memoryRequests: Map<string, { readonly limit: number; resolve(answer: MemoryAnswer): void; reject(error: Error): void }>;
  /** The owner's note actions sent to the process, waiting for its answer: kept only until it comes. */
  readonly noteRequests: Map<string, { resolve(answer: ZoneAnswer): void; reject(error: Error): void }>;
  /** Whether it reads the owner's GitHub, and its notifications, as it said when it started or since. */
  github?: AssistantGitHubState;
  /** What answers the owner, and on Claude with which model and budget, as the process said when it started. */
  running?: AssistantRunning;
}

/** What answers the owner in the Assistant's process: canned answers, Claude on the Agent SDK with its model and per-Task budget, or a local model. */
export interface AssistantRunning {
  readonly runtime: AssistantRuntimeName;
  readonly model?: AssistantModelName;
  readonly taskBudgetUsd?: number;
  /** On a local model: its name as Ollama lists it. */
  readonly localModel?: string;
}

/** What the process says to one of the owner's note or fact actions; they wait in one map. */
type ZoneAnswer = AssistantNoteAnswer | AssistantFactsAnswer;

/** The facts the process sent, taken field by field: at most FACTS_MAX, each cut to FACT_MAX_LENGTH; anything malformed is dropped. */
function factsOf(facts: unknown): AssistantFact[] {
  return (Array.isArray(facts) ? facts : []).slice(0, FACTS_MAX).flatMap((fact: unknown) => {
    const { id, text } = (typeof fact === "object" && fact !== null ? fact : {}) as Record<string, unknown>;
    return typeof id === "string" && id !== "" && typeof text === "string" ? [{ id, text: [...text].slice(0, FACT_MAX_LENGTH).join("") }] : [];
  });
}

/** What the process says to a memory request: a page, or what a change did. */
type MemoryAnswer = AssistantMemoryPage | AssistantMemoryChangeOutcome;

/** A memory entry the process sent, taken field by field: anything malformed is dropped, and nothing else it holds is kept. */
function memoryEntry(entry: MemoryEntry): AssistantMemoryEntry | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const { id, kind, taskId, at, request, content, failed, external, attachments } = entry;
  if (typeof id !== "string" || (kind !== "task" && kind !== "digest") || typeof at !== "string" || typeof content !== "string") return undefined;
  return {
    id,
    kind,
    ...(typeof taskId === "string" && { taskId }),
    at,
    ...(typeof request === "string" && { request }),
    content,
    ...(failed === true && { failed: true as const }),
    external: external === true,
    // Names only: strings, as many as a message can carry.
    ...(Array.isArray(attachments) && attachments.length > 0 && { attachments: attachments.filter((name): name is string => typeof name === "string").slice(0, CHAT_ATTACHMENTS_MAX_COUNT) }),
  };
}

/** A count the process sent, if it is one. */
function wholeNumber(value: unknown): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : 0;
}

/** What the process answered an access-log request with: the entries, or how many it deleted. */
type AccessLogAnswer = { readonly entries: readonly AssistantAccessEntry[] } | { readonly removed: number };

/** How long the factory waits for the Assistant to read or clear its access log. */
const ACCESS_LOG_TIMEOUT_MS = 15_000;
/** How long a note request may take: long enough for a 25 MB attachment (~33 MB as base64) to cross, be checked and be written. */
const NOTE_REQUEST_TIMEOUT_MS = 60_000;
const NOTE_REQUEST_NO_ANSWER = "The Assistant didn't answer the note request in time.";

/** Why a request the Assistant said it didn't understand failed: most likely its image holds older code than the factory's. */
function notUnderstood(requestType: unknown): string {
  const named = typeof requestType === "string" && /^[A-Za-z]{1,64}$/.test(requestType) ? ` (${requestType})` : "";
  return `The Assistant didn't understand this request${named}: its image is probably older than the factory's code. Rebuild it with \`make assistant-image\`, then restart.`;
}
/** The most entries the factory takes from one read: a month of lookups, with room to spare. */
const MAX_ACCESS_ENTRIES = 20_000;
/** The longest Order status text the factory hands the Assistant. */
const ORDER_STATUS_TEXT_LIMIT = 20_000;

/** Why a Task in flight fails when the Assistant restarts with changed connections. */
const RESTARTED = "The Assistant restarted with its new connections, so it stopped this Task.";
/** Why a Task in flight fails when the Assistant restarts because its Assistant gateway stopped. */
const GATEWAY_STOPPED = "The Assistant gateway stopped, so the Assistant restarted and stopped this Task.";

const CONNECTOR_STATES: readonly AssistantConnectorState[] = ["connected", "demo", "not-connected", "refused"];
/** What a process that says nothing of GitHub reads of it. */
const NO_GITHUB: AssistantGitHubState = { github: "not-connected", notifications: "not-connected" };
const RUNTIMES: readonly AssistantRuntimeName[] = ["canned", "agent-sdk", "ollama"];

/** Waits for a child process to exit, if it hasn't. */
function exited(child: ChildProcess | undefined): Promise<void> {
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolveExit) => child.once("exit", () => resolveExit()));
}

/** The zone code of the factory's own copy, to compare with the image's label; undefined (and no comparison) if it can't be read. */
function factoryZoneCode(): string | undefined {
  try {
    return zoneCode();
  } catch (error) {
    console.error(`The factory couldn't hash the Assistant's code to check its image: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/** Waits for the Assistant to stop, wherever it runs, if it hasn't. */
function zoneExited(zone: AssistantZone | undefined): Promise<void> {
  if (zone === undefined || zone.exited) return Promise.resolve();
  return new Promise((resolveExit) => zone.onExit(resolveExit));
}

/**
 * The Assistant as the factory reaches it: a child process (or, with
 * ASSISTANT_ISOLATION=docker, a Docker container) in its own trust
 * zone (ADR-0004), started on the first Task and again after it stops, with
 * a Assistant gateway process beside it that holds its tokens. Only Tasks
 * go in, over the IPC channel (JSON lines on its stdin and stdout in its
 * container), and only answers, failures and Costs come out.
 */
export class ProcessAssistant implements AssistantPort {
  readonly #options: ProcessAssistantOptions;
  #running: Running | undefined;
  #stopped = false;
  #counts = 0;
  #memoryRequests = 0;
  /** The Foreman's read-only answer to a Task's `order_status` (spec #175). */
  #orderStatus: ((orderId: string | undefined) => string) | undefined;
  readonly #githubListeners: ((state: AssistantGitHubState) => void)[] = [];
  /** The GitHub state last heard from any of its processes, so a replacement that says otherwise is passed on. */
  #lastGitHub: AssistantGitHubState | undefined;
  /** Where the Assistant last started (or tried to), and why its container couldn't, if it couldn't. */
  #isolation: { mode: AssistantIsolation; problem?: string } | undefined;
  readonly #isolationListeners: ((isolation: { readonly mode: AssistantIsolation; readonly problem?: string }) => void)[] = [];
  #containers: AssistantContainers | undefined;
  /** The Skills folder each Task in flight was given, by Task: what pruning keeps. */
  readonly #taskSkills = new Map<string, string>();
  /** Skills are written and pruned one Task at a time. */
  #skillsQueue: Promise<unknown> = Promise.resolve();
  /** The owner's MCP connections, as the factory last sent them: each gateway starts with them. */
  #mcp: readonly GatewayMcpConnection[] = [];

  constructor(options: ProcessAssistantOptions) {
    this.#options = options;
  }

  /** Where each Task's Skills are written. */
  get #skillsDir(): string {
    return resolve(this.#options.skillsDir ?? defaultSkillsDir(resolve(this.#options.dataDir)));
  }

  async startTask(request: AssistantTaskRequest, onReport: (report: AssistantReport) => Promise<void>): Promise<void> {
    const running = await this.#ensureRunning();
    const skills = await this.#writeSkills(running, request);
    running.reporters.set(request.taskId, onReport);
    // Its MCP tools go as the pinned definitions only: the gateway holds each connection's URL and credential (ADR-0017).
    running.child!.send({
      type: "StartTask",
      taskId: request.taskId,
      text: request.text,
      ...(skills !== undefined && { skills }),
      ...(request.mcp !== undefined && request.mcp.length > 0 && { mcp: request.mcp }),
      // The owner's files for this Task only: the Assistant deletes them when it ends.
      ...(request.attachments !== undefined && request.attachments.length > 0 && { attachments: request.attachments }),
      // A schedule's run: the values it tracks so far, even none (spec #261).
      ...(request.tracked !== undefined && { tracked: request.tracked }),
      // The conversation's earlier turns: words the factory already showed the owner, never anything else of the factory's.
      ...(request.earlier !== undefined && { earlier: request.earlier }),
    });
  }

  /**
   * Writes the Task's Skills read-only for the Assistant (skills-plugin.ts),
   * and removes those no Task in flight was given any more.
   */
  #writeSkills(running: Running, request: AssistantTaskRequest) {
    const work = this.#skillsQueue.then(async () => {
      const written = await writeSkillsPlugin(this.#skillsDir, request.skills ?? []);
      if (written !== undefined) this.#taskSkills.set(request.taskId, written.folder);
      for (const taskId of [...this.#taskSkills.keys()]) {
        if (taskId !== request.taskId && !running.reporters.has(taskId)) this.#taskSkills.delete(taskId);
      }
      await pruneSkillsPlugins(this.#skillsDir, new Set(this.#taskSkills.values()));
      return written?.given;
    });
    this.#skillsQueue = work.catch(() => {});
    return work;
  }

  async heartbeat(request: AssistantHeartbeatRequest, onReport: (report: AssistantHeartbeatReport) => Promise<void>): Promise<void> {
    const running = await this.#ensureRunning();
    running.heartbeatReporters.set(request.heartbeatId, onReport);
    running.child!.send({ type: "Heartbeat", ...request });
  }

  async decideAction(decision: AssistantActionDecision): Promise<AssistantActionOutcome> {
    // Actions live only in the process that proposed them: a new one would hold none.
    const running = this.#running;
    if (!running?.info || !running.child) return { performed: false, detail: LOST_ACTION };
    const child = running.child;
    return new Promise((resolveOutcome) => {
      running.decisions.set(decision.actionId, resolveOutcome);
      child.send({ type: "DecideAction", actionId: decision.actionId, approved: decision.approved });
    });
  }

  /**
   * Makes a GitHub write the owner approved (ADR-0015): the factory hands it
   * to the Assistant gateway over the gateway's IPC channel, which only the
   * factory holds, never through the Assistant. The gateway checks it,
   * makes it once with the Assistant's token and says what came of it. With
   * no GitHub token held, nothing starts for it. If no answer comes in time,
   * the owner is told GitHub may still have taken it, and the answer that
   * comes later goes to `onLate`.
   */
  async writeGitHub(request: AssistantGitHubWriteRequest, onLate?: (outcome: AssistantActionOutcome) => void): Promise<AssistantActionOutcome> {
    if (this.#running === undefined && !gatewayHoldsFromEnv(this.#env())?.github) {
      return { performed: false, detail: GITHUB_NOT_CONNECTED };
    }
    const running = await this.#ensureRunning();
    if (!running.gatewayHolds?.github) return { performed: false, detail: GITHUB_NOT_CONNECTED };
    const gateway = running.gateway;
    if (gateway === undefined || !gateway.connected || gateway.exitCode !== null || gateway.signalCode !== null) {
      return { performed: false, detail: "The Assistant gateway isn't running, so nothing was posted. Approve it again later, or check the factory's log." };
    }
    const requestId = randomUUID();
    return new Promise((resolveOutcome) => {
      let answered: ((outcome: AssistantActionOutcome) => void) | undefined = resolveOutcome;
      const timer = setTimeout(() => {
        answered = undefined;
        resolveOutcome({ performed: false, unknown: true, detail: GITHUB_WRITE_NO_ANSWER });
      }, this.#options.githubWriteTimeoutMs ?? GITHUB_WRITE_TIMEOUT_MS);
      running.githubWrites.set(requestId, (result) => {
        clearTimeout(timer);
        running.githubWrites.delete(requestId);
        // In time, it settles the write; late, only an answer the gateway gave counts (its stopping says nothing new).
        if (answered !== undefined) answered(githubWriteOutcome(result, request.write));
        else if (result !== undefined) onLate?.(githubWriteOutcome(result, request.write));
      });
      gateway.send({ type: "GitHubWrite", requestId, writeId: request.writeId, write: request.write });
    });
  }

  /**
   * Makes a call to an Ask tool the owner approved (ADR-0017): the factory
   * hands it to the Assistant gateway over the gateway's IPC channel, which
   * only the factory holds, never through the Assistant. The gateway lists
   * the tools again, checks the call and makes it once. The Assistant is
   * then told to write it in its activity for the Task (never the result).
   * If no answer comes in time, the owner is told the call may have been
   * made, and the answer that comes later goes to `onLate`.
   */
  async callMcpTool(request: AssistantMcpCallRequest, onLate?: (outcome: AssistantActionOutcome) => void): Promise<AssistantActionOutcome> {
    const { connection } = request.call;
    if (!this.#mcp.some((candidate) => candidate.name === connection)) {
      return { performed: false, detail: `The owner has no MCP connection named ${String(connection).slice(0, 40)} any more, so nothing was called.` };
    }
    const reached = await this.#mcpGateway();
    if (reached === undefined) return { performed: false, detail: "The Assistant gateway isn't running, so nothing was called. Check the factory's log." };
    const { running, gateway } = reached;
    const requestId = randomUUID();
    // The Assistant writes the call in its activity: it made none, and is asked to make none.
    const record = (tried: "succeeded" | "failed" | undefined) => {
      const child = this.#running?.child;
      if (tried === undefined || child === undefined) return;
      try {
        child.send({ type: "RecordApprovedMcpCall", taskId: request.taskId, call: request.call, outcome: tried });
      } catch (error) {
        console.error("The factory couldn't have the Assistant record an approved MCP call", error);
      }
    };
    return new Promise((resolveOutcome) => {
      let answered: ((outcome: AssistantActionOutcome) => void) | undefined = resolveOutcome;
      const timer = setTimeout(() => {
        answered = undefined;
        resolveOutcome({ performed: false, unknown: true, detail: `No answer from the MCP server yet; the call may still have been made. Check ${connection} before asking again.` });
      }, this.#options.mcpCallTimeoutMs ?? MCP_CALL_TIMEOUT_MS);
      running.mcpCalls.set(requestId, (result) => {
        clearTimeout(timer);
        running.mcpCalls.delete(requestId);
        const { outcome, tried } = mcpCallOutcome(result, connection);
        record(tried);
        if (answered !== undefined) answered(outcome);
        else if (result !== undefined) onLate?.(outcome);
      });
      gateway.send({ type: "McpApprovedCall", requestId, callId: request.callId, call: request.call });
    });
  }

  /**
   * The owner's MCP connections (ADR-0017): kept for each gateway's start-up
   * line, and sent at once over the IPC channel to a gateway that runs.
   */
  setMcpConnections(connections: readonly AssistantMcpConnection[]): void {
    this.#mcp = checkMcpConnections(connections);
    const running = this.#running;
    if (running !== undefined) this.#sendMcp(running);
  }

  /** Listeners for the refresh tokens the gateway was handed in place of the ones it held. */
  readonly #renewalListeners: ((renewal: AssistantMcpRefreshTokenRenewal) => void)[] = [];

  /** Tells the factory (the Foreman) of each refresh token the gateway was handed in place of the one it held, to keep in the Keychain. */
  onMcpRefreshTokenRenewed(listener: (renewal: AssistantMcpRefreshTokenRenewal) => void): void {
    this.#renewalListeners.push(listener);
  }

  /** Listeners for the calls that found a connection's credential refused or its sign-in expired. */
  readonly #signInRefusedListeners: ((refused: AssistantMcpSignInRefused) => void)[] = [];

  /** Tells the factory (the Foreman) of each call that found a connection's credential refused or its sign-in expired, so the card says so at once. */
  onMcpSignInRefused(listener: (refused: AssistantMcpSignInRefused) => void): void {
    this.#signInRefusedListeners.push(listener);
  }

  /** What the gateway said of a refused sign-in, taken field by field: only for a connection the factory sent it, a known refusal and its words. */
  #signInRefused(message: { readonly name?: unknown; readonly refusal?: unknown; readonly reason?: unknown }): void {
    const { name, refusal, reason } = message;
    const known = MCP_SIGN_IN_REFUSALS.find((candidate) => candidate === refusal);
    if (typeof name !== "string" || known === undefined || !this.#mcp.some((connection) => connection.name === name)) return;
    const words = typeof reason === "string" ? reason.slice(0, 500) : "";
    for (const listener of this.#signInRefusedListeners) listener({ name, refusal: known, reason: words });
  }

  /** What the gateway said of a rotated refresh token, taken field by field: only for a connection the factory sent it, signed in with that token. */
  #renewed(message: { readonly name?: unknown; readonly refreshToken?: unknown; readonly replaces?: unknown }): void {
    const { name, refreshToken, replaces } = message;
    if (typeof name !== "string" || typeof refreshToken !== "string" || typeof replaces !== "string" || refreshToken === "" || refreshToken.length > 8192) return;
    const held = this.#mcp.find((connection) => connection.name === name);
    if (held?.credential?.kind !== "oauth") return;
    for (const listener of this.#renewalListeners) listener({ name, refreshToken, replaces });
  }

  /** Sends the gateway the MCP set if it holds another (it may have started with an older one). */
  #sendMcp(running: Running): void {
    const gateway = running.gateway;
    if (gateway === undefined || !gateway.connected || running.mcpSent === this.#mcp) return;
    running.mcpSent = this.#mcp;
    gateway.send({ type: "McpSetConnections", requestId: randomUUID(), connections: this.#mcp });
  }

  /**
   * Has the Assistant gateway list one MCP connection's tools (ADR-0017):
   * the factory asks over the gateway's IPC channel and never connects to
   * the server itself. A gateway runs whenever the owner has an MCP
   * connection; an Assistant that started without one is restarted with one.
   */
  async listMcpTools(name: string): Promise<AssistantMcpToolsResult> {
    if (!this.#mcp.some((connection) => connection.name === name)) {
      return { ok: false, refusal: "no-connection", reason: `The Assistant gateway holds no MCP connection named ${String(name).slice(0, 40)}.` };
    }
    const reached = await this.#mcpGateway();
    if (reached === undefined) {
      return { ok: false, refusal: "gateway-down", reason: "The Assistant gateway isn't running, so it couldn't list the tools. Check the factory's log." };
    }
    const { running, gateway } = reached;
    const requestId = randomUUID();
    return new Promise((resolveResult) => {
      const timer = setTimeout(() => settle({ ok: false, refusal: "timeout", reason: "The Assistant gateway didn't say what the MCP server listed in time." }), MCP_LIST_TIMEOUT_MS);
      const settle = (result: McpToolsReport | undefined) => {
        clearTimeout(timer);
        running.mcpListings.delete(requestId);
        resolveResult(mcpToolsOutcome(result));
      };
      running.mcpListings.set(requestId, settle);
      gateway.send({ type: "McpListTools", requestId, name });
    });
  }

  /**
   * The running gateway to ask about an MCP connection, holding the current
   * set: an Assistant that started with nothing for a gateway to hold is
   * started again with one. None if the gateway isn't running.
   */
  async #mcpGateway(): Promise<{ readonly running: Running; readonly gateway: ChildProcess } | undefined> {
    let running = await this.#ensureRunning();
    if (running.gateway === undefined && running.gatewayHolds === undefined) {
      // It started with nothing for a gateway to hold: start it again with one.
      await this.restart();
      running = await this.#ensureRunning();
    }
    const gateway = running.gateway;
    if (gateway === undefined || !gateway.connected || gateway.exitCode !== null || gateway.signalCode !== null) return undefined;
    this.#sendMcp(running);
    return { running, gateway };
  }

  /** The factory's env, as the process would start with it now. */
  #env(): Readonly<Record<string, string | undefined>> {
    const { env } = this.#options;
    return typeof env === "function" ? env() : env;
  }

  /** A schedule's skip check: the process counts unread mail through the owner's Gmail MCP connection, without its model. Only the number comes back. */
  async countUnreadMail(query: AssistantMailQuery): Promise<number> {
    const running = await this.#ensureRunning();
    const countId = `count-${++this.#counts}`;
    return new Promise((resolveCount, rejectCount) => {
      running.counts.set(countId, { resolve: resolveCount, reject: rejectCount });
      running.child!.send({
        type: "CountUnreadMail",
        countId,
        ...(query.from !== undefined && { from: query.from }),
        ...(query.matching !== undefined && { matching: query.matching }),
      });
    });
  }

  /**
   * The page of its memory the owner is viewing, from its process (starting
   * it if need be). Nothing of it is kept here: the answer is handed on.
   */
  async listMemory(query: AssistantMemoryQuery): Promise<AssistantMemoryPage> {
    const limit = Math.min(Math.max(1, Math.floor(query.limit) || 1), MEMORY_PAGE_LIMIT);
    return (await this.#askMemory({ type: "ListMemory", limit, ...(query.search !== undefined && { search: query.search }) }, limit)) as AssistantMemoryPage;
  }

  /** Forgets one memory or everything, or pauses or resumes new memories, in its process. */
  async changeMemory(change: AssistantMemoryChange): Promise<AssistantMemoryChangeOutcome> {
    const message =
      "forget" in change
        ? { type: "ForgetMemory", entryId: change.forget }
        : "forgetEverything" in change
          ? { type: "ForgetAllMemory" }
          : { type: "PauseMemory", paused: change.paused };
    return (await this.#askMemory(message, 0)) as AssistantMemoryChangeOutcome;
  }

  /**
   * One of the owner's note actions, done in its process (starting it if need be); its answer is handed on and not kept.
   * With no answer in time (an image too old to answer at all), it fails, and an answer after that is dropped.
   */
  async notes<R extends AssistantNoteRequest>(request: R): Promise<AssistantNoteAnswer<R>> {
    const running = await this.#ensureRunning();
    const requestId = `note-${++this.#memoryRequests}`;
    return new Promise((resolveAnswer, rejectAnswer) => {
      const timer = setTimeout(() => {
        running.noteRequests.delete(requestId);
        rejectAnswer(new Error(NOTE_REQUEST_NO_ANSWER));
      }, this.#options.noteRequestTimeoutMs ?? NOTE_REQUEST_TIMEOUT_MS);
      const settle = <T>(then: (value: T) => void) => (value: T) => {
        clearTimeout(timer);
        then(value);
      };
      running.noteRequests.set(requestId, { resolve: settle(resolveAnswer as (answer: AssistantNoteAnswer) => void), reject: settle(rejectAnswer) });
      running.child!.send({ ...request, requestId });
    });
  }

  /**
   * One of the owner's fact actions, done in its process (starting it if need be): every fact comes back, taken
   * field by field and capped, handed on and not kept. With no answer in time, it fails, as a note action does.
   */
  async facts(request: AssistantFactRequest): Promise<AssistantFactsAnswer> {
    const running = await this.#ensureRunning();
    const requestId = `fact-${++this.#memoryRequests}`;
    return new Promise((resolveAnswer, rejectAnswer) => {
      const timer = setTimeout(() => {
        running.noteRequests.delete(requestId);
        rejectAnswer(new Error(NOTE_REQUEST_NO_ANSWER));
      }, this.#options.noteRequestTimeoutMs ?? NOTE_REQUEST_TIMEOUT_MS);
      const settle = <T>(then: (value: T) => void) => (value: T) => {
        clearTimeout(timer);
        then(value);
      };
      running.noteRequests.set(requestId, { resolve: settle(resolveAnswer as (answer: ZoneAnswer) => void), reject: settle(rejectAnswer) });
      running.child!.send({ ...request, requestId });
    });
  }

  async #askMemory(message: Record<string, unknown>, limit: number): Promise<MemoryAnswer> {
    const running = await this.#ensureRunning();
    const requestId = `memory-${++this.#memoryRequests}`;
    return new Promise((resolveAnswer, rejectAnswer) => {
      running.memoryRequests.set(requestId, { limit, resolve: resolveAnswer, reject: rejectAnswer });
      running.child!.send({ ...message, requestId });
    });
  }

  /** Whether the Assistant reads the owner's GitHub and its notifications, as its process said (starting it if need be). */
  async github(): Promise<AssistantGitHubState> {
    return (await this.#ensureRunning()).github ?? NO_GITHUB;
  }

  /** Hears the running process say its GitHub state changed (GitHub refused one of its tokens). */
  onGitHubChanged(listener: (state: AssistantGitHubState) => void): void {
    this.#githubListeners.push(listener);
  }

  /** Takes a GitHub state the process said, if it is one, and passes on a change from what was last heard. */
  #takeGitHub(running: Running, github: unknown, notifications: unknown): void {
    const state: AssistantGitHubState = {
      github: CONNECTOR_STATES.find((known) => known === github) ?? "not-connected",
      notifications: CONNECTOR_STATES.find((known) => known === notifications) ?? "not-connected",
    };
    running.github = state;
    const previous = this.#lastGitHub;
    this.#lastGitHub = state;
    if (previous !== undefined && (previous.github !== state.github || previous.notifications !== state.notifications)) {
      for (const listener of this.#githubListeners) listener(state);
    }
  }

  /**
   * What answers the owner in the running process (canned answers, or Claude
   * on the Agent SDK with its model and per-Task budget), as the process said
   * when it started (starting it if need be): what the Assistant's model card shows.
   */
  async running(): Promise<AssistantRunning> {
    return (await this.#ensureRunning()).running ?? { runtime: "canned" };
  }

  /**
   * What the Assistant looked up, newest first, as its process reads it from
   * its data folder (starting it if need be). Only an entry's fields are
   * taken from what it answers: anything else is dropped.
   */
  async accessLog(): Promise<readonly AssistantAccessEntry[]> {
    const answer = await this.#askAccessLog("ReadAccessLog");
    return "entries" in answer ? answer.entries : [];
  }

  /** Deletes the Assistant's whole access log; resolves with how many entries went. */
  async clearAccessLog(): Promise<number> {
    const answer = await this.#askAccessLog("ClearAccessLog");
    return "removed" in answer ? answer.removed : 0;
  }

  async #askAccessLog(type: "ReadAccessLog" | "ClearAccessLog"): Promise<AccessLogAnswer> {
    const running = await this.#ensureRunning();
    const child = running.child!;
    const requestId = randomUUID();
    return new Promise((resolveAnswer, rejectAnswer) => {
      const timer = setTimeout(() => {
        running.accessRequests.delete(requestId);
        rejectAnswer(new Error("The Assistant didn't answer about its access log in time."));
      }, ACCESS_LOG_TIMEOUT_MS);
      const settle = <T>(then: (value: T) => void) => (value: T) => {
        clearTimeout(timer);
        running.accessRequests.delete(requestId);
        then(value);
      };
      running.accessRequests.set(requestId, { resolve: settle(resolveAnswer), reject: settle(rejectAnswer) });
      child.send({ type, requestId });
    });
  }

  /**
   * Answers a working Task's `order_status` with `answer` (the Foreman's
   * status text), which only reads: nothing the Assistant sends can decide or
   * change anything. Only an Order id, checked, crosses in; only text crosses back.
   */
  onOrderStatusAsked(answer: (orderId: string | undefined) => string): void {
    this.#orderStatus = answer;
  }

  /** The running process's id and working folder, if it is running. */
  processInfo(): { readonly pid: number; readonly cwd: string } | undefined {
    return this.#running?.info;
  }

  /**
   * Where the Assistant runs (its Docker container, or a process on the Mac),
   * as it last started or tried to, and in its container why it couldn't
   * (Docker not running, the image missing), in words for the owner. Before
   * any start, what the env says.
   */
  isolation(): { readonly mode: AssistantIsolation; readonly problem?: string } {
    return this.#isolation ?? { mode: assistantIsolationFromEnv(this.#env()) };
  }

  /** Hears where it runs change, or its container's problem start or clear: so the model card needs attention, or stops, without a save. */
  onIsolationChanged(listener: (isolation: { readonly mode: AssistantIsolation; readonly problem?: string }) => void): void {
    this.#isolationListeners.push(listener);
  }

  #setIsolation(next: { mode: AssistantIsolation; problem?: string }): void {
    const previous = this.isolation();
    this.#isolation = next;
    if (previous.mode === next.mode && previous.problem === next.problem) return;
    for (const listener of this.#isolationListeners) listener(next);
  }

  /** The running Assistant gateway's process id, if one runs beside the Assistant. */
  gatewayInfo(): { readonly pid: number } | undefined {
    const gateway = this.#running?.gateway;
    return gateway?.pid !== undefined && gateway.exitCode === null && gateway.signalCode === null ? { pid: gateway.pid } : undefined;
  }

  /**
   * Stops the running process and starts a new one, which reads the env
   * again: how a change to the Assistant's connections (its model, its tokens,
   * its MCP connections) takes effect. Its Tasks in flight fail, as they would
   * on any restart. With no process running there is nothing to restart: the
   * next Task starts one with the new env. But when its container couldn't
   * start, a restart tries again, so a save says whether it starts now.
   */
  async restart(): Promise<void> {
    const running = this.#running;
    if (this.#stopped) return;
    if (!running) {
      if (this.#isolation?.problem !== undefined) await this.#ensureRunning();
      return;
    }
    await this.#replace(running, RESTARTED);
    await this.#ensureRunning();
  }

  /** Stops the process, and its gateway, for good. */
  stop(): void {
    this.#stopped = true;
    this.#running?.child?.kill();
    this.#running?.gateway?.kill();
    this.#running = undefined;
  }

  /** Stops a running process and its gateway, failing its Tasks with `reason`. */
  async #replace(running: Running, reason: string): Promise<void> {
    if (this.#running === running) this.#running = undefined;
    running.stopReason = reason;
    const done = Promise.all([zoneExited(running.child), exited(running.gateway)]);
    running.child?.kill();
    running.gateway?.kill();
    await done;
  }

  async #ensureRunning(): Promise<Running> {
    if (this.#stopped) throw new Error("The Assistant has been stopped.");
    const current = this.#running;
    if (current?.gatewayStopped && current.info) {
      // Its gateway stopped while it ran: start both again, so it has its tokens' gateway back.
      await this.#replace(current, GATEWAY_STOPPED);
      return this.#ensureRunning();
    }
    if (current) return current.ready.then(() => current);
    const { dataDir, forbiddenDirs } = this.#options;
    const refusal = checkAssistantDataDir(dataDir, forbiddenDirs) ?? checkAssistantSkillsDir(this.#skillsDir, [dataDir, ...forbiddenDirs]);
    if (refusal) throw new Error(refusal);
    const running = this.#launch();
    return running.ready.then(() => running);
  }

  /** Starts the gateway (if the Assistant has anything for it to hold), then the Assistant's process with the gateway's address. */
  #launch(): Running {
    const { dataDir, env } = this.#options;
    const factoryEnv = typeof env === "function" ? env() : env;
    let markReady: (info: { pid: number; cwd: string }) => void = () => {};
    let markFailed: (error: Error) => void = () => {};
    const running: Running = {
      ready: new Promise((resolveReady, rejectReady) => {
        markReady = resolveReady;
        markFailed = rejectReady;
      }),
      reporters: new Map(),
      heartbeatReporters: new Map(),
      decisions: new Map(),
      accessRequests: new Map(),
      counts: new Map(),
      memoryRequests: new Map(),
      noteRequests: new Map(),
      githubWrites: new Map(),
      mcpListings: new Map(),
      mcpCalls: new Map(),
    };
    this.#running = running;

    const isolation = assistantIsolationFromEnv(factoryEnv);
    // A container's problem stays until it starts, so trying again while Docker is still down changes nothing.
    if (this.#isolation?.mode !== isolation) this.#setIsolation({ mode: isolation });
    const start = async () => {
      // In its container the gateway is its only way out (web pages included), so one runs even with nothing to hold; and so it does for MCP connections.
      const access = await this.#startGateway(running, factoryEnv, isolation === "docker" || this.#mcp.length > 0);
      if (this.#running !== running) {
        running.gateway?.kill();
        throw new Error("The Assistant was stopped before it started.");
      }
      const workspace = join(resolve(dataDir), "workspace");
      mkdirSync(workspace, { recursive: true, mode: 0o700 });
      running.child =
        isolation === "docker"
          ? await this.#startContainer(running, factoryEnv, access)
          : forkedZone(
              fork(/* turbopackIgnore: true */ entryPoint(), [], {
                cwd: workspace,
                env: assistantProcessEnv(factoryEnv, resolve(dataDir), access) as NodeJS.ProcessEnv,
                // None of the factory's Node flags (loaders, inspectors) carry over.
                execArgv: [],
                serialization: "json",
                stdio: ["ignore", "inherit", "inherit", "ipc"],
              }),
            );
      this.#setIsolation({ mode: isolation, ...(running.staleImage !== undefined && { problem: running.staleImage }) });
      this.#follow(running, running.child, markReady, markFailed);
    };
    start().catch((error: unknown) => {
      if (this.#running === running) this.#running = undefined;
      // Nothing runs beside an Assistant that didn't start.
      running.gateway?.kill();
      if (error instanceof ContainerUnavailable) this.#setIsolation({ mode: "docker", problem: error.message });
      markFailed(error instanceof Error ? error : new Error(String(error)));
    });
    return running;
  }

  /**
   * Starts the Assistant's container (ASSISTANT_ISOLATION=docker): Docker
   * running, the image there, the internal network and the relay to the
   * gateway's port made ready first, or a plain reason why not, and never a
   * process on the Mac instead. Its env holds no credential and no key: the
   * key goes as the first line on its stdin.
   */
  async #startContainer(running: Running, env: Readonly<Record<string, string | undefined>>, access: GatewayAccess | undefined): Promise<AssistantZone> {
    const containers = (this.#containers ??= this.#options.containers ?? new DockerAssistantContainers());
    const image = this.#options.image ?? ASSISTANT_IMAGE;
    const gatewayPort = access?.url === undefined ? undefined : Number(new URL(access.url).port);
    const prepared = await containers.prepare({ ...(gatewayPort !== undefined && { gatewayPort }), image });
    if (this.#running !== running) throw new Error("The Assistant was stopped before it started.");
    // An image built from older zone code (or before images said which) still starts; the card and the log say to rebuild it.
    const ours = factoryZoneCode();
    if (ours !== undefined && prepared.code !== ours) {
      running.staleImage = STALE_IMAGE;
      console.error(STALE_IMAGE);
    }
    const dataDir = resolve(this.#options.dataDir);
    // Mounted read-only, so it must be there first; each Task's Skills appear in it as they are written.
    const skillsDir = this.#skillsDir;
    mkdirSync(skillsDir, { recursive: true, mode: 0o700 });
    const spec = assistantContainerSpec({ dataDir, skillsDir, env: assistantContainerEnv(env, dataDir, access), user: containers.user, image, names: containers.names });
    return containerZone(containers.run(spec), access?.url === undefined ? undefined : access.key);
  }

  /**
   * Starts the Assistant gateway with the Assistant's tokens, if it has
   * any (or, with `always`, with none, for its credential-free `/web` route):
   * what the Assistant may know of it. If the gateway can't start, the
   * Assistant still starts, knowing what the gateway would hold but not
   * where it is, so it says it isn't connected and why; it never gets the tokens instead.
   */
  async #startGateway(running: Running, env: Readonly<Record<string, string | undefined>>, always = false): Promise<GatewayAccess | undefined> {
    const key = newGatewayKey();
    const wanted = gatewayConfigFromEnv(env, key) ?? (always ? { config: { key }, holds: {} } : undefined);
    if (wanted === undefined) return undefined;
    running.gatewayHolds = wanted.holds;
    // The MCP connections go on its start-up line, beside its tokens: never in its env or on its command line.
    const mcp = this.#mcp;
    const mcpTestBase = mcpTestBaseFromEnv(env);
    const config = { ...wanted.config, ...(mcp.length > 0 && { mcp }), ...(mcpTestBase !== undefined && { mcpTestBase }) };
    try {
      const gateway = await startGatewayProcess(config, env);
      running.gateway = gateway.child;
      running.mcpSent = mcp;
      gateway.child.on("message", (message: FromGateway) => {
        if (message?.type === "McpRefreshTokenRenewed") {
          this.#renewed(message);
          return;
        }
        if (message?.type === "McpSignInRefused") {
          this.#signInRefused(message);
          return;
        }
        if (message?.type === "McpToolsListed") {
          running.mcpListings.get(String(message.requestId))?.(message.result);
          return;
        }
        if (message?.type === "McpApprovedCallDone") {
          running.mcpCalls.get(String(message.requestId))?.(message.result);
          return;
        }
        if (message?.type !== "GitHubWriteDone") return;
        running.githubWrites.get(String(message.requestId))?.(message.result);
      });
      // The set may have changed while it started.
      this.#sendMcp(running);
      gateway.child.once("exit", () => {
        for (const settle of [...running.githubWrites.values()]) settle(undefined);
        for (const settle of [...running.mcpListings.values()]) settle(undefined);
        for (const settle of [...running.mcpCalls.values()]) settle(undefined);
        if (running.stopReason !== undefined || this.#stopped) return;
        running.gatewayStopped = true;
        console.error("The Assistant gateway stopped. The Assistant starts again with a new one at its next Task or heartbeat.");
      });
      return { holds: wanted.holds, url: gateway.url, key };
    } catch (error) {
      // The reason never holds a token: the gateway's start-up errors name only what went wrong.
      console.error(error instanceof Error ? error.message : "The Assistant gateway couldn't start.");
      return { holds: wanted.holds };
    }
  }

  /** Takes what the Assistant's process says, and fails what it was asked when it stops. */
  #follow(running: Running, child: AssistantZone, markReady: (info: { pid: number; cwd: string }) => void, markFailed: (error: Error) => void): void {
    const { reporters, heartbeatReporters, decisions, counts, accessRequests, memoryRequests, noteRequests } = running;
    child.onMessage((message: FromAssistant) => {
      if (message.type === "AccessLogRead" || message.type === "AccessLogCleared" || message.type === "AccessLogFailed") {
        const request = accessRequests.get(message.requestId);
        if (request === undefined) return;
        if (message.type === "AccessLogFailed") request.reject(new Error(`The Assistant couldn't read its access log: ${String(message.reason)}`));
        else if (message.type === "AccessLogCleared") request.resolve({ removed: Number.isInteger(message.removed) && message.removed >= 0 ? message.removed : 0 });
        else {
          // Only the entry fields cross: anything else in what the process sent is dropped here.
          const sent: unknown[] = Array.isArray(message.entries) ? message.entries.slice(0, MAX_ACCESS_ENTRIES) : [];
          request.resolve({ entries: sent.map(parseAccessEntry).filter((entry): entry is AssistantAccessEntry => entry !== undefined) });
        }
        return;
      }
      if (message.type === "OrderStatusAsked") {
        // Only for a Task the process is working on, and only an id-shaped Order id: nothing else it says is read.
        const { requestId, taskId, orderId } = message as { requestId?: unknown; taskId?: unknown; orderId?: unknown };
        if (typeof requestId !== "string" || requestId === "" || requestId.length > 200 || typeof taskId !== "string" || !reporters.has(taskId)) return;
        const wanted = typeof orderId === "string" && /^#?[A-Za-z0-9-]{1,64}$/.test(orderId.trim()) ? orderId.trim() : undefined;
        let text: string;
        try {
          text = this.#orderStatus === undefined ? "The factory can't tell an Order's status here." : this.#orderStatus(wanted);
        } catch (error) {
          text = `The factory couldn't read the Order's status: ${error instanceof Error ? error.message : String(error)}`;
        }
        child.send({ type: "OrderStatusAnswered", requestId, text: text.slice(0, ORDER_STATUS_TEXT_LIMIT) });
        return;
      }
      if (message.type === "Ready") {
        running.info = { pid: message.pid, cwd: message.cwd };
        // Only one of the known words is taken: nothing else the process sends is kept.
        const runtime = RUNTIMES.find((known) => known === message.runtime) ?? "canned";
        running.running = {
          runtime,
          ...(runtime === "agent-sdk" && isAssistantModelName(message.model) && { model: message.model }),
          ...(runtime === "agent-sdk" && isTaskBudgetUsd(message.taskBudgetUsd) && { taskBudgetUsd: message.taskBudgetUsd }),
          ...(runtime === "ollama" && ollamaModelProblem(message.model) === undefined && { localModel: message.model }),
        };
        this.#takeGitHub(running, message.github, message.githubNotifications);
        markReady(running.info);
        return;
      }
      if (message.type === "GitHubReported") {
        // Only words from the process that is running now count.
        if (this.#running === running) this.#takeGitHub(running, message.github, message.notifications);
        return;
      }
      if (message.type === "HeartbeatReported" || message.type === "HeartbeatFailed") {
        const onHeartbeat = heartbeatReporters.get(message.heartbeatId);
        heartbeatReporters.delete(message.heartbeatId);
        onHeartbeat?.(message).catch((error: unknown) => console.error("The factory failed to take an Assistant heartbeat", error));
        return;
      }
      if (message.type === "UnreadMailCounted" || message.type === "UnreadMailCountFailed") {
        const waiting = counts.get(message.countId);
        counts.delete(message.countId);
        // Only a whole number crosses back.
        if (message.type === "UnreadMailCounted" && Number.isSafeInteger(message.count) && message.count >= 0) waiting?.resolve(message.count);
        else waiting?.reject(new Error(message.type === "UnreadMailCountFailed" ? String(message.reason) : "The Assistant's count wasn't a number."));
        return;
      }
      if (message.type === "MemoryListed" || message.type === "MemoryChanged" || message.type === "MemoryRequestFailed") {
        const waiting = memoryRequests.get(message.requestId);
        memoryRequests.delete(message.requestId);
        if (!waiting) return;
        if (message.type === "MemoryRequestFailed") waiting.reject(new Error(String(message.reason)));
        else if (message.type === "MemoryChanged") waiting.resolve({ forgotten: wholeNumber(message.forgotten), paused: message.paused === true });
        else {
          // Never more than the page asked for.
          const entries = (Array.isArray(message.entries) ? message.entries : []).slice(0, waiting.limit).flatMap((entry) => memoryEntry(entry) ?? []);
          waiting.resolve({ entries, total: wholeNumber(message.total), paused: message.paused === true });
        }
        return;
      }
      if (message.type === "NotesListed" || message.type === "NoteAnswered" || message.type === "NoteDeleted" || message.type === "NoteAttachmentRead" || message.type === "NoteRequestFailed") {
        const waiting = noteRequests.get(message.requestId);
        noteRequests.delete(message.requestId);
        if (message.type === "NoteRequestFailed") waiting?.reject(new NoteRefusal(String(message.reason)));
        else if (message.type === "NotesListed") waiting?.resolve({ notes: message.notes, total: wholeNumber(message.total) });
        else if (message.type === "NoteAnswered") waiting?.resolve({ note: message.note });
        else if (message.type === "NoteDeleted") waiting?.resolve({ deleted: message.deleted === true });
        else waiting?.resolve({ attachment: message.attachment, data: message.data });
        return;
      }
      if (message.type === "FactsAnswered" || message.type === "FactRequestFailed") {
        const waiting = noteRequests.get(message.requestId);
        noteRequests.delete(message.requestId);
        if (message.type === "FactRequestFailed") waiting?.reject(new Error(String(message.reason)));
        else waiting?.resolve({ facts: factsOf(message.facts), ...(typeof message.factId === "string" && { factId: message.factId }) });
        return;
      }
      if (message.type === "RequestNotUnderstood") {
        // Whichever request waits on this id fails, with the likely cause; nothing else the message says is read.
        const requestId = String(message.requestId);
        const waiting = noteRequests.get(requestId) ?? memoryRequests.get(requestId) ?? accessRequests.get(requestId);
        noteRequests.delete(requestId);
        memoryRequests.delete(requestId);
        accessRequests.delete(requestId);
        waiting?.reject(new Error(notUnderstood(message.requestType)));
        return;
      }
      if (message.type === "ActionSettled") {
        const settle = decisions.get(message.actionId);
        decisions.delete(message.actionId);
        settle?.({ performed: message.performed === true, detail: String(message.detail) });
        return;
      }
      const onReport = reporters.get(message.taskId);
      if (!onReport) return;
      // Proposals and Costs come before the answer; the answer or the failure ends the Task.
      if (message.type === "Answered" || message.type === "Failed") reporters.delete(message.taskId);
      onReport(message).catch((error: unknown) => console.error("The factory failed to take an Assistant report", error));
    });
    child.onExit(() => {
      if (this.#running === running) this.#running = undefined;
      // Its gateway serves no one else.
      running.gateway?.kill();
      markFailed(new Error("The Assistant's process stopped before it was ready."));
      const reason = running.stopReason ?? "The Assistant's process stopped.";
      const undecided = [...decisions.values()];
      decisions.clear();
      for (const settle of undecided) settle({ performed: false, detail: "The Assistant's process stopped before it said what came of the action." });
      const uncounted = [...counts.values()];
      counts.clear();
      for (const waiting of uncounted) waiting.reject(new Error(reason));
      const unanswered = [...memoryRequests.values(), ...noteRequests.values()];
      memoryRequests.clear();
      noteRequests.clear();
      for (const waiting of unanswered) waiting.reject(new Error(reason));
      for (const request of [...accessRequests.values()]) request.reject(new Error("The Assistant's process stopped before it answered about its access log."));
      const orphans = [...reporters];
      reporters.clear();
      for (const [taskId, onReport] of orphans) {
        onReport({ type: "Failed", taskId, reason }).catch(() => {});
      }
      const heartbeats = [...heartbeatReporters];
      heartbeatReporters.clear();
      for (const [heartbeatId, onReport] of heartbeats) {
        onReport({ type: "HeartbeatFailed", heartbeatId, reason }).catch(() => {});
      }
    });
    child.onError((error) => markFailed(error));
  }
}
