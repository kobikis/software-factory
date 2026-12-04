import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { connectionSecretsContract } from "@software-factory/foreman/testing";
import { connectionKeychainService, KeychainConnectionSecrets } from "./index.ts";
import { FakeSecurity } from "./fake-security.ts";

connectionSecretsContract("KeychainConnectionSecrets on a fake security CLI", () => ({
  secrets: new KeychainConnectionSecrets({ security: new FakeSecurity().exec }),
}));

const hex = (value: string) => Buffer.from(value, "utf8").toString("hex");

describe("KeychainConnectionSecrets", () => {
  it("keeps each secret as a generic password under software-factory:connection:<name>", async () => {
    const security = new FakeSecurity();
    const secrets = new KeychainConnectionSecrets({ security: security.exec });

    await secrets.read("slack-bot");
    await secrets.delete("google-assistant-refresh");

    expect(connectionKeychainService("slack-bot")).toBe("software-factory:connection:slack-bot");
    expect(security.argv).toEqual([
      ["find-generic-password", "-s", "software-factory:connection:slack-bot", "-a", "software-factory", "-w"],
      ["delete-generic-password", "-s", "software-factory:connection:google-assistant-refresh", "-a", "software-factory"],
    ]);
  });

  it("never puts a value on security's command line, where ps would show it: it goes in on stdin, as hex", async () => {
    const security = new FakeSecurity();
    const secrets = new KeychainConnectionSecrets({ security: security.exec });
    const value = "xoxb-planted-secret-4242";

    await secrets.write("slack-bot", value);

    const commandLines = JSON.stringify(security.argv);
    expect(commandLines).not.toContain(value);
    expect(commandLines).not.toContain(hex(value));
    expect(security.argv).toContainEqual(["-i"]);
    expect(security.inputs.join("")).toContain(`-X ${hex(value)}`);
    expect(await secrets.read("slack-bot")).toBe(value);
  });

  it("checks the Keychain kept the value, and says so without the value when it didn't", async () => {
    const security = new FakeSecurity();
    const secrets = new KeychainConnectionSecrets({
      // A `security -i` that swallows the command, as a real one does with a keychain it can't find.
      security: async (args, options) => (args[0] === "-i" ? { code: 0, stdout: "", stderr: "" } : security.exec(args, options)),
    });

    const failure = secrets.write("slack-app", "xapp-lost-value");

    await expect(failure).rejects.toThrow(/didn't keep slack-app/);
    await expect(failure).rejects.not.toThrow(/xapp-lost-value/);
  });

  it("says why a write failed, without the value or its hex", async () => {
    const value = "xapp-shown-nowhere";
    const secrets = new KeychainConnectionSecrets({
      security: async (_args, options) => ({ code: 2, stdout: options?.input ?? "", stderr: `security: bad -X ${hex(value)} ${value}` }),
    });

    const failure = secrets.write("slack-app", value);

    await expect(failure).rejects.toThrow(/Couldn't store slack-app in the Keychain/);
    await expect(failure).rejects.not.toThrow(value);
    await expect(failure).rejects.not.toThrow(hex(value));
  });

  it("says why a read failed, without what security printed", async () => {
    const secrets = new KeychainConnectionSecrets({
      security: async () => ({ code: 51, stdout: "half-printed-secret", stderr: "security: User interaction is not allowed." }),
    });

    const failure = secrets.read("slack-bot");

    await expect(failure).rejects.toThrow(/slack-bot.*User interaction is not allowed/);
    await expect(failure).rejects.not.toThrow(/half-printed-secret/);
  });

  it("works only in the keychain it is given, and refuses to write when that keychain is missing", async () => {
    // `security -i` writes to the default keychain when the one it names doesn't exist.
    const dir = await mkdtemp(join(tmpdir(), "sf-connection-keychain-"));
    try {
      const keychain = join(dir, "test.keychain-db");
      await writeFile(keychain, "");
      const security = new FakeSecurity();
      const secrets = new KeychainConnectionSecrets({ security: security.exec, keychain });

      await secrets.write("slack-bot", "xoxb-in-the-test-keychain");
      await secrets.read("slack-bot");
      await secrets.delete("slack-bot");

      expect(security.argv.filter((args) => args[0] !== "-i").every((args) => args.at(-1) === keychain)).toBe(true);
      expect(security.inputs.every((input) => input.trimEnd().endsWith(keychain))).toBe(true);

      const missing = new KeychainConnectionSecrets({ security: security.exec, keychain: join(dir, "missing.keychain-db") });
      await expect(missing.write("slack-bot", "xoxb-nowhere")).rejects.toThrow(/no keychain at/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
