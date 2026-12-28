import type { BranchWork, PassChanges, PassWork, Sandbox, SandboxApp, SandboxAppResult, SandboxCommand, SandboxCommandResult, SandboxInvocation, SandboxResult } from "./sandbox.ts";

/**
 * A stand-in for Sandcastle + Claude Code in tests: no Docker, no tokens. Each
 * time the runner invokes the agent, a test picks the invocation up with
 * `next()` and plays the agent's side: stream-json lines, then an exit.
 */
export class ScriptedSandbox implements Sandbox {
  readonly invocations: SandboxInvocation[] = [];
  readonly #waiting: ((turn: ScriptedTurn) => void)[] = [];
  readonly #unclaimed: ScriptedTurn[] = [];

  invoke(invocation: SandboxInvocation): Promise<SandboxResult> {
    this.invocations.push(invocation);
    return new Promise((resolve, reject) => {
      const turn = new ScriptedTurn(invocation, resolve, reject);
      const waiter = this.#waiting.shift();
      if (waiter) waiter(turn);
      else this.#unclaimed.push(turn);
    });
  }

  /** What `inspect` reports for a branch, as a test set it. */
  readonly branchWork = new Map<string, BranchWork>();
  /** Every inspection, in order. */
  readonly inspections: { readonly targetRepo: string; readonly branch: string; readonly baseBranch?: string }[] = [];

  async inspect(work: { readonly targetRepo: string; readonly branch: string; readonly baseBranch?: string }): Promise<BranchWork> {
    this.inspections.push(work);
    return this.branchWork.get(work.branch) ?? {};
  }

  /** What `passDiff` reports for a branch, as a test set it; none: an empty diff. */
  readonly passDiffs = new Map<string, string>();
  /** The commits' own diffs `passDiff` reports for a branch, as a test set them; none: no history. */
  readonly passHistories = new Map<string, string>();
  /** Set to make `passDiff` fail with it. */
  passDiffFailure: unknown;
  /** Every pass diff read, in order. */
  readonly diffRequests: PassWork[] = [];

  async passDiff(work: PassWork): Promise<PassChanges> {
    this.diffRequests.push(work);
    if (this.passDiffFailure !== undefined) throw this.passDiffFailure;
    const history = this.passHistories.get(work.branch);
    return { diff: this.passDiffs.get(work.branch) ?? "", ...(history !== undefined && { history }) };
  }

  /** Every command run, in order. */
  readonly commands: SandboxCommand[] = [];
  readonly #waitingCommands: ((run: ScriptedCommand) => void)[] = [];
  readonly #unclaimedCommands: ScriptedCommand[] = [];

  runCommand(command: SandboxCommand): Promise<SandboxCommandResult> {
    this.commands.push(command);
    return new Promise((resolve, reject) => {
      const run = new ScriptedCommand(command, resolve, reject);
      const waiter = this.#waitingCommands.shift();
      if (waiter) waiter(run);
      else this.#unclaimedCommands.push(run);
    });
  }

  /** The next command run, once the runner makes it; a test ends it with `exit` or `crash`. */
  nextCommand(): Promise<ScriptedCommand> {
    const run = this.#unclaimedCommands.shift();
    if (run) return Promise.resolve(run);
    return new Promise((resolve) => this.#waitingCommands.push(resolve));
  }

  /** Every app started, in order. */
  readonly apps: SandboxApp[] = [];
  /** How starting an app goes, as a test sets it; by default it gets healthy. */
  playApp: (app: SandboxApp) => Promise<SandboxAppResult> = async () => ({ healthy: true });

  startApp(app: SandboxApp): Promise<SandboxAppResult> {
    this.apps.push(app);
    return this.playApp(app);
  }

  /** The next agent invocation, once the runner makes it. */
  next(): Promise<ScriptedTurn> {
    const turn = this.#unclaimed.shift();
    if (turn) return Promise.resolve(turn);
    return new Promise((resolve) => this.#waiting.push(resolve));
  }
}

/** A command running in the scripted sandbox, until a test ends it. */
export class ScriptedCommand {
  readonly command: SandboxCommand;
  readonly #resolve: (result: SandboxCommandResult) => void;
  readonly #reject: (error: unknown) => void;

  constructor(command: SandboxCommand, resolve: (result: SandboxCommandResult) => void, reject: (error: unknown) => void) {
    this.command = command;
    this.#resolve = resolve;
    this.#reject = reject;
  }

  /** The command ends. */
  exit(result: SandboxCommandResult): void {
    this.#resolve(result);
  }

  /** The sandbox couldn't run it. */
  crash(error: unknown): void {
    this.#reject(error);
  }
}

export class ScriptedTurn {
  readonly invocation: SandboxInvocation;
  readonly #resolve: (result: SandboxResult) => void;
  readonly #reject: (error: unknown) => void;

  constructor(
    invocation: SandboxInvocation,
    resolve: (result: SandboxResult) => void,
    reject: (error: unknown) => void,
  ) {
    this.invocation = invocation;
    this.#resolve = resolve;
    this.#reject = reject;
  }

  /** Streams stdout lines from Claude Code, as Sandcastle's `onAgentStreamEvent` would. */
  stream(...lines: readonly object[]): this {
    for (const line of lines) {
      const message = line as Record<string, unknown>;
      if (message.type === "assistant") {
        for (const part of (message.message as { content: Record<string, unknown>[] }).content) {
          if (part.type === "text") this.invocation.onStreamEvent({ type: "text", message: String(part.text) });
          if (part.type === "tool_use") {
            this.invocation.onStreamEvent({ type: "toolCall", name: String(part.name), formattedArgs: JSON.stringify(part.input) });
          }
        }
      }
      this.invocation.onStreamEvent({ type: "raw", line: JSON.stringify(line) });
    }
    return this;
  }

  /** The agent process exits and Sandcastle collects its commits. */
  exit(result: Partial<SandboxResult> = {}): void {
    this.#resolve({ branch: this.invocation.branch, commits: [], ...result });
  }

  /** Sandcastle rejects, e.g. with an AgentError carrying the result text. */
  crash(error: unknown): void {
    this.#reject(error);
  }
}

/** Claude Code stream-json lines, shaped like `claude -p --output-format stream-json`. */
export const line = {
  init(sessionId: string) {
    return { type: "system", subtype: "init", session_id: sessionId, model: "claude-opus-5-5", tools: [] };
  },
  text(text: string, sessionId = "session-1") {
    return { type: "assistant", message: { content: [{ type: "text", text }] }, parent_tool_use_id: null, session_id: sessionId };
  },
  toolUse(name: string, input: object, sessionId = "session-1") {
    return {
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "toolu_1", name, input }] },
      parent_tool_use_id: null,
      session_id: sessionId,
    };
  },
  /** A Stop hook's `hook_response` (with `--include-hook-events`): what the hook wrote to stdout and stderr. */
  stopHook(stderr: string, stdout = "", hookEvent = "Stop") {
    return {
      type: "system",
      subtype: "hook_response",
      hook_id: "hook-1",
      hook_name: hookEvent,
      hook_event: hookEvent,
      output: stdout,
      stdout,
      stderr,
      exit_code: 0,
      outcome: "success",
      session_id: "session-1",
    };
  },
  rateLimit(status: "allowed" | "allowed_warning" | "rejected", resetsAt: number) {
    return { type: "rate_limit_event", rate_limit_info: { status, resetsAt }, session_id: "session-1" };
  },
  result(options: {
    text: string;
    sessionId?: string;
    totalCostUsd?: number;
    isError?: boolean;
    /** Claude Code's result subtype, e.g. "error_max_budget_usd". Defaults to "success". */
    subtype?: string;
    models?: Record<string, { input: number; output: number; cacheRead?: number; cacheCreation?: number; usd: number }>;
  }) {
    const models = options.models ?? {};
    return {
      type: "result",
      subtype: options.subtype ?? "success",
      is_error: options.isError ?? false,
      session_id: options.sessionId ?? "session-1",
      result: options.text,
      num_turns: 1,
      total_cost_usd: options.totalCostUsd ?? Object.values(models).reduce((sum, model) => sum + model.usd, 0),
      usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      modelUsage: Object.fromEntries(
        Object.entries(models).map(([name, model]) => [
          name,
          {
            inputTokens: model.input,
            outputTokens: model.output,
            cacheReadInputTokens: model.cacheRead ?? 0,
            cacheCreationInputTokens: model.cacheCreation ?? 0,
            webSearchRequests: 0,
            costUSD: model.usd,
            contextWindow: 200000,
            maxOutputTokens: 32000,
          },
        ]),
      ),
      permission_denials: [],
    };
  },
};
