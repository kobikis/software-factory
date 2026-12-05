import type {
  AssistantHeartbeatReport,
  AssistantHeartbeatRequest,
  AssistantActionDecision,
  AssistantActionOutcome,
  AssistantConnectorState,
  AssistantMailQuery,
  AssistantPort,
  AssistantReport,
  AssistantTaskRequest,
} from "@software-factory/foreman";
import { fork, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isAssistantModelName, isTaskBudgetUsd, type AssistantModelName } from "../assistant-settings.ts";
import type { AssistantRuntimeName, FromAssistant } from "../protocol.ts";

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

/** An action proposed by a process that has since stopped: its successor never held it. */
const LOST_ACTION = "The Assistant restarted since it proposed this, so it no longer holds the action.";

/**
 * The environment the Assistant's process starts with: its own `ASSISTANT_*`
 * settings and credentials, and nothing of the factory's (no tokens, no
 * Brain, no Target Repos, no Docker). The factory's env file can hold both,
 * so this is where they part.
 */
export function assistantProcessEnv(env: Readonly<Record<string, string | undefined>>, dataDir: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (BASE_VARIABLES.includes(name) || (name.startsWith("ASSISTANT_") && name !== "ASSISTANT_DATA_DIR")) result[name] = value;
  }
  result.ASSISTANT_DATA_DIR = dataDir;
  return result;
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

export interface ProcessAssistantOptions {
  /** The Assistant's private folder: its workspace, its memory and its Claude config. */
  readonly dataDir: string;
  /** Folders the factory uses (the Brain, the Target Repo clones) that the data folder must stay out of. */
  readonly forbiddenDirs: readonly string[];
  /**
   * The factory's environment, or how to get it each time the process starts (so a
   * connection changed since is picked up). Only the Assistant's own `ASSISTANT_*` settings pass to it.
   */
  readonly env: Readonly<Record<string, string | undefined>> | (() => Readonly<Record<string, string | undefined>>);
}

interface Running {
  readonly child: ChildProcess;
  readonly ready: Promise<{ pid: number; cwd: string }>;
  info?: { pid: number; cwd: string };
  /** Why its Tasks fail when it stops; set when the factory stops it on purpose. */
  stopReason?: string;
  /** What this process was asked and hasn't answered yet: each process keeps its own, so one stopping never touches another's. */
  readonly reporters: Map<string, (report: AssistantReport) => Promise<void>>;
  readonly heartbeatReporters: Map<string, (report: AssistantHeartbeatReport) => Promise<void>>;
  /** Decisions sent to the process, waiting to hear what came of them. */
  readonly decisions: Map<string, (outcome: AssistantActionOutcome) => void>;
  /** Skip-check counts sent to the process, waiting for the number. */
  readonly counts: Map<string, { resolve(count: number): void; reject(error: Error): void }>;
  connectors?: AssistantConnectorState;
  /** What answers the owner, and on Claude with which model and budget, as the process said when it started. */
  running?: AssistantRunning;
}

/** What answers the owner in the Assistant's process: canned answers, or Claude on the Agent SDK with its model and per-Task budget. */
export interface AssistantRunning {
  readonly runtime: AssistantRuntimeName;
  readonly model?: AssistantModelName;
  readonly taskBudgetUsd?: number;
}

/** Why a Task in flight fails when the Assistant restarts with changed connections. */
const RESTARTED = "The Assistant restarted with its new connections, so it stopped this Task.";

const CONNECTOR_STATES: readonly AssistantConnectorState[] = ["connected", "demo", "not-connected", "refused"];
const RUNTIMES: readonly AssistantRuntimeName[] = ["canned", "agent-sdk"];

/**
 * The Assistant as the factory reaches it: a child process in its own trust
 * zone (ADR-0004), started on the first Task and again after it stops. Only
 * Tasks go in, over the IPC channel, and only answers, failures and Costs
 * come out.
 */
export class ProcessAssistant implements AssistantPort {
  readonly #options: ProcessAssistantOptions;
  #running: Running | undefined;
  #stopped = false;
  #counts = 0;
  readonly #connectorListeners: ((state: AssistantConnectorState) => void)[] = [];

  constructor(options: ProcessAssistantOptions) {
    this.#options = options;
  }

  async startTask(request: AssistantTaskRequest, onReport: (report: AssistantReport) => Promise<void>): Promise<void> {
    const running = await this.#ensureRunning();
    running.reporters.set(request.taskId, onReport);
    running.child.send({ type: "StartTask", taskId: request.taskId, text: request.text });
  }

  async heartbeat(request: AssistantHeartbeatRequest, onReport: (report: AssistantHeartbeatReport) => Promise<void>): Promise<void> {
    const running = await this.#ensureRunning();
    running.heartbeatReporters.set(request.heartbeatId, onReport);
    running.child.send({ type: "Heartbeat", ...request });
  }

  async decideAction(decision: AssistantActionDecision): Promise<AssistantActionOutcome> {
    // Actions live only in the process that proposed them: a new one would hold none.
    const running = this.#running;
    if (!running?.info) return { performed: false, detail: LOST_ACTION };
    return new Promise((resolveOutcome) => {
      running.decisions.set(decision.actionId, resolveOutcome);
      running.child.send({ type: "DecideAction", actionId: decision.actionId, approved: decision.approved });
    });
  }

  /** A schedule's skip check: the process counts unread mail through its connectors, without its model. Only the number comes back. */
  async countUnreadMail(query: AssistantMailQuery): Promise<number> {
    const running = await this.#ensureRunning();
    const countId = `count-${++this.#counts}`;
    return new Promise((resolveCount, rejectCount) => {
      running.counts.set(countId, { resolve: resolveCount, reject: rejectCount });
      running.child.send({
        type: "CountUnreadMail",
        countId,
        ...(query.from !== undefined && { from: query.from }),
        ...(query.matching !== undefined && { matching: query.matching }),
      });
    });
  }

  /** Whether the Assistant reads the owner's Gmail, Calendar and Drive, as its process said when it started (starting it if need be). */
  async connectors(): Promise<AssistantConnectorState> {
    return (await this.#ensureRunning()).connectors ?? "not-connected";
  }

  /**
   * What answers the owner in the running process (canned answers, or Claude
   * on the Agent SDK with its model and per-Task budget), as the process said
   * when it started (starting it if need be): what the Assistant's model card shows.
   */
  async running(): Promise<AssistantRunning> {
    return (await this.#ensureRunning()).running ?? { runtime: "canned" };
  }

  /** Hears the running process say its connector state changed (Google refused its token). */
  onConnectorsChanged(listener: (state: AssistantConnectorState) => void): void {
    this.#connectorListeners.push(listener);
  }

  /** The running process's id and working folder, if it is running. */
  processInfo(): { readonly pid: number; readonly cwd: string } | undefined {
    return this.#running?.info;
  }

  /**
   * Stops the running process and starts a new one, which reads the env
   * again: how a change to the Assistant's connections (its model, its token,
   * its Google access) takes effect. Its Tasks in flight fail, as they would
   * on any restart. With no process running there is nothing to restart: the
   * next Task starts one with the new env.
   */
  async restart(): Promise<void> {
    const running = this.#running;
    if (this.#stopped || !running) return;
    this.#running = undefined;
    running.stopReason = RESTARTED;
    const exited = new Promise<void>((resolveExit) => {
      if (running.child.exitCode !== null || running.child.signalCode !== null) resolveExit();
      else running.child.once("exit", () => resolveExit());
    });
    running.child.kill();
    await exited;
    await this.#ensureRunning();
  }

  /** Stops the process for good. */
  stop(): void {
    this.#stopped = true;
    this.#running?.child.kill();
    this.#running = undefined;
  }

  #ensureRunning(): Promise<Running> {
    if (this.#stopped) return Promise.reject(new Error("The Assistant has been stopped."));
    if (this.#running) return this.#running.ready.then(() => this.#running!);
    const { dataDir, forbiddenDirs, env } = this.#options;
    const refusal = checkAssistantDataDir(dataDir, forbiddenDirs);
    if (refusal) return Promise.reject(new Error(refusal));

    const workspace = join(resolve(dataDir), "workspace");
    mkdirSync(workspace, { recursive: true, mode: 0o700 });
    const child = fork(/* turbopackIgnore: true */ entryPoint(), [], {
      cwd: workspace,
      env: assistantProcessEnv(typeof env === "function" ? env() : env, resolve(dataDir)) as NodeJS.ProcessEnv,
      // None of the factory's Node flags (loaders, inspectors) carry over.
      execArgv: [],
      serialization: "json",
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    let markReady: (info: { pid: number; cwd: string }) => void = () => {};
    let markFailed: (error: Error) => void = () => {};
    const running: Running = {
      child,
      ready: new Promise((resolveReady, rejectReady) => {
        markReady = resolveReady;
        markFailed = rejectReady;
      }),
      reporters: new Map(),
      heartbeatReporters: new Map(),
      decisions: new Map(),
      counts: new Map(),
    };
    const { reporters, heartbeatReporters, decisions, counts } = running;
    this.#running = running;

    child.on("message", (message: FromAssistant) => {
      if (message.type === "Ready") {
        running.info = { pid: message.pid, cwd: message.cwd };
        // Only one of the known words is taken: nothing else the process sends is kept.
        running.connectors = CONNECTOR_STATES.find((state) => state === message.connectors) ?? "not-connected";
        const runtime = RUNTIMES.find((known) => known === message.runtime) ?? "canned";
        running.running = {
          runtime,
          ...(runtime === "agent-sdk" && isAssistantModelName(message.model) && { model: message.model }),
          ...(runtime === "agent-sdk" && isTaskBudgetUsd(message.taskBudgetUsd) && { taskBudgetUsd: message.taskBudgetUsd }),
        };
        markReady(running.info);
        return;
      }
      if (message.type === "ConnectorsReported") {
        const state = CONNECTOR_STATES.find((known) => known === message.connectors);
        // Only a known word from the process that is running now counts.
        if (state === undefined || this.#running !== running || running.connectors === state) return;
        running.connectors = state;
        for (const listener of this.#connectorListeners) listener(state);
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
    child.on("exit", () => {
      if (this.#running === running) this.#running = undefined;
      markFailed(new Error("The Assistant's process stopped before it was ready."));
      const reason = running.stopReason ?? "The Assistant's process stopped.";
      const undecided = [...decisions.values()];
      decisions.clear();
      for (const settle of undecided) settle({ performed: false, detail: "The Assistant's process stopped before it said what came of the action." });
      const uncounted = [...counts.values()];
      counts.clear();
      for (const waiting of uncounted) waiting.reject(new Error(reason));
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
    child.on("error", (error) => markFailed(error));
    return running.ready.then(() => running);
  }
}
