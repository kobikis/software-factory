import type { SecurityExec, SecurityResult } from "./keychain-secret-store.ts";

/**
 * A stand-in for macOS's `security` CLI with an in-memory keychain, so default
 * tests never touch a real Keychain. It answers the commands the factory and
 * its owner use, the way `security` does:
 * - `find-generic-password -s -a -w` prints the password and a newline, or exits 44 when there is no such item;
 * - `add-generic-password -s -a -w|-X [-U]` stores one (`-X` takes it as hex);
 * - `delete-generic-password -s -a` removes one, or exits 44;
 * - `-i` runs the commands it reads on stdin, one per line, and exits with the first failure's code.
 */
export class FakeSecurity {
  readonly #items = new Map<string, string>();
  /** Every command run, without the password arguments. */
  readonly commands: string[][] = [];
  /** Every command line exactly as `ps` would show it, password arguments and all. */
  readonly argv: string[][] = [];
  /** What each command was given on stdin. */
  readonly inputs: string[] = [];

  readonly exec: SecurityExec = async (args, options) => {
    this.argv.push([...args]);
    if (options?.input !== undefined) this.inputs.push(options.input);
    if (args[0] === "-i") {
      for (const line of (options?.input ?? "").split("\n")) {
        if (line.trim() === "") continue;
        const result = this.#run(line.trim().split(/\s+/));
        if (result.code !== 0) return result;
      }
      return { code: 0, stdout: "", stderr: "" };
    }
    return this.#run(args);
  };

  #run(args: readonly string[]): SecurityResult {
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
        const hex = flag("-X");
        if (hex !== undefined && !/^(?:[0-9a-f]{2})+$/i.test(hex)) {
          return { code: 2, stdout: "", stderr: "security: Unable to convert password data (-X must specify valid hex digits)" };
        }
        const value = hex === undefined ? flag("-w") : Buffer.from(hex, "hex").toString("utf8");
        if (value === undefined) return { code: 1, stdout: "", stderr: "security: missing -w" };
        if (this.#items.has(key) && !rest.includes("-U")) {
          return { code: 45, stdout: "", stderr: "security: SecKeychainItemCreateFromContent: The specified item already exists in the keychain." };
        }
        this.#items.set(key, value);
        return { code: 0, stdout: "", stderr: "" };
      }
      case "delete-generic-password": {
        if (!this.#items.delete(key)) {
          return { code: 44, stdout: "", stderr: "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." };
        }
        return { code: 0, stdout: "password has been deleted.\n", stderr: "" };
      }
      default:
        return { code: 1, stdout: "", stderr: `security: unknown command ${String(command)}` };
    }
  }
}
