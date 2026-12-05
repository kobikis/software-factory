import { describe, expect, it } from "vitest";
import { ANTHROPIC_LEGAL_URL, assistantCredentialNotice, factoryClaudeNotice, connectionDetailRows, connectionSummary, googleTestingWarning, slackReinstallHint } from "./connection-view.ts";

describe("connection views", () => {
  it("sums a connection up in one line: its state in words, then what matters most", () => {
    expect(connectionSummary({ name: "slack", state: "connected", details: { workspace: "Acme", bot: "factory", channel: "#factory" } })).toBe(
      "Slack: Connected as @factory in Acme, posting in #factory",
    );
    expect(connectionSummary({ name: "slack", state: "from-env", details: { channel: "C123" }, envVariables: ["SLACK_BOT_TOKEN"] })).toBe(
      "Slack: Set in the env file, posting in C123",
    );
    expect(connectionSummary({ name: "google-assistant", state: "not-connected", details: {} })).toBe("Google for the Assistant: Not connected");
    expect(
      connectionSummary({ name: "google-assistant", state: "needs-attention", details: { account: "me@example.com" }, problem: "Google refused the grant." }),
    ).toBe("Google for the Assistant: Needs attention, reading me@example.com. Google refused the grant.");
    expect(connectionSummary({ name: "assistant-model", state: "connected", details: { runtime: "ollama", localModel: "qwen3:8b" } })).toBe(
      "The Assistant's model: Connected, a local model on Ollama (qwen3:8b)",
    );
    expect(connectionSummary({ name: "assistant-model", state: "from-env", details: { runtime: "canned" } })).toBe(
      "The Assistant's model: Set in the env file, canned answers (no model)",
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

  it("names Telegram's bot and paired owner on the card, and the bot in the one-line summary", () => {
    const paired = { name: "telegram", state: "connected", details: { bot: "acme_factory_bot", owner: "4242" } } as const;
    expect(connectionDetailRows(paired)).toEqual([
      { label: "Bot", value: "@acme_factory_bot" },
      { label: "Owner", value: "Telegram user 4242" },
    ]);
    expect(connectionDetailRows({ name: "telegram", state: "connected", details: { bot: "acme_factory_bot", fake: true } })).toEqual([
      { label: "Bot", value: "@acme_factory_bot (the fake Telegram the end-to-end tests use)" },
      { label: "Owner", value: "Not paired yet" },
    ]);
    expect(connectionSummary(paired)).toBe("Telegram: Connected as @acme_factory_bot, paired with its owner");
    expect(connectionSummary({ name: "telegram", state: "connected", details: { bot: "acme_factory_bot" } })).toBe(
      "Telegram: Connected as @acme_factory_bot, not paired yet",
    );
    expect(connectionSummary(paired)).not.toContain("4242");
    expect(connectionSummary({ name: "telegram", state: "not-connected", details: {} })).toBe("Telegram: Not connected");
  });

  it("says when a grant from a consent screen in Testing ends, and that a saved client is waiting to connect", () => {
    expect(
      connectionDetailRows(
        {
          name: "google-assistant",
          state: "connected",
          details: { account: "me@example.com", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], testing: true, expiresAt: "2026-12-11T09:30:00.000Z" },
        },
        { timeZone: "UTC" },
      ),
    ).toEqual([
      { label: "Account", value: "me@example.com" },
      { label: "Permissions", value: "Read Gmail" },
      { label: "Consent screen", value: "In Testing: Google ends this grant on 11 Dec at 09:30" },
    ]);
    expect(connectionDetailRows({ name: "google-assistant", state: "not-connected", details: { client: true } })).toEqual([
      { label: "Client", value: "Your own Desktop app client is saved" },
    ]);
    expect(connectionSummary({ name: "google-assistant", state: "connected", details: { account: "me@example.com", expiresAt: "2026-12-11T09:30:00.000Z" } })).toBe(
      "Google for the Assistant: Connected, reading me@example.com",
    );
  });

  it("warns when a Testing grant ends, and only then", () => {
    const connected = { name: "google-assistant", state: "connected", details: { account: "me@example.com", testing: true, expiresAt: "2026-12-11T09:30:00.000Z" } } as const;

    expect(googleTestingWarning(connected, { timeZone: "UTC" })).toBe(
      "Google ends this grant on 11 Dec at 09:30, because your consent screen is in Testing. Reconnect before then, or publish the app to production in Google Cloud.",
    );
    expect(googleTestingWarning({ ...connected, details: { account: "me@example.com" } })).toBeUndefined();
    expect(googleTestingWarning({ ...connected, state: "needs-attention" })).toBeUndefined();
    expect(googleTestingWarning({ name: "slack", state: "connected", details: {} })).toBeUndefined();
  });

  it("shows the Claude model and Task budget the Assistant runs with, on the card and in the one-line summary, only on Claude", () => {
    const claude = {
      name: "assistant-model",
      state: "connected",
      details: { runtime: "agent-sdk", credentials: "claude-token", model: "claude-opus-5-5", taskBudgetUsd: 2.5 },
    } as const;

    expect(connectionDetailRows(claude).slice(0, 3)).toEqual([
      { label: "Runtime", value: "Claude on the Agent SDK" },
      { label: "Model", value: "Opus 5.5 · up to $2.50 a Task" },
      { label: "Credentials", value: "Its own Claude subscription token (personal use only)" },
    ]);
    expect(connectionSummary(claude)).toBe("The Assistant's model: Connected, Claude on the Agent SDK (Opus 5.5 · up to $2.50 a Task)");
    const canned = { ...claude, details: { ...claude.details, runtime: "canned" } } as const;
    expect(connectionDetailRows(canned).map((row) => row.label)).not.toContain("Model");
    expect(connectionSummary(canned)).toBe("The Assistant's model: Connected, canned answers (no model)");
  });

  it("says where the Assistant runs: its Docker container, or a process on this Mac", () => {
    const card = (isolation: "docker" | "process") => ({ name: "assistant-model", state: "connected", details: { runtime: "canned", isolation } }) as const;

    expect(connectionDetailRows(card("docker")).slice(0, 2)).toEqual([
      { label: "Runtime", value: "Canned answers (no model)" },
      { label: "Runs in", value: "Its Docker container: it reaches nothing but its gateway on this Mac" },
    ]);
    expect(connectionDetailRows(card("process"))[1]).toEqual({ label: "Runs in", value: "A process on this Mac" });
  });

  it("names the Assistant's Console API key, with its own check row", () => {
    expect(
      connectionDetailRows(
        { name: "assistant-model", state: "connected", details: { runtime: "agent-sdk", credentials: "api-key", tokenCheckedAt: "2026-12-04T09:30:00.000Z", tokenWorks: true } },
        { timeZone: "UTC" },
      ),
    ).toEqual([
      { label: "Runtime", value: "Claude on the Agent SDK" },
      { label: "Credentials", value: "Its own Anthropic API key" },
      { label: "API key check", value: "Worked on 4 Dec at 09:30" },
    ]);
  });

  it("says, on a subscription token only, that it is for personal use and an API key is the recommended method", () => {
    const onToken = { name: "assistant-model", state: "connected", details: { runtime: "agent-sdk", credentials: "claude-token" } } as const;

    expect(assistantCredentialNotice(onToken)).toBe(
      "The Assistant runs on your own Claude subscription token: personal use only, under Anthropic's terms. An Anthropic API key is the recommended method.",
    );
    expect(assistantCredentialNotice({ ...onToken, details: { runtime: "agent-sdk", credentials: "api-key" } })).toBeUndefined();
    expect(assistantCredentialNotice({ ...onToken, details: { runtime: "ollama", credentials: "claude-token" } })).toBeUndefined();
    expect(assistantCredentialNotice({ name: "slack", state: "connected", details: {} })).toBeUndefined();
    expect(ANTHROPIC_LEGAL_URL).toBe("https://code.claude.com/docs/en/legal-and-compliance");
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
  });

  it("lists a connection's details as label and value rows", () => {
    expect(
      connectionDetailRows({
        name: "google-assistant",
        state: "connected",
        details: { account: "me@example.com", scopes: ["https://www.googleapis.com/auth/gmail.readonly", "openid"], testing: true },
      }),
    ).toEqual([
      { label: "Account", value: "me@example.com" },
      { label: "Permissions", value: "Read Gmail, openid" },
      { label: "Consent screen", value: "In Testing: Google ends the grant after 7 days" },
    ]);
    expect(connectionDetailRows({ name: "assistant-model", state: "connected", details: { runtime: "agent-sdk" } })).toEqual([
      { label: "Runtime", value: "Claude on the Agent SDK" },
      { label: "Credentials", value: "None of its own: real Tasks fail" },
    ]);
    expect(connectionDetailRows({ name: "assistant-model", state: "not-connected", details: { runtime: "canned" } })).toEqual([
      { label: "Runtime", value: "Canned answers (no model)" },
      { label: "Credentials", value: "None (canned answers need none)" },
    ]);
    expect(
      connectionDetailRows(
        {
          name: "assistant-model",
          state: "connected",
          details: { runtime: "canned", credentials: "claude-token", tokenCheckedAt: "2026-12-04T09:30:00.000Z", tokenWorks: false },
        },
        { timeZone: "UTC" },
      ),
    ).toEqual([
      { label: "Runtime", value: "Canned answers (no model)" },
      { label: "Credentials", value: "Its own Claude subscription token (personal use only)" },
      { label: "Token check", value: "Refused on 4 Dec at 09:30" },
    ]);
    expect(
      connectionDetailRows(
        { name: "assistant-model", state: "connected", details: { runtime: "agent-sdk", credentials: "claude-token" } },
        { timeZone: "UTC" },
      ).at(-1),
    ).toEqual({ label: "Token check", value: "Not checked yet" });
    expect(
      connectionDetailRows(
        { name: "assistant-model", state: "connected", details: { credentials: "claude-token", tokenCheckedAt: "2026-12-04T09:30:00.000Z", tokenWorks: true } },
        { timeZone: "Asia/Jerusalem" },
      ).at(-1),
    ).toEqual({ label: "Token check", value: "Worked on 4 Dec at 11:30" });
    expect(
      connectionDetailRows({
        name: "assistant-model",
        state: "connected",
        details: { runtime: "ollama", localModel: "llama3.2", localAddress: "http://127.0.0.1:11434", credentials: "claude-token" },
      }),
    ).toEqual([
      { label: "Runtime", value: "Local model on Ollama: what it reads goes to no model provider" },
      { label: "Model", value: "llama3.2 · up to 10 turns or 5 minutes a Task, free" },
      { label: "Address", value: "http://127.0.0.1:11434" },
      { label: "Credentials", value: "None (a local model needs none)" },
    ]);
    expect(connectionDetailRows({ name: "assistant-model", state: "needs-attention", details: { runtime: "ollama" } })).toEqual([
      { label: "Runtime", value: "Local model on Ollama: what it reads goes to no model provider" },
      { label: "Credentials", value: "None (a local model needs none)" },
    ]);
    expect(connectionDetailRows({ name: "slack", state: "from-env", details: { fake: true, channel: "CFACTORY" } })).toEqual([
      { label: "Workspace", value: "The fake Slack the end-to-end tests use" },
      { label: "Channel", value: "CFACTORY" },
    ]);
  });
});
