import { existsSync } from "node:fs";
import {
  assertConnectionSecretName,
  assertConnectionSecretValue,
  type ConnectionSecretName,
  type ConnectionSecrets,
} from "@software-factory/foreman";
import { runSecurity, type SecurityExec } from "./keychain-secret-store.ts";

/** The account every connection secret's Keychain item is under. */
export const CONNECTION_KEYCHAIN_ACCOUNT = "software-factory";

/** `security` exits with this when the keychain has no such item. */
const ITEM_NOT_FOUND = 44;

/** The Keychain item's service for a connection secret, e.g. `software-factory:connection:slack-bot`. */
export function connectionKeychainService(name: ConnectionSecretName): string {
  return `software-factory:connection:${name}`;
}

export interface KeychainConnectionSecretsOptions {
  /** Defaults to the real `security` CLI. */
  readonly security?: SecurityExec;
  /** A keychain file to use instead of the user's default keychain and search list, e.g. a test's throwaway keychain. */
  readonly keychain?: string;
}

/**
 * Connection secrets in the macOS Keychain: generic passwords whose service is
 * `software-factory:connection:<name>` and whose account is `software-factory`.
 *
 * A value never goes on a command line, where `ps` would show it: writes run
 * `security -i` and send it the command on stdin, with the value as hex
 * (`-X`), and reads take it from stdout. Errors carry `security`'s message,
 * never a value.
 */
export class KeychainConnectionSecrets implements ConnectionSecrets {
  readonly #security: SecurityExec;
  readonly #keychain: string | undefined;

  constructor(options: KeychainConnectionSecretsOptions = {}) {
    this.#security = options.security ?? runSecurity;
    this.#keychain = options.keychain;
    if (this.#keychain !== undefined && /[\s"'\\]/.test(this.#keychain)) {
      // The path goes on a `security -i` command line, which splits at spaces.
      throw new Error(`A keychain path can't hold spaces or quotes: ${JSON.stringify(this.#keychain)}`);
    }
  }

  async read(name: ConnectionSecretName): Promise<string | undefined> {
    assertConnectionSecretName(name);
    const result = await this.#security(this.#withKeychain(["find-generic-password", ...this.#item(name), "-w"]));
    if (result.code === ITEM_NOT_FOUND) return undefined;
    if (result.code !== 0) {
      throw new Error(`Couldn't read ${name} from the Keychain (security exit ${result.code}): ${result.stderr.trim()}`);
    }
    // `-w` prints the password followed by one newline.
    return result.stdout.endsWith("\n") ? result.stdout.slice(0, -1) : result.stdout;
  }

  async write(name: ConnectionSecretName, value: string): Promise<void> {
    assertConnectionSecretName(name);
    assertConnectionSecretValue(value);
    // `security -i` quietly writes to the default keychain when the one it names doesn't exist.
    if (this.#keychain !== undefined && !existsSync(this.#keychain)) throw new Error(`There is no keychain at ${this.#keychain}.`);
    const hex = Buffer.from(value, "utf8").toString("hex");
    const command = this.#withKeychain(["add-generic-password", "-U", ...this.#item(name), "-X", hex]).join(" ");
    const result = await this.#security(["-i"], { input: `${command}\n` });
    if (result.code !== 0 || result.stderr.trim() !== "") {
      const reason = result.stderr.replaceAll(hex, "<value>").replaceAll(value, "<value>").trim().split("\n")[0];
      throw new Error(`Couldn't store ${name} in the Keychain (security exit ${result.code}): ${reason}`);
    }
    // `security -i` exits 0 for some failures, so the value is read back to be sure.
    if ((await this.read(name)) !== value) throw new Error(`The Keychain didn't keep ${name}.`);
  }

  async delete(name: ConnectionSecretName): Promise<void> {
    assertConnectionSecretName(name);
    const result = await this.#security(this.#withKeychain(["delete-generic-password", ...this.#item(name)]));
    if (result.code !== 0 && result.code !== ITEM_NOT_FOUND) {
      throw new Error(`Couldn't delete ${name} from the Keychain (security exit ${result.code}): ${result.stderr.trim()}`);
    }
  }

  #item(name: ConnectionSecretName): string[] {
    return ["-s", connectionKeychainService(name), "-a", CONNECTION_KEYCHAIN_ACCOUNT];
  }

  #withKeychain(args: string[]): string[] {
    return this.#keychain === undefined ? args : [...args, this.#keychain];
  }
}
