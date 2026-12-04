import { describe, expect, it } from "vitest";
import { connectionDetailRows, connectionSummary } from "./connection-view.ts";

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
    expect(connectionSummary({ name: "assistant-model", state: "from-env", details: { runtime: "canned" } })).toBe(
      "The Assistant's model: Set in the env file, canned answers (no model)",
    );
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
    expect(connectionDetailRows({ name: "slack", state: "from-env", details: { fake: true, channel: "CFACTORY" } })).toEqual([
      { label: "Workspace", value: "The fake Slack the end-to-end tests use" },
      { label: "Channel", value: "CFACTORY" },
    ]);
  });
});
