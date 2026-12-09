import type { AgentMode, Settings } from "./settings.ts";

/** Where a running agent value came from: the env file, the saved Settings, the default, or a dev run, which is always pretend. */
export type AgentModeSource = "env" | "settings" | "default" | "dev";

/** How the factory runs its agents since it started (README "Agents"): what the server settled at start. */
export interface RunningAgentMode {
  readonly mode: AgentMode;
  readonly sandboxImage: string;
  readonly sources: { readonly mode: AgentModeSource; readonly sandboxImage: Exclude<AgentModeSource, "dev"> };
}

/** What the Agents section says about the running mode and the saved one, and whether it offers Restart now. */
export interface AgentModeNotice {
  readonly kind: "restart" | "dev";
  readonly title: string;
  readonly text: string;
  readonly restartNow: boolean;
}

/** Each agent mode's name, as Factory settings → Agents and Slack show it. */
export const AGENT_MODE_LABELS: Record<AgentMode, string> = { pretend: "Pretend agents", real: "Real agents" };

/** What each agent mode means for the owner. */
export const AGENT_MODE_HINTS: Record<AgentMode, string> = {
  pretend: "Free, nothing leaves the Mac",
  real: "Claude Code in Docker, spends real money",
};

const MODE_NAMES: Record<AgentMode, string> = { pretend: "pretend agents", real: "real agents" };

const SOURCE_LABELS: Record<AgentModeSource, string> = {
  env: "Set in the env file",
  settings: "From Settings",
  default: "Default",
  dev: "Pretend in dev runs",
};

/**
 * The agent mode and sandbox image the factory uses from its next start, as
 * read-only lines (Slack's `settings`): the env file's where it sets them,
 * else the saved ones, and what a restart would change.
 */
export function agentModeLines(saved: Pick<Settings, "agentMode" | "sandboxImage">, running?: RunningAgentMode): string[] {
  const fromEnv = (source: AgentModeSource | undefined) => source === "env";
  const mode = fromEnv(running?.sources.mode) ? running!.mode : saved.agentMode;
  const image = fromEnv(running?.sources.sandboxImage) ? running!.sandboxImage : saved.sandboxImage;
  const notice = running === undefined ? undefined : agentModeNotice({ running, saved, underService: true });
  return [
    `Agent mode: ${AGENT_MODE_LABELS[mode]} (${AGENT_MODE_HINTS[mode]})${fromEnv(running?.sources.mode) ? " (set in the env file)" : ""}`,
    `Sandbox image: ${image}${fromEnv(running?.sources.sandboxImage) ? " (set in the env file)" : ""}`,
    ...(notice === undefined ? [] : [`${notice.title}: ${notice.text}`]),
  ];
}

/** Each agent mode as Factory settings → Agents says it in one plain line; pretend's is also what its For testing fold says it is. */
export const AGENT_MODE_LINES: Record<AgentMode, string> = {
  real: "Real agents: Claude Code in Docker, spends real money",
  pretend: "Pretend agents: free, made-up work, for trying the factory and for tests",
};

/** Factory settings → Agents' Agent mode, at a glance: its line, whether the For testing fold starts open, and why. */
export interface AgentModeSummary {
  /** The mode the factory uses from its next start (the env file's, else the saved one). */
  readonly line: string;
  /** Open while pretend agents run or are saved, so nobody runs on a hidden setting without seeing it. */
  readonly testingOpen: boolean;
  /** Says pretend agents are on (or saved), while they are. */
  readonly pretendNotice: string | undefined;
}

/**
 * The Agent mode's plain line and its For testing fold (README "Agents"):
 * the pretend/real choice lives in the fold, closed while real agents are
 * both running and saved, and open, saying so, while pretend agents run or
 * are saved.
 */
export function agentModeSummary({ running, saved }: { running: RunningAgentMode; saved: Pick<Settings, "agentMode"> }): AgentModeSummary {
  const mode = running.sources.mode === "env" ? running.mode : saved.agentMode;
  const pretendNotice =
    running.mode === "pretend"
      ? "Pretend agents are on: Orders get made-up work."
      : mode === "pretend"
        ? "Pretend agents are saved: Orders get made-up work after a restart."
        : undefined;
  return { line: AGENT_MODE_LINES[mode], testingOpen: pretendNotice !== undefined, pretendNotice };
}

/** The words for where a running value came from. */
export function agentModeSourceLabel(source: AgentModeSource): string {
  return SOURCE_LABELS[source];
}

/**
 * Whether the factory runs what is saved: a dev run never takes the saved
 * mode; otherwise a restart is needed while the saved mode (or, with real
 * agents, the saved sandbox image) differs from the running one, except for
 * values the env file sets, which win. Undefined when they match.
 */
export function agentModeNotice({
  running,
  saved,
  underService,
}: {
  running: RunningAgentMode;
  saved: Pick<Settings, "agentMode" | "sandboxImage">;
  underService: boolean;
}): AgentModeNotice | undefined {
  if (running.sources.mode === "dev") {
    return {
      kind: "dev",
      title: "This is a dev run",
      text: "make dev and make demo always use pretend agents, whatever is saved here, so they never spend money. The saved mode applies when the factory runs as the always-on service.",
      restartNow: false,
    };
  }
  const mode = running.sources.mode === "env" ? running.mode : saved.agentMode;
  const image = running.sources.sandboxImage === "env" ? running.sandboxImage : saved.sandboxImage;
  const how = underService ? "" : " Restart it the way you started it (make service-restart for the always-on service).";
  const restart = (text: string): AgentModeNotice => ({ kind: "restart", title: "Restart the factory to use this", text: `${text}${how}`, restartNow: underService });
  if (mode !== running.mode) return restart(`It's running ${MODE_NAMES[running.mode]}; ${MODE_NAMES[mode]} start after a restart.`);
  if (mode === "real" && image !== running.sandboxImage) {
    return restart(`Real agents are running on ${running.sandboxImage}; Runs use ${image} after a restart.`);
  }
  return undefined;
}
