import { spawn } from "node:child_process";
import type { SecretRef, SecretStore } from "@software-factory/foreman";

/** What a finished `security` command left behind. */
export interface SecurityResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface SecurityExecOptions {
  /** Written to the command's stdin, which is how a value reaches `security -i` without appearing on a command line. */
  readonly input?: string;
}

/** Runs one `security` command. Tests stand in a fake, so they never touch a real Keychain. */
export type SecurityExec = (args: readonly string[], options?: SecurityExecOptions) => Promise<SecurityResult>;

/** Runs macOS's own `/usr/bin/security`. Its input and output are secrets: they are passed and returned, never logged. */
export const runSecurity: SecurityExec = (args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/security", [...args], { stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    if (options.input !== undefined) child.stdin?.end(options.input);
  });

export interface KeychainSecretStoreOptions {
  /** Defaults to the real `security` CLI. */
  readonly security?: SecurityExec;
  /** A keychain file to search instead of the user's search list, e.g. a test's temporary keychain. */
  readonly keychain?: string;
}

/** `security` exits with this when the keychain has no such item. */
const ITEM_NOT_FOUND = 44;
const ENV_VAR = /^[A-Za-z_][A-Za-z0-9_]*$/;
const REPO = /^[\w-][\w.-]*\/[\w-][\w.-]*$/;

/**
 * The Keychain item that holds a secret: a generic password whose service is
 * `software-factory:<tier>:<owner>/<name>` and whose account is the variable's
 * name. The owner adds one with, for example:
 *
 *   security add-generic-password -s 'software-factory:dev:octo/app' -a DATABASE_URL -w
 */
export function keychainService(ref: Pick<SecretRef, "targetRepo" | "tier">): string {
  return `software-factory:${ref.tier}:${ref.targetRepo}`;
}

/**
 * The host secret store on macOS: Run Recipe secrets held in the Keychain as
 * generic passwords, read with the `security` CLI. It only reads; the owner
 * puts values there. Errors carry `security`'s message, never its output.
 */
export class KeychainSecretStore implements SecretStore {
  readonly #security: SecurityExec;
  readonly #keychain: string | undefined;

  constructor(options: KeychainSecretStoreOptions = {}) {
    this.#security = options.security ?? runSecurity;
    this.#keychain = options.keychain;
  }

  async read(ref: SecretRef): Promise<string | undefined> {
    if (!ENV_VAR.test(ref.name)) throw new Error(`${JSON.stringify(ref.name)} is not an environment variable name`);
    if (!REPO.test(ref.targetRepo) || ref.targetRepo.split("/").some((part) => part === "." || part === "..")) {
      throw new Error(`A Target Repo must look like owner/name, not ${JSON.stringify(ref.targetRepo)}`);
    }
    const args = ["find-generic-password", "-s", keychainService(ref), "-a", ref.name, "-w"];
    if (this.#keychain !== undefined) args.push(this.#keychain);
    const result = await this.#security(args);
    if (result.code === ITEM_NOT_FOUND) return undefined;
    if (result.code !== 0) {
      throw new Error(
        `Couldn't read ${ref.name} (${ref.tier}) for ${ref.targetRepo} from the Keychain (security exit ${result.code}): ${result.stderr.trim()}`,
      );
    }
    // `-w` prints the password followed by one newline.
    return result.stdout.endsWith("\n") ? result.stdout.slice(0, -1) : result.stdout;
  }
}
