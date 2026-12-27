import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Env = Readonly<Record<string, string | undefined>>;

/** What a shell sets for itself. */
const SHELLS_OWN = ["PWD", "OLDPWD", "SHLVL", "_"];

/**
 * `env` with the owner's env file (SF_ENV_FILE, default ~/.config/software-factory/env) over it: as in run.sh, the file's
 * values win over the shell's. Of the variables in `onlyFromFile`, the shell's are dropped: the service never sees them.
 * Throws when run.sh couldn't read the file either, naming the file and the line but nothing that is in it.
 */
export function envWithFile(env: Env, onlyFromFile: readonly string[] = []): Env {
  const file = env.SF_ENV_FILE || join(env.HOME || homedir(), ".config/software-factory/env");
  const shell = Object.fromEntries(Object.entries(env).filter(([name, value]) => value !== undefined && !onlyFromFile.includes(name)));
  return existsSync(file) ? sourced(file, shell) : shell;
}

/**
 * The env after `file` is sourced, by the same shell and with the same
 * options as run.sh: any reader of our own would get some value wrong (a
 * `$HOME`, a `~`, a comment behind it), and the caller would then work with
 * other settings than the factory. What the file itself prints goes nowhere.
 */
function sourced(file: string, env: Env): Env {
  const { status, stdout, stderr } = spawnSync("/bin/sh", ["-c", 'set -eu; set -a; . "$1" >/dev/null; set +a; exec /usr/bin/env -0', "sh", file], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 });
  const variables = (stdout ?? "").split("\0").filter((variable) => variable !== "");
  if (status !== 0 || variables.length === 0) {
    // The shell quotes the line it fails on, which may hold a token: only its number is safe to show.
    const line = /\bline (\d+)|^[^:]*: (\d+):/.exec(stderr ?? "");
    throw new Error(`${file} can't be read as run.sh reads it${line ? `: something is wrong at line ${line[1] ?? line[2]}` : ""}. It takes shell KEY=value lines, with quotes around a value that has spaces.`);
  }
  const values = Object.fromEntries(variables.map((variable) => [variable.slice(0, variable.indexOf("=")), variable.slice(variable.indexOf("=") + 1)]));
  // A shell passes on only names it could have set itself.
  const others = Object.entries(env).filter(([name]) => SHELLS_OWN.includes(name) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
  for (const name of SHELLS_OWN) delete values[name];
  return { ...values, ...Object.fromEntries(others) };
}
