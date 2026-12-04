import { spawn } from "node:child_process";

/** What a finished `gh` command left behind. */
export interface GhResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs one `gh` command. The GitHub tracker talks to GitHub only through this,
 * so tests can stand in a fake GitHub.
 */
export type GhExec = (args: readonly string[], options?: { readonly stdin?: string }) => Promise<GhResult>;

/** Runs the real `gh` CLI, using whatever auth it already has. */
export const runGh: GhExec = (args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn("gh", [...args], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(options.stdin ?? "");
  });

export class GhError extends Error {
  readonly args: readonly string[];
  readonly result: GhResult;

  constructor(args: readonly string[], result: GhResult) {
    super(`gh ${args.join(" ")} failed (exit ${result.code}): ${result.stderr.trim() || result.stdout.trim()}`);
    this.name = "GhError";
    this.args = args;
    this.result = result;
  }
}
