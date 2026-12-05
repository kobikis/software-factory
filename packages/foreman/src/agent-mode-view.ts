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

const MODE_NAMES: Record<AgentMode, string> = { pretend: "pretend agents", real: "real agents" };

const SOURCE_LABELS: Record<AgentModeSource, string> = {
  env: "Set in the env file",
  settings: "From Settings",
  default: "Default",
  dev: "Pretend in dev runs",
};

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
