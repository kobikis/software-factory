import type { SyncStep } from "@software-factory/foreman";
import { NO_NEW_PRIVILEGES, shellQuote } from "./sandbox-hardening.ts";
import { WARM_DIR } from "./sandbox-images.ts";

/** What Sync printed, for the agent: there only when a Warm input differed. */
export const SYNC_LOG = "/tmp/factory-sync.log";

/** For tests, which run the command on a machine that isn't a sandbox. */
interface Machine {
  /** Where the image keeps the Warm inputs it was built from, at their repo paths. */
  readonly warm: string;
  readonly log: string;
  /** What runs the Sync command, quoted after it, within its time limit. */
  bounded(timeoutSeconds: number): string;
}

const SANDBOX: Machine = {
  warm: WARM_DIR,
  log: SYNC_LOG,
  bounded: (timeoutSeconds) => `${NO_NEW_PRIVILEGES} timeout --kill-after=10 ${timeoutSeconds} sh -c`,
};

/**
 * What a sandbox runs from the worktree's root before the agent starts
 * (#361): the Run Recipe's Sync command, when one of the branch's Warm inputs
 * isn't the one the image was built from. The image keeps those, so this is
 * right for whatever branch the turn is on. An image that wasn't built warm
 * has nothing to bring in line. It always exits 0: a Sync that fails (say, a
 * lockfile the agent broke) mustn't keep the agent that would fix it from
 * starting.
 */
export function syncCommand({ command, timeoutSeconds, inputs }: SyncStep, { warm, log, bounded }: Machine = SANDBOX): string {
  const seconds = Math.max(1, Math.round(timeoutSeconds));
  return [
    `warm=${shellQuote(warm)}; log=${shellQuote(log)}; changed=`,
    `if [ -d "$warm" ]; then for input in ${inputs.map(shellQuote).join(" ")}; do`,
    // A deleted input, then any tracked file of it that is new or changed. Files nothing tracks, such as caches Warm left behind, don't count.
    `if [ -e "$warm/$input" ] && [ ! -e "$input" ]; then changed=$input; else`,
    `changed=$(git -c core.quotepath=off ls-files -- "$input" | while IFS= read -r file; do cmp -s "$file" "$warm/$file" || { printf %s "$file"; break; }; done); fi`,
    `[ -z "$changed" ] || break`,
    `done; fi`,
    `if [ -n "$changed" ]; then echo "$changed differs from the one this sandbox's image was built with, so the factory ran Sync:" > "$log"`,
    `if ${bounded(seconds)} ${shellQuote(command)} >> "$log" 2>&1; then echo "Sync passed" >> "$log"; else echo "Sync failed (exit $?)" >> "$log"; fi; fi`,
    `exit 0`,
  ].join("\n");
}

/** The sandbox hook that runs it, given a little longer than the command's own limit, so the limit is what ends it. */
export function syncHook(sync: SyncStep): { readonly command: string; readonly timeoutMs: number } {
  return { command: syncCommand(sync), timeoutMs: (sync.timeoutSeconds + 30) * 1000 };
}

/** What the agent is told about it. */
export function syncProtocol({ command, inputs }: SyncStep): string {
  return `This sandbox's packages were installed from the default branch's ${inputs.join(", ")}. If any of those differs on your branch, the factory ran \`${command}\` before you started, and ${SYNC_LOG} says so; without that file, nothing differed. If it ends with "Sync failed", the installed packages are out of date: run it yourself before you read library code or run tests.`;
}
