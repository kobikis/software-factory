import type {
  AssistantHeartbeatReport,
  AssistantHeartbeatRequest,
  AssistantActionDecision,
  AssistantActionOutcome,
  AssistantConnectorState,
  AssistantPort,
  AssistantReport,
  AssistantTaskRequest,
} from "@software-factory/foreman";
import { fork, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FromAssistant } from "../protocol.ts";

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
  /** The factory's environment. Only the Assistant's own `ASSISTANT_*` settings pass to it. */
  readonly env: Readonly<Record<string, string | undefined>>;
}

interface Running {
  readonly child: ChildProcess;
  readonly ready: Promise<{ pid: number; cwd: string }>;
  info?: { pid: number; cwd: string };
  connectors?: AssistantConnectorState;
}

const CONNECTOR_STATES: readonly AssistantConnectorState[] = ["connected", "demo", "not-connected"];

/**
 * The Assistant as the factory reaches it: a child process in its own trust
 * zone (ADR-0004), started on the first Task and again after it stops. Only
 * Tasks go in, over the IPC channel, and only answers, failures and Costs
 * come out.
 */
export class ProcessAssistant implements AssistantPort {
  readonly #options: ProcessAssistantOptions;
  readonly #reporters = new Map<string, (report: AssistantReport) => Promise<void>>();
  readonly #heartbeatReporters = new Map<string, (report: AssistantHeartbeatReport) => Promise<void>>();
  /** Decisions sent to the process, waiting to hear what came of them. */
  readonly #decisions = new Map<string, (outcome: AssistantActionOutcome) => void>();
  #running: Running | undefined;
  #stopped = false;

  constructor(options: ProcessAssistantOptions) {
    this.#options = options;
  }

  async startTask(request: AssistantTaskRequest, onReport: (report: AssistantReport) => Promise<void>): Promise<void> {
    const running = await this.#ensureRunning();
    this.#reporters.set(request.taskId, onReport);
    running.child.send({ type: "StartTask", taskId: request.taskId, text: request.text });
  }

  async heartbeat(request: AssistantHeartbeatRequest, onReport: (report: AssistantHeartbeatReport) => Promise<void>): Promise<void> {
    const running = await this.#ensureRunning();
    this.#heartbeatReporters.set(request.heartbeatId, onReport);
    running.child.send({ type: "Heartbeat", ...request });
  }

  async decideAction(decision: AssistantActionDecision): Promise<AssistantActionOutcome> {
    // Actions live only in the process that proposed them: a new one would hold none.
    const running = this.#running;
    if (!running?.info) return { performed: false, detail: LOST_ACTION };
    return new Promise((resolveOutcome) => {
      this.#decisions.set(decision.actionId, resolveOutcome);
      running.child.send({ type: "DecideAction", actionId: decision.actionId, approved: decision.approved });
    });
  }

  /** Whether the Assistant reads the owner's Gmail, Calendar and Drive, as its process said when it started (starting it if need be). */
  async connectors(): Promise<AssistantConnectorState> {
    return (await this.#ensureRunning()).connectors ?? "not-connected";
  }

  /** The running process's id and working folder, if it is running. */
  processInfo(): { readonly pid: number; readonly cwd: string } | undefined {
    return this.#running?.info;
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
      env: assistantProcessEnv(env, resolve(dataDir)) as NodeJS.ProcessEnv,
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
    };
    this.#running = running;

    child.on("message", (message: FromAssistant) => {
      if (message.type === "Ready") {
        running.info = { pid: message.pid, cwd: message.cwd };
        // Only one of the known words is taken: nothing else the process sends is kept.
        running.connectors = CONNECTOR_STATES.find((state) => state === message.connectors) ?? "not-connected";
        markReady(running.info);
        return;
      }
      if (message.type === "HeartbeatReported" || message.type === "HeartbeatFailed") {
        const onHeartbeat = this.#heartbeatReporters.get(message.heartbeatId);
        this.#heartbeatReporters.delete(message.heartbeatId);
        onHeartbeat?.(message).catch((error: unknown) => console.error("The factory failed to take an Assistant heartbeat", error));
        return;
      }
      if (message.type === "ActionSettled") {
        const settle = this.#decisions.get(message.actionId);
        this.#decisions.delete(message.actionId);
        settle?.({ performed: message.performed === true, detail: String(message.detail) });
        return;
      }
      const onReport = this.#reporters.get(message.taskId);
      if (!onReport) return;
      // Proposals and Costs come before the answer; the answer or the failure ends the Task.
      if (message.type === "Answered" || message.type === "Failed") this.#reporters.delete(message.taskId);
      onReport(message).catch((error: unknown) => console.error("The factory failed to take an Assistant report", error));
    });
    child.on("exit", () => {
      if (this.#running === running) this.#running = undefined;
      markFailed(new Error("The Assistant's process stopped before it was ready."));
      const undecided = [...this.#decisions.values()];
      this.#decisions.clear();
      for (const settle of undecided) settle({ performed: false, detail: "The Assistant's process stopped before it said what came of the action." });
      const orphans = [...this.#reporters];
      this.#reporters.clear();
      for (const [taskId, onReport] of orphans) {
        onReport({ type: "Failed", taskId, reason: "The Assistant's process stopped." }).catch(() => {});
      }
      const heartbeats = [...this.#heartbeatReporters];
      this.#heartbeatReporters.clear();
      for (const [heartbeatId, onReport] of heartbeats) {
        onReport({ type: "HeartbeatFailed", heartbeatId, reason: "The Assistant's process stopped." }).catch(() => {});
      }
    });
    child.on("error", (error) => markFailed(error));
    return running.ready.then(() => running);
  }
}
