import { describe, expect, it } from "vitest";
import { ANTHROPIC_LEGAL_URL, factoryClaudeNotice, connectionDetailRows, connectionSummary, slackReinstallHint } from "./connection-view.ts";

describe("connection views", () => {
  it("sums a connection up in one line: its state in words, then what matters most", () => {
    expect(connectionSummary({ name: "slack", state: "connected", details: { workspace: "Acme", bot: "factory", channel: "#factory" } })).toBe(
      "Slack: Connected as @factory in Acme, posting in #factory",
    );
    expect(connectionSummary({ name: "slack", state: "from-env", details: { channel: "C123" }, envVariables: ["SLACK_BOT_TOKEN"] })).toBe(
      "Slack: Set in the env file, posting in C123",
    );
  });

  it("says when Slack's app lacks the channel-list scopes, with where to reinstall it, on the card and in the one-line summary", () => {
    const slack = {
      name: "slack",
      state: "connected",
      details: { workspace: "Acme", bot: "factory", channel: "#factory", appId: "AFAKEAPP", missingScopes: ["channels:read", "groups:read"] },
    } as const;

    expect(slackReinstallHint(slack)).toEqual({
      text: "The Slack app lacks channels:read and groups:read, which the factory's manifest gained later. It still works; reinstall the app to add them.",
      installUrl: "https://api.slack.com/apps/AFAKEAPP/install-on-team",
    });
    expect(connectionSummary(slack)).toBe(
      "Slack: Connected as @factory in Acme, posting in #factory. The Slack app lacks channels:read and groups:read, which the factory's manifest gained later. It still works; reinstall the app to add them.",
    );
    expect(slackReinstallHint({ name: "slack", state: "connected", details: { channel: "#factory" } })).toBeUndefined();
  });

  it("names Slack's owner on the card, and where it was set, but never in the one-line summary anyone in the channel sees", () => {
    const fromCard = { name: "slack", state: "connected", details: { workspace: "Acme", channel: "#factory", owner: "U0OWNER" } } as const;
    expect(connectionDetailRows(fromCard)).toEqual([
      { label: "Workspace", value: "Acme" },
      { label: "Channel", value: "#factory" },
      { label: "Owner", value: "U0OWNER" },
    ]);
    expect(connectionDetailRows({ name: "slack", state: "from-env", details: { owner: "U0OWNER", ownerFromEnv: true } })).toEqual([
      { label: "Owner", value: "U0OWNER (SLACK_OWNER_USER_ID in the env file)" },
    ]);
    // With the owner's Slack name, when Slack told it.
    expect(connectionDetailRows({ name: "slack", state: "connected", details: { owner: "U0OWNER", ownerName: "Olive Owner" } })).toEqual([
      { label: "Owner", value: "Olive Owner (U0OWNER)" },
    ]);
    expect(connectionDetailRows({ name: "slack", state: "from-env", details: { owner: "U0OWNER", ownerName: "Olive Owner", ownerFromEnv: true } })).toEqual([
      { label: "Owner", value: "Olive Owner (U0OWNER, SLACK_OWNER_USER_ID in the env file)" },
    ]);
    expect(connectionSummary(fromCard)).not.toContain("U0OWNER");
  });






  it("names the second vendor's key and its last check, never the key", () => {
    const saved = { name: "codex", state: "connected", details: { keyCheckedAt: "2026-12-04T09:30:00.000Z", keyWorks: false } } as const;
    expect(connectionDetailRows(saved, { timeZone: "Asia/Jerusalem" })).toEqual([
      { label: "Credential", value: "An OpenAI API key, kept in the Keychain" },
      { label: "Key check", value: "Refused on 4 Dec at 11:30" },
    ]);
    expect(connectionSummary(saved)).toBe("Codex, the second vendor: Connected");
    expect(connectionDetailRows({ name: "codex", state: "not-connected", details: {} })).toEqual([]);
  });

  it("names the factory's Claude credential and its last key check, on the card and in the one-line summary, never the key", () => {
    const saved = { name: "factory-claude", state: "connected", details: { credential: "api-key", keyCheckedAt: "2026-12-04T09:30:00.000Z", keyWorks: true } } as const;
    expect(connectionDetailRows(saved, { timeZone: "Asia/Jerusalem" })).toEqual([
      { label: "Credential", value: "An Anthropic API key, kept in the Keychain" },
      { label: "Key check", value: "Worked on 4 Dec at 11:30" },
    ]);
    expect(connectionSummary(saved)).toBe("Claude for the factory: Connected, on an Anthropic API key");
    const refused = { name: "factory-claude", state: "needs-attention", details: { credential: "api-key", keyCheckedAt: "2026-12-04T09:30:00.000Z", keyWorks: false } } as const;
    expect(connectionDetailRows(refused, { timeZone: "UTC" }).at(-1)).toEqual({ label: "Key check", value: "Refused on 4 Dec at 09:30" });
    const fromEnv = { name: "factory-claude", state: "from-env", details: { credential: "api-key" }, envVariables: ["ANTHROPIC_API_KEY"] } as const;
    expect(connectionDetailRows(fromEnv)).toEqual([{ label: "Credential", value: "An Anthropic API key, from the env file" }]);
    const subscription = { name: "factory-claude", state: "from-env", details: { credential: "subscription-token" }, envVariables: ["CLAUDE_CODE_OAUTH_TOKEN"] } as const;
    expect(connectionDetailRows(subscription)).toEqual([{ label: "Credential", value: "A Claude subscription token, from the env file (personal use only)" }]);
    expect(connectionSummary(subscription)).toBe("Claude for the factory: Set in the env file, on a Claude subscription token");
    expect(connectionSummary({ name: "factory-claude", state: "not-connected", details: {} })).toBe("Claude for the factory: Not connected");
  });

  it("says, while the env file's subscription token runs the factory, that the card changes nothing until it's removed", () => {
    expect(factoryClaudeNotice({ name: "factory-claude", state: "from-env", details: { credential: "subscription-token" }, envVariables: ["CLAUDE_CODE_OAUTH_TOKEN"] })).toBe(
      "The coding agents and the Supervisor run on a Claude subscription token from the env file: personal use only, under Anthropic's terms. " +
        "The env file wins, so this card changes nothing until it's removed from there. An Anthropic API key is the recommended method.",
    );
    expect(factoryClaudeNotice({ name: "factory-claude", state: "from-env", details: { credential: "api-key" }, envVariables: ["ANTHROPIC_API_KEY"] })).toBeUndefined();
    expect(factoryClaudeNotice({ name: "factory-claude", state: "connected", details: { credential: "api-key" } })).toBeUndefined();
    expect(ANTHROPIC_LEGAL_URL).toBe("https://code.claude.com/docs/en/legal-and-compliance");
  });

  it("lists a connection's details as label and value rows", () => {
    expect(connectionDetailRows({ name: "slack", state: "from-env", details: { fake: true, channel: "CFACTORY" } })).toEqual([
      { label: "Workspace", value: "The fake Slack the end-to-end tests use" },
      { label: "Channel", value: "CFACTORY" },
    ]);
  });
});
