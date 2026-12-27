import {
  CREDENTIAL_SHAPES,
  LIBRARY_PLUGIN,
  parseFinishCheckReport,
  type ClaudeAccountRefusal,
  type Cost,
  type FinishCheck,
  type PlanLimit,
} from "@software-factory/foreman";

/** A session's cumulative totals as Claude Code's `result` line reports them. */
export type SessionTotals = Cost;

export const NO_COST: Cost = {
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  estimatedUsd: 0,
};

const LIMIT_TEXT = /hit your (?:[\w-]+ )?limit/i;

/**
 * Claude Code's own report of Anthropic refusing the account, never words an
 * agent wrote (e.g. quoting a Target Repo's own 401): each pattern matches at
 * the very start of the error result's text, or of the process's error output
 * after Claude Code's exit prefix.
 */
const EXIT_PREFIX = /^claude-code exited with code \d+:\s*/;
/** An API key whose Console balance is empty: Claude Code's words, or the API error it passes on. */
const CREDIT_TEXT = /^(?:Credit balance is too low|API Error: 400\b.*credit balance is too low)/i;
/**
 * The credential refused: Claude Code's API error for Anthropic's 401 (its
 * `authentication_error`: an invalid bearer token or x-api-key, an expired
 * OAuth token), a 403 for a revoked or disabled one, or Claude Code's own
 * words for an invalid key or an expired subscription token.
 */
const CREDENTIAL_TEXT = /^(?:API Error: 401\b|API Error: 403\b.*\b(?:revoked|disabled)\b|Invalid API key\b|Invalid bearer token\b|OAuth token (?:has )?expired)/i;

/** Whether Claude Code's own error starts `text`, once its exit prefix is off. */
function claudeCodeSays(pattern: RegExp, text: string): boolean {
  return pattern.test(text.trim().replace(EXIT_PREFIX, ""));
}

/** Anything shaped like a credential in text the agent reported: a known key's shape, a bearer value, a long token. */
const REDACTED_SHAPES: readonly RegExp[] = [
  ...CREDENTIAL_SHAPES.map(({ pattern }) => new RegExp(pattern.source, "g")),
  /\bsk-ant-[\w-]*/gi,
  /(?<=\b[Bb]earer\s+)(?!token\b)[\w.~+/=-]{8,}/g,
  /(?<=\b(?:x-api-key|api[_-]?key|token)["']?\s*[:=]\s*["']?)[\w.~+/=-]{8,}/gi,
  /\b[A-Za-z0-9_-]{40,}\b/g,
];

/** `text` with every credential-looking value replaced by "[redacted]". */
export function redactCredentials(text: string): string {
  return REDACTED_SHAPES.reduce((redacted, shape) => redacted.replace(shape, "[redacted]"), text);
}

/**
 * What one `claude --print` invocation said, read from its stream-json lines.
 * Claude Code's final `result` line carries the session's cost and tokens and
 * the agent's last text; Sandcastle exposes neither, so they are read here.
 */
export class Transcript {
  sessionId: string | undefined;
  /** The plugins Claude Code loaded, by name, if its init line listed them. */
  plugins: readonly string[] | undefined;
  /** What Claude Code's init line shows it loaded that a plain session mustn't have, in words. */
  notPlain: string | undefined;
  /** The last `result` line's fields the runner needs. */
  result:
    | {
        readonly text: string;
        readonly isError: boolean;
        /** Claude Code stopped the turn at `--max-budget-usd`. */
        readonly budgetReached: boolean;
        readonly totals: SessionTotals;
        /** Every model it used, by name, sorted. */
        readonly models: readonly string[];
      }
    | undefined;
  #rateLimitRejected: { resetsAt?: string } | undefined;
  /** Every finish check the sandbox's Stop hook reported, oldest first. */
  readonly finishChecks: FinishCheck[] = [];
  /**
   * Every Skill from the Skill Library the agent (or a subagent) loaded with
   * the Skill tool, by its name in the `library` plugin, oldest first.
   */
  readonly skillsLoaded: string[] = [];
  #text: string[] = [];

  /** Reads one stdout line; anything that isn't a stream-json message is ignored. */
  read(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith("{")) return;
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }
    if (message.type === "system" && message.subtype === "init") {
      if (typeof message.session_id === "string") this.sessionId = message.session_id;
      if (Array.isArray(message.plugins)) {
        this.plugins = (message.plugins as unknown[]).flatMap((plugin) =>
          typeof plugin === "object" && plugin !== null && typeof (plugin as { name?: unknown }).name === "string"
            ? [(plugin as { name: string }).name]
            : [],
        );
      }
      this.notPlain = notPlain(message);
    }
    if (message.type === "assistant") this.#readAssistant(message);
    if (message.type === "rate_limit_event") this.#readRateLimit(message);
    if (message.type === "system" && message.subtype === "hook_response" && message.hook_event === "Stop") {
      const check = typeof message.stderr === "string" ? parseFinishCheckReport(message.stderr) : undefined;
      if (check) this.finishChecks.push(check);
    }
    // A background task can start another turn after a result, so the last one wins.
    if (message.type === "result") {
      if (typeof message.session_id === "string") this.sessionId = message.session_id;
      this.result = {
        text: typeof message.result === "string" ? message.result : this.#text.join("\n"),
        isError: message.is_error === true,
        budgetReached: message.subtype === "error_max_budget_usd",
        totals: totalsOf(message),
        models: Object.keys((message.modelUsage as object | null | undefined) ?? {}).sort(),
      };
    }
  }

  /** The agent's final words: the result text, or its streamed text if no result came. */
  get finalText(): string {
    return this.result?.text ?? this.#text.join("\n");
  }

  /** Set when the plan's usage limit stopped the invocation. */
  planLimit(errorText = ""): PlanLimit | undefined {
    const text = [this.result?.isError ? this.result.text : "", errorText].find((candidate) => LIMIT_TEXT.test(candidate));
    if (!this.#rateLimitRejected && text === undefined) return undefined;
    const message = text?.trim() || "The Claude plan's usage limit was reached.";
    const resetsAt = this.#rateLimitRejected?.resetsAt;
    return resetsAt ? { message, resetsAt } : { message };
  }

  /**
   * Set when Claude's account refused the invocation: its credit ran out, or
   * Claude refused the credential. Read from Claude Code's own error at the
   * start of the error result's text, or of the process's error output (see
   * CREDIT_TEXT and CREDENTIAL_TEXT), with any credential in it redacted.
   */
  claudeAccount(errorText = ""): ClaudeAccountRefusal | undefined {
    const texts = [this.result?.isError ? this.result.text : "", errorText];
    const credit = texts.find((candidate) => claudeCodeSays(CREDIT_TEXT, candidate));
    if (credit !== undefined) return { kind: "credit", message: redactCredentials(credit.trim()) };
    const credential = texts.find((candidate) => claudeCodeSays(CREDENTIAL_TEXT, candidate));
    if (credential !== undefined) return { kind: "credential", message: redactCredentials(credential.trim()) };
    return undefined;
  }

  #readAssistant(message: Record<string, unknown>): void {
    const content = (message.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) return;
    // A Skill a subagent loads is one the Run used too.
    for (const part of content as Record<string, unknown>[]) {
      const name = part.type === "tool_use" && part.name === "Skill" ? librarySkill(part.input) : undefined;
      if (name !== undefined) this.skillsLoaded.push(name);
    }
    // Subagent and forked-skill messages carry a parent; only the main agent speaks to the owner.
    if (message.parent_tool_use_id) return;
    for (const part of content as Record<string, unknown>[]) {
      if (part.type === "text" && typeof part.text === "string") this.#text.push(part.text);
    }
  }

  #readRateLimit(message: Record<string, unknown>): void {
    const info = message.rate_limit_info as Record<string, unknown> | undefined;
    if (info?.status !== "rejected") return;
    // resetsAt is epoch seconds, like the statusline's resets_at.
    const resetsAt = typeof info.resetsAt === "number" ? new Date(info.resetsAt * 1000).toISOString() : undefined;
    this.#rateLimitRejected = resetsAt ? { resetsAt } : {};
  }
}

/**
 * What Claude Code's init line shows it loaded besides itself: a plugin
 * (unless it is one Claude Code comes with, whose source ends in `@builtin`)
 * or an MCP server. A line that doesn't list its plugins can't show there are none.
 */
function notPlain(init: Record<string, unknown>): string | undefined {
  const { plugins, mcp_servers: servers = [] } = init as { plugins?: { name?: unknown; source?: unknown }[]; mcp_servers?: { name?: unknown }[] };
  if (!Array.isArray(plugins) || !Array.isArray(servers)) return "it didn't say which plugins and MCP servers it loaded";
  const plugin = plugins.find((loaded) => !(typeof loaded?.source === "string" && loaded.source.endsWith("@builtin")));
  if (plugin !== undefined) return `it loaded the plugin ${String(plugin?.name)}`;
  return servers.length > 0 ? `it loaded the MCP server ${String(servers[0]?.name)}` : undefined;
}

/** The library Skill a Skill tool call's input loads (`{ skill: "library:<name>" }`), by its name; undefined for any other Skill. */
function librarySkill(input: unknown): string | undefined {
  const skill = (input as { skill?: unknown } | null | undefined)?.skill;
  if (typeof skill !== "string" || !skill.startsWith(`${LIBRARY_PLUGIN}:`)) return undefined;
  const name = skill.slice(LIBRARY_PLUGIN.length + 1).trim();
  return name === "" ? undefined : name;
}

/**
 * The session's totals. `modelUsage` covers the main loop, subagents and
 * compaction; `usage` (main loop only) is the fallback.
 */
function totalsOf(result: Record<string, unknown>): SessionTotals {
  const estimatedUsd = numberOr0(result.total_cost_usd);
  const models = result.modelUsage;
  if (typeof models === "object" && models !== null && Object.keys(models).length > 0) {
    let totals = { ...NO_COST, estimatedUsd };
    for (const model of Object.values(models as Record<string, Record<string, unknown>>)) {
      totals = {
        ...totals,
        inputTokens: totals.inputTokens + numberOr0(model.inputTokens),
        outputTokens: totals.outputTokens + numberOr0(model.outputTokens),
        cacheCreationInputTokens: totals.cacheCreationInputTokens + numberOr0(model.cacheCreationInputTokens),
        cacheReadInputTokens: totals.cacheReadInputTokens + numberOr0(model.cacheReadInputTokens),
      };
    }
    return totals;
  }
  const usage = (result.usage ?? {}) as Record<string, unknown>;
  return {
    inputTokens: numberOr0(usage.input_tokens),
    outputTokens: numberOr0(usage.output_tokens),
    cacheCreationInputTokens: numberOr0(usage.cache_creation_input_tokens),
    cacheReadInputTokens: numberOr0(usage.cache_read_input_tokens),
    estimatedUsd,
  };
}

function numberOr0(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Adds two Costs. */
export function addCost(a: Cost, b: Cost): Cost {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheCreationInputTokens: a.cacheCreationInputTokens + b.cacheCreationInputTokens,
    cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
    estimatedUsd: a.estimatedUsd + b.estimatedUsd,
  };
}

/**
 * What an invocation added to a session: a resumed session's result includes
 * its earlier spend, so the new spend is the difference. A total that went
 * down (a crash can report zeros) added nothing.
 */
export function costSince(previous: SessionTotals, now: SessionTotals): Cost {
  const delta = (key: keyof Cost) => Math.max(0, now[key] - previous[key]);
  return {
    inputTokens: delta("inputTokens"),
    outputTokens: delta("outputTokens"),
    cacheCreationInputTokens: delta("cacheCreationInputTokens"),
    cacheReadInputTokens: delta("cacheReadInputTokens"),
    estimatedUsd: delta("estimatedUsd"),
  };
}

/** The larger of two totals, field by field, so a zeroed crash result never lowers the baseline. */
export function maxTotals(a: SessionTotals, b: SessionTotals): SessionTotals {
  return {
    inputTokens: Math.max(a.inputTokens, b.inputTokens),
    outputTokens: Math.max(a.outputTokens, b.outputTokens),
    cacheCreationInputTokens: Math.max(a.cacheCreationInputTokens, b.cacheCreationInputTokens),
    cacheReadInputTokens: Math.max(a.cacheReadInputTokens, b.cacheReadInputTokens),
    estimatedUsd: Math.max(a.estimatedUsd, b.estimatedUsd),
  };
}
