import type { SecurityExec } from "./keychain-secret-store.ts";

/**
 * A stand-in for macOS's `security` CLI with an in-memory keychain, so default
 * tests never touch a real Keychain. It answers the two commands the factory
 * and its owner use, the way `security` does: `find-generic-password -s -a -w`
 * prints the password and a newline, or exits 44 when there is no such item;
 * `add-generic-password -s -a -w [-U]` stores one.
 */
export class FakeSecurity {
  readonly #items = new Map<string, string>();
  /** Every command run, without the password arguments. */
  readonly commands: string[][] = [];

  readonly exec: SecurityExec = async (args) => {
    const [command, ...rest] = args;
    const flag = (name: string) => {
      const index = rest.indexOf(name);
      return index === -1 ? undefined : rest[index + 1];
    };
    this.commands.push(args.map((arg, index) => (args[index - 1] === "-w" && command === "add-generic-password" ? "<value>" : arg)));
    const service = flag("-s");
    const account = flag("-a");
    if (service === undefined || account === undefined) return { code: 1, stdout: "", stderr: "security: missing -s or -a" };
    const key = `${service}\u0000${account}`;
    switch (command) {
      case "find-generic-password": {
        const value = this.#items.get(key);
        if (value === undefined) {
          return { code: 44, stdout: "", stderr: "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." };
        }
        return { code: 0, stdout: rest.includes("-w") ? `${value}\n` : `keychain: "fake"\n`, stderr: "" };
      }
      case "add-generic-password": {
        const value = flag("-w");
        if (value === undefined) return { code: 1, stdout: "", stderr: "security: missing -w" };
        if (this.#items.has(key) && !rest.includes("-U")) {
          return { code: 45, stdout: "", stderr: "security: SecKeychainItemCreateFromContent: The specified item already exists in the keychain." };
        }
        this.#items.set(key, value);
        return { code: 0, stdout: "", stderr: "" };
      }
      default:
        return { code: 1, stdout: "", stderr: `security: unknown command ${String(command)}` };
    }
  };
}
