import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * `env` with the owner's env file (SF_ENV_FILE, default ~/.config/software-factory/env) over it: as in run.sh, the file's
 * values win over the shell's. Of the variables in `onlyFromFile`, the shell's are dropped: the service never sees them.
 */
export function envWithFile(env: Env, onlyFromFile: readonly string[] = []): Env {
  const file = env.SF_ENV_FILE || join(homedir(), ".config/software-factory/env");
  const shell = Object.fromEntries(Object.entries(env).filter(([name]) => !onlyFromFile.includes(name)));
  return { ...shell, ...(existsSync(file) ? envFileValues(readFileSync(file, "utf8")) : {}) };
}

/** The `KEY=value` lines of the owner's env file (shell syntax, as run.sh sources it): quotes and `export ` dropped, comments skipped. */
export function envFileValues(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    const raw = match[2]!.trim();
    const quoted = /^(["'])(.*)\1$/.exec(raw);
    values[match[1]!] = quoted ? quoted[2]! : raw;
  }
  return values;
}
