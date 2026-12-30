import type { StateStore } from "@software-factory/foreman";
import { createApiKeyConnection, type ApiKeyConnection } from "./api-key-connection";
import { apiKeyProblem, isSubscriptionToken, type ClaudeCredentialCheck } from "./claude-credential-check";
import type { ConnectorContext } from "./connection-changes";
import { factoryClaudeState } from "./connections";

/**
 * Claude for the factory (README "Connections"): the owner pastes an
 * Anthropic API key, the factory checks it with Claude before keeping
 * anything, and keeps it as the connection secret `factory-anthropic-api-key`.
 * From then on, every Run that starts gets it through the sandbox gateway,
 * and the Supervisor uses it, without a restart: both read the connection
 * env when a Run starts. Runs already working keep the credential they
 * started with. The env file wins: while it sets ANTHROPIC_API_KEY or
 * CLAUDE_CODE_OAUTH_TOKEN, the card is read-only. The card takes no
 * subscription token: that is the env file's alone.
 */

export interface FactoryClaudeConnectionOptions extends ConnectorContext {
  /** Checks an API key with Claude (one tiny request, sent as x-api-key), only when the owner asks or connects. */
  readonly checkCredential: ClaudeCredentialCheck;
  /** Where the owner's last check of the card's key is kept: the factory's data folder, never the key. */
  readonly checks: StateStore;
}

/** Why `value` can't be the factory's API key, if it can't: the card's own words, which never repeat it. */
function factoryKeyProblem(value: string): string | undefined {
  if (isSubscriptionToken(value)) {
    return "That's a Claude subscription token, which this card doesn't take: it takes an Anthropic API key (they start sk-ant-). Make one in the Claude Console.";
  }
  return apiKeyProblem(value);
}

export function createFactoryClaudeConnection(options: FactoryClaudeConnectionOptions): FactoryClaudeConnection {
  return createApiKeyConnection(options, {
    name: "factory-claude",
    what: "the factory's Claude credential",
    secret: "factory-anthropic-api-key",
    variable: "ANTHROPIC_API_KEY",
    problem: factoryKeyProblem,
    check: (value) => options.checkCredential({ kind: "api-key", value }),
    state: factoryClaudeState,
    connected: "Connected. Every Run that starts from now on, and the Supervisor, use this key; Runs already working keep the credential they started with.",
    disconnected: "Disconnected. The factory's API key is deleted here; new real Runs are refused until there's a key again. Delete it in the Claude Console too if you won't use it again.",
  });
}

export type FactoryClaudeConnection = ApiKeyConnection;
