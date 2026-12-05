import { FakeAssistantContainers } from "./fake-containers.ts";
import type { ProcessAssistantOptions } from "./process-assistant.ts";

/**
 * Where the Assistant runs, for tests that run in both: a process on the Mac
 * (fork and IPC), or its Docker container (JSON lines on stdin and stdout),
 * the latter behind the fake container runner, which runs the same code as a
 * local process. Test-only.
 */
export const MODES = ["process", "docker"] as const;
export type Mode = (typeof MODES)[number];

/** `options` for a ProcessAssistant that runs in `mode`. */
export function inMode(mode: Mode, options: ProcessAssistantOptions): ProcessAssistantOptions {
  const { env } = options;
  return {
    ...options,
    env: typeof env === "function" ? () => ({ ...env(), ASSISTANT_ISOLATION: mode }) : { ...env, ASSISTANT_ISOLATION: mode },
    ...(mode === "docker" && { containers: new FakeAssistantContainers() }),
  };
}
