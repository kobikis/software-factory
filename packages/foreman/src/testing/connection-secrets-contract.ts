import { describe, expect, it } from "vitest";
import type { ConnectionSecrets } from "../ports/index.ts";

/** A connection-secrets store under test. */
export interface ConnectionSecretsContractSubject {
  readonly secrets: ConnectionSecrets;
  /** Removes whatever the subject created. */
  cleanup?(): Promise<void>;
}

export interface ConnectionSecretsContractOptions {
  readonly timeout?: number;
}

/**
 * The behaviour every ConnectionSecrets store must have. Run it against the
 * in-memory fake and against each real adapter so the fake stays honest.
 * `makeSubject` must return a new, empty store each time.
 */
export function connectionSecretsContract(
  name: string,
  makeSubject: () => Promise<ConnectionSecretsContractSubject> | ConnectionSecretsContractSubject,
  options: ConnectionSecretsContractOptions = {},
): void {
  const timeout = options.timeout ?? 10_000;

  async function withSubject(test: (secrets: ConnectionSecrets) => Promise<void>): Promise<void> {
    const subject = await makeSubject();
    try {
      await test(subject.secrets);
    } finally {
      await subject.cleanup?.();
    }
  }

  describe(`${name} honours the ConnectionSecrets contract`, () => {
    it("has nothing for a secret never stored", { timeout }, () =>
      withSubject(async (secrets) => {
        expect(await secrets.read("slack-bot")).toBeUndefined();
      }));

    it("reads back a value exactly as it was written, quotes, spaces and all", { timeout }, () =>
      withSubject(async (secrets) => {
        const value = `xoxb-1234 "quoted" 'single' $HOME \\back ~!@#%^&*()=+[]{}|;:,.<>?/`;
        await secrets.write("slack-bot", value);

        expect(await secrets.read("slack-bot")).toBe(value);
      }));

    it("replaces a value on a second write", { timeout }, () =>
      withSubject(async (secrets) => {
        await secrets.write("slack-app", "xapp-first");
        await secrets.write("slack-app", "xapp-second");

        expect(await secrets.read("slack-app")).toBe("xapp-second");
      }));

    it("keeps each name's value apart", { timeout }, () =>
      withSubject(async (secrets) => {
        await secrets.write("slack-bot", "bot-value");
        await secrets.write("assistant-claude-token", "token-value");

        expect(await secrets.read("slack-bot")).toBe("bot-value");
        expect(await secrets.read("assistant-claude-token")).toBe("token-value");
        expect(await secrets.read("slack-app")).toBeUndefined();
      }));

    it("forgets a deleted secret, and deleting one never stored is fine", { timeout }, () =>
      withSubject(async (secrets) => {
        await secrets.write("google-assistant-refresh", "1//refresh");
        await secrets.delete("google-assistant-refresh");
        await secrets.delete("google-assistant-refresh");

        expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
      }));

    it("refuses a value that isn't one line of printable text, and keeps the old one", { timeout }, () =>
      withSubject(async (secrets) => {
        await secrets.write("slack-bot", "kept");

        await expect(secrets.write("slack-bot", "")).rejects.toThrow(/empty/);
        await expect(secrets.write("slack-bot", "two\nlines")).rejects.toThrow(/one line/);
        await expect(secrets.write("slack-bot", "café")).rejects.toThrow(/printable/);
        expect(await secrets.read("slack-bot")).toBe("kept");
      }));

    it("keeps each MCP connection's secrets under its own names, and refuses one no connection could have", { timeout }, () =>
      withSubject(async (secrets) => {
        await secrets.write("mcp-notes-header-token", "notes-token");
        await secrets.write("mcp-team-tasks-oauth-refresh", "tasks-refresh");
        await secrets.write("mcp-team-tasks-oauth-client", '{"client_id":"abc"}');

        expect(await secrets.read("mcp-notes-header-token")).toBe("notes-token");
        expect(await secrets.read("mcp-team-tasks-oauth-refresh")).toBe("tasks-refresh");
        expect(await secrets.read("mcp-team-tasks-oauth-client")).toBe('{"client_id":"abc"}');
        await secrets.delete("mcp-notes-header-token");
        expect(await secrets.read("mcp-notes-header-token")).toBeUndefined();
        for (const name of ["mcp-notes-token", "mcp-Notes-header-token", "mcp--header-token", "mcp-a-very-long-notes-name-header-token", "mcp-notes-header-token -w"]) {
          await expect(secrets.read(name as Parameters<ConnectionSecrets["read"]>[0]), name).rejects.toThrow(/not a connection secret/);
        }
        await secrets.delete("mcp-team-tasks-oauth-refresh");
        await secrets.delete("mcp-team-tasks-oauth-client");
      }));

    it("refuses a name it doesn't know", { timeout }, () =>
      withSubject(async (secrets) => {
        // Names come from Surfaces as JSON, so the type alone doesn't keep them honest.
        const unknown = "-w" as Parameters<ConnectionSecrets["read"]>[0];
        await expect(secrets.read(unknown)).rejects.toThrow(/not a connection secret/);
        await expect(secrets.write(unknown, "value")).rejects.toThrow(/not a connection secret/);
        await expect(secrets.delete(unknown)).rejects.toThrow(/not a connection secret/);
      }));
  });
}
